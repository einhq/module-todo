import { ActionIcon, Button, Checkbox, ColorSwatch, Divider, Group, MultiSelect, Paper, Select, Stack, Text, TextInput, Tooltip } from '@mantine/core';
import { EmptyState, PageLoader, TablerIcon } from '@ein/ui/components';
import { useCommand, useSurface } from '@ein/ui/hooks';
import { shq } from '@ein/ui/lib';
import { execCommand, noteOutsideEdit } from '@ein/ui/signals';
import { type FormEvent, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { TodoKind, TodoList, TodoListing } from '../../lib/api.ts';
import { KIND_COLORS, KindChip } from '../components/Kind.tsx';

/** The shell's dialog takes its frame from here; as a page, this is its heading. */
export const handle = { title: 'List settings', icon: 'settings', pattern: 'mixed', dialogSize: 'lg', signedIn: true };

/** Where a kind may sit, as the page offers it: under anything, under nothing, or under certain kinds. */
type Placement = 'any' | 'none' | 'some';

/** A kind as the page edits it. */
type Draft = { name: string; color: string; icon: string; placement: Placement; under: string[]; alone: boolean };

const draftOf = (kind: TodoKind): Draft => ({
  name: kind.name,
  color: kind.color ?? 'gray',
  icon: kind.icon ?? '',
  placement: kind.under === undefined ? 'any' : kind.under.length === 0 ? 'none' : 'some',
  under: kind.under ?? [],
  alone: kind.alone !== false,
});

/** The kinds `drafts` stand for, as `todo-list-set --kinds` takes them; a kind may sit only under kinds still there. */
const kindsOf = (drafts: Draft[]): TodoKind[] => {
  const names = new Set(drafts.map((draft) => draft.name.trim()));
  return drafts.filter((draft) => draft.name.trim()).map((draft) => {
    const under = draft.under.filter((name) => names.has(name));
    return {
      name: draft.name.trim(),
      color: draft.color,
      ...(draft.icon.trim() ? { icon: draft.icon.trim() } : {}),
      ...(draft.placement === 'none' ? { under: [] } : draft.placement === 'some' ? { under, ...(draft.alone ? {} : { alone: false }) } : {}),
    };
  });
};

const PLACEMENTS: { value: Placement; label: string }[] = [
  { value: 'any', label: 'Under any item, or none' },
  { value: 'none', label: 'Under no item' },
  { value: 'some', label: 'Under items of these kinds' },
];

/**
 * `/todos/list-settings?list=<path>`, in the dialog from the Todo page's menu: what the list turns
 * on. Its key, which numbers each item added from then on (KEY-1, KEY-2); and its kinds of item,
 * turned on with two to start from, Group and Item, then each named, coloured, given an icon and
 * told what it may sit under. Saved together; the items already there are left as they are.
 */
export default function ListSettingsPage() {
  const [params] = useSearchParams();
  const list = params.get('list') ?? '';
  const listing = useCommand<TodoListing>(`todo-items ${shq(list)}`);
  if (listing.loading && !listing.data) return <PageLoader />;
  if (listing.error || !listing.data) return <EmptyState title='This list could not be read'>{listing.error?.message}</EmptyState>;
  return <SettingsForm key={listing.data.list.path} list={listing.data.list} />;
}

function SettingsForm({ list }: { list: TodoList }) {
  const surface = useSurface();
  const [key, setKey] = useState(list.key ?? '');
  const [drafts, setDrafts] = useState<Draft[]>((list.kinds ?? []).map(draftOf));
  const [kindsOn, setKindsOn] = useState((list.kinds?.length ?? 0) > 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  /** Run `command`, answering what it answers, or undefined once its error is shown. */
  const run = async <T,>(command: string): Promise<T | undefined> => {
    setBusy(true);
    setError('');
    try {
      const answer = await execCommand<T>(command);
      noteOutsideEdit();
      return answer;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  // A kind renamed is renamed where the others sit under it too.
  const change = (index: number, patch: Partial<Draft>) =>
    setDrafts((all) => {
      const was = all[index].name.trim();
      const now = patch.name?.trim();
      return all.map((draft, at) => {
        if (at === index) return { ...draft, ...patch };
        return now !== undefined && was && now !== was ? { ...draft, under: draft.under.map((name) => name === was ? now : name) } : draft;
      });
    });
  const keyNow = key.trim().toUpperCase();
  const keyProblem = keyNow && !/^[A-Z][A-Z0-9]{0,9}$/.test(keyNow) ? 'A letter, then up to nine letters or digits' : undefined;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (keyProblem) return;
    let command = `todo-list-set ${shq(list.path)} ${keyNow ? `--key ${shq(keyNow)}` : '--no-key'}`;
    if (kindsOn) command += drafts.some((draft) => draft.name.trim()) ? ` --kinds ${shq(JSON.stringify(kindsOf(drafts)))}` : ' --no-kinds';
    if (await run(command)) surface.close();
  };
  // At once, so that the kinds to start from are the module's own; they are then changed and saved.
  const turnOn = async () => {
    const answer = await run<TodoList>(`todo-list-set ${shq(list.path)} --default-kinds`);
    if (!answer?.kinds) return;
    setDrafts(answer.kinds.map(draftOf));
    setKindsOn(true);
  };

  return (
    <Stack component='form' onSubmit={save} gap='md'>
      <TextInput
        label='Key'
        description={`Numbers each item added from then on, as ${keyNow || 'KEY'}-1, ${keyNow || 'KEY'}-2, and names its file so. Items there now keep their names.`}
        placeholder='None: items are not numbered'
        value={key}
        onChange={(event) => setKey(event.currentTarget.value.toUpperCase())}
        error={keyProblem}
        maw={360}
        data-autofocus
      />
      <Divider label='Kinds of item' labelPosition='left' />
      {!kindsOn
        ? (
          <Stack gap='xs' align='flex-start'>
            <Text size='sm' c='dimmed'>
              Kinds sort the items of a list, such as groups of things to do and the things in each. Each kind has a colour and an icon, and may sit under items of certain
              kinds only.
            </Text>
            <Button variant='light' leftSection={<TablerIcon name='category' size={16} />} onClick={() => void turnOn()} loading={busy}>
              Turn kinds on
            </Button>
          </Stack>
        )
        : (
          <Stack gap='sm'>
            {drafts.map((draft, index) => (
              <KindRow
                key={index}
                draft={draft}
                others={drafts.filter((_, at) => at !== index).map((other) => other.name.trim()).filter(Boolean)}
                onChange={(patch) => change(index, patch)}
                onRemove={() => setDrafts((all) => all.filter((_, at) => at !== index))}
              />
            ))}
            <Group justify='space-between'>
              <Button
                variant='subtle'
                size='xs'
                leftSection={<TablerIcon name='plus' size={14} />}
                onClick={() => setDrafts((all) => [...all, { name: '', color: 'gray', icon: '', placement: 'any', under: [], alone: true }])}
              >
                Add a kind
              </Button>
              <Text size='xs' c='dimmed'>An item&apos;s kind is checked where it sits when it is given a kind or moved under another.</Text>
            </Group>
          </Stack>
        )}
      {error && <Text size='sm' c='red'>{error}</Text>}
      <Group justify='flex-end' gap='xs'>
        <Button variant='default' onClick={surface.close} disabled={busy}>Cancel</Button>
        <Button type='submit' loading={busy} disabled={keyProblem !== undefined}>Save</Button>
      </Group>
    </Stack>
  );
}

/** One kind being edited: its name, colour and icon, a preview of it, and what it may sit under. */
function KindRow({ draft, others, onChange, onRemove }: {
  draft: Draft;
  /** The names of the list's other kinds, which it may sit under. */
  others: string[];
  onChange: (patch: Partial<Draft>) => void;
  onRemove: () => void;
}) {
  return (
    <Paper withBorder radius='sm' p='sm'>
      <Stack gap='xs'>
        <Group gap='xs' align='flex-end' wrap='wrap'>
          <TextInput size='xs' label='Name' value={draft.name} onChange={(event) => onChange({ name: event.currentTarget.value })} w={140} required />
          <Select
            size='xs'
            label='Colour'
            w={120}
            data={KIND_COLORS}
            value={draft.color}
            onChange={(color) => onChange({ color: color ?? 'gray' })}
            leftSection={<ColorSwatch color={`var(--mantine-color-${draft.color}-filled)`} size={12} />}
            renderOption={({ option }) => (
              <Group gap='xs' wrap='nowrap'>
                <ColorSwatch color={`var(--mantine-color-${option.value}-filled)`} size={12} />
                <Text size='xs'>{option.value}</Text>
              </Group>
            )}
          />
          <TextInput
            size='xs'
            label='Icon'
            description='Its name, such as folder or bug'
            w={150}
            value={draft.icon}
            onChange={(event) => onChange({ icon: event.currentTarget.value.trim().toLowerCase() })}
            leftSection={draft.icon ? <TablerIcon name={draft.icon} size={14} /> : undefined}
          />
          <KindChip
            name={draft.name.trim() || 'Kind'}
            kinds={[{ name: draft.name.trim() || 'Kind', color: draft.color, ...(draft.icon ? { icon: draft.icon } : {}) }]}
          />
          <Group style={{ flex: 1 }} justify='flex-end'>
            <Tooltip label='Remove the kind; items of it keep saying so'>
              <ActionIcon variant='subtle' color='gray' aria-label={`Remove ${draft.name}`} onClick={onRemove}>
                <TablerIcon name='trash' size={16} />
              </ActionIcon>
            </Tooltip>
          </Group>
        </Group>
        <Group gap='xs' align='flex-end' wrap='wrap'>
          <Select
            size='xs'
            label='It sits'
            w={210}
            data={PLACEMENTS}
            value={draft.placement}
            onChange={(placement) => onChange({ placement: (placement ?? 'any') as Placement })}
            allowDeselect={false}
          />
          {draft.placement === 'some' && (
            <>
              <MultiSelect
                size='xs'
                label='Kinds'
                placeholder={draft.under.length ? undefined : 'Pick one or more'}
                data={others}
                value={draft.under.filter((name) => others.includes(name))}
                onChange={(under) => onChange({ under })}
                style={{ flex: 1, minWidth: 160 }}
              />
              <Checkbox size='xs' mb={6} label='or on its own' checked={draft.alone} onChange={(event) => onChange({ alone: event.currentTarget.checked })} />
            </>
          )}
        </Group>
      </Stack>
    </Paper>
  );
}
