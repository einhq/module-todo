import { ActionIcon, Box, Button, Divider, Group, Stack, Text, Tooltip } from '@mantine/core';
import { Markdown, MarkdownEditor, TablerIcon } from '@ein/ui/components';
import { useCommand } from '@ein/ui/hooks';
import { formatDateTime, shq } from '@ein/ui/lib';
import { currentUser } from '@ein/ui/signals';
import { useSignals } from '@preact/signals-react/runtime';
import { type FormEvent, useState } from 'react';
import type { TodoComment, TodoItem, TodoMember } from '../../lib/api.ts';
import { Face } from './Face.tsx';
import { run } from './run.ts';

/**
 * The comments on `item`, oldest first, each with its writer's face and name, when it was written,
 * and as it reads; its writer's own a pencil that edits it in place and a bin that deletes it. Under
 * them a box for a new one, in markdown, with a preview; on an item with none yet, folded behind a
 * button until wanted, unless `opened` says to show the box from the start.
 */
export function Comments({ item, members, onChanged, opened }: { item: TodoItem; members: TodoMember[]; onChanged: () => void; opened?: boolean }) {
  useSignals();
  const comments = useCommand<TodoComment[]>(`todo-comments ${shq(item.path)}`);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(Boolean(opened || item.comments));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const me = currentUser.value?.username;
  const list = comments.data ?? [];

  const changed = () => {
    void comments.refetch();
    onChanged();
  };
  const post = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    const failed = await run(`todo-comment ${shq(item.path)} --text ${shq(text)}`);
    setError(failed ?? '');
    if (!failed) {
      setText('');
      changed();
    }
    setBusy(false);
  };

  if (!open) {
    return (
      <Box>
        <Button variant='subtle' size='compact-xs' color='gray' leftSection={<TablerIcon name='message-plus' size={12} />} onClick={() => setOpen(true)}>
          Add a comment
        </Button>
      </Box>
    );
  }
  return (
    <Stack gap='sm'>
      <Divider label={list.length > 0 ? `Comments · ${list.length}` : 'Comments'} labelPosition='left' />
      {list.map((comment) => <CommentView key={comment.path} comment={comment} members={members} mine={comment.author === me} onChanged={changed} />)}
      <Stack component='form' onSubmit={post} gap={6}>
        <MarkdownEditor value={text} onChange={setText} placeholder='Write a comment' minRows={3} />
        {error && <Text size='sm' c='red'>{error}</Text>}
        <Group justify='flex-end'>
          <Button type='submit' size='xs' loading={busy} disabled={!text.trim()} leftSection={<TablerIcon name='send' size={14} />}>Comment</Button>
        </Group>
      </Stack>
    </Stack>
  );
}

/** One comment: who wrote it and when, and its text as it reads, or for its writer, being edited. */
function CommentView({ comment, members, mine, onChanged }: { comment: TodoComment; members: TodoMember[]; mine: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(comment.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = members.find((member) => member.username === comment.author)?.name ?? comment.author ?? 'Someone';

  const exec = async (command: string): Promise<boolean> => {
    setBusy(true);
    const failed = await run(command);
    setError(failed ?? '');
    setBusy(false);
    if (!failed) onChanged();
    return !failed;
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() && await exec(`todo-comment --edit ${shq(comment.path)} --text ${shq(text)}`)) setEditing(false);
  };

  return (
    <Group gap='sm' wrap='nowrap' align='flex-start'>
      {comment.author ? <Face username={comment.author} members={members} size={28} /> : <TablerIcon name='user' size={28} />}
      <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
        <Group gap={6} wrap='nowrap'>
          <Text size='sm' fw={600} truncate>{name}</Text>
          {comment.added && <Text size='xs' c='dimmed'>{formatDateTime(comment.added)}</Text>}
          {comment.edited && <Text size='xs' c='dimmed' title={`Changed ${formatDateTime(comment.edited)}`}>(changed)</Text>}
          <Box style={{ flex: 1 }} />
          {mine && !editing && (
            <Group gap={0} wrap='nowrap'>
              <Tooltip label='Change your comment'>
                <ActionIcon variant='subtle' color='gray' size='sm' aria-label='Change your comment' onClick={() => setEditing(true)}>
                  <TablerIcon name='pencil' size={14} />
                </ActionIcon>
              </Tooltip>
              <Tooltip label='Delete your comment'>
                <ActionIcon
                  variant='subtle'
                  color='gray'
                  size='sm'
                  aria-label='Delete your comment'
                  loading={busy}
                  onClick={() => void exec(`todo-comment --delete ${shq(comment.path)}`)}
                >
                  <TablerIcon name='trash' size={14} />
                </ActionIcon>
              </Tooltip>
            </Group>
          )}
        </Group>
        {editing
          ? (
            <Stack component='form' onSubmit={save} gap={6}>
              <MarkdownEditor value={text} onChange={setText} minRows={3} autoFocus />
              <Group justify='flex-end' gap='xs'>
                <Button
                  size='xs'
                  variant='default'
                  onClick={() => {
                    setText(comment.text);
                    setEditing(false);
                  }}
                  disabled={busy}
                >
                  Cancel
                </Button>
                <Button type='submit' size='xs' loading={busy} disabled={!text.trim()}>Save</Button>
              </Group>
            </Stack>
          )
          : (
            <Box fz='sm'>
              <Markdown content={comment.text} breaks />
            </Box>
          )}
        {error && <Text size='sm' c='red'>{error}</Text>}
      </Stack>
    </Group>
  );
}
