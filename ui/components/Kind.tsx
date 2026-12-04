import { Badge, Group, Text } from '@mantine/core';
import { TablerIcon } from '@ein/ui/components';
import type { TodoItem, TodoKind } from '../../lib/api.ts';

/** The kind of `kinds` called `name`, letter case aside. */
export const kindOf = (kinds: TodoKind[] | undefined, name: string | undefined): TodoKind | undefined =>
  name === undefined ? undefined : kinds?.find((kind) => kind.name.toLocaleLowerCase() === name.toLocaleLowerCase());

/** The colours a kind may have, in the order the list's settings offer them. */
export const KIND_COLORS = ['gray', 'red', 'pink', 'grape', 'violet', 'indigo', 'blue', 'cyan', 'teal', 'green', 'lime', 'yellow', 'orange'];

/**
 * An item's kind as a small label in its colour, with its icon: only on a list that has kinds, so
 * that a list without them shows nothing of the sort. A kind the list no longer has is grey.
 */
export function KindChip({ name, kinds }: { name: string | undefined; kinds: TodoKind[] | undefined }) {
  if (!name || !kinds?.length) return null;
  const kind = kindOf(kinds, name);
  return (
    <Badge
      size='sm'
      variant='light'
      color={kind?.color ?? 'gray'}
      radius='sm'
      tt='none'
      fw={500}
      leftSection={kind?.icon ? <TablerIcon name={kind.icon} size={12} /> : undefined}
      style={{ flex: 'none' }}
    >
      {kind?.name ?? name}
    </Badge>
  );
}

/**
 * What a card says of an item beside its title, each only when it has it: its number, such as
 * ABC-42, its kind, how far what sits under it is done, and how many comments it has.
 */
export function ItemMarks({ item, kinds }: { item: TodoItem; kinds: TodoKind[] | undefined }) {
  const kind = item.kind && kinds?.length ? item.kind : undefined;
  if (!item.ref && !kind && !item.children && !item.comments) return null;
  return (
    <Group gap={6} wrap='wrap' mt={4}>
      {item.ref && <Text size='xs' c='dimmed' ff='monospace'>{item.ref}</Text>}
      <KindChip name={kind} kinds={kinds} />
      {item.children && (
        <Badge
          size='sm'
          variant={item.children.done === item.children.total ? 'light' : 'default'}
          color={item.children.done === item.children.total ? 'green' : 'gray'}
          radius='sm'
          tt='none'
          fw={500}
          leftSection={<TablerIcon name='subtask' size={12} />}
          title={`${item.children.done} of the ${item.children.total} under it done`}
        >
          {item.children.done}/{item.children.total}
        </Badge>
      )}
      {item.comments && (
        <Group gap={2} wrap='nowrap' c='dimmed' title={`${item.comments} comment${item.comments === 1 ? '' : 's'}`}>
          <TablerIcon name='message' size={13} />
          <Text size='xs'>{item.comments}</Text>
        </Group>
      )}
    </Group>
  );
}
