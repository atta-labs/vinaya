---
name: ui-use-library
description: Before routine UI work in a Vinaya web app or the shared UI package — before writing a hand-written class, a new component or a design plugin's type choices — find the @vinaya/ui component and the prop that already express the need, from one table of needs.
---
# Use the library before writing UI

Read this before any routine UI work under `apps/vinaya-*` or `packages/ui`: a page, a section, a card, a label, a status, a piece of text. Read it before three things in particular:

- **a hand-written class** — a Tailwind class that sets a size, a tracking, a leading, a radius, a spacing or a colour on text or a surface;
- **a new component** — a component in an app's `src/ui`, a page's `_components`, or the library itself;
- **a design plugin's type choices** — a design or review plugin that proposes its own font sizes, weights, colours or spacing.

For a whole page, a section, a diagram or a mock-up of the public site, start with the `ui-design-page` skill (`.agents/skills/ui-design-page/SKILL.md`): it points to the site's look and to the page patterns that already exist, which this table does not list.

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
| Demo laid on a framed panel, one piece over another | `ShowcasePanel`, `ShowcasePiece`, `ShowcaseElement` | `height`, `light` on the panel; `front`, `height` on a piece | `packages/ui/src/components/showcase.tsx` |
| Status badge: a state with its dot | `Badge` | `variant='status'`, `tone` | `packages/ui/src/components/badge.tsx` |
| Tag or identifier | `Badge` | `variant='label'` or `variant='code'` | `packages/ui/src/components/badge.tsx` |
| The state of a task, pull request, round, run, verdict or seat | `StatusMark` | `kind`, `state` | `packages/ui/src/components/status-mark.tsx` |
| A screen with nothing to show, still loading, or a read that failed | `StatePanel` | `state`, `title` | `packages/ui/src/components/state-panel.tsx` |
| A notice that needs attention, beside content that stands | `Alert`, `AlertTitle`, `AlertDescription`, `AlertAction` | `variant` (`info`, `warning`, `failed`), `emphasis` (`strong` only for work that waits on a person); `level` on the title | `packages/ui/src/components/alert.tsx` |
| In-place swap: content that replaces other content without moving the box | `FadeSwap` | `swapKey` | `packages/ui/src/components/fade-swap.tsx` |
| Small label: the word above a title, a column or a group | `Text` | `variant='eyebrow'`, `tone` | `packages/ui/src/components/typography/text.tsx` |
| Body text | `Text` | `size`, `tone` | `packages/ui/src/components/typography/text.tsx` |
| The paragraph under a title | `Text` | `variant='lead'` | `packages/ui/src/components/typography/text.tsx` |
| A large figure or statistic | `Text` | `variant='figure'` or `variant='stat'` | `packages/ui/src/components/typography/text.tsx` |
| One figure with its label | `Stat` | `value` (`null` when it is not known), `label`, `note`, `tone`, `layout`, `size` | `packages/ui/src/components/stat.tsx` |
| A figure with several notes under it, in body text | `Stat` | `size='md'`, `notes` | `packages/ui/src/components/stat.tsx` |
| A score out of tries | `ScoreBadge` | `right`, `tries`; `label`, `tone` for a state with no score; `plain` inside a table by itself, `pill` elsewhere | `packages/ui/src/components/score-badge.tsx` |
| A list of terms and values: facts about one thing | `DescriptionList`, `DescriptionItem` | `term`, `tone`, `termTone`, `size` on an item; `stacked` for facts in columns | `packages/ui/src/components/description-list.tsx` |
| Stations joined by a wire: the steps of a run, the seats of a round | `StationTile`, `Wire`, `WireLight` | `at`, `size`, `double` on the tile; `done` on the wire | `packages/ui/src/components/station-tile.tsx`, `station-wire.tsx` |
| The sign that something is being sent live | `LiveMark` | `signal`, `animated`, `wide` beside a word | `packages/ui/src/components/live-mark.tsx` |
| One task on Mission Control's board | `LineRow` | `task`, `repository`, `animated`, `onOpen` | `packages/ui/src/mission-control/line-row.tsx` |
| A time, a duration or a count as text | No component: the functions of `@vinaya/ui/format` | `durationText`, `ageText`, `waitText`, `clockText`, `countText`, `tokenText`, `percentText` | `packages/ui/src/lib/format.ts` |
| Heading text | `Heading` | `level`, `variant` | `packages/ui/src/components/typography/heading.tsx` |
| Any card: a surface that groups content. Never a `div` with a radius, a border and `bg-card` | `Card`, `CardHeader`, `CardTitle`, `CardContent` | `variant='link'` when the whole card opens something | `packages/ui/src/components/card.tsx` |
| An action | `Button` | `variant`, `size` | `packages/ui/src/components/button.tsx` |
| A link in text, in a menu, round a card | `NextLink` | `variant` (`unstyled` round something with its own look), `active` | `packages/ui/src/lib/next-link.tsx` |
| A link that looks like a button | `Button` round `NextLink` | `asChild` on the button, `variant='unstyled'` on the link | `packages/ui/src/components/button.tsx` |
| On or off, a filter chip | `Toggle` | `variant` (`chip` for a filter), `pressed` | `packages/ui/src/components/toggle.tsx` |
| The button that opens how the page looks, in a bar | `ThemeButton` as `NavigationMenuTrigger render={<ThemeButton />}`, its window a `NavigationMenuContent` | `themes`, `still` | `packages/ui/src/components/theme-button.tsx` |
| Views of one thing in one place | `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent` | `variant` on the list (`steps` for exactly three steps; `text` for many or long names: one line that scrolls); `change='swap'` when panels hold text, code or tables | `packages/ui/src/components/tabs.tsx` |
| One thing shown larger, the page waiting | `Dialog`, `DialogContent`, `DialogTitle` | — (width by class) | `packages/ui/src/components/dialog.tsx` |
| A panel from the edge of the screen | `Sheet`, `SheetContent`, `SheetTitle` | `side`; `within='content'` for a drawer under the top bar that slides in from the right | `packages/ui/src/components/sheet.tsx` |
| Actions behind a button. A value the page keeps showing in a field is a `Select`. A `DropdownMenu` lists actions; `DropdownMenuRadioItem` belongs only inside such a menu, for one setting among its actions. | `DropdownMenu`, `DropdownMenuContent`, `DropdownMenuRadioItem` | — | `packages/ui/src/components/dropdown-menu.tsx` |
| One value or several from a list, kept readable | `Select`, `SelectTrigger`, `SelectContent`, `SelectItem` | `variant`, `chosen` on the trigger | `packages/ui/src/components/select.tsx` |
| One line to type in | `Input` | — | `packages/ui/src/components/input.tsx` |
| Any table: the same facts about several things. Never a grid of `div`s or buttons | `Table` and its parts | `variant`, `stickyHeader`, `containerClassName='bg-card'` | `packages/ui/src/components/table` |
| A table whose rows are picked, and that becomes blocks on a phone | `StatisticsAnswerTable`: use it for an answer, copy its shape elsewhere | — | `packages/ui/src/statistics/answer-page.tsx` |
| The one bar over a Brain screen: name, what was read, filters, views | `ScreenBar` | `title`, `summary`, `about`, `filters`, `view` | `packages/ui/src/brain/screen-bar.tsx` |
| A table row that opens to show more | `TableDisclosureRow`, with `useOpenRow` | `title`, `line`, `detail`, `stacked` | `packages/ui/src/components/table-disclosure-row.tsx` |
| The same things compared across columns | `ComparisonTable` | `columns` (each with `lines`, `figures`), `groups`, `cell`, `detail`, `cellDetail`, `legend` | `packages/ui/src/components/comparison-table.tsx` |
| The name of where the reader is, once the page's title has scrolled away | `ReadingBar` | `shown`, `title`, `section`, `sub` | `packages/ui/src/components/reading-bar.tsx` |
| A table to sort, filter or page through | Not in the library yet: ask first | — | — |
| Choose one of two or three views, all in sight | `ToggleGroup`, `ToggleGroupItem` | `type='single'`, `value`, `onValueChange`, `size` | `packages/ui/src/components/toggle-group.tsx` |
| Several short equal items in a row | `RuleStrip` | `items` (`title` may be its two lines), `numbered`, `level` | `packages/ui/src/components/shared-lines.tsx` |
| Two lists side by side | `PairedLists` | `lists` (`variant='coming'` for the dashed one, `chip` on an item), `note`, `level` | `packages/ui/src/components/shared-lines.tsx` |
| Items with texts of very different length | `RowPanel` | `items`, `level` | `packages/ui/src/components/shared-lines.tsx` |
| Separate cards in a row | `FootedCards` | `cards` (`fact` at the foot, `href` makes the card a link), `level` | `packages/ui/src/components/shared-lines.tsx` |
| Several features at a glance | `ShowcaseGrid`, `ShowcaseTile` | `alive` on the grid; `size`, `href` on a tile | `packages/ui/src/components/showcase.tsx` |
| Several surfaces read as one object | `Frame`, `FrameSurface`, `FrameBar` | `size` (`xs`, or the default); `textured` on a frame that is a whole pane, with `plain` surfaces and a `FrameBar` for a row pinned to its top | `packages/ui/src/components/frame.tsx` |
| A command to run in a terminal | `TerminalCommand` | `command`, `size` | `packages/ui/src/components/terminal-command.tsx` |
| One or more commands to copy, with a line of explanation | `CommandBand` | `commands` (`does` is the line), `heading`, `level`, `lead`, `link`, `aside` | `packages/ui/src/components/command-band.tsx` |
| Code in a sentence, code in a block | `Code`, `CodeBlock` | — | `packages/ui/src/components/code.tsx` |
| Text that opens in place | `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent` | — | `packages/ui/src/components/collapsible.tsx` |
| A row or a column | `Flex` | `direction`, `gap`, `align`, `justify` | `packages/ui/src/components/layout/flex.tsx` |

In a row of cards, the same things sit on the same lines, and no card is stretched past its content unless something is pinned to its foot: use the four components of `shared-lines.tsx`, never hand-build a card grid.

`Text` and `Heading` take the type props listed in `.claude/rules/ui-components.md` (`variant`, `size`, `weight`, `family`, `tone`, `leading`, `tracking`, `caps`, `italic`); pick from the values their props types declare, never a class. The design system page (`/design-system`) shows the components above as they render.

`packages/ui/src/skill-table.test.ts` reads every component this table names and fails when one is not exported from the package, so a renamed or removed component fails CI here before it misleads anyone.

## What the check refuses

The `atta-labs/ui-rules` check refuses palette and absolute colours, colour literals, new CSS variables, other icon packages, raw interactive elements in app code, and a card or a table built by hand outside `packages/ui/src/components`. It also refuses an arbitrary type size, tracking, leading, radius or spacing value written as a class (`text-[…]`, `tracking-[…]`, `leading-[…]`, `rounded-[…]`, a spacing utility with `[…]`). It does not see files git does not know, nor focus, contrast, names or layout: `.claude/rules/ui-components.md` has the full list. Existing arbitrary values are counted in its baseline, `scripts/vinaya-checks/ui-rules.baseline.json`: a file's count may stay or fall, never rise. Each refusal carries a recovery prompt: for a type size, tracking or leading it names the `Text` or `Heading` prop to use instead, and the table above says which component carries that prop; for a radius or spacing it names a class from the theme's scale. Lower a count when an edit touches the line; never raise the baseline to let a new class through.

## When to use `ui-new-component` instead

Stop and follow the `ui-new-component` skill (`.agents/skills/ui-new-component/SKILL.md`) only when the page needs a **primitive the library truly lacks** — a control with its own behaviour, such as a checkbox, an accordion or a hover card, absent from `packages/ui/src/components/index.ts` under its shadcn name.

Never for a **composite** the app can build from library parts: a banner, a rail, a choice card, a hero, a feature row. Compose it in the app from the components in the table (`Card`, `Text`, `Heading`, `Badge`, `Button`), with layout classes only.

## Before you finish

- Every visible piece of text goes through `Text` or `Heading`, set by props.
- Every label, status, header and demo window is the component the table names.
- No new class sets a size, tracking, leading, radius, spacing or colour that a prop already carries.
- Every colour follows "Which colour for what" in `.claude/rules/ui-theme-tokens.md`: small accent words only in the page's own eyebrow, never `text-ring` or `text-warning` for words, no status ink on its own tint.
- Every control has a visible focus line, a name, and the states listed in `.claude/rules/ui-components.md`.
- You looked at it rendered, in both schemes, with the keyboard.
