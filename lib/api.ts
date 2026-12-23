/**
 * What the todo commands answer under `JSON_OUTPUT=1`. Import-free, for the commands, the pages and
 * other modules alike.
 */

/** A todo list, as `todo-lists` and `todo-items` answer it. */
export type TodoList = {
  path: string;
  /** Its folder's name. */
  title: string;
  /** The group whose shared home holds it; absent for a list of the reader's own. */
  group?: string;
  /** Items not done yet, in any column but Done. */
  open: number;
  /** Items in every column, Done too; archived ones are not counted. */
  total: number;
  /** Its columns in their order, as `todo-lists` answers it. */
  columns?: TodoColumn[];
  /** What its items are numbered by, such as `ABC`: its folder's `key` attr. A list without one numbers nothing. */
  key?: string;
  /** The kinds of item it has, from its folder's `kinds` attr; absent when it has none. */
  kinds?: TodoKind[];
};

/**
 * A kind of item a list may have, such as Group and Item. An item says its kind in its front
 * matter (`kind:`); the rules of where it may sit are checked whenever an item's kind or parent is
 * written.
 */
export type TodoKind = {
  name: string;
  /** A colour of the app's palette, such as `blue` or `grape`. */
  color?: string;
  /** An icon's name, such as `folder` or `bug`. */
  icon?: string;
  /** The kinds of item it may sit under. Absent, under an item of any kind; empty, under none. */
  under?: string[];
  /** Whether it may stand on its own, with no parent; absent means it may. */
  alone?: boolean;
};

/**
 * A column of a list's board. The list's own folder is Todo, what is not started; every folder in
 * it is a column, its `done/` Done, last, whether or not the folder is there yet. `archived/` is
 * no column.
 */
export type TodoColumn = {
  path: string;
  /** Todo for the list itself; else the folder's `name` attr, or its name (Done for `done/`). */
  title: string;
  /**
   * Not started, started, or done: todo for the list itself, done for `done/`, and for any other
   * folder its `stage` attr, else doing. An item in a column that is done is done.
   */
  stage: 'todo' | 'doing' | 'done';
  /** The folder's other attrs, those the module does not read itself, when it has any. */
  attrs?: Record<string, unknown>;
};

/** One item, as `todo-items`, `todo-mine`, `todo-add` and the other item commands answer it. */
export type TodoItem = {
  path: string;
  /** The list it is in. */
  list: string;
  /** The column it is in: the list itself, a folder in it, or the list's `archived/`. */
  column: string;
  title: string;
  /** What the file says after its title. */
  description?: string;
  /** Its kind, as its front matter says. */
  kind?: string;
  /** Its number on a list with a key, from its front matter. */
  number?: number;
  /** Its key and number together, such as `ABC-42`, on a list with a key. */
  ref?: string;
  /** The item it sits under, as its front matter names it: by its ref or number, or by its file's name. */
  parent?: string;
  /**
   * Where that item is, when it is on its list's board. Like `children`, it is found only where the
   * whole board is read: by `todo-items`, `todo-item` and the commands that change an item, and by
   * `todo-mine --done`.
   */
  parentPath?: string;
  /** How many of its list's items on the board sit under it, and how many of those are done; absent when none do. */
  children?: { done: number; total: number };
  /** How many comments it has; absent when it has none. */
  comments?: number;
  /** When it was added, as an ISO timestamp: when its file was made. */
  added?: string;
  /** Whether it is in a column that is done, its list's `done/` among them, or in `archived/`. */
  done: boolean;
  /** When it was marked done, as an ISO timestamp, when its file says so. */
  doneAt?: string;
  /** The username of whoever marked it done. */
  doneBy?: string;
  /** The day it is due, `YYYY-MM-DD`. */
  due?: string;
  /** The username of whoever is to do it. */
  assignee?: string;
  /** Its place in its column, from its front matter; items without one come after those with one. */
  order?: number;
  /** What it is about: the softlinks its file holds. */
  links?: TodoLink[];
  /** The keys of its front matter that the module does not read, as they are: what another module keeps on it. Absent when there are none. */
  fields?: Record<string, unknown>;
};

/** A link an item holds to something it is about, such as a picture or an album. */
export type TodoLink = {
  /** The link's own name, under the item. */
  name: string;
  /** What it points at is called: that node's `name` attr, else its node name. */
  title: string;
  /** The link's own path, under the item's. */
  path: string;
  /** The path it points at. */
  target: string;
  /** The type of the node it points at; absent when that is gone or hidden from the reader. */
  type?: string;
  mimetype?: string;
};

/**
 * `todo-items`: the list, its columns in their order, and the items of each column in turn, each
 * column's in their order: by `order`, then as they were added.
 */
export type TodoListing = { list: TodoList; columns: TodoColumn[]; items: TodoItem[] };

/** `todo-comments`: one comment on an item, a markdown file under the item's `comments/`. */
export type TodoComment = {
  path: string;
  /** The username of whoever wrote it, a deleted account's too: who made the file. */
  author?: string;
  /** When it was written, as an ISO timestamp: when its file was made. */
  added?: string;
  /** When its writer last changed it, as an ISO timestamp. */
  edited?: string;
  /** The comment, in markdown. */
  text: string;
};

/**
 * `todo-history`: one thing that happened to an item's file, as the archive's audit trail
 * recorded it: when it was added, its text changed, it moved between columns, or it was renamed.
 * What changed in its text is not recorded, only who changed it and when.
 */
export type TodoHistoryEntry = {
  /** When, as an ISO timestamp. */
  at: string;
  /** The username of whoever did it, when the account is still there. */
  by?: string;
  what: 'added' | 'edited' | 'moved' | 'renamed' | 'changed';
  /** `moved`: the column it left, or `another list`; `renamed`: its old name. */
  from?: string;
  /** `moved`: the column it came to; `renamed`: its new name. */
  to?: string;
};

/** `todo-mine` and `todo-about`: an item, with the list and the column it is in. */
export type TodoMine = TodoItem & { listTitle: string; group?: string; columnTitle: string; stage: TodoColumn['stage'] };

/** `todo-members`: someone an item of the list may be given to. */
export type TodoMember = {
  username: string;
  name: string;
  /** The person the account is, whose picture stands for it, when the account is linked to one. */
  personPath?: string;
};

/** `renamed-todo`: how many items name the account by its new username now. */
export type TodoRenamed = { items: number };
