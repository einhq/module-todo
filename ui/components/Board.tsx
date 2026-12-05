import { Badge, Box, Group, Text } from '@mantine/core';
import type { DraggableLocation, DroppableProvided } from '@hello-pangea/dnd';
import { ScrollBox } from '@ein/ui/components';
import { usePhone } from '@ein/ui/hooks';
import { type CSSProperties, type ReactNode, useState } from 'react';

/**
 * The board: all of the page under the bar, on the page's own ground as the open tab is, its columns side by side sharing its width and filling
 * its height, sideways when they do not fit; on a phone stacked, the board scrolling down as one,
 * leaving `footRoom` under its end for what floats at the screen's foot.
 */
export function BoardScroller({ footRoom = 0, children }: { footRoom?: number; children: ReactNode }) {
  const phone = usePhone();
  return (
    <Box
      h='100%'
      style={phone ? { overflowY: 'auto', paddingBottom: footRoom } : { display: 'flex', alignItems: 'stretch', overflowX: 'auto', overflowY: 'hidden' }}
    >
      {children}
    </Box>
  );
}

/** The line between two columns, and between rows that a line parts. */
export const COLUMN_RULE = '1px solid var(--mantine-color-default-border)';

/**
 * A column: its heading — the title and how many cards it holds (`count`, a number or words such as
 * "3 of 7"), then at the right `edit` (shown on a desktop while the heading is hovered or what `edit`
 * opens is open, `editing`, its room kept meanwhile so nothing shifts) and `controls` after it — a
 * line under it short of the column's edges, its cards, and a `footer` under them. It is ruled off
 * from the column before it (`index`). Side by side the columns share the board's width, none
 * narrower than `minWidth` and none wider for what is in it (a card dropped in leaves every column as
 * wide as it was). On a phone a column is no frame: its rows and footer alone, the columns one list,
 * which the rows' boxes and spinners say the stage of; `headed` keeps its heading there, above them.
 */
export function ColumnFrame({ index, title, count, edit, editing, controls, footer, minWidth = 260, headed, children }: {
  index: number;
  title: string;
  count: ReactNode;
  edit?: ReactNode;
  editing?: boolean;
  controls?: ReactNode;
  footer?: ReactNode;
  minWidth?: number;
  headed?: boolean;
  children: ReactNode;
}) {
  const phone = usePhone();
  const [hovered, setHovered] = useState(false);
  const editShown = hovered || editing;
  if (phone) {
    return (
      <>
        {headed && (
          <Group gap={6} wrap='nowrap' px='sm' pt={index === 0 ? 'sm' : 'lg'} pb={8}>
            <Text fw={600} size='md' truncate style={{ minWidth: 0 }}>{title}</Text>
            <ColumnCount count={count} />
            <Box style={{ flex: 1 }} />
            {controls}
          </Group>
        )}
        {children}
        {footer}
      </>
    );
  }
  return (
    <Box style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: `1 0 ${minWidth}px`, minWidth: 0, ...(index === 0 ? {} : { borderLeft: COLUMN_RULE }) }}>
      <Group gap={6} wrap='nowrap' px='sm' py={14} style={{ flex: 'none' }} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
        <Text fw={600} size='md' truncate style={{ minWidth: 0 }}>{title}</Text>
        <ColumnCount count={count} />
        <Box style={{ flex: 1 }} />
        {edit && <Box style={{ display: 'flex', opacity: editShown ? 1 : 0, pointerEvents: editShown ? undefined : 'none', transition: 'opacity 120ms ease' }}>{edit}</Box>}
        {controls}
      </Group>
      <Box mx='sm' style={{ flex: 'none', borderBottom: COLUMN_RULE }} />
      {children}
      {footer && <Box px={8} pb={8} style={{ flex: 'none' }}>{footer}</Box>}
    </Box>
  );
}

/** How many cards a column holds, beside its title. */
function ColumnCount({ count }: { count: ReactNode }) {
  return <Badge size='md' variant='light' color='gray' radius='sm' tt='none' style={{ flex: 'none' }}>{count}</Badge>;
}

/**
 * A column's cards, the drop target `droppable` gives them: side by side a box that takes what the
 * heading and footer leave and scrolls with the app's own scrollbar over its edge, which takes no
 * width and so reflows nothing as it comes and goes; stacked on a phone, as tall as its rows, edge to
 * edge. Without `droppable` it is that box alone, for a column whose drop targets are parts of it.
 */
export function ColumnCards({ droppable, children }: { droppable?: DroppableProvided; children: ReactNode }) {
  const phone = usePhone();
  const style: CSSProperties = { position: 'relative', ...(phone ? {} : { padding: 8 }) };
  if (phone) return <div ref={droppable?.innerRef} {...droppable?.droppableProps} style={style}>{children}</div>;
  return (
    <ScrollBox frameStyle={{ flex: 1, minHeight: 0 }} viewportRef={droppable?.innerRef} {...droppable?.droppableProps} style={style}>
      {children}
    </ScrollBox>
  );
}

/** Where a dragged card would land: its column, and the top and height of its frame there. */
export type Landing = { column: string; top: number; height: number; inset: number };

/**
 * The space under each card on a board; none under a phone's rows, which a line parts. It is the
 * draggable's own padding rather than the column's gap, so that the room a drag opens, which is the
 * draggable's height, has it under the card too.
 */
export const CARD_SPACE = 14;
export const cardSpace = (phone: boolean): number => phone ? 0 : CARD_SPACE;

/**
 * Where the card `draggableId` would land at `destination`, measured from the board as it is drawn:
 * under the column's padding and the cards before that place, as tall as the card without the space
 * under it, as wide as the column's padding leaves. Undefined when it is over no column.
 */
export const landingOf = (draggableId: string, destination: DraggableLocation | null | undefined): Landing | null => {
  if (!destination) return null;
  const dragged = document.querySelector<HTMLElement>(`[data-rfd-draggable-id="${CSS.escape(draggableId)}"]`);
  const column = document.querySelector<HTMLElement>(`[data-rfd-droppable-id="${CSS.escape(destination.droppableId)}"]`);
  if (!dragged || !column) return null;
  const style = getComputedStyle(column);
  const others = [...column.querySelectorAll<HTMLElement>(':scope > [data-rfd-draggable-id]')].filter((each) => each !== dragged);
  let top = parseFloat(style.paddingTop) || 0;
  for (const each of others.slice(0, destination.index)) top += each.getBoundingClientRect().height;
  const space = parseFloat(getComputedStyle(dragged).paddingBottom) || 0;
  return { column: destination.droppableId, top, height: dragged.getBoundingClientRect().height - space, inset: parseFloat(style.paddingLeft) || 0 };
};

/** A dashed frame the size of a dragged card where it would land. */
export function LandingFrame({ landing }: { landing: Landing }) {
  return (
    <Box
      aria-hidden
      style={{
        position: 'absolute',
        top: landing.top,
        left: landing.inset,
        right: landing.inset,
        height: landing.height,
        boxSizing: 'border-box',
        border: '2px dashed var(--mantine-color-dimmed)',
        borderRadius: 'var(--mantine-radius-sm)',
        pointerEvents: 'none',
      }}
    />
  );
}
