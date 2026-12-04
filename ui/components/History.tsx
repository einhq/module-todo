import { Box, Button, Collapse, Stack, Text } from '@mantine/core';
import { TablerIcon } from '@ein/ui/components';
import { useCommand } from '@ein/ui/hooks';
import { formatDateTime, shq } from '@ein/ui/lib';
import { useState } from 'react';
import type { TodoHistoryEntry, TodoMember } from '../../lib/api.ts';

/** What a step of an item's history says, after who did it. */
const stepText = (entry: TodoHistoryEntry): string => {
  if (entry.what === 'moved') return `moved it from ${entry.from} to ${entry.to}`;
  if (entry.what === 'renamed') return `renamed its file from ${entry.from} to ${entry.to}`;
  return entry.what === 'added' ? 'added it' : 'changed it';
};

/** The item's history, folded under a button; read only once it is opened. */
export function History({ path, members }: { path: string; members: TodoMember[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Stack gap={6}>
      <Box>
        <Button
          variant='subtle'
          size='compact-xs'
          color='gray'
          leftSection={<TablerIcon name='history' size={12} />}
          rightSection={<TablerIcon name='chevron-down' size={12} style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform 120ms ease' }} />}
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          History
        </Button>
      </Box>
      <Collapse expanded={open}>{open && <HistorySteps path={path} members={members} />}</Collapse>
    </Stack>
  );
}

/** Each step of an item's history, oldest first: when, who, called by their name where they share the list, and what they did. */
function HistorySteps({ path, members }: { path: string; members: TodoMember[] }) {
  const history = useCommand<TodoHistoryEntry[]>(`todo-history ${shq(path)}`);
  if (history.loading && !history.data) return <Text size='xs' c='dimmed'>Reading its history…</Text>;
  if (history.error) return <Text size='xs' c='red'>{history.error.message}</Text>;
  const steps = history.data ?? [];
  if (steps.length === 0) return <Text size='xs' c='dimmed'>Nothing is recorded of it.</Text>;
  return (
    <Stack gap={2} pl='xs'>
      {steps.map((step, index) => (
        <Text key={index} size='xs'>
          <Text span inherit c='dimmed'>{formatDateTime(step.at)}</Text> {members.find((member) => member.username === step.by)?.name ?? step.by ?? 'Someone'} {stepText(step)}
        </Text>
      ))}
    </Stack>
  );
}
