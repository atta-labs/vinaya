# @vinaya/ui — agent instructions

This package is the component library every Vinaya web app builds from, with its global stylesheet. Every change here follows the three UI rule files at the repository root. Read all three before writing or editing any component, helper or style here:

- [`.claude/rules/ui-components.md`](../../.claude/rules/ui-components.md) — what the library holds, built on Ariakit primitives under shadcn's names and props; the states, focus line, size and name every control has. `ActivityGlyph` (one seat's agent icon, or a plain dot with its name, in one of six states), `TaskStateIcon` and `PullRequestIcon` are display components: they draw the state they are given, move only the working glyph and the running dots, and stop that motion when `animated` is false or the reader prefers reduced motion.
- [`.claude/rules/ui-theme-tokens.md`](../../.claude/rules/ui-theme-tokens.md) — colours, radii and fonts only from the CSS variables the CMS theme renders; which colour for what, and the contrast each pair needs; who may declare a variable.
- [`.claude/rules/ui-cms-theme.md`](../../.claude/rules/ui-cms-theme.md) — how the CMS theme reaches those variables, and why theme work never adds one.

How the public site looks, and which page pattern to reuse, is in [`apps/vinaya-portal/design/DESIGN.md`](../../apps/vinaya-portal/design/DESIGN.md). Read it before changing a showcase component, a frame or a material here.

A change here can alter how the public site looks. When it does, follow [`.claude/rules/ui-look-first.md`](../../.claude/rules/ui-look-first.md): look at the live site first, and at the result rendered. For a showcase component, a frame or a material, also follow the `ui-design-page` skill, [`.agents/skills/ui-design-page/SKILL.md`](../../.agents/skills/ui-design-page/SKILL.md).

Before routine UI work — before a hand-written class, a new component or a design plugin's type choices — read the `ui-use-library` skill, [`.agents/skills/ui-use-library/SKILL.md`](../../.agents/skills/ui-use-library/SKILL.md): its table names the library component and the props that express each routine need.

A status is never drawn by hand: its icon, colour and word come from `STATUS_TABLE`, through `StatusMark`. A screen never says 'none' when it could not read: `StatePanel` has a state for loading, empty, failed, not found, partly read and disconnected.

Times, durations and counts are written through `@vinaya/ui/format`, never formatted by hand.

To add a component, follow the `ui-new-component` skill, [`.agents/skills/ui-new-component/SKILL.md`](../../.agents/skills/ui-new-component/SKILL.md).

These are the same files Claude Code loads on its own for any file under `apps/vinaya-*`, `packages/ui` or `packages/cms`, so Claude Code and Codex follow one text.
