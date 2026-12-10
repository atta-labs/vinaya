---
name: ui-use-library
description: Before routine UI work in a Vinaya web app or the shared UI package — before writing a hand-written class, a new component or a design plugin's type choices — find the @vinaya/ui component and the prop that already express the need, from one table of needs.
---
# Use the library before writing UI

Read this before any routine UI work under `apps/vinaya-*` or `packages/ui`: a page, a section, a card, a label, a status, a piece of text. Read it before three things in particular:

- **a hand-written class** — a Tailwind class that sets a size, a tracking, a leading, a radius, a spacing or a colour on text or a surface;
- **a new component** — a component in an app's `src/ui`, a page's `_components`, or the library itself;
- **a design plugin's type choices** — a design or review plugin that proposes its own font sizes, weights, colours or spacing.

Each of those is usually a need the library already meets. The library is `@vinaya/ui`, under `packages/ui/src`; `packages/ui/src/components/index.ts` lists every component it exports. The table below names, for each routine need, the component that expresses it and the one or two props that carry the design. The component's own file holds the rest of its props; read it before using it.

This skill applies the three UI rule files at the repository root; it does not replace them:

- `.claude/rules/ui-components.md` — components live in the library, app code never renders raw interactive HTML, a missing component is added to the library.
- `.claude/rules/ui-theme-tokens.md` — colours, radii and fonts only from the theme's variables.
- `.claude/rules/ui-cms-theme.md` — how the CMS theme reaches those variables.

## Need → component

Use the component and set the look through its props. Tailwind classes at the call site are for layout only — grid, gap, margin, width, position.

| Need | Component | Props that carry the design | File |
| --- | --- | --- | --- |
| Page header: the page's eyebrow, title, faded second line and intro | `ShowcaseHead` inside `ShowcasePage` | `eyebrow`, `title`, `line` (the intro is its children) | `packages/ui/src/components/showcase.tsx` |
| Section header: a section's eyebrow, big title and line over what it shows | `ShowcaseHeading` | `eyebrow`, `eyebrowTone`, `title`, `line` | `packages/ui/src/components/showcase.tsx` |
| Demo window: a window of the app, drawn on a page | `ChromeFrame` | `variant='window'` | `packages/ui/src/components/chrome-frame.tsx` |
| Demo laid on a framed panel, one piece over another | `ShowcasePanel`, `ShowcasePiece`, `ShowcaseElement` | `colors` on the panel; `front`, `height` on a piece | `packages/ui/src/components/showcase.tsx` |
| Status badge: a state with its dot | `Badge` | `variant='status'`, `tone` | `packages/ui/src/components/badge.tsx` |
| Tag or identifier | `Badge` | `variant='label'` or `variant='code'` | `packages/ui/src/components/badge.tsx` |
| In-place swap: content that replaces other content without moving the box | `FadeSwap` | `swapKey` | `packages/ui/src/components/fade-swap.tsx` |
| Small label: the word above a title, a column or a group | `Text` | `variant='eyebrow'`, `tone` | `packages/ui/src/components/typography/text.tsx` |
| Body text | `Text` | `size`, `tone` | `packages/ui/src/components/typography/text.tsx` |
| The paragraph under a title | `Text` | `variant='lead'` | `packages/ui/src/components/typography/text.tsx` |
| A large figure or statistic | `Text` | `variant='figure'` or `variant='stat'` | `packages/ui/src/components/typography/text.tsx` |
| Heading text | `Heading` | `level`, `variant` | `packages/ui/src/components/typography/heading.tsx` |
| A surface that groups content, with a title | `Card`, `CardHeader`, `CardTitle`, `CardContent` | — (parts, as shadcn names them) | `packages/ui/src/components/card.tsx` |
| An action | `Button` | `variant`, `size` | `packages/ui/src/components/button.tsx` |

`Text` and `Heading` take the type props listed in `.claude/rules/ui-components.md` (`variant`, `size`, `weight`, `family`, `tone`, `leading`, `tracking`, `caps`, `italic`); pick from the values their props types declare, never a class. The portal's `/system` gallery (`apps/vinaya-portal/src/process/system`) shows the tokens, badges, eyebrows and cards above as they render.

`packages/ui/src/skill-table.test.ts` reads every component this table names and fails when one is not exported from the package, so a renamed or removed component fails CI here before it misleads anyone.

## What the check refuses

The `atta-labs/ui-rules` check refuses an arbitrary type size, tracking, leading, radius or spacing value written as a class (`text-[…]`, `tracking-[…]`, `leading-[…]`, `rounded-[…]`, a spacing utility with `[…]`). Existing ones are counted in its baseline, `scripts/vinaya-checks/ui-rules.baseline.json`: a file's count may stay or fall, never rise. Each refusal carries a recovery prompt: for a type size, tracking or leading it names the `Text` or `Heading` prop to use instead, and the table above says which component carries that prop; for a radius or spacing it names a class from the theme's scale. Lower a count when an edit touches the line; never raise the baseline to let a new class through.

## When to use `ui-new-component` instead

Stop and follow the `ui-new-component` skill (`.agents/skills/ui-new-component/SKILL.md`) only when the page needs a **primitive the library truly lacks** — a control with its own behaviour, such as a checkbox, an accordion or a hover card, absent from `packages/ui/src/components/index.ts` under its shadcn name.

Never for a **composite** the app can build from library parts: a banner, a rail, a choice card, a hero, a feature row. Compose it in the app from the components in the table (`Card`, `Text`, `Heading`, `Badge`, `Button`), with layout classes only.

## Before you finish

- Every visible piece of text goes through `Text` or `Heading`, set by props.
- Every label, status, header and demo window is the component the table names.
- No new class sets a size, tracking, leading, radius, spacing or colour that a prop already carries.
