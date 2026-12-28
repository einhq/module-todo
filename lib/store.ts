/**
 * Where todo lists live and how they are read and written.
 *
 * A list is a directory in `todos/` of a home: a reader's own in `~/todos`, which only they may
 * enter, a group's in `/groups/<group>/todos`, which every member may read and write and nobody
 * else sees. Its name is its title. An item is a markdown file in the list: YAML front matter for
 * `due`, `assignee`, `done` and `done-by`, the first `# heading` its title and the rest its description.
 * The file is named for when it was added unless someone names it otherwise. The softlinks the
 * file holds as children are what the item is about: a picture, an album; its `comments/` folder
 * holds its comments, a markdown file each, owned by whoever wrote it and named for when.
 *
 * A list is a board of columns. Items in the list's own folder are not started (Todo); every
 * folder in it is a column, called by its `name` attr or else its own name, in the order the
 * folders were made; the list's `done/` is the Done column, last. A column folder's `stage` attr
 * may say it is not started, started (as any column is unless it says) or done. A done item is in
 * a done column, whether or not its front matter says when, so `ls` of a list is what is not
 * started. Done items are put away in `archived/`, which is no column. In each column items are in
 * the order their `order` says, and those without one after them by birthtime. Who may see and
 * change a list is the tree's own access, and nothing here checks it: every read and write is made
 * with the caller's access.
 *
 * What a list turns on is in its folder's attrs, and a list that has none of them is as above:
 * `kinds`, the kinds of item it has and where each may sit, which an item names in its front
 * matter as `kind`; and `key`, such as `ABC`, which gives every item added from then on the next
 * number (`number: 42`, `ABC-42`), named for it. An item may sit under another of its list, its
 * `parent:` naming it by number or by file name. Numbers are handed out by making a folder named
 * for each in the list's hidden `.numbers/`, which only one writer can make; a number taken by
 * hand raises the last one given out, so the next handed out comes after it.
 *
 * An item is changed by rewriting its file, so changes to one list's items are made one at a time
 * (`alone`), each on what it reads once it is its turn, and a file being rewritten is read by nobody.
 */
import { encodeHex } from '@std/encoding/hex';
import { basename, dirname, resolve } from '@std/path';
import { parse as parseYaml, stringify as stringifyYaml } from '@std/yaml';
import {
  type Access,
  ADMIN_ACCESS,
  type Command,
  NodeAccessDeniedError,
  NodeAlreadyExistsError,
  type NodeAttrs,
  type NodeChildEntry,
  NodeNotFoundError,
  readFormerUsers,
  SYSTEM_TIME_ZONE,
  type UserAttrs,
} from '@ein/client';
import { GROUP_HOMES_PATH, groupHomePath, GROUPS_PATH, homePath, HOMES_PATH, USERS_PATH } from '@ein/paths';
import type { TodoColumn, TodoComment, TodoHistoryEntry, TodoItem, TodoKind, TodoLink, TodoList, TodoMember, TodoMine } from './api.ts';

/** The folder of lists in a home, a person's or a group's. */
const TODOS_DIR = 'todos';

/** The folder in a list that its done items are moved to: the Done column. */
const DONE_DIR = 'done';

/** The folder in a list that done items are put away in, out of the board. */
const ARCHIVED_DIR = 'archived';

/** The attr that names a column, when its folder's name is not what it is to be called. */
const COLUMN_NAME_ATTR = 'name';

/** The attr that places a column among the list's own, written when they are put in an order by hand. */
const COLUMN_ORDER_ATTR = 'order';

/** The attr that says a column's stage, when it is not the started one every column is otherwise. */
const COLUMN_STAGE_ATTR = 'stage';

/** The attrs of a column folder the module reads; a column's others are handed on as they are. */
const COLUMN_ATTRS = [COLUMN_NAME_ATTR, COLUMN_ORDER_ATTR, COLUMN_STAGE_ATTR];

const STAGES: readonly TodoColumn['stage'][] = ['todo', 'doing', 'done'];

/** The attr of a list's folder that says what its items are numbered by. */
const KEY_ATTR = 'key';

/** What a key may be: a capital letter, then up to nine capitals or digits. */
const KEY_PATTERN = /^[A-Z][A-Z0-9]{0,9}$/;

/** An item's key and number together, `ABC-42`. */
const REF_PATTERN = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/;

/** The attr of a list's folder that holds its kinds of item. */
const KINDS_ATTR = 'kinds';

/** The kinds a list is given when it turns kinds on without saying which. */
export const DEFAULT_KINDS: TodoKind[] = [
  { name: 'Group', color: 'blue', icon: 'folder', under: [] },
  { name: 'Item', color: 'gray', icon: 'point', under: ['Group'] },
];

/** The hidden folder of a list with a key whose folders, named by number, are the numbers given out. */
const NUMBERS_DIR = '.numbers';

/** The attr of `.numbers/` that says the highest number given out, as far as the last writer knew. */
const NUMBERS_LAST_ATTR = 'last';

/** How many taken numbers an add steps over before it gives up. */
const NUMBER_TRIES = 1000;

/** The folder under an item's file that holds its comments. */
const COMMENTS_DIR = 'comments';

/** The attr of a comment's file that says when its writer last changed it. */
const COMMENT_EDITED_ATTR = 'edited';

/** At most this many writes to an item are read for its history, the latest. */
const HISTORY_LIMIT = 500;

const ITEM_MIMETYPE = 'text/markdown';

/** A reader's own lists: closed to everyone else, so neither they nor search see them. */
const PERSONAL_MODE = 0o700;

type FileAttrs = { mimetype?: string; name?: unknown; sha256?: string };

/** A node's type, as a softlink's own node has it. */
const SOFTLINK_TYPE = 'softlink';

/** An item file as read: its front matter, and the markdown after it. */
type ItemDoc = { meta: Record<string, unknown>; body: string };

/** A `todo` command's failure, said to the caller as it is. */
export class TodoError extends Error {}

const personalRoot = (cmd: Command): string => {
  const home = cmd.env.HOME;
  if (!home || home === '/') throw new TodoError('no home directory (log in first)');
  return `${home}/${TODOS_DIR}`;
};

const groupRoot = (group: string): string => `${groupHomePath(group)}/${TODOS_DIR}`;

/** The group whose shared home holds `path`, or undefined for anything else. */
const groupOf = (path: string): string | undefined => {
  const prefix = `${GROUP_HOMES_PATH}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length).split('/')[0] || undefined : undefined;
};

/** Whether `path` is a folder of lists: the caller's `~/todos`, or a group's. */
const isRoot = (cmd: Command, path: string): boolean => {
  const group = groupOf(path);
  return group ? path === groupRoot(group) : cmd.env.HOME !== undefined && path === `${cmd.env.HOME}/${TODOS_DIR}`;
};

/** A real calendar day as `YYYY-MM-DD`. */
export const isDay = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
};

/** `value` as a due day, or a `TodoError` saying what a due day is. */
const dueDay = (value: string): string => {
  if (!isDay(value)) throw new TodoError(`--due must be a day as YYYY-MM-DD, got '${value}'`);
  return value;
};

const children = async <T extends NodeAttrs = NodeAttrs>(cmd: Command, path: string): Promise<NodeChildEntry<T>[]> => {
  try {
    return await cmd.sys.vfs.children<T>(cmd.access, path);
  } catch (error) {
    if (error instanceof NodeNotFoundError) return [];
    throw error;
  }
};

/** Whether a child of a list is one of its items: a text file, or one named `.md`. */
const isItem = (entry: NodeChildEntry<FileAttrs>): boolean =>
  entry.node.type === 'file' && (entry.name.endsWith('.md') || (entry.node.attrs.mimetype ?? '').startsWith('text/'));

/** Items or columns in the order they were added: by birthtime, then by name. */
const byAdded = (a: NodeChildEntry, b: NodeChildEntry): number =>
  (a.node.props.birthtime?.timestamp ?? 0) - (b.node.props.birthtime?.timestamp ?? 0) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// --- The file -----------------------------------------------------------------------------------

const FRONT_MATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
const HEADING = /^#[ \t]+(.*?)[ \t#]*$/m;

/** An item's text as front matter and body; front matter that is not a YAML mapping counts as none. */
const parseItem = (text: string): ItemDoc => {
  const match = FRONT_MATTER.exec(text);
  if (!match) return { meta: {}, body: text };
  let meta: unknown;
  try {
    meta = match[1] ? parseYaml(match[1]) : {};
  } catch {
    meta = {};
  }
  return { meta: meta && typeof meta === 'object' && !Array.isArray(meta) ? meta as Record<string, unknown> : {}, body: text.slice(match[0].length) };
};

/** The front matter's keys the module writes, in the order it writes them. */
const KNOWN_KEYS = ['number', 'kind', 'parent', 'due', 'assignee', 'order', 'done', 'done-by'];

/** An item's text from its front matter and body: the known keys first, then whatever else it had. */
const renderItem = ({ meta, body }: ItemDoc): string => {
  const lines: string[] = [];
  for (const key of ['number', 'kind', 'parent'] as const) if (meta[key] !== undefined) lines.push(stringifyYaml({ [key]: meta[key] }).trimEnd());
  // A day and a timestamp are written bare, as YAML reads them back: as dates, which `itemOf` takes.
  if (meta.due !== undefined) lines.push(`due: ${dayOf(meta.due) ?? JSON.stringify(String(meta.due))}`);
  if (meta.assignee !== undefined) lines.push(stringifyYaml({ assignee: meta.assignee }).trimEnd());
  if (meta.order !== undefined) lines.push(stringifyYaml({ order: meta.order }).trimEnd());
  if (meta.done !== undefined) lines.push(`done: ${timeOf(meta.done) ?? JSON.stringify(String(meta.done))}`);
  if (meta['done-by'] !== undefined) lines.push(stringifyYaml({ 'done-by': meta['done-by'] }).trimEnd());
  const rest = Object.fromEntries(Object.entries(meta).filter(([key, value]) => !KNOWN_KEYS.includes(key) && value !== undefined));
  if (Object.keys(rest).length > 0) lines.push(stringifyYaml(rest).trimEnd());
  const text = body.replace(/^\s*\n/, '').replace(/\s*$/, '\n');
  return lines.length > 0 ? `---\n${lines.join('\n')}\n---\n${text}` : text;
};

/** The body with its title as the first heading, the one there replaced or a new one put first. */
const withTitle = (body: string, title: string): string => HEADING.test(body) ? body.replace(HEADING, () => `# ${title}`) : `# ${title}\n\n${body.replace(/^\s+/, '')}`;

/** The body with `description` after its heading in place of what was there. */
const withDescription = (title: string, description: string): string => `# ${title}\n${description.trim() ? `\n${description.trim()}\n` : ''}`;

const dayOf = (value: unknown): string | undefined => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return typeof value === 'string' && isDay(value) ? value : undefined;
};

const timeOf = (value: unknown): string | undefined => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return value;
  return undefined;
};

const textOf = (value: unknown): string | undefined => typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;

/** A file's name without its extension, for an item with no heading. */
const stem = (name: string): string => name.replace(/\.[^.]+$/, '') || name;

const orderOf = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** A whole number from 1 up, as an item's number is. */
const numberOf = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

/** An item's number as said with its list's key, `ABC-42`, or alone on a list with none. */
const refOf = (number: number, key: string | undefined): string => key ? `${key}-${number}` : String(number);

/** A front matter's `parent` as the item names it: a number with the list's key, or a file's name. */
const parentName = (value: unknown, key: string | undefined): string | undefined => {
  const number = numberOf(value);
  if (number !== undefined) return refOf(number, key);
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

/** Where an item is: its list, the column it is in, whether that makes it done, and its list's key. */
type Place = { list: string; column: string; done: boolean; key?: string };

/** What an item's file holds besides its text: its links, and how many comments. */
type Held = { links: TodoLink[]; comments: number };

/** How many comments an item has, from a listing of its file's children. */
const commentCount = (entries: NodeChildEntry[]): number => entries.find((entry) => entry.name === COMMENTS_DIR && entry.node.type === 'directory')?.childCount ?? 0;

/** An item as read: its place, its path, its text, what its file holds, and when its file was made (ms). */
const itemOf = ({ list, column, done, key }: Place, path: string, doc: ItemDoc, { links, comments }: Held, born?: number): TodoItem => {
  const heading = HEADING.exec(doc.body);
  const description = (heading ? doc.body.replace(HEADING, '') : doc.body).trim();
  const due = dayOf(doc.meta.due);
  const assignee = textOf(doc.meta.assignee);
  const doneAt = done ? timeOf(doc.meta.done) : undefined;
  const doneBy = done ? textOf(doc.meta['done-by']) : undefined;
  const order = orderOf(doc.meta.order);
  const kind = textOf(doc.meta.kind)?.trim();
  const number = numberOf(doc.meta.number);
  const parent = parentName(doc.meta.parent, key);
  const fields = otherFields(doc.meta);
  return {
    path,
    list,
    column,
    title: heading?.[1].trim() || stem(basename(path)),
    ...(description ? { description } : {}),
    ...(kind ? { kind } : {}),
    ...(number !== undefined ? { number, ...(key ? { ref: refOf(number, key) } : {}) } : {}),
    ...(parent ? { parent } : {}),
    ...(comments > 0 ? { comments } : {}),
    ...(born ? { added: new Date(born).toISOString() } : {}),
    done,
    ...(doneAt ? { doneAt } : {}),
    ...(doneBy ? { doneBy } : {}),
    ...(due ? { due } : {}),
    ...(assignee ? { assignee } : {}),
    ...(order !== undefined ? { order } : {}),
    ...(links.length > 0 ? { links } : {}),
    ...(fields ? { fields } : {}),
  };
};

/** The front matter's keys the module does not read, a timestamp as its ISO text; undefined when there are none. */
const otherFields = (meta: Record<string, unknown>): Record<string, unknown> | undefined => {
  const rest = Object.entries(meta).filter(([key, value]) => !KNOWN_KEYS.includes(key) && value !== undefined);
  return rest.length > 0 ? Object.fromEntries(rest.map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value])) : undefined;
};

/** What a front matter key the module does not read may be called: lower case letters, digits and dashes. */
const FIELD_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

/** Items with an `order` by it, then the rest as they came; the sort is stable. */
const byOrder = (a: TodoItem, b: TodoItem): number => a.order === undefined ? (b.order === undefined ? 0 : 1) : b.order === undefined ? -1 : a.order - b.order;

/** The links among an item's children, each with what it points at; one pointing at nothing the caller can see has no type. */
const linksIn = async (cmd: Command, item: string, entries: NodeChildEntry[]): Promise<TodoLink[]> =>
  await Promise.all(
    entries.filter((entry) => entry.node.type === SOFTLINK_TYPE && entry.node.props.softlink).sort((a, b) => a.name.localeCompare(b.name)).map(async (entry) => {
      const target = resolve(item, entry.node.props.softlink!);
      const node = await cmd.sys.vfs.get<FileAttrs>(cmd.access, target).catch(() => undefined);
      const named = node?.attrs.name;
      return {
        name: entry.name,
        title: typeof named === 'string' && named.trim() ? named.trim() : basename(target) || entry.name,
        path: `${item}/${entry.name}`,
        target,
        ...(node ? { type: node.type } : {}),
        ...(node?.attrs.mimetype ? { mimetype: node.attrs.mimetype } : {}),
      };
    }),
  );

/** The last piece of work given for each path, over or not, which the next one for that path waits for. */
const turns = new Map<string, Promise<void>>();

/** Run `work` once all the work given before it for `path` is over, whether or not that failed. */
const inTurn = async <T>(path: string, work: () => Promise<T>): Promise<T> => {
  const run = (turns.get(path) ?? Promise.resolve()).then(work);
  const over = run.then(() => {}, () => {});
  turns.set(path, over);
  try {
    return await run;
  } finally {
    if (turns.get(path) === over) turns.delete(path);
  }
};

/**
 * Run `work`, which changes items of the lists at `lists`, when no other change to their items is
 * under way: what it reads of them holds until it has written. Not to be called from within `work`,
 * which would wait for itself. The lists are taken in one order, so two calls never wait for each other.
 */
const alone = async <T>(lists: string[], work: () => Promise<T>): Promise<T> => await [...new Set(lists)].sort().reduceRight((next, list) => () => inTurn(list, next), work)();

/** The text of the file at `path`, as it was before or after any `writeText` of it, never in between. */
const readText = (cmd: Command, path: string): Promise<string> =>
  inTurn(path, async () => {
    const handle = await cmd.sys.vfs.open(cmd.access, path, { mode: 'r' });
    try {
      return await new Response(handle.readable).text();
    } finally {
      await handle.close();
    }
  });

/** Put `text` in place of what the file at `path` holds; `make`, when the file is not there yet, makes it first. */
const writeText = (cmd: Command, path: string, text: string, make?: () => Promise<unknown>): Promise<void> =>
  inTurn(path, async () => {
    await make?.();
    // One just made is empty until this: `readText` waits for both.
    await cmd.sys.vfs.rewrite(cmd.access, path, () => text);
  });

/** How many characters of items' text `parsed` keeps together. */
const PARSED_CHARS = 32_000_000;

/** Items' files as parsed, by the `sha256` of their content, the longest unused first; shared by everyone who reads them, so never changed. */
const parsed = new Map<string, { doc: ItemDoc; chars: number }>();
let parsedChars = 0;

/**
 * The file at `path`, a listed entry's, parsed: opened only when its content, by the hash the
 * listing gives it, has not been read before, since a board is read whole each time and few of its
 * files change. The listing holds only what the caller may read.
 */
const readDoc = async (cmd: Command, path: string, { sha256 }: FileAttrs): Promise<ItemDoc> => {
  const kept = sha256 ? parsed.get(sha256) : undefined;
  if (kept) {
    parsed.delete(sha256!);
    parsed.set(sha256!, kept);
    return kept.doc;
  }
  const text = await readText(cmd, path);
  const doc = parseItem(text);
  // A file written since it was listed is not the content the hash names.
  if (sha256 && !parsed.has(sha256) && encodeHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))) === sha256) {
    parsed.set(sha256, { doc, chars: text.length });
    parsedChars += text.length;
    for (const [key, { chars }] of parsed) {
      if (parsedChars <= PARSED_CHARS) break;
      parsed.delete(key);
      parsedChars -= chars;
    }
  }
  return doc;
};

/** The items at `place` among `entries`, a listing of its column, read with their links, in their order. */
const readItems = async (cmd: Command, place: Place, entries: NodeChildEntry<FileAttrs>[]): Promise<TodoItem[]> => {
  const dir = place.column;
  const items = entries.filter(isItem).sort(byAdded);
  // Only an item with children can hold links, and those are listed in one read.
  const holding = items.filter((entry) => entry.childCount > 0).map((entry) => `${dir}/${entry.name}`);
  const listed = await cmd.sys.vfs.childrenMany(cmd.access, holding);
  const childrenOf = new Map(holding.map((path, index) => [path, listed[index].status === 'fulfilled' ? listed[index].value : []]));
  const read = await Promise.all(items.map(async (entry) => {
    const path = `${dir}/${entry.name}`;
    const held = childrenOf.get(path) ?? [];
    const [doc, links] = await Promise.all([readDoc(cmd, path, entry.node.attrs), linksIn(cmd, path, held)]);
    return itemOf(place, path, doc, { links, comments: commentCount(held) }, entry.node.props.birthtime?.timestamp);
  }));
  return read.sort(byOrder);
};

/** The item among `items` that `name`, a parent as an item names it, is: by its number or ref, else by its file's name. */
const findAmong = (items: TodoItem[], name: string): TodoItem | undefined => {
  const number = /^\d+$/.test(name) ? Number(name) : REF_PATTERN.exec(name) ? Number(REF_PATTERN.exec(name)![2]) : undefined;
  const numbered = number === undefined ? undefined : items.find((item) => item.number === number);
  return numbered ?? items.find((item) => basename(item.path) === name || stem(basename(item.path)) === name);
};

/**
 * `items`, a whole board, each with the path of its parent when that is among them, and with how
 * many of them sit under it and how many of those are done.
 */
const withFamily = (items: TodoItem[]): TodoItem[] => {
  const parentOf = new Map<string, string>();
  for (const item of items) {
    const parent = item.parent === undefined ? undefined : findAmong(items, item.parent);
    if (parent && parent.path !== item.path) parentOf.set(item.path, parent.path);
  }
  const counts = new Map<string, { done: number; total: number }>();
  for (const [child, parent] of parentOf) {
    const count = counts.get(parent) ?? { done: 0, total: 0 };
    count.total++;
    if (items.find((item) => item.path === child)?.done) count.done++;
    counts.set(parent, count);
  }
  return items.map((item) => {
    const parentPath = parentOf.get(item.path);
    const children = counts.get(item.path);
    return { ...item, ...(parentPath ? { parentPath } : {}), ...(children ? { children } : {}) };
  });
};

// --- Lists and columns --------------------------------------------------------------------------

/** The key a list's folder's attrs give it, when they give it one. */
const keyOf = (attrs: NodeAttrs): string | undefined => typeof attrs[KEY_ATTR] === 'string' && KEY_PATTERN.test(attrs[KEY_ATTR]) ? attrs[KEY_ATTR] : undefined;

/** A kind as a list's attrs hold it, or undefined for anything that is not one. */
const kindOf = (value: unknown): TodoKind | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { name, color, icon, under, alone } = value as Record<string, unknown>;
  if (typeof name !== 'string' || !name.trim()) return undefined;
  return {
    name: name.trim(),
    ...(typeof color === 'string' && color ? { color } : {}),
    ...(typeof icon === 'string' && icon ? { icon } : {}),
    ...(Array.isArray(under) ? { under: under.filter((each): each is string => typeof each === 'string') } : {}),
    ...(typeof alone === 'boolean' ? { alone } : {}),
  };
};

/** The kinds a list's folder's attrs give it: none when they give none, or none that can be read. */
const kindsOf = (attrs: NodeAttrs): TodoKind[] => Array.isArray(attrs[KINDS_ATTR]) ? (attrs[KINDS_ATTR] as unknown[]).flatMap((each) => kindOf(each) ?? []) : [];

/** Whether two kinds' names are the same, letter case aside; an item of no kind is of none. */
const sameKind = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && a.toLocaleLowerCase() === b.toLocaleLowerCase();

const listOf = (path: string, open: number, total: number, attrs: NodeAttrs = {}): TodoList => {
  const group = groupOf(path);
  const key = keyOf(attrs);
  const kinds = kindsOf(attrs);
  return { path, title: basename(path), ...(group ? { group } : {}), open, total, ...(key ? { key } : {}), ...(kinds.length > 0 ? { kinds } : {}) };
};

/** Whether a child of a list is one of its columns: a folder, but not `archived/` nor a hidden one. */
const isColumnDir = (entry: NodeChildEntry): boolean => entry.node.type === 'directory' && entry.name !== ARCHIVED_DIR && !entry.name.startsWith('.');

/** A column folder's stage: `done/` is done, any other is what its `stage` attr says, else started. */
const columnStage = (name: string, attrs: NodeAttrs): TodoColumn['stage'] => {
  if (name === DONE_DIR) return 'done';
  const stage = attrs[COLUMN_STAGE_ATTR];
  return STAGES.includes(stage) ? stage : 'doing';
};

/** A column folder's attrs that the module does not read, or undefined when it has none. */
const otherAttrs = (attrs: NodeAttrs): Record<string, unknown> | undefined => {
  const rest = Object.fromEntries(Object.entries(attrs).filter(([key]) => !COLUMN_ATTRS.includes(key)));
  return Object.keys(rest).length > 0 ? rest : undefined;
};

/** A column of the list at `list` from its folder's listing entry. */
const columnOf = (list: string, entry: NodeChildEntry): TodoColumn => {
  const attrs = otherAttrs(entry.node.attrs);
  return {
    path: `${list}/${entry.name}`,
    title: columnTitle(entry.name, entry.node.attrs),
    stage: columnStage(entry.name, entry.node.attrs),
    ...(attrs ? { attrs } : {}),
  };
};

/** What a column folder is called: its `name` attr, else its name, `done/` being Done. */
const columnTitle = (name: string, attrs: NodeAttrs): string => {
  const named = attrs[COLUMN_NAME_ATTR];
  if (typeof named === 'string' && named.trim()) return named.trim();
  return name === DONE_DIR ? 'Done' : name;
};

/** The columns of the list at `list`, from a listing of it: Todo, its folders as they were made, Done whether or not `done/` is there yet. */
const columnsOf = (list: string, entries: NodeChildEntry[]): TodoColumn[] => {
  const folders = entries.filter(isColumnDir).sort(byAdded).sort(byColumnOrder);
  const done = folders.find((entry) => entry.name === DONE_DIR);
  return [
    { path: list, title: 'Todo', stage: 'todo' },
    ...folders.filter((entry) => entry !== done).map((entry) => columnOf(list, entry)),
    done ? columnOf(list, done) : { path: `${list}/${DONE_DIR}`, title: 'Done', stage: 'done' },
  ];
};

/** A column folder's place on the board, from its `order` attr. */
const columnOrder = (entry: NodeChildEntry): number | undefined => orderOf(entry.node.attrs[COLUMN_ORDER_ATTR]);

/** Column folders with an `order` by it, then the rest as they came; the sort is stable. */
const byColumnOrder = (a: NodeChildEntry, b: NodeChildEntry): number => {
  const [x, y] = [columnOrder(a), columnOrder(b)];
  return x === undefined ? (y === undefined ? 0 : 1) : y === undefined ? -1 : x - y;
};

const placeIn = (list: string, column: TodoColumn, key: string | undefined): Place => ({ list, column: column.path, done: column.stage === 'done', ...(key ? { key } : {}) });

const settledChildren = <T extends NodeAttrs>(settled: PromiseSettledResult<NodeChildEntry<T>[]>): NodeChildEntry<T>[] => settled.status === 'fulfilled' ? settled.value : [];

/**
 * The lists at `paths` with their columns, the listings of each column beside them, keyed by the
 * column's path: the list's own listing, read first, is its Todo column's.
 */
const readBoards = async (cmd: Command, paths: string[]): Promise<{ columns: TodoColumn[]; listed: Map<string, NodeChildEntry<FileAttrs>[]> }[]> => {
  const lists = (await cmd.sys.vfs.childrenMany<FileAttrs>(cmd.access, paths)).map(settledChildren);
  const columns = paths.map((path, index) => columnsOf(path, lists[index]));
  const inner = columns.flatMap((each) => each.slice(1).map((column) => column.path));
  const innerListed = (await cmd.sys.vfs.childrenMany<FileAttrs>(cmd.access, inner)).map(settledChildren);
  const byPath = new Map(inner.map((path, index) => [path, innerListed[index]]));
  return paths.map((path, index) => ({
    columns: columns[index],
    listed: new Map(columns[index].map((column) => [column.path, column.path === path ? lists[index] : byPath.get(column.path) ?? []])),
  }));
};

/** The items of a board's `columns` in turn, read from their `listed` listings; `key` is the list's. */
const readColumns = async (
  cmd: Command,
  list: string,
  columns: TodoColumn[],
  listed: Map<string, NodeChildEntry<FileAttrs>[]>,
  key: string | undefined,
): Promise<TodoItem[]> => (await Promise.all(columns.map((column) => readItems(cmd, placeIn(list, column, key), listed.get(column.path) ?? [])))).flat();

/** How many items a board has: those in any column but Done, and in every column. */
const countOf = (columns: TodoColumn[], listed: Map<string, NodeChildEntry<FileAttrs>[]>): { open: number; total: number } => {
  let open = 0;
  let total = 0;
  for (const column of columns) {
    const items = (listed.get(column.path) ?? []).filter(isItem).length;
    total += items;
    if (column.stage !== 'done') open += items;
  }
  return { open, total };
};

/** Every list the caller can see, their own and then each of their groups', by title, with its folder's attrs. */
const listsOf = async (cmd: Command): Promise<{ path: string; attrs: NodeAttrs }[]> => {
  // `/groups` lists only the homes of the caller's groups: the others are hidden from them.
  const groups = (await children(cmd, GROUP_HOMES_PATH)).map((entry) => entry.name).sort();
  const roots = [personalRoot(cmd), ...groups.map(groupRoot)];
  return (await cmd.sys.vfs.childrenMany(cmd.access, roots)).flatMap((settled, index) =>
    settledChildren(settled).filter((entry) => entry.node.type === 'directory').sort((a, b) => a.name.localeCompare(b.name)).map((entry) => ({
      path: `${roots[index]}/${entry.name}`,
      attrs: entry.node.attrs,
    }))
  );
};

/**
 * Every list the caller can see, their own and then each of their groups', by title, with its
 * columns; with `read` `open`, each list's items in any column that is not done read too, with
 * `all` those in done columns as well, and then each item's parent and children found. Archived
 * items are never read.
 */
export const allLists = async (cmd: Command, read: 'none' | 'open' | 'all' = 'none'): Promise<{ list: TodoList; columns: TodoColumn[]; items: TodoItem[] }[]> => {
  const lists = await listsOf(cmd);
  const boards = await readBoards(cmd, lists.map((list) => list.path));
  return await Promise.all(lists.map(async ({ path, attrs }, index) => {
    const { columns, listed } = boards[index];
    const { open, total } = countOf(columns, listed);
    const shown = read === 'all' ? columns : read === 'open' ? columns.filter((column) => column.stage !== 'done') : [];
    const items = await readColumns(cmd, path, shown, listed, keyOf(attrs));
    return { list: listOf(path, open, total, attrs), columns, items: read === 'all' ? withFamily(items) : items };
  }));
};

/**
 * The items of every list the caller can see that link to one of `paths`, each resolved; with none,
 * every item that links to anything. Not done, or with `done` those in Done too; list by list, in
 * their columns' order.
 */
export const aboutItems = async (cmd: Command, paths: string[], done: boolean): Promise<TodoMine[]> => {
  const targets = new Set(paths.map((path) => resolve(cmd.cwd, path)));
  const about: TodoMine[] = [];
  for (const { list, columns, items } of await allLists(cmd, done ? 'all' : 'open')) {
    for (const item of items) {
      if (!item.links?.some((link) => targets.size === 0 || targets.has(link.target))) continue;
      const column = columns.find((each) => each.path === item.column)!;
      about.push({ ...item, listTitle: list.title, ...(list.group ? { group: list.group } : {}), columnTitle: column.title, stage: column.stage });
    }
  }
  return about;
};

/** The list `arg` names, a path, with its folder's attrs; a `TodoError` when it is not a list the caller can read. */
const listNodeAt = async (cmd: Command, arg: string | undefined): Promise<{ path: string; attrs: NodeAttrs }> => {
  if (!arg) throw new TodoError('missing list');
  const path = resolve(cmd.cwd, arg);
  let node;
  try {
    node = await cmd.sys.vfs.get(cmd.access, path);
  } catch {
    throw new TodoError(`${path}: no such list`);
  }
  if (node.type !== 'directory' || !isRoot(cmd, dirname(path))) throw new TodoError(`${path}: not a todo list`);
  return { path, attrs: node.attrs };
};

/** The list `arg` names, a path; a `TodoError` when it is not a list the caller can read. */
export const listAt = async (cmd: Command, arg: string | undefined): Promise<string> => (await listNodeAt(cmd, arg)).path;

/** How many times a board is read again when an item was moved while it was read. */
const REREADS = 5;

/**
 * The list at `path`, whose folder has `attrs`, with its columns and their items, column by column,
 * each with its parent and children. An item moved or deleted between the listing and the reading of
 * its file has the board read again.
 */
const readBoard = async (cmd: Command, path: string, attrs: NodeAttrs): Promise<{ list: TodoList; columns: TodoColumn[]; items: TodoItem[] }> => {
  for (let tries = 0;; tries++) {
    const [{ columns, listed }] = await readBoards(cmd, [path]);
    const { open, total } = countOf(columns, listed);
    try {
      return { list: listOf(path, open, total, attrs), columns, items: withFamily(await readColumns(cmd, path, columns, listed, keyOf(attrs))) };
    } catch (error) {
      if (!(error instanceof NodeNotFoundError) || tries >= REREADS) throw error;
    }
  }
};

/**
 * The list `arg` names with its columns and their items, column by column; with `parent`, an item
 * of the list, only the items that sit under it.
 */
export const readList = async (cmd: Command, arg: string | undefined, parent?: string): Promise<{ list: TodoList; columns: TodoColumn[]; items: TodoItem[] }> => {
  const { path, attrs } = await listNodeAt(cmd, arg);
  const board = await readBoard(cmd, path, attrs);
  if (parent === undefined) return board;
  const under = await itemNear(cmd, path, attrs, parent);
  return { ...board, items: board.items.filter((item) => item.parentPath === under) };
};

/** The changes `todo-list-set` makes; null takes a setting away. */
export type ListChange = { key?: string | null; kinds?: unknown | null };

/** `value` as a key, in capitals, or a `TodoError` saying what a key is. */
const keyFrom = (value: string): string => {
  const key = value.trim().toUpperCase();
  if (!KEY_PATTERN.test(key)) throw new TodoError(`a key is a letter and then up to nine letters or digits, such as ABC; got '${value}'`);
  return key;
};

/** `value` as a list's kinds, checked: each named once, sitting only under kinds there are; or a `TodoError` saying what is wrong. */
const kindsFrom = (value: unknown): TodoKind[] => {
  if (!Array.isArray(value)) throw new TodoError('kinds are a list of kinds, each with a name');
  const kinds = value.map((each, index) => {
    const kind = kindOf(each);
    if (!kind) throw new TodoError(`kind ${index + 1} has no name`);
    if (/[\n:,]/.test(kind.name) || kind.name.length > 40) throw new TodoError(`a kind cannot be called '${kind.name}'`);
    if (kind.icon !== undefined && !/^[a-z0-9-]+$/.test(kind.icon)) throw new TodoError(`'${kind.icon}' is no icon's name`);
    if (kind.color !== undefined && !/^([a-z]+|#[0-9a-fA-F]{3,8})$/.test(kind.color)) throw new TodoError(`'${kind.color}' is no colour`);
    return kind;
  });
  for (const [index, kind] of kinds.entries()) {
    if (kinds.findIndex((other) => sameKind(other.name, kind.name)) !== index) throw new TodoError(`there are two kinds called '${kind.name}'`);
    kind.under = kind.under?.map((name) => {
      const under = kinds.find((other) => sameKind(other.name, name));
      if (!under) throw new TodoError(`'${kind.name}' sits under '${name}', which is no kind of the list`);
      return under.name;
    });
    if (kind.under?.length === 0 && kind.alone === false) throw new TodoError(`'${kind.name}' sits under nothing and may not stand alone: it could go nowhere`);
  }
  return kinds;
};

/** Change the settings of the list `arg` names: its key, and its kinds of item. Its items are left as they are. */
export const setList = async (cmd: Command, arg: string | undefined, change: ListChange): Promise<TodoList> => {
  const { path } = await listNodeAt(cmd, arg);
  const attrs: Record<string, unknown> = {};
  if (change.key !== undefined) attrs[KEY_ATTR] = change.key === null ? null : keyFrom(change.key);
  if (change.kinds !== undefined) attrs[KINDS_ATTR] = change.kinds === null ? null : kindsFrom(change.kinds);
  if (Object.keys(attrs).length > 0) await cmd.sys.vfs.update(cmd.access, path, { attrs });
  return (await readBoard(cmd, path, (await cmd.sys.vfs.get(cmd.access, path)).attrs)).list;
};

/**
 * Make a list called `title`, the caller's own or, with `group`, in that group's shared home, with
 * its `done/`. The title is the folder's name, so a list of that title already there is refused.
 */
export const createList = async (cmd: Command, title: string, group?: string): Promise<TodoList> => {
  const name = title.trim();
  if (!name) throw new TodoError('a list needs a title');
  if (name.includes('/') || name === '.' || name === '..') throw new TodoError(`a list cannot be called '${name}'`);
  let root: string;
  if (group) {
    const home = groupHomePath(group);
    if (!await cmd.sys.vfs.exists(cmd.access, home)) throw new TodoError(`group '${group}' has no shared home you are in`);
    root = groupRoot(group);
    await cmd.sys.vfs.ensure(cmd.access, 'directory', home, TODOS_DIR);
  } else {
    root = personalRoot(cmd);
    await cmd.sys.vfs.ensure(cmd.access, 'directory', dirname(root), TODOS_DIR, { props: { mode: PERSONAL_MODE } });
  }
  try {
    await cmd.sys.vfs.create(cmd.access, 'directory', root, name);
  } catch (error) {
    if (error instanceof NodeAlreadyExistsError) throw new TodoError(`there is already a list called '${name}' in ${root}`);
    throw error;
  }
  await cmd.sys.vfs.create(cmd.access, 'directory', `${root}/${name}`, DONE_DIR);
  return listOf(`${root}/${name}`, 0, 0);
};

/** The names of the commands `actingAs` made. */
const actingNames = new WeakMap<Command, string>();

/** A command acting as `access` under the name `username`, with that name's home, from `cmd`'s system. */
export const actingAs = (cmd: Pick<Command, 'sys'>, access: Access, username: string): Command => {
  const acting = { sys: cmd.sys, access, cwd: '/', env: { HOME: homePath(username), USER: username }, writeError: async () => {} } as unknown as Command;
  actingNames.set(acting, username);
  return acting;
};

/**
 * The username of whoever runs `cmd`: the account with its access's uid, or the name `actingAs` gave
 * it; undefined when no account has that uid. `cmd.env.USER` says nothing about it, since any shell
 * sets that. Accounts are read as the administrator: a caller need not be able to list `/etc`.
 */
export const callerName = async (cmd: Command): Promise<string | undefined> => {
  const acting = actingNames.get(cmd);
  if (acting !== undefined) return acting;
  const accounts = await cmd.sys.vfs.children<UserAttrs>(ADMIN_ACCESS, USERS_PATH);
  return accounts.find((entry) => entry.node.type === 'user' && entry.node.attrs.uid === cmd.access.uid)?.name;
};

/** Who `cmd` is written down as having done something: its username, or its uid when no account has it. */
const doerOf = async (cmd: Command): Promise<string> => await callerName(cmd) ?? String(cmd.access.uid);

/**
 * Who an item of the list at `path` may be given to: on a list of one's own only oneself, on a
 * group's every active member of the group, whether by a membership link or as their primary
 * group. Accounts and memberships are read as the administrator, since a member need not be able
 * to list `/etc`, and only for a list the caller can already read.
 */
export const membersOf = async (cmd: Command, path: string): Promise<TodoMember[]> => {
  const group = groupOf(path);
  const membersDir = `${GROUPS_PATH}/${group}/users`;
  const [accounts, links, gid] = await Promise.all([
    cmd.sys.vfs.children<UserAttrs>(ADMIN_ACCESS, USERS_PATH),
    group ? cmd.sys.vfs.children(ADMIN_ACCESS, membersDir).catch(() => []) : [],
    group ? cmd.sys.vfs.get(cmd.access, groupHomePath(group)).then((home) => home.props.gid) : undefined,
  ]);
  const linked = new Set(
    links.filter((entry) => entry.node.type === SOFTLINK_TYPE && entry.node.props.softlink && resolve(membersDir, entry.node.props.softlink) === `${USERS_PATH}/${entry.name}`)
      .map((entry) => entry.name),
  );
  const members = accounts.filter((entry) =>
    entry.node.type === 'user' && (group ? !entry.node.attrs.inactive && (entry.node.attrs.gid === gid || linked.has(entry.name)) : entry.node.attrs.uid === cmd.access.uid)
  );
  // An account's `person` link is the person it is, whose picture stands for it.
  const listed = await cmd.sys.vfs.childrenMany(ADMIN_ACCESS, members.map((entry) => `${USERS_PATH}/${entry.name}`));
  return members.map((entry, index): TodoMember => {
    const person = settledChildren(listed[index]).find((child) => child.name === 'person' && child.node.type === SOFTLINK_TYPE)?.node.props.softlink;
    return { username: entry.name, name: entry.node.attrs.name || entry.name, ...(person ? { personPath: resolve(`${USERS_PATH}/${entry.name}`, person) } : {}) };
  }).sort((a, b) => a.name.localeCompare(b.name));
};

/** `username` as an assignee of an item on the list at `path`, or a `TodoError` saying why not. */
const assignable = async (cmd: Command, path: string, username: string): Promise<string> => {
  const members = await membersOf(cmd, path);
  if (members.some((member) => member.username === username)) return username;
  throw new TodoError(groupOf(path) ? `'${username}' is not in the group '${groupOf(path)}'` : `an item on your own list can only be yours`);
};

// --- Items --------------------------------------------------------------------------------------

/**
 * Whether `dir`, a folder of the list at `list` whose attrs are `attrs`, makes what is in it done:
 * its `done/`, its `archived/`, and a folder whose stage is done.
 */
const holdsDone = (list: string, dir: string, attrs: NodeAttrs): boolean =>
  dir === `${list}/${ARCHIVED_DIR}` || (dir !== list && columnStage(basename(dir), attrs) === 'done');

/** Whether `dir`, a folder of the list at `list` or the list itself, makes what is in it done, from its attrs as they are now. */
const doneIn = async (cmd: Command, list: string, dir: string): Promise<boolean> =>
  dir !== list && holdsDone(list, dir, (await cmd.sys.vfs.get(cmd.access, dir).catch(() => undefined))?.attrs ?? {});

/**
 * Where the item at `path` is: in a list, in one of its column folders, or put away, with its
 * list's folder's attrs; undefined for anything else.
 */
const placeOf = async (cmd: Command, path: string): Promise<{ place: Place; listAttrs: NodeAttrs } | undefined> => {
  const parent = dirname(path);
  const inList = isRoot(cmd, dirname(parent));
  const list = inList ? parent : dirname(parent);
  if (!inList && (!isRoot(cmd, dirname(list)) || basename(parent).startsWith('.'))) return undefined;
  const [listNode, columnNode] = await Promise.all([cmd.sys.vfs.get(cmd.access, list), inList ? undefined : cmd.sys.vfs.get(cmd.access, parent)]);
  const key = keyOf(listNode.attrs);
  return { place: { list, column: parent, done: !inList && holdsDone(list, parent, columnNode!.attrs), ...(key ? { key } : {}) }, listAttrs: listNode.attrs };
};

/** An item as found: as read, its text, and its list's folder's attrs. */
type Found = { item: TodoItem; doc: ItemDoc; listAttrs: NodeAttrs };

/**
 * The item `arg` names, with its text; a `TodoError` when it is not an item the caller can read.
 * `arg` is the item's path, or where it is not one, a ref or number of the list its folder is,
 * such as `<list>/ABC-42`, or a ref alone of whichever of the caller's lists has that key. The path
 * of an item named for its ref goes on naming it when it has moved to another column.
 */
const itemAt = async (cmd: Command, arg: string | undefined): Promise<Found> => {
  if (!arg) throw new TodoError('missing item');
  let path = await itemPath(cmd, arg);
  for (let tries = 0;; tries++) {
    try {
      return await itemIn(cmd, path);
    } catch (error) {
      if (!(error instanceof NodeNotFoundError)) throw error;
      // It may have been moved since it was found.
      const now = await itemPath(cmd, arg);
      if (now === path || tries >= REREADS) throw new TodoError(`${path}: no such item`);
      path = now;
    }
  }
};

/** The item whose file is at `path`, with its text; a `TodoError` when it is no item, a `NodeNotFoundError` when it is gone. */
const itemIn = async (cmd: Command, path: string): Promise<Found> => {
  const node = await cmd.sys.vfs.get<FileAttrs>(cmd.access, path).catch((error) => {
    throw error instanceof NodeAccessDeniedError ? new TodoError(`${path}: no such item`) : error;
  });
  const found = await placeOf(cmd, path).catch(() => undefined);
  if (!found || !isItem({ node, name: basename(path), childCount: 0 })) throw new TodoError(`${path}: not a todo item`);
  const [text, entries] = await Promise.all([readText(cmd, path), children(cmd, path)]);
  const doc = parseItem(text);
  const links = await linksIn(cmd, path, entries);
  return { item: itemOf(found.place, path, doc, { links, comments: commentCount(entries) }, node.props.birthtime?.timestamp), doc, listAttrs: found.listAttrs };
};

/** Run `change` on the item `arg` names, as `itemAt` finds it when no other change to its list's items is under way. */
const changing = async <T>(cmd: Command, arg: string | undefined, change: (found: Found) => Promise<T>): Promise<T> => {
  const { item } = await itemAt(cmd, arg);
  return await alone([item.list], async () => await change(await itemAt(cmd, arg)));
};

/** The path `arg` names as an item: a path that is there, else an item a ref or number names (see `itemAt`). */
const itemPath = async (cmd: Command, arg: string): Promise<string> => {
  const path = resolve(cmd.cwd, arg);
  if (await cmd.sys.vfs.exists(cmd.access, path)) return path;
  const dir = dirname(path);
  // In a column's folder only a file named for its item's ref says which item it was: no other has its number.
  const [list, name] = isRoot(cmd, dirname(dir)) ? [dir, basename(path)] : [dirname(dir), stem(basename(path))];
  if (isRoot(cmd, dirname(list)) && (list === dir || REF_PATTERN.test(name))) {
    const node = await cmd.sys.vfs.get(cmd.access, list).catch(() => undefined);
    const found = node && await findInList(cmd, list, node.attrs, name);
    if (found) return found;
  }
  const ref = REF_PATTERN.exec(arg);
  if (ref && !arg.includes('/')) {
    const key = ref[1].toUpperCase();
    const keyed = (await listsOf(cmd)).filter((each) => keyOf(each.attrs) === key);
    if (keyed.length > 1) throw new TodoError(`${arg}: more than one of your lists has the key ${key}; name the list too, as <list>/${arg}`);
    const found = keyed.length === 1 ? await findInList(cmd, keyed[0].path, keyed[0].attrs, arg) : undefined;
    if (found) return found;
  }
  return path;
};

/**
 * The path of the item of the list at `list`, whose folder has `attrs`, that `name` names: its
 * ref (`ABC-42`) or number, or its file's name with or without `.md`; in any column, or archived.
 */
const findInList = async (cmd: Command, list: string, attrs: NodeAttrs, name: string): Promise<string | undefined> => {
  const key = keyOf(attrs);
  const ref = REF_PATTERN.exec(name);
  const number = /^\d+$/.test(name) ? Number(name) : ref && key === ref[1].toUpperCase() ? Number(ref[2]) : undefined;
  const [{ columns, listed }] = await readBoards(cmd, [list]);
  const dirs = [...columns.map((column) => column.path), `${list}/${ARCHIVED_DIR}`];
  const archived = await children<FileAttrs>(cmd, `${list}/${ARCHIVED_DIR}`);
  const entriesOf = (dir: string) => (dir === `${list}/${ARCHIVED_DIR}` ? archived : listed.get(dir) ?? []).filter(isItem);
  const names = number !== undefined && key ? [`${key}-${number}.md`] : [name, `${name}.md`];
  for (const dir of dirs) {
    const entry = entriesOf(dir).find((each) => names.includes(each.name));
    if (entry) return `${dir}/${entry.name}`;
  }
  if (number === undefined) return undefined;
  // A numbered item whose file was renamed is found by its front matter.
  for (const dir of dirs) {
    for (const entry of entriesOf(dir)) {
      if (numberOf((await readDoc(cmd, `${dir}/${entry.name}`, entry.node.attrs)).meta.number) === number) return `${dir}/${entry.name}`;
    }
  }
  return undefined;
};

/**
 * The path of the item `arg` names on the list at `list`, whose folder has `attrs`: by its path,
 * or by its ref, number or file's name on that list; a `TodoError` when there is none.
 */
const itemNear = async (cmd: Command, list: string, attrs: NodeAttrs, arg: string): Promise<string> => {
  const path = resolve(cmd.cwd, arg);
  if (await cmd.sys.vfs.exists(cmd.access, path)) return path;
  const found = await findInList(cmd, list, attrs, arg);
  if (!found) throw new TodoError(`${arg}: no such item on ${list}`);
  return found;
};

/** The item `found` as read, with its parent and children found on its list's board. */
const inFamily = async (cmd: Command, { item, listAttrs }: Found): Promise<TodoItem> => {
  const { items } = await readBoard(cmd, item.list, listAttrs);
  const all = items.some((each) => each.path === item.path) ? items : withFamily([...items, item]);
  return all.find((each) => each.path === item.path) ?? item;
};

/**
 * The item `arg` names, with its parent and children; a `TodoError` when it is not an item the
 * caller can read. `arg` is as `itemAt` takes it.
 */
export const readItem = async (cmd: Command, arg: string | undefined): Promise<TodoItem> => await inFamily(cmd, await itemAt(cmd, arg));

/** A name in `dirs` that none of them has yet: `wanted`, or it with a number before its extension. */
const freeName = async (cmd: Command, dirs: string[], wanted: string): Promise<string> => {
  const taken = new Set((await Promise.all(dirs.map((dir) => children(cmd, dir)))).flat().map((entry) => entry.name));
  const dot = wanted.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ''];
  let name = wanted;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}${ext}`;
  return name;
};

/** Now, in the system's time zone, as a file name: `2026-11-05-140322.md`. */
const addedName = (): string => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: SYSTEM_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date()).map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}-${parts.hour}${parts.minute}${parts.second}.md`;
};

/** `names` as said in a sentence: `'A'`, `'A' or 'B'`, `'A', 'B' or 'C'`. */
const orList = (names: string[]): string => {
  const quoted = names.map((name) => `'${name}'`);
  return quoted.length <= 1 ? quoted.join('') : `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`;
};

/** The kind of `kinds` called `name`, letter case aside, or a `TodoError` saying which there are. */
const kindNamed = (kinds: TodoKind[], name: string): TodoKind => {
  if (kinds.length === 0) throw new TodoError('the list has no kinds of item; todo-list-set --kinds gives it some');
  const kind = kinds.find((each) => sameKind(each.name, name.trim()));
  if (!kind) throw new TodoError(`the list has no kind '${name.trim()}': it has ${orList(kinds.map((each) => each.name))}`);
  return kind;
};

/** Whether an item of `kind` may sit under `parent`, an item of the list or none, as `kinds` say; a `TodoError` saying why not. */
const checkPlace = (kinds: TodoKind[], kind: string | undefined, parent: TodoItem | undefined): void => {
  const rule = kinds.find((each) => sameKind(each.name, kind));
  if (!rule?.under) return;
  if (!parent) {
    if (rule.under.length > 0 && rule.alone === false) throw new TodoError(`an item of kind '${rule.name}' needs a parent of kind ${orList(rule.under)}`);
    return;
  }
  if (rule.under.length === 0) throw new TodoError(`an item of kind '${rule.name}' sits under no other item`);
  if (!rule.under.some((name) => sameKind(name, parent.kind))) {
    throw new TodoError(
      `an item of kind '${rule.name}' sits only under one of kind ${orList(rule.under)}, and ${parent.ref ?? parent.title} is ${
        parent.kind ? `of kind '${parent.kind}'` : 'of no kind'
      }`,
    );
  }
};

/** A change to an item's kind and parent: a name, null for none, or undefined to keep what it has. */
type FamilyChange = { kind?: string | null; parent?: string | null };

/**
 * The kind and parent that `change` gives `item` (undefined for an item yet to be added) on the
 * list at `list`, whose folder has `attrs`, as its front matter is to have them: the kind as the
 * list names it, the parent by its number, else by its file's name. The parent is an item on the
 * list's board, neither the item itself nor one under it, and the list's kinds must allow both the
 * item there and the items under it under its kind; a `TodoError` says what does not hold.
 */
const familyOf = async (
  cmd: Command,
  list: string,
  attrs: NodeAttrs,
  item: TodoItem | undefined,
  change: FamilyChange,
): Promise<{ kind?: string; parent?: number | string }> => {
  const kinds = kindsOf(attrs);
  const kind = change.kind === undefined ? item?.kind : change.kind === null ? undefined : kindNamed(kinds, change.kind).name;
  const { items } = await readBoard(cmd, list, attrs);
  const self = item && items.find((each) => each.path === item.path);
  let parent: TodoItem | undefined;
  if (change.parent === undefined) parent = self?.parentPath ? items.find((each) => each.path === self.parentPath) : undefined;
  else if (change.parent !== null) {
    const path = await itemNear(cmd, list, attrs, change.parent);
    parent = items.find((each) => each.path === path);
    if (!parent) throw new TodoError(`${path}: not an item on the board of ${list}`);
    for (let above: TodoItem | undefined = parent; above; above = items.find((each) => each.path === above!.parentPath)) {
      if (above.path === item?.path) {
        throw new TodoError(parent.path === item.path ? 'an item cannot sit under itself' : `${parent.ref ?? parent.title} sits under this item already`);
      }
    }
  }
  if (change.kind !== undefined || change.parent !== undefined) checkPlace(kinds, kind, parent);
  if (change.kind !== undefined && item) {
    for (const child of items.filter((each) => each.parentPath === item.path)) {
      try {
        checkPlace(kinds, child.kind, { ...item, kind });
      } catch (error) {
        throw new TodoError(`${child.ref ?? child.title} sits under it: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return { ...(kind ? { kind } : {}), ...(parent ? { parent: parent.number ?? basename(parent.path) } : {}) };
};

/**
 * The next number of the list at `list`, whose folder has `attrs`, given out for good: the first
 * after the last one given out that a folder of `.numbers/` can still be made for. Two adds at
 * once cannot both make the same folder, so they get two numbers.
 */
const nextNumber = async (cmd: Command, list: string, attrs: NodeAttrs): Promise<number> => {
  const dir = `${list}/${NUMBERS_DIR}`;
  // A list given its key by hand may hold numbered items already: it goes on after the highest.
  const numbers = await numbersOf(cmd, list, attrs);
  const last = numberOf(numbers.attrs[NUMBERS_LAST_ATTR]) ?? 0;
  for (let number = last + 1; number <= last + NUMBER_TRIES; number++) {
    try {
      await cmd.sys.vfs.create(cmd.access, 'directory', dir, String(number));
    } catch (error) {
      if (error instanceof NodeAlreadyExistsError) continue;
      throw error;
    }
    await raiseLast(cmd, list, number);
    return number;
  }
  throw new TodoError(`${list}: no free number after ${last}`);
};

/** `.numbers/` of the list at `list`, whose folder has `attrs`, made when it is not there yet, going on after the highest number its items have. */
const numbersOf = async (cmd: Command, list: string, attrs: NodeAttrs) =>
  await cmd.sys.vfs.get(cmd.access, `${list}/${NUMBERS_DIR}`).catch(() => undefined) ??
    await cmd.sys.vfs.ensure(cmd.access, 'directory', list, NUMBERS_DIR, { attrs: { [NUMBERS_LAST_ATTR]: await highestNumber(cmd, list, attrs) } });

/** Raise the last number `.numbers/` of the list at `list` says was given out to `number`, when it says less. */
const raiseLast = async (cmd: Command, list: string, number: number): Promise<void> => {
  const dir = `${list}/${NUMBERS_DIR}`;
  const last = numberOf((await cmd.sys.vfs.get(cmd.access, dir)).attrs[NUMBERS_LAST_ATTR]) ?? 0;
  if (number > last) await cmd.sys.vfs.update(cmd.access, dir, { attrs: { [NUMBERS_LAST_ATTR]: number } });
};

/**
 * Take `number` of the list at `list`, whose folder has `attrs` and whose key is `key`, for good: a
 * `TodoError` when an item has it or it was given out before. The numbers handed out next come
 * after it.
 */
const takeNumber = async (cmd: Command, list: string, attrs: NodeAttrs, key: string, number: number): Promise<number> => {
  if (!Number.isSafeInteger(number) || number < 1) throw new TodoError(`a number is a whole number from 1, got '${number}'`);
  await numbersOf(cmd, list, attrs);
  if (await findInList(cmd, list, attrs, String(number))) throw new TodoError(`${refOf(number, key)} is taken: an item has it`);
  try {
    await cmd.sys.vfs.create(cmd.access, 'directory', `${list}/${NUMBERS_DIR}`, String(number));
  } catch (error) {
    if (error instanceof NodeAlreadyExistsError) throw new TodoError(`${refOf(number, key)} is taken: it was given out before`);
    throw error;
  }
  await raiseLast(cmd, list, number);
  return number;
};

/** The highest number of any item of the list at `list`, archived ones too; 0 when none has one. */
const highestNumber = async (cmd: Command, list: string, attrs: NodeAttrs): Promise<number> => {
  const { items } = await readBoard(cmd, list, attrs);
  const archived = await readItems(cmd, { list, column: `${list}/${ARCHIVED_DIR}`, done: true }, await children<FileAttrs>(cmd, `${list}/${ARCHIVED_DIR}`));
  return Math.max(0, ...[...items, ...archived].map((item) => item.number ?? 0));
};

/** Make the file `name` in the folder `dir` that an item or a comment is to be written in, owned as `props` say. */
const makeFile = async (cmd: Command, dir: string, name: string, props: { uid?: number } = {}): Promise<unknown> =>
  await cmd.sys.vfs.create(cmd.access, 'file', dir, name, { props: { tier: 'db', ...props }, attrs: { name, mimetype: ITEM_MIMETYPE, size: 0 } });

/**
 * Add an item titled `title` to the list at `list`, with `description` under its title if it has
 * one: named for now, or on a list with a key given the next number, or `number` when it is free,
 * and named for it.
 */
export const addItem = async (
  cmd: Command,
  list: string,
  title: string,
  extra: { description?: string; due?: string; assignee?: string; links?: string[]; kind?: string; parent?: string; number?: number },
): Promise<TodoItem> => {
  const name = title.trim();
  if (!name) throw new TodoError('an item needs a title');
  return await alone([list], async () => {
    const { attrs } = await listNodeAt(cmd, list);
    const meta: Record<string, unknown> = {};
    if (extra.kind !== undefined || extra.parent !== undefined) Object.assign(meta, await familyOf(cmd, list, attrs, undefined, { kind: extra.kind, parent: extra.parent }));
    if (extra.due) meta.due = dueDay(extra.due);
    if (extra.assignee) meta.assignee = await assignable(cmd, list, extra.assignee);
    const targets = await linkable(cmd, extra.links ?? []);
    const key = keyOf(attrs);
    if (extra.number !== undefined && !key) throw new TodoError(`${list} has no key, so its items have no numbers; todo-list-set --key gives it one`);
    const number = key ? extra.number !== undefined ? await takeNumber(cmd, list, attrs, key, extra.number) : await nextNumber(cmd, list, attrs) : undefined;
    // The name is free in done/ too, so the item can be ticked off and back without being renamed.
    const file = await freeName(cmd, [list, `${list}/${DONE_DIR}`], number === undefined ? addedName() : `${refOf(number, key)}.md`);
    const text = renderItem({ meta: number === undefined ? meta : { number, ...meta }, body: withDescription(name, extra.description ?? '') });
    await writeText(cmd, `${list}/${file}`, text, () => makeFile(cmd, list, file));
    await makeLinks(cmd, `${list}/${file}`, targets);
    return readItem(cmd, `${list}/${file}`);
  });
};

/**
 * An item as `putItems` writes it, named by its number on a list with a key. Its title, description,
 * kind, parent, column and order are what it says; its assignee and due day are kept when left out;
 * `fields`, front matter the module does not read, are set, or taken away by null, and others the
 * item has are kept.
 */
export type ItemPut = {
  number: number;
  title: string;
  description?: string;
  kind?: string;
  /** The number of the item it sits under: one of the list's, or one put with it. */
  parent?: number;
  /** The column it is in, a path; the list itself when left out. */
  column?: string;
  /** Its place in its column. */
  order?: number;
  assignee?: string;
  due?: string;
  /** In a column that is done: when it was done, as an ISO timestamp, and by whom; when left out, what it says already, else now and the caller. */
  doneAt?: string;
  doneBy?: string;
  fields?: Record<string, unknown>;
};

/** What `putItems` did with an item: made it, changed it, or found it as it was to be. */
type ItemPutResult = { number: number; path: string; what: 'made' | 'changed' | 'same'; comments?: number };

/**
 * Put `puts` on the list at `list`, which has a key, each by its number: made where no item has it
 * (its number taken for good), else the item that has it changed to say what it says and moved to
 * its column. The board is read once and every kind, parent and column checked against it as it
 * will be, before anything is written; a `TodoError` says the first that does not hold. A file
 * already saying what it is to say is left alone, so putting the same items again changes nothing.
 * Answers what was done with each, in their order, with how many comments one already there has.
 */
export const putItems = async (cmd: Command, list: string, puts: ItemPut[]): Promise<ItemPutResult[]> => {
  const path = await listAt(cmd, list);
  return await alone([path], () => putOn(cmd, path, puts));
};

/** What `putItems` does, once it is the turn of the list at `list`. */
const putOn = async (cmd: Command, list: string, puts: ItemPut[]): Promise<ItemPutResult[]> => {
  const { path, attrs } = await listNodeAt(cmd, list);
  const key = keyOf(attrs);
  if (!key) throw new TodoError(`${path} has no key, so its items have no numbers; todo-list-set --key gives it one`);
  const kinds = kindsOf(attrs);
  const [{ columns, listed }] = await readBoards(cmd, [path]);
  const items = withFamily(await readColumns(cmd, path, columns, listed, key));
  // The names in each column, kept as items are written, so that a name is found free without listing it again.
  const names = new Map(columns.map((column) => [column.path, new Set((listed.get(column.path) ?? []).map((entry) => entry.name))]));
  const freeIn = (dirs: string[], wanted: string): string => {
    const taken = (name: string) => dirs.some((dir) => names.get(dir)?.has(name));
    let name = wanted;
    for (let n = 2; taken(name); n++) name = wanted.replace(/(\.[^.]+)?$/, `-${n}$1`);
    names.get(dirs[0])?.add(name);
    return name;
  };
  const archived = await readItems(cmd, { list: path, column: `${path}/${ARCHIVED_DIR}`, done: true, key }, await children<FileAttrs>(cmd, `${path}/${ARCHIVED_DIR}`));
  const had = new Map([...items, ...archived].flatMap((item) => item.number === undefined ? [] : [[item.number, item] as const]));
  const members = puts.some((put) => put.assignee) ? new Set((await membersOf(cmd, path)).map((member) => member.username)) : new Set<string>();

  // The board as it is to be: each number's kind and parent's number.
  const kindOfNumber = new Map<number, string | undefined>();
  const parentOfNumber = new Map<number, number | undefined>();
  const byPath = new Map(items.map((item) => [item.path, item]));
  for (const [number, item] of had) {
    kindOfNumber.set(number, item.kind);
    parentOfNumber.set(number, item.parentPath ? byPath.get(item.parentPath)?.number : undefined);
  }
  const seen = new Set<number>();
  const kindName = (put: ItemPut) => put.kind === undefined ? undefined : kindNamed(kinds, put.kind).name;
  for (const put of puts) {
    const ref = refOf(put.number, key);
    if (!Number.isSafeInteger(put.number) || put.number < 1) throw new TodoError(`a number is a whole number from 1, got '${put.number}'`);
    if (seen.has(put.number)) throw new TodoError(`${ref} is put twice`);
    seen.add(put.number);
    if (!put.title.trim()) throw new TodoError(`${ref} needs a title`);
    kindOfNumber.set(put.number, kindName(put));
    parentOfNumber.set(put.number, put.parent);
  }
  const columnPaths = new Set(columns.map((column) => column.path));
  for (const put of puts) {
    const ref = refOf(put.number, key);
    if (put.column !== undefined && !columnPaths.has(put.column)) throw new TodoError(`${ref}: ${put.column} is no column of ${path}`);
    if (put.assignee && !members.has(put.assignee)) throw new TodoError(`${ref}: '${put.assignee}' is not in the group '${groupOf(path)}'`);
    if (put.due !== undefined) dueDay(put.due);
    for (const [field] of Object.entries(put.fields ?? {})) {
      if (!FIELD_PATTERN.test(field) || KNOWN_KEYS.includes(field)) throw new TodoError(`${ref}: '${field}' is not a field another module may keep on an item`);
    }
    if (put.parent !== undefined) {
      if (!kindOfNumber.has(put.parent)) throw new TodoError(`${ref}: ${refOf(put.parent, key)}, its parent, is no item of ${path}`);
      for (let above: number | undefined = put.parent, steps = 0; above !== undefined; above = parentOfNumber.get(above), steps++) {
        if (above === put.number || steps > kindOfNumber.size) throw new TodoError(`${ref} would sit under itself`);
      }
    }
  }
  // Every item under one that is put, and every item put, where the kinds say it may sit.
  for (const [number, parent] of parentOfNumber) {
    if (!seen.has(number) && (parent === undefined || !seen.has(parent))) continue;
    const kind = kindOfNumber.get(number);
    const above = parent === undefined ? undefined : { kind: kindOfNumber.get(parent), ref: refOf(parent, key) } as TodoItem;
    try {
      checkPlace(kinds, kind, above);
    } catch (error) {
      throw new TodoError(`${refOf(number, key)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await numbersOf(cmd, path, attrs);
  const done = new Map(columns.map((column) => [column.path, column.stage === 'done']));
  const results: ItemPutResult[] = [];
  const putOne = async (put: ItemPut): Promise<ItemPutResult> => {
    const item = had.get(put.number);
    const column = put.column ?? path;
    const current = item ? await readText(cmd, item.path) : '';
    const doc = parseItem(current);
    const meta: Record<string, unknown> = { ...doc.meta, number: put.number };
    const kind = kindName(put);
    if (kind) meta.kind = kind;
    else delete meta.kind;
    if (put.parent !== undefined) meta.parent = put.parent;
    else delete meta.parent;
    if (put.order !== undefined) meta.order = put.order;
    else delete meta.order;
    if (put.assignee) meta.assignee = put.assignee;
    if (put.due) meta.due = put.due;
    if (done.get(column)) {
      meta.done = put.doneAt ?? meta.done ?? new Date().toISOString();
      meta['done-by'] = put.doneBy ?? meta['done-by'] ?? (put.doneAt ? undefined : await doerOf(cmd));
      if (meta['done-by'] === undefined) delete meta['done-by'];
    } else {
      delete meta.done;
      delete meta['done-by'];
    }
    for (const [field, value] of Object.entries(put.fields ?? {})) {
      if (value === null || value === undefined) delete meta[field];
      else meta[field] = value;
    }
    const text = renderItem({ meta, body: withDescription(put.title.trim(), put.description ?? '') });
    if (!item) {
      await cmd.sys.vfs.create(cmd.access, 'directory', `${path}/${NUMBERS_DIR}`, String(put.number)).catch((error) => {
        if (!(error instanceof NodeAlreadyExistsError)) throw error;
      });
      const name = freeIn(column === path ? [path, `${path}/${DONE_DIR}`] : [column], `${refOf(put.number, key)}.md`);
      await writeText(cmd, `${column}/${name}`, text, () => makeFile(cmd, column, name));
      return { number: put.number, path: `${column}/${name}`, what: 'made' };
    }
    let at = item.path;
    const changed = current !== text || item.column !== column;
    if (item.column !== column) {
      const name = freeIn([column], basename(item.path));
      await cmd.sys.vfs.rename(cmd.access, item.column, basename(item.path), column, name, { failIfExists: true });
      at = `${column}/${name}`;
    }
    if (current !== text) await writeText(cmd, at, text);
    return { number: put.number, path: at, what: changed ? 'changed' : 'same', ...(item.comments ? { comments: item.comments } : {}) };
  };
  // One at a time: writes beside each other in one folder at once can deadlock the node store.
  for (const put of puts) results.push(await putOne(put));
  if (puts.length > 0) await raiseLast(cmd, path, Math.max(...puts.map((put) => put.number)));
  return results;
};

/** `paths` resolved, each something the caller can see, or a `TodoError` naming the first that is not. */
const linkable = async (cmd: Command, paths: string[]): Promise<string[]> =>
  await Promise.all(paths.map(async (arg) => {
    const target = resolve(cmd.cwd, arg);
    if (!await cmd.sys.vfs.exists(cmd.access, target)) throw new TodoError(`${target}: nothing there to link`);
    return target;
  }));

/** A softlink under the item at `item` to each of `targets`, named as the target is, numbered when that is taken. */
const makeLinks = async (cmd: Command, item: string, targets: string[]): Promise<void> => {
  for (const target of targets) {
    const name = await freeName(cmd, [item], basename(target) || 'root');
    await cmd.sys.vfs.create(cmd.access, SOFTLINK_TYPE, item, name, { props: { mode: 0o777, softlink: target } });
  }
};

/** Link the item at `arg` to each of `paths`: what it is about. */
export const linkItem = async (cmd: Command, arg: string, paths: string[]): Promise<TodoItem> => {
  if (paths.length === 0) throw new TodoError('nothing to link: give one or more paths');
  return await changing(cmd, arg, async ({ item }) => {
    await makeLinks(cmd, item.path, await linkable(cmd, paths));
    return await readItem(cmd, item.path);
  });
};

/**
 * Move `item`, read as `doc`, into the folder `to` of its list under a name free there, marking it
 * done, saying who and when, as it comes into a done column or `archived/` from elsewhere, and not
 * done as it leaves them. What sits under it stays where it is. Answers its new path.
 */
const moveTo = async (cmd: Command, { item, doc }: { item: TodoItem; doc: ItemDoc }, to: string): Promise<string> => {
  const done = await doneIn(cmd, item.list, to);
  if (done !== item.done) {
    const meta = { ...doc.meta };
    if (done) {
      meta.done = new Date().toISOString();
      meta['done-by'] = await doerOf(cmd);
    } else {
      delete meta.done;
      delete meta['done-by'];
    }
    await writeText(cmd, item.path, renderItem({ ...doc, meta }));
  }
  if (to === item.column) return item.path;
  if (to !== item.list) await cmd.sys.vfs.ensure(cmd.access, 'directory', item.list, basename(to));
  const name = await freeName(cmd, [to], basename(item.path));
  await cmd.sys.vfs.rename(cmd.access, item.column, basename(item.path), to, name, { failIfExists: true });
  return `${to}/${name}`;
};

/** The column `arg` names on the list at `list`, a path: the list itself, or a folder in it other than `archived/`. */
const columnAt = async (cmd: Command, list: string, arg: string): Promise<string> => {
  const path = resolve(cmd.cwd, arg);
  if (path === list || path === `${list}/${DONE_DIR}`) return path;
  if (dirname(path) !== list) throw new TodoError(`${path}: not a column of ${list}`);
  if (basename(path) === ARCHIVED_DIR) throw new TodoError(`${path}: archived items are no column; todo-archive puts them there`);
  const node = await cmd.sys.vfs.get(cmd.access, path).catch(() => undefined);
  if (node?.type !== 'directory' || basename(path).startsWith('.')) throw new TodoError(`${path}: no such column`);
  return path;
};

/** Where `todo-move` puts an item: into a column, beside another item, or both when they agree. */
type MoveTarget = { column?: string; before?: string; after?: string };

/**
 * The order an item can take at `at` among `others`, the rest of its column in order, leaving theirs
 * as they are; undefined when there is no such number and the column has to be numbered anew.
 */
const orderAt = (others: TodoItem[], at: number): number | undefined => {
  const before = others[at - 1];
  const after = others[at]?.order;
  if (!before) return after === undefined ? 1 : after - 1;
  if (before.order === undefined) return undefined;
  if (after === undefined) return before.order + 1;
  const between = after - before.order > 1 ? before.order + 1 : (before.order + after) / 2;
  return between > before.order && between < after ? between : undefined;
};

/**
 * Put the item at `arg` into a column of its list, at its end, or just before or just after another
 * item, in that item's column. It takes an order between its neighbours', and only its file is
 * written, as a column can hold thousands of items; where there is no number between them, the column
 * is numbered from 1. Into a column that is done it is marked done, out of one not done.
 */
export const moveItem = async (cmd: Command, arg: string, target: MoveTarget): Promise<TodoItem> => await changing(cmd, arg, (moving) => moveFound(cmd, moving, target));

/** What `moveItem` does with the item it found, once it is its list's turn. */
const moveFound = async (cmd: Command, moving: Found, target: MoveTarget): Promise<TodoItem> => {
  const { item } = moving;
  const besideArg = target.before ?? target.after;
  let to: string;
  let beside: string | undefined;
  if (besideArg !== undefined) {
    const { item: other } = await itemAt(cmd, await itemNear(cmd, item.list, moving.listAttrs, besideArg));
    if (other.path === item.path) throw new TodoError('an item cannot be put beside itself');
    if (other.list !== item.list) throw new TodoError(`${other.path} is not on the same list`);
    if (other.column === `${item.list}/${ARCHIVED_DIR}`) throw new TodoError(`${other.path} is archived: it has no place on the board`);
    if (target.column !== undefined && await columnAt(cmd, item.list, target.column) !== other.column) {
      throw new TodoError(`${other.path} is not in ${resolve(cmd.cwd, target.column)}`);
    }
    to = other.column;
    beside = other.path;
  } else if (target.column !== undefined) {
    to = await columnAt(cmd, item.list, target.column);
  } else {
    throw new TodoError('give --column, --before or --after');
  }

  const path = await moveTo(cmd, moving, to);
  const others = (await readItems(cmd, { list: item.list, column: to, done: await doneIn(cmd, item.list, to) }, await children<FileAttrs>(cmd, to)))
    .filter((each) => each.path !== path);
  const at = beside === undefined ? others.length : others.findIndex((each) => each.path === beside);
  if (at === -1) throw new TodoError(`${beside}: not an item of the column`);
  const index = beside !== undefined && target.after !== undefined ? at + 1 : at;
  const moved = { path, order: item.order };
  const order = orderAt(others, index);
  const numbered = order === undefined ? [...others.slice(0, index), moved, ...others.slice(index)].map((each, i) => ({ ...each, to: i + 1 })) : [{ ...moved, to: order }];
  for (const each of numbered) {
    if (each.order === each.to) continue;
    const { doc } = await itemAt(cmd, each.path);
    await writeText(cmd, each.path, renderItem({ ...doc, meta: { ...doc.meta, order: each.to } }));
  }
  return readItem(cmd, path);
};

/**
 * The changes `todo-set` makes; null takes a field away. `fields` are front matter keys the module
 * does not read, which another module keeps on an item: each set to its value (a text, or a list of
 * them, say), or taken away by null.
 */
export type ItemChange = {
  title?: string;
  description?: string;
  due?: string | null;
  assignee?: string | null;
  kind?: string | null;
  parent?: string | null;
  fields?: Record<string, unknown>;
};

/**
 * Change the item at `arg`: its title, description, due day, assignee, kind, parent or other
 * fields, the rest of its text kept. A new kind or parent is checked against the list's kinds.
 * A change made from what the item says, one more label beside those it has, is given as a function
 * of the item, read alone with no parent or children found, which nothing else changes before it is
 * written; undefined leaves the item as it is.
 * The function may read the list, but not change its items: those changes would wait for this one.
 */
export const updateItem = async (
  cmd: Command,
  arg: string,
  change: ItemChange | ((item: TodoItem) => ItemChange | undefined | Promise<ItemChange | undefined>),
): Promise<TodoItem> =>
  await changing(cmd, arg, async (found) => {
    const wanted = typeof change === 'function' ? await change(found.item) : change;
    return wanted ? await updateFound(cmd, found, wanted) : await inFamily(cmd, found);
  });

/** What `updateItem` does with the item it found, once it is its list's turn. */
const updateFound = async (cmd: Command, { item, doc, listAttrs }: Found, change: ItemChange): Promise<TodoItem> => {
  const meta = { ...doc.meta };
  if (change.kind !== undefined || change.parent !== undefined) {
    const family = await familyOf(cmd, item.list, listAttrs, item, { kind: change.kind, parent: change.parent });
    if (change.kind !== undefined) meta.kind = family.kind;
    if (change.parent !== undefined) meta.parent = family.parent;
  }
  let body = doc.body;
  if (change.title !== undefined) {
    if (!change.title.trim()) throw new TodoError('an item needs a title');
    body = withTitle(body, change.title.trim());
  }
  if (change.description !== undefined) body = withDescription(change.title?.trim() || item.title, change.description);
  if (change.due === null) delete meta.due;
  else if (change.due !== undefined) meta.due = dueDay(change.due);
  if (change.assignee === null) delete meta.assignee;
  else if (change.assignee !== undefined) meta.assignee = await assignable(cmd, item.list, change.assignee);
  for (const [key, value] of Object.entries(change.fields ?? {})) {
    if (!FIELD_PATTERN.test(key) || KNOWN_KEYS.includes(key)) throw new TodoError(`'${key}' is not a field another module may keep on an item`);
    if (value === null || value === undefined) delete meta[key];
    else meta[key] = value;
  }
  await writeText(cmd, item.path, renderItem({ meta, body }));
  return readItem(cmd, item.path);
};

/** The front matter's keys that hold a username. */
const USERNAME_KEYS = ['assignee', 'done-by'];

/**
 * Write `to` where the front matter of an item of the lists at `lists`, on the board or archived, has
 * `from` under one of `keys`. Answers how many items it changed.
 */
export const renameInItems = async (cmd: Command, lists: string[], keys: string[], from: string, to: string): Promise<number> => {
  let changed = 0;
  for (const list of lists) {
    await alone([list], async () => {
      const inList = await children<FileAttrs>(cmd, list);
      const folders = inList.filter((entry) => entry.node.type === 'directory' && !entry.name.startsWith('.')).map((entry) => `${list}/${entry.name}`);
      for (const dir of [list, ...folders]) {
        const items = (dir === list ? inList : await children<FileAttrs>(cmd, dir)).filter(isItem);
        const read = await Promise.all(items.map(async (entry) => ({ path: `${dir}/${entry.name}`, doc: await readDoc(cmd, `${dir}/${entry.name}`, entry.node.attrs) })));
        for (const { path, doc: { meta, body } } of read) {
          const named = keys.filter((key) => textOf(meta[key]) === from);
          if (named.length === 0) continue;
          await writeText(cmd, path, renderItem({ meta: { ...meta, ...Object.fromEntries(named.map((key) => [key, to])) }, body }));
          changed++;
        }
      }
    });
  }
  return changed;
};

/** Write an account's new username in every item, of anyone's lists and any group's, that names it by the old one. Answers how many there were. */
export const renameUser = async (cmd: Command, from: string, to: string): Promise<number> => {
  const homes = (await Promise.all([HOMES_PATH, GROUP_HOMES_PATH].map(async (root) => (await children(cmd, root)).map((entry) => `${root}/${entry.name}/${TODOS_DIR}`))))
    .flat();
  const lists = (await cmd.sys.vfs.childrenMany(cmd.access, homes)).flatMap((listed, index) =>
    settledChildren(listed).filter((entry) => entry.node.type === 'directory').map((entry) => `${homes[index]}/${entry.name}`)
  );
  return await renameInItems(cmd, lists, USERNAME_KEYS, from, to);
};

/**
 * Mark the item at `arg` done, saying who and when, and move it to its list's `done/`; with
 * `undo`, take that away and move it back to Todo. An item already where it is asked to be is left
 * alone.
 */
export const markDone = async (cmd: Command, arg: string, undo: boolean): Promise<TodoItem> =>
  await changing(cmd, arg, async (found) => {
    if (found.item.done !== undo) return await inFamily(cmd, found);
    return await readItem(cmd, await moveTo(cmd, found, undo ? found.item.list : `${found.item.list}/${DONE_DIR}`));
  });

/**
 * Put each done item `args` names away in its list's `archived/`, off the board; one there already
 * is left alone. An item that others on the board sit under goes only with them, so that nothing
 * on the board sits under an item that is not.
 */
export const archiveItems = async (cmd: Command, args: string[]): Promise<TodoItem[]> => {
  if (args.length === 0) throw new TodoError('nothing to archive: give one or more items');
  const find = () => Promise.all(args.map((arg) => itemAt(cmd, arg)));
  const lists = (await find()).map(({ item }) => item.list);
  return await alone(lists, async () => await archiveFound(cmd, await find()));
};

/** What `archiveItems` does with the items it found, once it is their lists' turn. */
const archiveFound = async (cmd: Command, found: Found[]): Promise<TodoItem[]> => {
  const open = found.find(({ item }) => !item.done);
  if (open) throw new TodoError(`${open.item.path}: only a done item is archived`);
  const going = new Set(found.map(({ item }) => item.path));
  for (const [list, listAttrs] of new Map(found.map(({ item, listAttrs }) => [item.list, listAttrs]))) {
    const left = (await readBoard(cmd, list, listAttrs)).items.find((each) => each.parentPath && going.has(each.parentPath) && !going.has(each.path));
    if (left) throw new TodoError(`${left.parentPath}: ${left.ref ?? left.title} sits under it, still on the board; archive them together`);
  }
  const archived: TodoItem[] = [];
  for (const each of found) archived.push(await readItem(cmd, await moveTo(cmd, each, `${each.item.list}/${ARCHIVED_DIR}`)));
  return archived;
};

/** Say `error` on stderr as `name`'s failure, and answer the exit code for it. */
export const fail = async (cmd: Command, name: string, error: unknown): Promise<number> => {
  await cmd.writeError(`${name}: ${error instanceof Error ? error.message : String(error)}\n`);
  return 1;
};

// --- Comments -----------------------------------------------------------------------------------

/**
 * Every account's username by its uid, a deleted one's too, whose name another account may have now:
 * for showing who made something, never for who may do what. Read as the administrator: a member
 * need not be able to list `/etc`.
 */
export const usernames = async (cmd: Command): Promise<Map<number, string>> => {
  const [former, accounts] = await Promise.all([readFormerUsers(cmd.sys.vfs), cmd.sys.vfs.children<UserAttrs>(ADMIN_ACCESS, USERS_PATH).catch(() => [])]);
  return new Map([...[...former.values()].map(({ uid, username }) => [uid, username] as const), ...accounts.map((entry) => [entry.node.attrs.uid, entry.name] as const)]);
};

/** The comment at `path`, read; `names` gives its writer's username. */
const readComment = async (cmd: Command, path: string, names: Map<number, string>): Promise<TodoComment> => {
  const [node, text] = await Promise.all([cmd.sys.vfs.get(cmd.access, path), readText(cmd, path)]);
  // Whoever made it, since a deleted account's files are another's.
  const author = names.get(node.props.birthtime?.uid);
  const added = node.props.birthtime?.timestamp;
  const edited = timeOf(node.attrs[COMMENT_EDITED_ATTR]);
  return { path, ...(author ? { author } : {}), ...(added ? { added: new Date(added).toISOString() } : {}), ...(edited ? { edited } : {}), text: text.trimEnd() };
};

/** The comments on the item `arg` names, oldest first. */
export const listComments = async (cmd: Command, arg: string | undefined): Promise<TodoComment[]> => {
  const { item } = await itemAt(cmd, arg);
  const dir = `${item.path}/${COMMENTS_DIR}`;
  const [entries, names] = await Promise.all([children<FileAttrs>(cmd, dir), usernames(cmd)]);
  return await Promise.all(entries.filter(isItem).sort(byAdded).map((entry) => readComment(cmd, `${dir}/${entry.name}`, names)));
};

/** Comment on the item `arg` names: `text`, in markdown, in a file of the caller's under its `comments/`, named for now. */
export const addComment = async (cmd: Command, arg: string | undefined, text: string): Promise<TodoComment> => {
  if (!text.trim()) throw new TodoError('a comment needs some text');
  return await changing(cmd, arg, async ({ item }) => {
    await cmd.sys.vfs.ensure(cmd.access, 'directory', item.path, COMMENTS_DIR);
    const dir = `${item.path}/${COMMENTS_DIR}`;
    const name = await freeName(cmd, [dir], addedName());
    // Under a file a node is the file's owner's unless it says otherwise: a comment is its writer's.
    await writeText(cmd, `${dir}/${name}`, `${text.trim()}\n`, () => makeFile(cmd, dir, name, { uid: cmd.access.uid }));
    return await readComment(cmd, `${dir}/${name}`, await usernames(cmd));
  });
};

/** The comment `arg` names, a path, when it is the caller's own; a `TodoError` when it is no comment, or another's. */
const ownComment = async (cmd: Command, arg: string | undefined): Promise<string> => {
  if (!arg) throw new TodoError('missing comment');
  const path = resolve(cmd.cwd, arg);
  const node = await cmd.sys.vfs.get(cmd.access, path).catch(() => undefined);
  if (!node) throw new TodoError(`${path}: no such comment`);
  if (node.type !== 'file' || basename(dirname(path)) !== COMMENTS_DIR || !await placeOf(cmd, dirname(dirname(path))).catch(() => undefined)) {
    throw new TodoError(`${path}: not a comment on a todo item`);
  }
  if (node.props.uid !== cmd.access.uid) throw new TodoError(`${path}: only whoever wrote a comment changes it`);
  return path;
};

/** Put `text` in place of what the caller's comment `arg` said, saying when. */
export const editComment = async (cmd: Command, arg: string | undefined, text: string): Promise<TodoComment> => {
  if (!text.trim()) throw new TodoError('a comment needs some text; --delete takes it away');
  const path = await ownComment(cmd, arg);
  await writeText(cmd, path, `${text.trim()}\n`);
  await cmd.sys.vfs.update(cmd.access, path, { attrs: { [COMMENT_EDITED_ATTR]: new Date().toISOString() } });
  return await readComment(cmd, path, await usernames(cmd));
};

/** Delete the caller's comment `arg`, for good. */
export const deleteComment = async (cmd: Command, arg: string | undefined): Promise<void> => {
  const path = await ownComment(cmd, arg);
  await cmd.sys.vfs.unlink(cmd.access, path, dirname(path));
};

// --- History ------------------------------------------------------------------------------------

/** How close in time two writes by one person are to count as one step, in ms. */
const SAME_STEP_MS = 5_000;

/** How close in time two edits by one person are to show as one, in ms. */
const SAME_EDIT_MS = 10 * 60_000;

/**
 * What has happened to the item `arg` names, oldest first, as the audit trail recorded its file's
 * writes: who added it, edited it, moved it between columns or renamed it, and when. The trail is
 * the administrator's to read, so it is read as the administrator, and only for an item the caller
 * can read. Where it moved from or to outside its list now is said as `another list`.
 */
export const itemHistory = async (cmd: Command, arg: string | undefined): Promise<TodoHistoryEntry[]> => {
  const { item } = await itemAt(cmd, arg);
  const node = await cmd.sys.vfs.get(cmd.access, item.path);
  const [records, names, [{ columns }]] = await Promise.all([
    cmd.sys.vfs.audit(ADMIN_ACCESS, { nodeId: node.id, limit: HISTORY_LIMIT }),
    usernames(cmd),
    readBoards(cmd, [item.list]),
  ]);
  const titleOf = (dir: string): string => {
    if (dir === `${item.list}/${ARCHIVED_DIR}`) return 'Archived';
    const column = columns.find((each) => each.path === dir);
    return column?.title ?? (dirname(dir) === item.list ? basename(dir) : 'another list');
  };
  const steps: TodoHistoryEntry[] = [];
  const times: number[] = [];
  const uids: number[] = [];
  for (const record of records.toReversed()) {
    const by = names.get(record.uid);
    let entry: TodoHistoryEntry | undefined;
    if (record.op === 'create') entry = { at: '', what: 'added' };
    else if (record.op === 'update' && record.attrs && ('size' in record.attrs || 'sha256' in record.attrs)) entry = { at: '', what: 'edited' };
    else if (record.op === 'move' && record.fromPath) {
      const [from, to] = [dirname(record.fromPath), dirname(record.path)];
      entry = from === to
        ? { at: '', what: 'renamed', from: basename(record.fromPath), to: basename(record.path) }
        : { at: '', what: 'moved', from: titleOf(from), to: titleOf(to) };
    }
    if (!entry) continue;
    entry = { ...entry, at: new Date(record.timestamp).toISOString(), ...(by ? { by } : {}) };
    const last = steps.length - 1;
    const near = last >= 0 && uids[last] === record.uid && record.timestamp - times[last] <= SAME_STEP_MS;
    // A file's text is written as it is made, and as it is ticked off on its way to Done: part of that step.
    if (entry.what === 'edited' && near && steps[last].what !== 'edited') continue;
    if (near && steps[last].what === 'edited' && entry.what !== 'edited') {
      steps[last] = entry;
      times[last] = record.timestamp;
      continue;
    }
    // Edits one after the other by one person show as the last of them.
    if (entry.what === 'edited' && last >= 0 && steps[last].what === 'edited' && uids[last] === record.uid && record.timestamp - times[last] <= SAME_EDIT_MS) {
      steps[last] = entry;
      times[last] = record.timestamp;
      continue;
    }
    steps.push(entry);
    times.push(record.timestamp);
    uids.push(record.uid);
  }
  return steps;
};

/** One line for an item: whether it is done, its ref, its title and kind, when it is due, whose it is and how far what sits under it is done. */
export const itemLine = (item: TodoItem): string =>
  `[${item.done ? 'x' : ' '}] ${item.ref ? `${item.ref} ` : ''}${item.title}${item.kind ? `  (${item.kind})` : ''}${item.due ? `  due ${item.due}` : ''}${
    item.assignee ? `  @${item.assignee}` : ''
  }${item.children ? `  ${item.children.done}/${item.children.total} done` : ''}`;
