/**
 * Changes to one list's items by several sessions at the same moment, through the commands: each is
 * made on what the one before it left, so none empties an item or undoes another's change, and a
 * board is never read with an item half written. On the memory store, and on PostgreSQL when
 * EIN_TEST_PG is set.
 */
import { assertEquals, assertRejects } from '@std/assert';
import { createTestContext, pgTest, pgTestContext, type ShellClient, SystemTestHarness } from '@ein/testing';
import type { TodoComment, TodoItem, TodoList, TodoListing } from '@todo/api';

const SESSIONS = 6;

const steps = async (t: Deno.TestContext, signIn: () => Promise<ShellClient>): Promise<void> => {
  const shells: ShellClient[] = [];
  for (let i = 0; i < SESSIONS; i++) shells.push(await signIn());
  const [shell] = shells;
  /** `command` run `times` times by every session, all of them at once: `command` is given the session and the time. */
  const together = async (times: number, command: (session: number, time: number) => string): Promise<void> => {
    await Promise.all(shells.map(async (each, session) => {
      for (let time = 0; time < times; time++) await each.execJson(command(session, time));
    }));
  };

  try {
    const list = (await shell.execJson<TodoList>('todo-list-create Beds')).path;
    await shell.execJson(`todo-list-set ${list} --key BED --default-kinds`);
    await shell.execString(`mkdir ${list}/Doing`);
    const items = async () => (await shell.execJson<TodoListing>(`todo-items ${list}`)).items;
    await shell.execJson(`todo-add ${list} 'Sow the carrots' --kind Item --description 'In two rows'`);
    await shell.execJson(`todo-add ${list} 'Water the roses'`);
    const carrots = async () => {
      const { title, kind, description, number } = await shell.execJson<TodoItem>('todo-item BED-1');
      return { title, kind, description, number };
    };
    const whole = { title: 'Sow the carrots', kind: 'Item', description: 'In two rows', number: 1 };

    await t.step('an item moved to and fro by all of them says what it did, and no move fails', async () => {
      await together(8, (session, time) => `todo-move BED-1 --column ${(session + time) % 2 ? list : `${list}/Doing`}`);
      assertEquals(await carrots(), whole);
      assertEquals((await items()).map((item) => item.ref).sort(), ['BED-1', 'BED-2']);
    });

    await t.step('moves within a column, which can number it anew, keep every item and an order of its own for each', async () => {
      await shell.execJson(`todo-move BED-1 --column ${list}`);
      await together(6, (session, time) => `todo-move BED-${1 + session % 2} --column ${list} ${time % 2 ? '--before' : '--after'} BED-${2 - session % 2}`);
      assertEquals(await carrots(), whole);
      const orders = (await items()).filter((item) => item.column === list).map((item) => item.order);
      assertEquals([orders.length, new Set(orders).size], [2, 2]);
    });

    await t.step('different fields changed at once are all kept', async () => {
      const changes = ["--title 'Sow the beets'", '--due 2027-04-12', '--assignee admin', '--kind Group', "--description 'In three rows'"];
      await Promise.all(changes.map((change, session) => shells[session].execJson(`todo-set BED-2 ${change}`)));
      const { title, due, assignee, kind, description, number } = await shell.execJson<TodoItem>('todo-item BED-2');
      assertEquals({ title, due, assignee, kind, description, number }, {
        title: 'Sow the beets',
        due: '2027-04-12',
        assignee: 'admin',
        kind: 'Group',
        description: 'In three rows',
        number: 2,
      });
    });

    await t.step('a board read while its items are written shows each of them whole', async () => {
      let writing = true;
      const seen = new Set<string>();
      const reading = (async () => {
        while (writing) for (const item of await items()) seen.add(`${item.number} ${item.title} ${item.kind}`);
      })();
      try {
        await Promise.all(
          shells.slice(1).map(async (each, session) => {
            for (let time = 0; time < 8; time++) await each.execJson(`todo-set BED-1 --due 2027-05-${10 + session + time}`);
          }),
        );
      } finally {
        writing = false;
        await reading;
      }
      assertEquals([...seen].sort(), ['1 Sow the carrots Item', '2 Sow the beets Group']);
    });

    await t.step('comments made while their item is moved are all there', async () => {
      await together(
        3,
        (session, time) => session % 2 ? `todo-comment BED-1 --text 'Row ${session}.${time}'` : `todo-move BED-1 --column ${time % 2 ? list : `${list}/Doing`}`,
      );
      const comments = await shell.execJson<TodoComment[]>('todo-comments BED-1');
      assertEquals(comments.map((comment) => comment.text).sort(), [1, 3, 5].flatMap((session) => [0, 1, 2].map((time) => `Row ${session}.${time}`)));
      assertEquals(await carrots(), whole);
    });

    await t.step("the path of an item named for its number names it in whichever column it is now, and another's name does not", async () => {
      await shell.execJson(`todo-move BED-1 --column ${list}/Doing`);
      await shell.execJson(`todo-move BED-1 --column ${list}/done`);
      assertEquals((await shell.execJson<TodoItem>(`todo-item ${list}/Doing/BED-1.md`)).path, `${list}/done/BED-1.md`);
      assertEquals((await shell.execJson<TodoItem>(`todo-move ${list}/Doing/BED-1.md --column ${list}`)).path, `${list}/BED-1.md`);
      await shell.execString(`echo '# Rake the leaves' > ${list}/rake.md`);
      await assertRejects(() => shell.execJson(`todo-item ${list}/Doing/rake.md`), Error, 'no such item');
      await assertRejects(() => shell.execJson(`todo-item ${list}/Doing/BED-9.md`), Error, 'no such item');
    });
  } finally {
    for (const each of shells) each.close();
  }
};

Deno.test({ name: 'todo changes at once', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const testCtx = createTestContext({ modules: ['todo'], boot: true });
  await testCtx.setup();
  try {
    await steps(t, () => testCtx.server.createShellClient());
  } finally {
    await testCtx.teardown();
  }
});

pgTest('todo changes at once on PostgreSQL', async (t) => {
  const ctx = pgTestContext();
  const harness = new SystemTestHarness({ ssh: false, modules: ['todo'], pg: { pool: ctx.pool, prefix: ctx.prefix } });
  try {
    await harness.start();
    await steps(t, () => harness.createShellClient());
  } finally {
    await harness.stop();
    await ctx.teardown();
  }
});
