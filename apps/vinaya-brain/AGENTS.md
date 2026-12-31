# Vinaya Brain — agent instructions

## What the Brain is

The Brain's own specs say what it is and does, and every change here keeps them true:

- [`specs/brain.md`](specs/brain.md) — the app: its screens, its stack, where it runs, and what it reads: the Log, and one public configuration file from GitHub.
- [`specs/mission-control.md`](specs/mission-control.md) — Mission Control: its states, the silence rules, the glyphs and icons, the row, the feed, the drawer, the task page, and how events reach the page.
- [`specs/statistics.md`](specs/statistics.md) — Statistics: the board, its filters and states, one answer opened, where the figures come from, and its endpoint.

## UI rules

Every UI change in this app follows three rule files at the repository root. Read all three before writing or editing any component, page, style or icon here:

- [`.claude/rules/ui-components.md`](../../.claude/rules/ui-components.md) — components live in the shared library, `@vinaya/ui` under [`packages/ui`](../../packages/ui), built on Ariakit primitives under shadcn's names and props, animated with `motion`; app code never renders raw interactive HTML; a missing component is added to the library.
- [`.claude/rules/ui-theme-tokens.md`](../../.claude/rules/ui-theme-tokens.md) — colours, radii and fonts only from the CSS variables the CMS theme renders; no palette classes or colour literals; inline styles only for runtime values; the four places icons come from.
- [`.claude/rules/ui-cms-theme.md`](../../.claude/rules/ui-cms-theme.md) — how the CMS theme reaches those variables, and why theme work never adds one.

Before routine UI work — before a hand-written class, a new component or a design plugin's type choices — read the `ui-use-library` skill, [`.agents/skills/ui-use-library/SKILL.md`](../../.agents/skills/ui-use-library/SKILL.md): its table names the library component and the props that express each routine need.

To add a component to the library, follow the `ui-new-component` skill, [`.agents/skills/ui-new-component/SKILL.md`](../../.agents/skills/ui-new-component/SKILL.md).

These are the same files Claude Code loads on its own for any file under `apps/vinaya-*`, `packages/ui` or `packages/cms`, so Claude Code and Codex follow one text.

The component library is not in this app: every component, the shared layout and typography pieces, the class helper, the colour-scheme and theme helpers, the web shell the root layout renders through and the global stylesheet live in the shared UI package, `@vinaya/ui` under [`packages/ui`](../../packages/ui). Mission Control's board, drawer, terminal and task page live there too, because the landing page renders them as well; their data (the wire format, the picture and the mock engine) is its own package, `@vinaya/mission-control` under [`packages/mission-control`](../../packages/mission-control). Statistics' board, opened answer, states and question list live there as well, and their data is `@vinaya/statistics` under [`packages/statistics`](../../packages/statistics). Vinaya Brain's shell, header and not-built-yet page live there too (`packages/ui/src/brain`), because the site's live Brain is drawn with them. This app keeps only what fills them — the header's screens, repositories and page address (`src/ui/header`) —, the wrappers that feed those components its live connection, task page links and terminal endpoint, and its stylesheet, `src/ui/styles/brain.css`, which imports the package's `@vinaya/ui/styles/globals.css` and is the one stylesheet the root layout imports.

The Sanity client, the product, branding and theme queries and the theme's renderer are not in this app: they live in the shared CMS package, `@vinaya/cms` under [`packages/cms`](../../packages/cms). The Brain's one CMS read is `getBrainCms()` in `src/lib/brain-cms.ts`, under the `vinayaStudio` product key; the root layout is dynamic, so the theme is read on every request, and when the CMS cannot be reached the page renders unthemed, with no fallback values.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
