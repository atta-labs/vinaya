# Vinaya portal — agent instructions

## Design: start here

Any design or UI work for this site, in code, on a canvas or as a drawing made outside the repository, starts by reading [`design/DESIGN.md`](design/DESIGN.md). It says how the site looks, which page patterns exist and in which file, where 3D is used, and the steps to follow, the first of which is looking at the live site. An agent you hand design work to needs the same instruction in its task.

Two more files hold that start. Read both before designing, drawing or building anything for the site:

- [`.claude/rules/ui-look-first.md`](../../.claude/rules/ui-look-first.md) — the rule: look at the live site first, reuse a listed pattern, and look at the result rendered.
- [`.agents/skills/ui-design-page/SKILL.md`](../../.agents/skills/ui-design-page/SKILL.md) — the `ui-design-page` skill: the steps for a page, a section, a diagram or a picture, and the list of what to look at rendered.

For design work handed to a helper, Claude Code has the `portal-designer` agent, which starts with three skills loaded. Any other agent starts by reading the same three skills, in this order: `ui-design-page`, `ui-use-library`, `ui-new-component`. The last two are linked below.

## When a merge reaches the site

A push to `main` deploys nothing by itself. The job `.github/workflows/site-publish.yml` pushes the branch `site`, which Vercel builds as the public site, when a file the site is built from changed since the commit the site shows: a visible file (below), a file the site's code imports directly or through others, or the root's lockfile or build configuration. Never push `site` by hand: what it holds is published without review, and only a GitHub ruleset, kept outside the repository, can stop such a push. Any other merge deploys nothing.

A publication that Vercel refuses, cancels, fails or leaves without an end is tried again by the next merge and once an hour. The first one opens an Issue labelled `site-publish-failed` with the commit and Vercel's words; the publication that succeeds is noted there, and closing it is a person's act. When the Issue says Vercel made a preview, the Vercel project's production branch is not `site`.

To publish the newest commit of `main` by hand, whatever changed:

```
gh workflow run site-publish.yml
```

## Previews

A push to a pull request's branch deploys nothing. The job `.github/workflows/site-preview.yml` starts a preview of the newest commit when the pull request is not a draft, comes from this repository and changes a visible file: one below `apps/vinaya-portal/src`, `apps/vinaya-portal/public` or the `src` folder of `@vinaya/cms`, `configuration`, `mission-control`, `mission-control-reading`, `statistics`, `statistics-reading` or `ui`; this app's `next.config.ts`, `package.json`, `postcss.config.js`, `tsconfig.json` or `vercel.json`; or the command list and the configuration keys the documentation prints. Tests, fixtures (also `src/process/fixtures`), scripts and notes for agents do not count, and neither does any other harness file, also one whose sentences or figures a live page shows.

A later push gives a new preview only when the content, name or presence of a visible file differs from the last one; bringing in `main` alone gives none. The address is in one comment on the pull request, with the commit it shows. The next preview changes that comment. The job never turns a pull request red: when there is no preview or no comment, its run carries a warning that says why. When Vercel skips or cancels the deployment, the warning gives Vercel's own words, such as `Vercel says: Skipped - Not affected`.

To start one by hand, also for a draft, for a change that is not visible or again for the same commit:

```
gh workflow run site-preview.yml -f pull_request=<number>
```

## UI rules

Every UI change in this app follows three rule files at the repository root. Read all three before writing or editing any component, page, style or icon here:

- [`.claude/rules/ui-components.md`](../../.claude/rules/ui-components.md) — components live in the shared library, `@vinaya/ui` under [`packages/ui`](../../packages/ui), built on Ariakit primitives under shadcn's names and props, animated with `motion`; app code never renders raw interactive HTML; a missing component is added to the library; the states, focus line, size and name every control has; what the check does not see.
- [`.claude/rules/ui-theme-tokens.md`](../../.claude/rules/ui-theme-tokens.md) — colours, radii and fonts only from the CSS variables the CMS theme renders; which colour for what, the contrast each pair needs and how to measure it; no palette classes or colour literals; inline styles only for runtime values; the four places icons come from.
- [`.claude/rules/ui-cms-theme.md`](../../.claude/rules/ui-cms-theme.md) — how the CMS theme reaches those variables, and why theme work never adds one.

Before routine UI work — before a hand-written class, a new component or a design plugin's type choices — read the `ui-use-library` skill, [`.agents/skills/ui-use-library/SKILL.md`](../../.agents/skills/ui-use-library/SKILL.md): its table names the library component and the props that express each routine need.

To add a component to the library, follow the `ui-new-component` skill, [`.agents/skills/ui-new-component/SKILL.md`](../../.agents/skills/ui-new-component/SKILL.md).

These are the same files Claude Code loads on its own for any file under `apps/vinaya-*`, `packages/ui` or `packages/cms`, so Claude Code and Codex follow one text.

The component library is not in this app: every component, the shared layout and typography pieces, the class helper, the colour-scheme and theme helpers, the preview-theme listener, the web shell the root layout renders through and the global stylesheet live in the shared UI package, `@vinaya/ui` under [`packages/ui`](../../packages/ui), which every Vinaya web app imports. The live Brain at `/live` (`src/app/live`) stands outside the site's bar and footer: it is the Brain's own shell, header, board, task page and Statistics from `@vinaya/ui`, fed the picture and the figures `src/lib/live` reads from the Log of Vinaya's own repository. Its header names four of the Brain's five screens, all but Configuration; one not built yet is marked "Soon" and is no link. The header's live hexagon and the hexagon of the site's "Live" link follow one rule, `liveStatusOf` in `src/lib/live/status.ts`; a reading that began at the newest records is no notice on the board and does not grey the hexagon. This app keeps only its own chrome — the top bar (`src/ui/topbar`); the footer is the shared `VinayaFooter` from `@vinaya/ui` (`packages/ui/src/footer`), which the Brain renders too, and the CMS logo is read through `@vinaya/cms/logo` — and its site stylesheet, `src/ui/styles/site.css`, which imports the package's `@vinaya/ui/styles/globals.css` and is the one stylesheet the root layout imports.

The Sanity client, the product, branding and theme queries and the theme's renderer are not in this app: they live in the shared CMS package, `@vinaya/cms` under [`packages/cms`](../../packages/cms), which every Vinaya web app imports. A query that reads only this app's own content stays here and builds its client with `createProductClient` from that package.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
