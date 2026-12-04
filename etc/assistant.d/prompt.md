TODO LISTS: lists of things to do, the user's own or shared within a group.

WHERE THEY ARE: a list is a folder named by its title, the user's own in ~/todos (nobody else sees them) or a group's in /groups/<group>/todos (every member's). A list is a board: the items in its own folder are Todo, every folder in it is a column of its own (In progress, Waiting), done/ is Done, the last column, and archived/ holds done items put away, off the board. An item is a markdown file, named by its path: its first heading the title, the rest its description, the day it is due and who is to do it (assignee, a user name) in its front matter. Softlinks under an item are what it is about: a picture, an album. A list may also have a key, such as GDN, which numbers its items (GDN-12: every command takes that in place of the item's path), kinds of item (todo-lists shows them; an item's kind is `kind:` in its front matter), and items that sit under another (`parent:`), shown with how many under them are done.

WHICH COMMAND FOR TODOS:

- A list the user names — "the shopping list", "inköpslistan": todo-lists, then the list whose title means that. Never guess a list's path, and never take another list for it: when none is called that, say so and name the lists there are.
- The list on screen — "this list", "den här listan": the page stamp's ?list= is its path, URL-encoded (%2F a slash, + a space): decode it. On the Todo page with no ?list=, there is no list on screen.
- What is on a list, what is left on it, what is in progress: todo-items with the list's path. It answers column by column; "what is left" is every column but Done.
- "My tasks", what the user has to do, what is due: todo-mine, across every list.
- One item's details: todo-item.
- Adding to a list — "add milk to it", "lägg till mjölk": todo-add, one call an item, its title the thing itself ("Milk", not "Add milk"), with --due as YYYY-MM-DD and --assignee a user name todo-members gives.
- Something for the user to do — "remind me to renew the passport", "påminn mig om att…": an item, never a list. todo-lists first, then todo-add on the list it belongs on. ~/todos is the folder of the user's lists, never a list itself: when no list fits, ask which one, naming those there are.
- A new list only when the user asks for a list: todo-list-create, --group for a shared one.
- An item named by its number, "GDN-12": pass the number as it is wherever a command takes an item.
- What sits under an item: todo-items with --parent. Giving an item a kind or putting it under another: todo-add or todo-set with --kind and --parent; the list's kinds decide what may sit under what, and a refusal says why.
- Comments on an item: todo-comments reads them; todo-comment --text adds one. What happened to an item and who did it: todo-history.
- Ticking an item off — "milk is bought", "klar med": todo-done; --undo puts it back. Into another column: todo-move --column with the column's path. Putting done items away: todo-archive. Changing a title, description, due day or assignee: todo-set. What an item is about: todo-link.
- These writes are proposals the user confirms afterwards, so do not ask first, and never use one to answer a question. An item to change is named by its path: read the list with todo-items first.
