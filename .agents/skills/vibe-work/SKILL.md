---
name: vibe-work
description: Use before the first edit when a person builds something live with the agent in a chat, to be shipped with `bun apps/cli/src/index.ts vibe ship`; not for a task a loop runs.
---
# Build something live with a person

## In any repository

1. Work in a worktree and branch of your own, made from the newest default branch. Never edit the person's main checkout.
2. Start the local server from that worktree on a free port and give the person the address, so they can look at any time.
3. Before the first edit read the instructions of the folder you will change and the skill for that kind of work.
4. Work in small steps and show each one. The person judges the look; do not argue it with measurements.
5. Run only the tests that cover what you changed, by name. The whole suite runs in CI.
6. Look at the result yourself before you call it done. A green check says that rules were kept, not that it looks right.
7. Show the person the result, with the pictures when there is something to see, and say in plain words what you did not check: for example the keyboard, reduced motion, an empty or failed state, another browser.
8. Commit, and run `bun apps/cli/src/index.ts vibe check --committed`. This is the same check the ship starts with.
9. Ship only when the person says so. Approving the Issue the ship prints is theirs as well: show it and wait.
10. When the person corrects you, fix it, show it again, and ship again only on their word.

## In this repository

Use the repository's own command line, `bun apps/cli/src/index.ts`, never a global one.

To ship, run `bun apps/cli/src/index.ts vibe ship --agent <claude|codex>`. It prints the Issue and stops. When the person approves that Issue, continue with the command it prints.

### Interface work

Before the first edit read:

- `.agents/skills/ui-use-library/SKILL.md`, first;
- `.agents/skills/ui-design-page/SKILL.md`, for a page or a section of the public site;
- `.agents/skills/ui-new-component/SKILL.md`, for a missing primitive.

Before you show the result, go through the list “Look at it rendered” in `.agents/skills/ui-design-page/SKILL.md`.

Take the pictures a ship asks for with your local server running, once per changed screen:

```bash
bun scripts/vinaya-checks/ui-pictures-take.ts <address>
```

Look at all of them and show them to the person. After a later interface change, run the command with no address to take the same screens again.

For a screen behind a sign-in or a dialog, take the four pictures yourself and hand them over:

```bash
bun scripts/vinaya-checks/ui-pictures-take.ts --screen "<name>" --light-phone <file> --light-desktop <file> --dark-phone <file> --dark-desktop <file>
```

For a change with nothing to see, put this line at the end of a commit message: `UI-Pictures: none, <reason>`. Tell the person the reason when you use it, and never use it to skip a visible change.

Close browser tabs and stop the server when the work is merged.
