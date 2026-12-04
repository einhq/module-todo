/**
 * What a list turns on, through the commands: a key that numbers its items, kinds of item with
 * rules for where each sits, items under other items, comments, columns that say their stage and
 * keep the attrs the module does not read, and an item's history from the audit trail. A list
 * that turns nothing on reads as it always has.
 */
import { assertEquals, assertMatch, assertRejects } from '@std/assert';
import { createTestContext, type ShellClient } from '@ein/testing';
import type { TodoComment, TodoHistoryEntry, TodoItem, TodoList, TodoListing } from '@todo/api';

const testCtx = createTestContext({ modules: ['todo'], boot: true });

Deno.test({ name: 'todo list parts', sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await testCtx.setup();
  const admin = await testCtx.server.createShellClient();
  const clients: ShellClient[] = [admin];

  try {
    for (const name of ['dora', 'emil']) {
      await admin.execString(`user-create ${name} --title '${name[0].toUpperCase()}${name.slice(1)} Berg' && user-passwd ${name} --new-password hunter2`);
    }
    await admin.execString('group-create garden --title Garden --home && group-add-member garden dora && group-add-member garden emil');
    const signIn = async (username: string): Promise<ShellClient> => {
      const client = await testCtx.server.createShellClient({ username, password: 'hunter2' });
      clients.push(client);
      return client;
    };
    const dora = await signIn('dora');
    const emil = await signIn('emil');
    const list = (await dora.execJson<TodoList>('todo-list-create Beds --group garden')).path;
    const items = async (args = '') => (await dora.execJson<TodoListing>(`todo-items ${list} ${args}`)).items;

    await t.step('a list with no key or kinds numbers nothing and has no kinds', async () => {
      const item = await dora.execJson<TodoItem>(`todo-add ${list} 'Water the roses'`);
      assertMatch(item.path, /\/\d{4}-\d{2}-\d{2}-\d{6}\.md$/);
      assertEquals([item.number, item.ref, item.kind], [undefined, undefined, undefined]);
      await assertRejects(() => dora.execJson(`todo-add ${list} Rake --kind Item`));
      assertEquals((await dora.execJson<TodoListing>(`todo-items ${list}`)).list, { path: list, title: 'Beds', group: 'garden', open: 1, total: 1 });
    });

    await t.step('a key numbers each item added from then on, named for its number, and an item is found by it', async () => {
      await assertRejects(() => dora.execJson(`todo-list-set ${list} --key 1ab`));
      const set = await dora.execJson<TodoList>(`todo-list-set ${list} --key gdn`);
      assertEquals(set.key, 'GDN');
      const first = await dora.execJson<TodoItem>(`todo-add ${list} 'Sow the carrots'`);
      assertEquals([first.number, first.ref, first.path], [1, 'GDN-1', `${list}/GDN-1.md`]);
      assertEquals(await dora.execString(`cat ${first.path}`), '---\nnumber: 1\n---\n# Sow the carrots\n');
      // A ref alone is looked up among the caller's lists; within a list's folder, its number alone.
      assertEquals((await emil.execJson<TodoItem>('todo-item GDN-1')).title, 'Sow the carrots');
      assertEquals((await emil.execJson<TodoItem>(`cd ${list} && todo-item 1`)).title, 'Sow the carrots');
      // The one that was there before keeps working, unnumbered.
      assertEquals((await items()).map((item) => [item.title, item.ref]), [['Water the roses', undefined], ['Sow the carrots', 'GDN-1']]);
    });

    await t.step('numbers are given out once each, even to adds made at the same moment', async () => {
      const added = await Promise.all([dora, emil, dora, emil].map((client, index) => client.execJson<TodoItem>(`todo-add ${list} 'Seedling ${index}'`)));
      assertEquals(added.map((item) => item.number).sort(), [2, 3, 4, 5]);
      // A number is not given again after its item is gone.
      await dora.execString(`rm ${list}/GDN-5.md`);
      assertEquals((await dora.execJson<TodoItem>(`todo-add ${list} 'Seedling 4'`)).number, 6);
      for (const item of await items()) if (item.title.startsWith('Seedling')) await dora.execString(`rm ${item.path}`);
    });

    await t.step('a list given its key by hand goes on after the highest number its items have', async () => {
      const other = (await emil.execJson<TodoList>('todo-list-create Pond --group garden')).path;
      await emil.execString(`printf '%s\\n' '---' 'number: 7' '---' '# Clear the leaves' > ${other}/old.md`);
      await emil.execString(`attrs ${other} -s key=PND`);
      assertEquals((await emil.execJson<TodoItem>(`todo-add ${other} 'Feed the fish'`)).ref, 'PND-8');
      assertEquals((await emil.execJson<TodoItem>('todo-item PND-7')).path, `${other}/old.md`);
      await emil.execString(`rm -r ${other}`);
    });

    await t.step('an item may be given a number that is free, and the numbers handed out next come after it', async () => {
      const other = (await emil.execJson<TodoList>('todo-list-create Orchard --group garden')).path;
      await assertRejects(() => emil.execJson(`todo-add ${other} 'Prune the apple tree' --number 12`));
      await emil.execJson(`todo-list-set ${other} --key ORC`);
      assertEquals((await emil.execJson<TodoItem>(`todo-add ${other} 'Order the stakes'`)).ref, 'ORC-1');
      const pruned = await emil.execJson<TodoItem>(`todo-add ${other} 'Prune the apple tree' --number 12`);
      assertEquals([pruned.number, pruned.ref, pruned.path], [12, 'ORC-12', `${other}/ORC-12.md`]);
      // Below the last one given out, a number no item has had is free too.
      assertEquals((await dora.execJson<TodoItem>(`todo-add ${other} 'Mend the fence' --number 5`)).ref, 'ORC-5');
      assertEquals((await dora.execJson<TodoItem>(`todo-add ${other} 'Pick the pears'`)).ref, 'ORC-13');
      // A number an item has, or had before it was removed, is refused.
      for (const number of [12, 1]) await assertRejects(() => dora.execJson(`todo-add ${other} 'Again' --number ${number}`), Error, `ORC-${number} is taken`);
      await dora.execString(`rm ${other}/ORC-5.md`);
      await assertRejects(() => dora.execJson(`todo-add ${other} 'Again' --number 5`), Error, 'ORC-5 is taken: it was given out before');
      for (const number of ['0', 'x', '1.5']) await assertRejects(() => dora.execJson(`todo-add ${other} 'Nothing' --number ${number}`));
      // A number far above the rest, and the next after it.
      assertEquals((await emil.execJson<TodoItem>(`todo-add ${other} 'Plant a cherry' --number 2000`)).ref, 'ORC-2000');
      assertEquals((await emil.execJson<TodoItem>(`todo-add ${other} 'Water the cherry'`)).ref, 'ORC-2001');
      await emil.execString(`rm -r ${other}`);
    });

    await t.step('kinds are turned on with defaults, and an item of a kind is checked where it sits', async () => {
      const set = await dora.execJson<TodoList>(`todo-list-set ${list} --default-kinds`);
      assertEquals(set.kinds?.map((kind) => [kind.name, kind.under]), [['Group', []], ['Item', ['Group']]]);
      const bed = await dora.execJson<TodoItem>(`todo-add ${list} 'The herb bed' --kind group`);
      assertEquals(bed.kind, 'Group');
      const basil = await dora.execJson<TodoItem>(`todo-add ${list} 'Plant basil' --kind Item --parent ${bed.ref}`);
      assertEquals([basil.kind, basil.parent, basil.parentPath], ['Item', bed.ref, bed.path]);
      assertEquals(await dora.execString(`cat ${basil.path}`), `---\nnumber: ${basil.number}\nkind: Item\nparent: ${bed.number}\n---\n# Plant basil\n`);
      // An Item may stand on its own; a Group sits under nothing; there is no kind Tree.
      await dora.execJson(`todo-add ${list} 'Buy compost' --kind Item`);
      await assertRejects(() => dora.execJson(`todo-add ${list} 'Inner bed' --kind Group --parent ${bed.ref}`));
      await assertRejects(() => dora.execJson(`todo-add ${list} Oak --kind Tree`));
      // An Item sits only under a Group, and a Group with Items under it stays one.
      await assertRejects(() => dora.execJson(`todo-add ${list} 'Pinch the tips' --kind Item --parent ${basil.ref}`));
      await assertRejects(() => dora.execJson(`todo-set ${bed.ref} --kind Item`));
      assertEquals((await dora.execJson<TodoItem>(`todo-item ${bed.ref}`)).children, { done: 0, total: 1 });
    });

    await t.step("a list's own kinds: one that must sit under another, and the rules checked as they are set", async () => {
      await assertRejects(() => dora.execJson(`todo-list-set ${list} --kinds '[{name: A, under: [B]}]'`));
      await assertRejects(() => dora.execJson(`todo-list-set ${list} --kinds '[{name: A}, {name: a}]'`));
      const kinds = '[{name: Group, color: teal, icon: folder, under: []}, {name: Item, under: [Group]}, {name: Step, under: [Item], alone: false}]';
      const set = await dora.execJson<TodoList>(`todo-list-set ${list} --kinds '${kinds}'`);
      assertEquals(set.kinds?.map((kind) => [kind.name, kind.color, kind.alone]), [['Group', 'teal', undefined], ['Item', undefined, undefined], ['Step', undefined, false]]);
      const basil = (await items()).find((item) => item.title === 'Plant basil')!;
      await assertRejects(() => dora.execJson(`todo-add ${list} 'Water it' --kind Step`));
      const step = await dora.execJson<TodoItem>(`todo-add ${list} 'Water it' --kind Step --parent ${basil.ref}`);
      await assertRejects(() => dora.execJson(`todo-set ${step.ref} --no-parent`));
      // An item cannot sit under itself, nor under one that sits under it.
      await assertRejects(() => dora.execJson(`todo-set ${basil.ref} --kind Step --parent ${step.ref}`));
      await assertRejects(() => dora.execJson(`todo-set ${basil.ref} --parent ${basil.ref}`));
    });

    await t.step('items show what sits under them, and todo-items --parent lists just that; moving a parent leaves them', async () => {
      const bed = (await items()).find((item) => item.title === 'The herb bed')!;
      const under = (await dora.execJson<TodoListing>(`todo-items ${list} --parent ${bed.ref}`)).items.map((item) => item.title);
      assertEquals(under, ['Plant basil']);
      const basil = (await items()).find((item) => item.title === 'Plant basil')!;
      assertEquals(basil.children, { done: 0, total: 1 });
      const step = (await items()).find((item) => item.title === 'Water it')!;
      await dora.execJson(`todo-done ${step.ref}`);
      assertEquals((await items()).find((item) => item.title === 'Plant basil')?.children, { done: 1, total: 1 });
      await emil.execString(`mkdir ${list}/doing`);
      const moved = await emil.execJson<TodoItem>(`todo-move ${basil.ref} --column ${list}/doing`);
      assertEquals(moved.children, { done: 1, total: 1 });
      assertEquals((await items()).find((item) => item.title === 'Water it')?.column, `${list}/done`);
      // A parent named by its file's name, on a list with no number for it.
      const roses = (await items()).find((item) => item.title === 'Water the roses')!;
      const named = await dora.execJson<TodoItem>(`todo-set ${roses.path} --parent ${bed.ref}`);
      assertEquals(named.parentPath, bed.path);
      const fileNamed = await dora.execJson<TodoItem>(`todo-add ${list} 'Mulch the roses' --parent ${roses.path.split('/').pop()}`);
      assertEquals(fileNamed.parentPath, roses.path);
      assertEquals(fileNamed.parent, roses.path.split('/').pop());
      await dora.execString(`rm ${fileNamed.path}`);
      await dora.execJson(`todo-set ${roses.path} --no-parent`);
    });

    await t.step('a parent is archived only with what sits under it, and one that is gone leaves them with none', async () => {
      const bed = (await items()).find((item) => item.title === 'The herb bed')!;
      const basil = (await items()).find((item) => item.title === 'Plant basil')!;
      const step = (await items()).find((item) => item.title === 'Water it')!;
      const [bedDone, basilDone] = [await dora.execJson<TodoItem>(`todo-done ${bed.ref}`), await dora.execJson<TodoItem>(`todo-done ${basil.ref}`)];
      await assertRejects(() => dora.execJson(`todo-archive ${basilDone.path}`));
      const archived = await dora.execJson<TodoItem[]>(`todo-archive ${basilDone.path} ${step.path}`);
      assertEquals(archived.map((item) => item.column), [`${list}/archived`, `${list}/archived`]);
      // Still found by its ref once archived, and back on the board with todo-done --undo.
      assertEquals((await dora.execJson<TodoItem>(`todo-item ${basil.ref}`)).column, `${list}/archived`);
      await dora.execJson(`todo-done --undo ${basil.ref}`);
      await dora.execString(`rm -r ${bedDone.path}`);
      const orphan = (await items()).find((item) => item.title === 'Plant basil')!;
      assertEquals([orphan.parent, orphan.parentPath], [bed.ref, undefined]);
    });

    await t.step('front matter the module does not know is kept through its writes', async () => {
      await dora.execString(`printf '%s\\n' '---' 'due: 2026-12-01' 'estimate: 3' 'labels: [soil, spring]' '---' '# Test the soil' > ${list}/soil.md`);
      const changed = await dora.execJson<TodoItem>(`todo-set ${list}/soil.md --kind Item --assignee emil`);
      assertEquals(
        await dora.execString(`cat ${changed.path}`),
        '---\nkind: Item\ndue: 2026-12-01\nassignee: emil\nestimate: 3\nlabels:\n  - soil\n  - spring\n---\n# Test the soil\n',
      );
      // What the module does not read is handed on as it is, for the module that keeps it.
      assertEquals(changed.fields, { estimate: 3, labels: ['soil', 'spring'] });
    });

    await t.step('a comment is a file of its writer under the item, which only they change or delete', async () => {
      const basil = (await items()).find((item) => item.title === 'Plant basil')!;
      const first = await dora.execJson<TodoComment>(`todo-comment ${basil.ref} --text 'Bought **two** pots.'`);
      assertMatch(first.path, new RegExp(`^${basil.path}/comments/\\d{4}-\\d{2}-\\d{2}-\\d{6}(-\\d+)?\\.md$`));
      assertEquals([first.author, first.text, typeof first.added], ['dora', 'Bought **two** pots.', 'string']);
      const second = await emil.execJson<TodoComment>(`echo 'They are on the sill.' | todo-comment ${basil.ref}`);
      assertEquals(second.text, 'They are on the sill.');
      assertEquals((await emil.execJson<TodoComment[]>(`todo-comments ${basil.ref}`)).map((each) => [each.author, each.text]), [
        ['dora', 'Bought **two** pots.'],
        ['emil', 'They are on the sill.'],
      ]);
      assertEquals((await dora.execJson<TodoItem>(`todo-item ${basil.ref}`)).comments, 2);
      await assertRejects(() => emil.execJson(`todo-comment --edit ${first.path} --text 'Three pots.'`));
      await assertRejects(() => emil.execJson(`todo-comment --delete ${first.path}`));
      await assertRejects(() => dora.execJson(`todo-comment ${basil.ref} --text '  '`));
      const edited = await dora.execJson<TodoComment>(`todo-comment --edit ${first.path} --text 'Bought three pots.'`);
      assertEquals([edited.text, typeof edited.edited], ['Bought three pots.', 'string']);
      await emil.execJson(`todo-comment --delete ${second.path}`);
      assertEquals((await dora.execJson<TodoComment[]>(`todo-comments ${basil.ref}`)).map((each) => each.text), ['Bought three pots.']);
      // Comments go with the item between columns, and stay out of its links.
      const moved = await dora.execJson<TodoItem>(`todo-move ${basil.ref} --column ${list}/doing`);
      assertEquals([moved.comments, moved.links], [1, undefined]);
    });

    await t.step('a column may say its stage, and keeps the attrs the module does not read', async () => {
      await emil.execString(`mkdir ${list}/planned ${list}/wontdo && attrs ${list}/planned -s stage=todo -s start=manual && attrs ${list}/wontdo -s stage=done`);
      const listing = await dora.execJson<TodoListing>(`todo-items ${list}`);
      const stages = listing.columns.map((column) => [column.path.split('/').pop(), column.stage, column.attrs]);
      assertEquals(stages, [['Beds', 'todo', undefined], ['doing', 'doing', undefined], ['planned', 'todo', { start: 'manual' }], ['wontdo', 'done', undefined], [
        'done',
        'done',
        undefined,
      ]]);
      // Into a column that is done an item is done, and out of it not done.
      const compost = listing.items.find((item) => item.title === 'Buy compost')!;
      const dropped = await dora.execJson<TodoItem>(`todo-move ${compost.ref} --column ${list}/wontdo`);
      assertEquals([dropped.done, dropped.doneBy], [true, 'dora']);
      assertEquals((await dora.execJson<TodoItem>(`todo-move ${compost.ref} --column ${list}/planned`)).done, false);
      // Renaming a column keeps its other attrs.
      await dora.execString(`attrs ${list}/planned -s 'name=Planned'`);
      assertEquals((await dora.execJson<TodoListing>(`todo-items ${list}`)).columns.find((column) => column.title === 'Planned')?.attrs, { start: 'manual' });
    });

    await t.step('an item’s history says who added it, edited it and moved it between columns', async () => {
      const added = await emil.execJson<TodoItem>(`todo-add ${list} 'Net the strawberries'`);
      await dora.execJson(`todo-set ${added.ref} --due 2026-12-24`);
      await emil.execJson(`todo-move ${added.ref} --column ${list}/doing`);
      await dora.execJson(`todo-done ${added.ref}`);
      const history = await emil.execJson<TodoHistoryEntry[]>(`todo-history ${added.ref}`);
      assertEquals(history.map((entry) => [entry.by, entry.what, entry.from, entry.to]), [
        ['emil', 'added', undefined, undefined],
        ['dora', 'edited', undefined, undefined],
        ['emil', 'moved', 'Todo', 'doing'],
        ['dora', 'moved', 'doing', 'Done'],
      ]);
      // Only someone who can read the item reads its history.
      const outsider = await (async () => {
        await admin.execString("user-create finn --title 'Finn Berg' && user-passwd finn --new-password hunter2");
        return await signIn('finn');
      })();
      await assertRejects(() => outsider.execJson(`todo-history ${list}/done/${added.ref}.md`));
    });
  } finally {
    for (const client of clients) client.close();
  }
});
