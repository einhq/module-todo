import { Anchor, Box, Button, Checkbox, Divider, Group, Paper, Select, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';
import { EmptyState, Markdown, MarkdownEditor, PageLoader, TablerIcon } from '@ein/ui/components';
import { useCommand, useSurface } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { notify, openDialog } from '@ein/ui/signals';
import { type FormEvent, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { TodoItem, TodoKind, TodoListing, TodoMember } from '../../lib/api.ts';
import { Comments } from '../components/Comments.tsx';
import { Face } from '../components/Face.tsx';
import { History } from '../components/History.tsx';
import { KindChip, kindOf } from '../components/Kind.tsx';
import { LinkChip } from '../components/LinkChip.tsx';
import { NodeFinder } from '../components/NodeFinder.tsx';
import { run } from '../components/run.ts';

/** The shell's dialog takes its frame from here; as a page, this is its heading. */
export const handle = { title: 'Todo item', icon: 'list-check', pattern: 'mixed', dialogSize: 'lg', signedIn: true };

/** The form's id, which the Save button at the dialog's foot submits from outside it. */
const FORM_ID = 'todo-item-form';

/**
 * `/todos/item?path=<item>`, in the dialog from a card's pencil or as a page of its own: the item's
 * title, its description in markdown, shown as it reads until it is edited, its due day and who is
 * to do it, and on a list with kinds its kind and the item it sits under, saved together; the items
 * under it; its links, each taken away or added at once, found by name; its comments; its history,
 * folded until asked for; or the item deleted. Whatever it changes, the pages behind it read again.
 */
export default function EditItemPage() {
  const [params] = useSearchParams();
  const path = params.get('path') ?? '';
  const item = useCommand<TodoItem>(`todo-item ${shq(path)}`);
  if (item.loading && !item.data) return <PageLoader />;
  if (item.error || !item.data) return <EmptyState title='This item could not be read'>{item.error?.message}</EmptyState>;
  return <ItemForm key={item.data.path} item={item.data} onChanged={() => void item.refetch()} />;
}

/** An item as one line of a choice: its number, its title, and its kind. */
const itemLabel = (item: TodoItem): string => `${item.ref ? `${item.ref} ` : ''}${item.title}${item.kind ? ` (${item.kind})` : ''}`;

/** The items of `board` that `item` may sit under: not itself nor one under it, and of a kind its kind may sit under. */
const parentChoices = (board: TodoItem[], item: TodoItem, kind: TodoKind | undefined): TodoItem[] => {
  const under = new Set<string>([item.path]);
  for (let grew = true; grew;) {
    grew = false;
    for (const each of board) {
      if (each.parentPath && under.has(each.parentPath) && !under.has(each.path)) {
        under.add(each.path);
        grew = true;
      }
    }
  }
  return board.filter((each) =>
    !under.has(each.path) && (kind?.under === undefined || kind.under.some((name) => name.toLocaleLowerCase() === each.kind?.toLocaleLowerCase()))
  );
};

function ItemForm({ item, onChanged }: { item: TodoItem; onChanged: () => void }) {
  const surface = useSurface();
  const members = useCommand<TodoMember[]>(`todo-members ${shq(item.list)}`);
  const board = useCommand<TodoListing>(`todo-items ${shq(item.list)}`);
  const [title, setTitle] = useState(item.title);
  const [description, setDescription] = useState(item.description ?? '');
  const [writing, setWriting] = useState(!item.description);
  const [due, setDue] = useState<string | null>(item.due ?? null);
  const [assignee, setAssignee] = useState<string | null>(item.assignee ?? null);
  const [kind, setKind] = useState<string | null>(item.kind ?? null);
  const [parent, setParent] = useState<string | null>(item.parentPath ?? null);
  const [placing, setPlacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => setError(''), [title, description, due, assignee, kind, parent]);

  const kinds = board.data?.list.kinds;
  const items = board.data?.items ?? [];
  const children = items.filter((each) => each.parentPath === item.path);
  const kindRule = kindOf(kinds, kind ?? undefined);
  const parents = parentChoices(items, item, kindRule);
  // A list with kinds shows where an item sits; any other shows it once the item sits under one, or is asked to.
  const showParent = Boolean(kinds?.length || item.parent || placing);

  const act = async (command: string): Promise<boolean> => {
    const failed = await run(command);
    if (failed) setError(failed);
    return !failed;
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    let command = `todo-set ${shq(item.path)} --title ${shq(title.trim())} --description ${shq(description)} ${due ? `--due ${shq(due)}` : '--no-due'} ${
      assignee ? `--assignee ${shq(assignee)}` : '--no-assignee'
    }`;
    // Kind and parent go only when changed, so that an edit of anything else is not held to rules the item predates.
    if (kind !== (item.kind ?? null)) command += kind ? ` --kind ${shq(kind)}` : ' --no-kind';
    if (parent !== (item.parentPath ?? null)) command += parent ? ` --parent ${shq(parent)}` : ' --no-parent';
    if (await act(command)) surface.close();
    setBusy(false);
  };

  const link = async (target: string) => {
    if (await act(`todo-link ${shq(item.path)} ${shq(target)}`)) onChanged();
  };
  const unlink = async (path: string) => {
    if (await act(`rm ${shq(path)}`)) onChanged();
  };

  // For good, not to the trash; its links and comments go with it, and what they point at stays.
  const remove = async () => {
    setBusy(true);
    if (await act(`rm -r ${shq(item.path)}`)) {
      notify({ message: `Deleted "${item.title}".`, color: 'green' });
      surface.close();
    }
    setBusy(false);
  };
  const people = members.data ?? [];

  return (
    <Stack gap='md'>
      <Stack component='form' id={FORM_ID} onSubmit={save} gap='md'>
        <Group gap='xs' wrap='nowrap' align='flex-end'>
          <TextInput label='Title' value={title} onChange={(event) => setTitle(event.currentTarget.value)} required data-autofocus style={{ flex: 1 }} />
          {item.ref && <Text c='dimmed' ff='monospace' pb={8}>{item.ref}</Text>}
        </Group>
        {(kinds?.length || showParent) && (
          <Group grow align='flex-start'>
            {kinds?.length
              ? (
                <Select
                  label='Kind'
                  placeholder='No kind'
                  clearable
                  data={kinds.map((each) => each.name)}
                  value={kind}
                  onChange={setKind}
                  leftSection={kindRule?.icon ? <TablerIcon name={kindRule.icon} size={16} /> : <TablerIcon name='category' size={16} />}
                  renderOption={({ option }) => <KindChip name={option.value} kinds={kinds} />}
                />
              )
              : null}
            {showParent && (
              <Select
                label='Under'
                placeholder={kindRule?.under?.length === 0 ? 'Nothing: it stands on its own' : 'Nothing'}
                searchable
                clearable
                disabled={kindRule?.under?.length === 0 && !parent}
                nothingFoundMessage='No item it may sit under'
                data={parents.map((each) => ({ value: each.path, label: itemLabel(each) }))}
                value={parent}
                onChange={setParent}
                leftSection={<TablerIcon name='hierarchy' size={16} />}
              />
            )}
          </Group>
        )}
        {writing
          ? (
            <MarkdownEditor
              label='Description'
              description='Markdown: lists, links, **bold** and the rest.'
              value={description}
              onChange={setDescription}
              minRows={6}
            />
          )
          : (
            <Stack gap={4}>
              <Group justify='space-between' gap='xs'>
                <Text size='sm' fw={500}>Description</Text>
                <Button variant='subtle' size='compact-xs' leftSection={<TablerIcon name='pencil' size={12} />} onClick={() => setWriting(true)}>Edit</Button>
              </Group>
              <Paper withBorder radius='sm' px={12} py={8} fz='sm' style={{ maxHeight: '24rem', overflow: 'auto' }} onDoubleClick={() => setWriting(true)}>
                <Markdown content={description} breaks />
              </Paper>
            </Stack>
          )}
        <Group grow align='flex-start'>
          <DatePickerInput
            label='Due'
            placeholder='No particular day'
            value={due}
            onChange={setDue}
            clearable
            valueFormat='D MMM YYYY'
            leftSection={<TablerIcon name='calendar' size={16} />}
          />
          <Select
            label='Assign to'
            placeholder='Type a name'
            searchable
            clearable
            nothingFoundMessage='Nobody of that name on this list'
            data={people.map((member) => ({ value: member.username, label: member.name }))}
            value={assignee}
            onChange={setAssignee}
            leftSection={assignee ? <Face username={assignee} members={people} size={22} /> : <TablerIcon name='user' size={16} />}
            renderOption={({ option, checked }) => (
              <Group gap='xs' wrap='nowrap'>
                <Face username={option.value} members={people} size={24} />
                <Text size='sm' style={{ flex: 1 }}>{option.label}</Text>
                {checked && <TablerIcon name='check' size={14} />}
              </Group>
            )}
          />
        </Group>
        <Stack gap={6}>
          <NodeFinder onPick={(target) => void link(target)} disabled={busy} />
          {item.links && (
            <Group gap={6}>
              {item.links.map((each) => <LinkChip key={each.path} link={each} onRemove={() => void unlink(each.path)} />)}
            </Group>
          )}
        </Stack>
        {!showParent && (
          <Box>
            <Button variant='subtle' size='compact-xs' color='gray' leftSection={<TablerIcon name='hierarchy' size={12} />} onClick={() => setPlacing(true)}>
              Put it under another item
            </Button>
          </Box>
        )}
      </Stack>
      <Children item={item} under={children} kinds={kinds} onChanged={() => void board.refetch()} onError={setError} />
      <Comments item={item} members={people} onChanged={onChanged} />
      <History path={item.path} members={people} />
      {error && <Text size='sm' c='red'>{error}</Text>}
      <Group justify='space-between'>
        <Tooltip
          label={`The ${children.length === 1 ? 'item' : `${children.length} items`} under it stay on the list, under nothing`}
          disabled={children.length === 0}
        >
          <Button color='red' leftSection={<TablerIcon name='trash' size={16} />} onClick={() => void remove()} disabled={busy}>Delete</Button>
        </Tooltip>
        <Group gap='xs'>
          <Button variant='default' onClick={surface.close} disabled={busy}>Cancel</Button>
          <Button type='submit' form={FORM_ID} loading={busy} disabled={!title.trim()}>Save</Button>
        </Group>
      </Group>
    </Stack>
  );
}

/**
 * The items that sit under `item`, with how many are done: each ticked off or back at once, and
 * opened by its title. A line under them adds another, of the first kind that may sit under the
 * item's. Shown when some sit under it, or when the list's kinds let some.
 */
function Children({ item, under: children, kinds, onChanged, onError }: {
  item: TodoItem;
  under: TodoItem[];
  kinds: TodoKind[] | undefined;
  onChanged: () => void;
  onError: (error: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const childKind = kinds?.find((each) => each.under?.some((name) => name.toLocaleLowerCase() === item.kind?.toLocaleLowerCase()));
  if (children.length === 0 && !childKind) return null;
  const done = children.filter((each) => each.done).length;

  const exec = async (command: string): Promise<boolean> => {
    const failed = await run(command);
    if (failed) onError(failed);
    else onChanged();
    return !failed;
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    if (await exec(`todo-add ${shq(item.list)} ${shq(title.trim())} --parent ${shq(item.path)}${childKind ? ` --kind ${shq(childKind.name)}` : ''}`)) setTitle('');
    setBusy(false);
  };

  return (
    <Stack gap={6}>
      <Divider label={`Under it${children.length > 0 ? ` · ${done} of ${children.length} done` : ''}`} labelPosition='left' />
      {children.map((child) => (
        <Group key={child.path} gap='xs' wrap='nowrap'>
          <Checkbox
            size='xs'
            checked={child.done}
            onChange={(event) => void exec(`todo-done ${event.currentTarget.checked ? '' : '--undo '}${shq(child.path)}`)}
            aria-label={child.done ? `${child.title}: not done after all` : `${child.title}: done`}
          />
          {child.ref && <Text size='xs' c='dimmed' ff='monospace'>{child.ref}</Text>}
          <Anchor
            component='button'
            type='button'
            size='sm'
            td={child.done ? 'line-through' : undefined}
            c={child.done ? 'dimmed' : undefined}
            onClick={() => openDialog(`/todos/item?path=${encodeURIComponent(child.path)}`)}
            style={{ flex: 1, minWidth: 0, textAlign: 'left' }}
          >
            {child.title}
          </Anchor>
          <KindChip name={child.kind} kinds={kinds} />
        </Group>
      ))}
      {childKind || children.length > 0
        ? (
          <Box component='form' onSubmit={add}>
            <TextInput
              size='xs'
              placeholder={childKind ? `Add a ${childKind.name.toLocaleLowerCase()} under it` : 'Add an item under it'}
              value={title}
              onChange={(event) => setTitle(event.currentTarget.value)}
              disabled={busy}
              leftSection={<TablerIcon name='plus' size={12} />}
            />
          </Box>
        )
        : null}
    </Stack>
  );
}
