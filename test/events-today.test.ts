/** `events-todo` with no day named looks around the day it is in EiN's time zone. */
import { assertEquals } from '@std/assert';
import { atClock, createTestContext, testInZone } from '@ein/testing';
import type { EventEntry } from '@ein/api';

const testCtx = createTestContext({ modules: ['todo'], boot: true });

testInZone(import.meta.url, 'Europe/Stockholm', 'events-todo just past midnight takes the new day', async () => {
  await testCtx.setup();
  const client = await testCtx.server.createShellClient();
  try {
    const { path } = await client.execJson<{ path: string }>('todo-list-create Garden');
    await client.execJson(`todo-add ${path} 'Water the beans' --due 2026-07-15`);
    await client.execJson(`todo-add ${path} 'Pick the peas' --due 2026-07-14`);
    const titles = await atClock(
      '2026-07-14T22:30:00Z',
      async () => (await client.execJson<EventEntry[]>('events-todo --days-ahead 0 --days-past 0')).map((entry) => entry.title),
    );
    assertEquals(titles, ['Water the beans (Garden)']);
  } finally {
    client.close();
    await testCtx.teardown();
  }
});
