/**
 * What an account's new username changes in todo lists: whoever an item is given to and whoever did
 * it, on one's own lists and a group's, on the board and archived, the rest of the item kept; and
 * a deleted account's name on what it did to an item and wrote about it.
 */
import { assertEquals, assertStringIncludes } from '@std/assert';
import { createTestContext, type ShellClient } from '@ein/testing';
import type { TodoComment, TodoHistoryEntry, TodoItem, TodoList, TodoListing, TodoRenamed } from '@todo/api';

const testCtx = createTestContext({ modules: ['todo'], boot: true });

Deno.test({ name: 'todo items after a rename', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  const clients: ShellClient[] = [admin];

  try {
    const signIn = async (username: string): Promise<ShellClient> => {
      const client = await testCtx.server.createShellClient({ username, password: 'hunter2' });
      clients.push(client);
      return client;
    };
    for (const name of ['anna', 'bo']) await admin.execString(`user-create ${name} && user-passwd ${name} --new-password hunter2`);
    await admin.execString('group-create family --home && group-add-member family anna && group-add-member family bo');
    const anna = await signIn('anna');
    const bo = await signIn('bo');

    const own = (await anna.execJson<TodoList>('todo-list-create Trip')).path;
    await anna.execJson(`todo-add ${own} Passport --assignee anna`);
    const shared = (await anna.execJson<TodoList>('todo-list-create Chores --group family')).path;
    await anna.execJson(`todo-list-set ${shared} --key CHR`);
    await anna.execJson(`todo-add ${shared} Sweep --assignee anna --due 2027-03-04 --description 'Ask anna first'`); // CHR-1
    await anna.execJson(`todo-add ${shared} Dust --assignee bo`); // CHR-2
    await anna.execJson(`todo-add ${shared} Mop`); // CHR-3
    await anna.execJson('todo-done CHR-3');
    await anna.execJson('todo-archive CHR-3');

    await t.step('user-rename writes the new name in every item, and nothing else in it', async () => {
      const renamed = await admin.execJson<{ followed: string[] }>('user-rename anna anna.berg');
      assertEquals(renamed.followed, ['todo']);
      const sweep = await bo.execJson<TodoItem>('todo-item CHR-1');
      assertEquals([sweep.assignee, sweep.due, sweep.description, sweep.number], ['anna.berg', '2027-03-04', 'Ask anna first', 1]);
      assertEquals((await bo.execJson<TodoItem>('todo-item CHR-2')).assignee, 'bo');
      assertEquals((await bo.execJson<TodoItem>('todo-item CHR-3')).doneBy, 'anna.berg');

      const again = await signIn('anna.berg');
      const { items } = await again.execJson<TodoListing>('todo-items /home/anna.berg/todos/Trip');
      assertEquals(items.map((item) => [item.title, item.assignee]), [['Passport', 'anna.berg']]);
    });

    await t.step('run again it finds nothing, and a group is in no item', async () => {
      assertEquals(await admin.execJson<TodoRenamed>('renamed-todo user anna anna.berg'), { items: 0 });
      const renamed = await admin.execJson<{ followed: string[] }>('group-rename family bergs');
      assertEquals(renamed.followed, ['todo']);
      assertEquals((await bo.execJson<TodoItem>('todo-item CHR-1')).list, '/groups/bergs/todos/Chores');
    });

    await t.step('only the administrator runs it', async () => {
      assertEquals((await bo.exec('renamed-todo user bo anna.berg')).success, false);
      assertStringIncludes((await admin.exec('renamed-todo user anna')).error ?? '', 'the old name and the new one');
    });

    await t.step('what a deleted account did is said with the name it had', async () => {
      await bo.execJson('todo-set CHR-2 --due 2027-04-05');
      await bo.execJson("todo-comment CHR-2 --text 'The shelves too'");
      await admin.execString('user-delete bo');
      const steps = await admin.execJson<TodoHistoryEntry[]>('todo-history /groups/bergs/todos/Chores/CHR-2');
      assertEquals(steps.some((step) => step.what === 'edited' && step.by === 'bo'), true, JSON.stringify(steps));
      const comments = await admin.execJson<TodoComment[]>('todo-comments /groups/bergs/todos/Chores/CHR-2');
      assertEquals(comments.map((comment) => [comment.author, comment.text]), [['bo', 'The shelves too']]);
    });
  } finally {
    for (const client of clients) client.close();
  }
});
