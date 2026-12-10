# @vinaya/ui — agent instructions

This package is the component library every Vinaya web app builds from, with its global stylesheet. Every change here follows the three UI rule files at the repository root. Read all three before writing or editing any component, helper or style here:

- [`.claude/rules/ui-components.md`](../../.claude/rules/ui-components.md) — what the library holds, built on Ariakit primitives under shadcn's names and props, animated with `motion`. `ActivityGlyph` (the hexagon one seat shows, with the Developer, review, security or plain-dot mark in one of six states), `TaskStateIcon` and `PullRequestIcon` are display components: they draw the state they are given, move only the working glyph and the running dots, and stop that motion when `animated` is false or the reader prefers reduced motion.
- [`.claude/rules/ui-theme-tokens.md`](../../.claude/rules/ui-theme-tokens.md) — colours, radii and fonts only from the CSS variables the CMS theme renders; who may declare a variable.
- [`.claude/rules/ui-cms-theme.md`](../../.claude/rules/ui-cms-theme.md) — how the CMS theme reaches those variables, and why theme work never adds one.

Before routine UI work — before a hand-written class, a new component or a design plugin's type choices — read the `ui-use-library` skill, [`.agents/skills/ui-use-library/SKILL.md`](../../.agents/skills/ui-use-library/SKILL.md): its table names the library component and the props that express each routine need.

To add a component, follow the `ui-new-component` skill, [`.agents/skills/ui-new-component/SKILL.md`](../../.agents/skills/ui-new-component/SKILL.md).

These are the same files Claude Code loads on its own for any file under `apps/vinaya-*`, `packages/ui` or `packages/cms`, so Claude Code and Codex follow one text.
