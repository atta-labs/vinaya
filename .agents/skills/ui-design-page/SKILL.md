---
name: ui-design-page
description: Design, draw, mock up or build a page, section, diagram or picture for the public Vinaya site (the portal), in code, on a canvas or outside the repository. Points to the description of the site’s look and to the table of existing page patterns and their files, and gives the steps to follow, from looking at the live site to comparing side by side. Not for picking a single component; use ui-use-library for that.
---
# Design a page for the public site

Use this before any design work for `apps/vinaya-portal`: a page, a section, a diagram, a picture, a mock-up or a canvas, and before judging one.

1. Read `apps/vinaya-portal/design/DESIGN.md` in full. It holds the look, the places where 3D is used, how to read the real colours, and the table of page patterns with their files. Before changing code, read the three UI rule files too: `.claude/rules/ui-components.md`, `.claude/rules/ui-theme-tokens.md` and `.claude/rules/ui-cms-theme.md`.
2. Open the live site, https://vinaya.attalabs.dev, and the page nearest to the work. Look at it in dark and in light, from top to end. If you cannot open it, stop and say so.
3. Find what you need in the pattern table, open the file it names, and reuse that pattern. If none fits, say which one is nearest and why it does not fit.
4. Draw or write code. For code, follow the `ui-use-library` skill (`.agents/skills/ui-use-library/SKILL.md`) for each component.
5. Compare the result with the live page side by side, in dark and in light, on a wide screen and a phone, and fix what differs. For code, go through the list below.

## Look at it rendered

Run the app (`bun run --cwd apps/vinaya-portal dev`) and look at the real page. Reading the code, or a green check, is not looking.

| Look at | How |
| --- | --- |
| Both colour schemes | The switch in the top bar |
| The three materials, in each scheme: titanium, brushed aluminium, flat | The switch in the footer. In flat, every surface must still stand apart |
| A wide screen and a phone, about 1440 and 375 wide | Nothing spills sideways; no word is cut |
| The whole scroll | Pinned and playing sections: at the start, in the middle, at the end |
| The keyboard alone | Tab through: the focus is always visible, in both schemes, and in a sensible order |
| Reduced motion | The system's setting on: everything holds still, and is finished |
| Every state you added | Hover, focus, chosen, disabled, empty, failed |
| Contrast of any new pair | The console snippet under Contrast in `.claude/rules/ui-theme-tokens.md` |

Put the material and the scheme back as you found them: the pick stays in that browser.

Report which pages you looked at and in which schemes, which patterns you reused and from which files, what still differs from the live site, and anything you could not check. When you hand part of the work to another agent, put these steps in its task.
