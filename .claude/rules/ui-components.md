---
paths:
  - "apps/vinaya-*/**"
  - "packages/ui/**"
  - "packages/cms/**"
---

# UI components — Vinaya's web apps and shared packages

These rules govern every web app under `apps/vinaya-*` (the portal, `apps/vinaya-portal`, today) and the two packages they share: the UI package, `@vinaya/ui`, under `packages/ui`, which holds the component library, and the CMS package, `@vinaya/cms`, under `packages/cms`. They are one of three UI rule files, read together:

- `.claude/rules/ui-components.md` — this file: which components exist, what they are built on, and how app code uses them.
- `.claude/rules/ui-theme-tokens.md` — the CSS variables, colours, radii, fonts, inline styles and icons UI code may use.
- `.claude/rules/ui-cms-theme.md` — how the CMS theme reaches those variables, and why theme work never adds one.

Claude Code loads all three whenever it reads or edits a file under `apps/vinaya-*`, `packages/ui` or `packages/cms`. Codex reads them because the app's own `AGENTS.md` points at them. The text is the same for both agents. The `atta-labs/ui-rules` check runs on every pull request, whichever agent wrote the change. It catches part of these rules, not all: see [What the check does not see](#what-the-check-does-not-see).

Before routine UI work — before a hand-written class, a new component or a design plugin's type choices — read the `ui-use-library` skill (`.agents/skills/ui-use-library/SKILL.md`): its table names the library component and the props that express each routine need (page header, section header, demo window, status, in-place swap, small label, body and heading text).

Before designing or changing how a page of the public site looks, or a showcase component, a frame or a material in `packages/ui`, read `apps/vinaya-portal/design/DESIGN.md`. Its pattern table names the existing component and file for each thing a page may need to draw; reuse that one.

Adding a component to the library is a workflow of its own: the `ui-new-component` skill (`.agents/skills/ui-new-component/SKILL.md`) walks it step by step.

## Where components live

The component library every Vinaya web app builds from is the private workspace package `@vinaya/ui`, under `packages/ui/src`. An app lists it in its dependencies and in its Next config's `transpilePackages`, because the package ships TypeScript source.

Every shared component is imported from the package name alone, whether it is atomic (`Button`, `Dialog`, `Sheet`, `Tabs`, built on one Ariakit primitive) or composite (`Sidebar*`, `Table`, `NavigationMenu`), together with the typography and layout pieces (`Heading`, `Text`, `Flex`, `Logo`), `NextLink`, the class helper `cn`, and the colour-scheme, theme and drawing helpers:

```ts
import { Button, Heading, NextLink, Text, cn } from '@vinaya/ui'
```

`packages/ui/src/components/index.ts` lists the components; `packages/ui/src/index.ts` is the whole public surface. Three things have their own path, and nothing else does:

| Import | What it holds |
| --- | --- |
| `@vinaya/ui/server` | `NextWebShell`, the root layout's web shell. It reads request headers, so it is server-only and kept out of the package root a client bundle imports. |
| `@vinaya/ui/format` | The one way to write a time, a duration and a number: `durationText`, `waitText`, `ageText`, `clockText`, `updateTimeText`, `countText`, `tokenText`, `percentText`. A missing time, duration or token count reads "unknown", never zero. It has no React in it, so a server imports it too. |
| `@vinaya/ui/styles/globals.css` | The global stylesheet, imported once by each app's own stylesheet. |

A component only one app needs is not shared: it lives in that app's own `src/ui` folder and is imported as `@/ui/<name>` — the portal's top bar (`apps/vinaya-portal/src/ui/topbar`, with its site stylesheet `src/ui/styles/site.css`). App UI builds from the library; it is not part of it. When a second app needs it, it moves into `@vinaya/ui`, as the Vinaya footer did: the portal and the Brain both render `VinayaFooter` from `@vinaya/ui` (`packages/ui/src/footer`), the CMS logo lockup and the site's links, with the CMS logo read through `getLogoMarkup` from `@vinaya/cms/logo`. Vinaya Brain's own chrome moved the same way: `BrainShell`, `BrainHeader` and `ScreenPlaceholder` (`packages/ui/src/brain`) draw both Brain and the portal's live Brain at `/live`; each app gives the header its own screens, repositories, workflows, live pulse and website address, which the header's About (`BrainAbout`) holds, while its `ThemeButton` opens the theme, surface, scheme and motion settings, and the portal turns the shell's footer off (`footer={false}`).

Mission Control's components — the board and its feed, the task drawer, the terminal and the task page — are feature components in `packages/ui/src/mission-control/`, built from the library's atoms and imported from the package root. Their data, with no React in it — the wire format, the picture the board draws, the seats' titles and the mock engine — is its own package, `@vinaya/mission-control` under `packages/mission-control`, which `@vinaya/ui`, a server and a page all import.

Statistics' components — the board with its filters and answer cards, the short list of every question, and one answer opened with its table and the runs behind a figure — are feature components in `packages/ui/src/statistics/`. A page imports the screens from the package root: `StatisticsBoard`, `StatisticsQuestionList`, `StatisticsAnswerPage` and `StatisticsAnswerCard`. The reading, empty and source-not-reached states are internal: `StatisticsBoard` draws them itself, from the picture it is given. Their data, with no React in it — the filters, the picture, the endpoint's reply, page links and the snapshot of real answers — is its own package, `@vinaya/statistics` under `packages/statistics`. The server side, which turns runs into that picture, is `@vinaya/statistics-reading` under `packages/statistics-reading`; no component imports it.

The Configuration screen, `LiveConfiguration`, is in `packages/ui/src/configuration/`; the Brain and the public site's live Brain both draw it. Its settings, their words and the endpoint's reply are the package `@vinaya/configuration` under `packages/configuration`; the server side is that package's `/reading` entry, which no component imports.

## Rule 1 — every component is built in the library, on an Ariakit primitive

Every UI component lives in `packages/ui/src` and takes its behaviour from an [Ariakit](https://ariakit.org) primitive (`@ariakit/react`). Focus management, keyboard handling, ARIA state, dismissal and positioning come from Ariakit; a component never reimplements them by hand, and the library imports no other headless library (no Radix, Base UI, Headless UI or React Aria).

The library today pairs each shadcn component with its Ariakit primitive:

| Component | Ariakit primitive |
| --- | --- |
| `Button`, `Toggle`, `TerminalCommand` (the whole box is the copy button) | `Button` |
| `Dialog` | `Dialog`, `DialogProvider`, `DialogDisclosure`, `DialogDismiss`, `DialogHeading`, `DialogDescription` |
| `Sheet`, a `Dialog` pinned to one edge | `Dialog`, `DialogProvider`, `DialogDisclosure`, `DialogDismiss`, `DialogHeading` |
| `DropdownMenu` | `MenuProvider`, `MenuButton`, `Menu`, `MenuGroup`, `MenuGroupLabel`, `MenuItem`, `MenuItemRadio`, `MenuItemCheck`, `MenuSeparator` |
| `Input` | `Role` (rendered as an `input`) |
| `Popover` | `Popover`, `PopoverProvider`, `PopoverDisclosure` |
| `Select` | `SelectProvider`, `Select`, `SelectPopover`, `SelectItem`, `SelectItemCheck`, `SelectGroup`, `SelectGroupLabel`, `SelectSeparator`. Ariakit marks its `Select` deprecated in favour of `ComboboxSelect`: use the library's `Select`, and do not build another part on Ariakit's |
| `Tabs` | `TabProvider`, `TabList`, `Tab`, `TabPanel` |
| `RadioGroup` | `RadioProvider`, `RadioGroup`, `Radio` |
| `ToggleGroup` | The library's `RadioGroup`: `type='single'` only, one item always on |
| `Collapsible` | `DisclosureProvider`, `Disclosure`, `DisclosureContent` |
| `NavigationMenu` | `MenuProvider`, `MenuButton`, `Menu`, `MenuItem` |
| `Separator` | `Separator` |
| `Tooltip` | `TooltipProvider`, `TooltipAnchor`, `Tooltip` |
| `Breadcrumb`, `Sidebar*`, any `asChild` part | `Role` |

A status is never drawn by hand: its icon, colour and word come from `STATUS_TABLE`, through `StatusMark`. A thing that has a state stands in the hexagon: a task, a pull request, a run, an agent. A result is its sign alone: how a round ended, a reviewer's verdict. A screen never says 'none' when it could not read: `StatePanel` has a state for loading, empty, failed, not found, partly read and disconnected. `Tooltip` names what shows only a drawing, as the theme hexagons in the design system bar's switch do. Inside a panel, make Escape close both. A value the page keeps showing in a field is a `Select`. A `DropdownMenu` lists actions; `DropdownMenuRadioItem` belongs only inside such a menu, for one setting among its actions. `RadioGroup` gives behaviour only and has no look; the call site draws the option. `Badge` is a plain `span` and takes no `href` or `onClick`: for something to press, use `Button`, `Toggle` or `NextLink`, or put the badge inside one.

Three display components each have one job. `Alert` is a notice beside content that stands: something to know, a warning or a failure; `emphasis='strong'` is only for work that waits on a person. `Stat` is one figure and what it counts; `value={null}` draws a dash and says "not known". `DescriptionList` holds facts about one thing, each a `DescriptionItem` with its name and value; the same facts about several things are a `Table`.

### Cards

A card is always `Card`, never a `div` with a radius, a border and `bg-card`: `Card` brings the material a visitor picked, a hand-made box does not. Give it layout classes only. A card that opens something is `variant='link'`. On a screen read for its data (Mission Control, Statistics, Findings, Settings) the screen's outer element carries `data-unlit`: every surface inside keeps the grain and drops the light.

### Tables

Every table is one of these, on every screen of `packages/ui` too. Rows of a `div` grid, or of buttons, laid out to look like a table are a hand-built table.

| The table | Use |
| --- | --- |
| Only shows: the same facts about several things | `Table` and its parts, shadcn's names |
| Has rows with more to say than fits | `TableDisclosureRow` in a `Table`, with `useOpenRow` |
| Compares the same things across columns | `ComparisonTable`: names stay in view and are never cut, totals share lines, marks have a legend |
| Sorts, filters or pages | Not in the library yet. When a screen needs it, it is added on TanStack Table, as shadcn's Data Table is, under the same `Table` parts. Never hand-built, never in a page |

- **A row to pick:** a `Button variant='inline'` in the first cell with `after:absolute after:inset-0`, on a `relative` row, with `aria-pressed` on the button and `data-state='selected'` on the row. `StatisticsAnswerTable` does it.
- **On a phone** a table does not scroll sideways. Under the `@container/tbl` width where it stops fitting, hide the head and make each row a small grid, each value under its column's name, as `StatisticsAnswerTable` and the Findings list do.
- **Its surface:** `containerClassName='bg-card'`, with no material under the figures.

A score in a table is a dot and its figure: `Table` and `ComparisonTable` set `ScoreBadge`'s `plain` look themselves. What a table says is body size.

A shell command a visitor may run is always shown with `TerminalCommand`: the prompt, the command, the copy button. Never a hand-built command line, never a hand-made terminal window around it. Above it a small label saying what the command does; under it one muted sentence. It takes `command` and `size` (`sm`, or the larger default), and nothing else. `CommandBand` sets one or more of them on a plate, each with its label and sentence. The docs pages still show theirs in their own code blocks.

A purely presentational part — a card, a badge, a code span, a table cell — has no behaviour for Ariakit to supply and renders a styled element; where it accepts `asChild` or `render`, it renders through Ariakit's `Role`. The moment a part gains behaviour (it opens, closes, selects, focuses or moves focus), that behaviour comes from the matching Ariakit primitive.

### shadcn's names and props, Ariakit underneath

Each component keeps the name, the part names and the props of its [shadcn/ui](https://ui.shadcn.com) counterpart, so a call site reads as shadcn code:

- Part names follow shadcn: `DialogTrigger`, `DialogContent`, `DialogHeader`, `DialogTitle`, `DialogDescription`, `DialogFooter`, `DialogClose`; `TabsList`, `TabsTrigger`, `TabsContent`; `CardHeader`, `CardTitle`, `CardContent`.
- Props follow shadcn: `variant` and `size` (through `class-variance-authority`'s `cva`, typed with `VariantProps`), `className`, `asChild`, `open` / `defaultOpen` / `onOpenChange`, `value` / `defaultValue` / `onValueChange`.
- A component translates shadcn's props to Ariakit's inside the library: `onOpenChange` becomes the provider's `setOpen`; `asChild` becomes Ariakit's `render` through `singleChild` and `resolveRender` in `packages/ui/src/lib/slot.tsx`. Ariakit's state names (`setOpen`, `store`) never reach a call site. `render` does, on the parts whose props declare it (`SheetTrigger`, `SidebarMenuButton`, `NavigationMenuLink`, `RadioItem`), to hand them the element to be; `Button` takes `asChild`.
- Each new part carries `data-slot='<part-name>'`, as shadcn's do, and states as `data-*` attributes, so styling hooks onto state rather than onto markup. `Text`, `Heading`, `Flex`, `Logo` and `NextLink` set none of their own.
- Components are named exports, listed in `packages/ui/src/components/index.ts`.

### Animated with `motion`

| What moves | How |
| --- | --- |
| A popup, dialog, sheet or collapsible entering and leaving | A CSS transition on the `data-enter` attribute Ariakit sets, as `popupMotion` in `popover.tsx` does |
| A colour, border or opacity | Tailwind's `transition-*` |
| A moving indicator, a layout change, a spring, content that swaps | [`motion`](https://motion.dev), imported from `motion/react`, as `Tabs`, `Toggle` and `FadeSwap` do |

Buttons and cards do not move under the pointer or when pressed. No other animation library is added, and `framer-motion`, which `motion` superseded, is never imported directly.

Reduced motion is part of the work, not an extra. With `motion`: `useReducedMotion()`, or `<MotionConfig reducedMotion='user'>` around it. With CSS: `motion-reduce:transition-none` beside every transition that changes size, place or scale, and `motion-reduce:animate-none` beside every loop. A dialog or popup may keep a fade. Anything that loops shows a finished still.

## Rule 2 — app code uses the components, never raw interactive HTML

Outside the library, `packages/ui`, app code renders interactive UI only through the library's components. These raw elements never appear in a page or an app component:

| Raw element | Use instead |
| --- | --- |
| `<button>` | `Button` (or `Toggle` for a pressed state) |
| `<a>`, `next/link` used directly | `NextLink` from `@vinaya/ui` |
| `<input>`, `<textarea>`, `<select>`, `<option>` | `Input` for `<input>`; for `<textarea>`, `<select>`, `<option>` the library's field component, added if it is missing (Rule 3) |
| `<dialog>`, a hand-built overlay | `Dialog` or `Sheet` |
| `<details>` / `<summary>` | `Collapsible` |
| any element with `onClick`, `onKeyDown`, `tabIndex` or an interactive `role` | the component whose behaviour that is |

Text goes through `Heading` and `Text` from `@vinaya/ui`, set by their props (`variant`, `size`, `weight`, `family`, `tone`, `leading`, `tracking`, `caps`, `italic`) rather than by type classes.

Library components are used as the library ships them: their own `variant` and `size` pick the look. Tailwind classes passed to a library component at a call site are for layout only — grid, gap, margin, width, position. A look that every call site would want belongs in the component's variants, inside the library; a look that only one container wants goes on that container.

### Type props that surprise

- In `Text` and `Heading`, a prop you write beats the role's own, at every width.
- `Heading`'s `level` sets the tag, `variant` the look. `plain` draws the look with no heading tag: use it inside a picture of the app.

### Text size

Size follows what the reader does with the words. Grey (`tone='muted'`) says less important, never smaller.

| The words | Size |
| --- | --- |
| A sentence that explains something: a description, help in a form, a message, an empty state | `md`, 16px |
| Table rows and lists the reader scans | `sm`, 14px, at least |
| A column label, a badge, fine print of a few words | `sm` or `xs`, 14px or 12px |
| `2xs`, 11px | Never in new code |

A shared part starts at these sizes. A call site does not make a sentence smaller to fit more in.

### Heading order

One `h1` a page, no level skipped. `ShowcaseHead` is the `h1`, `ShowcaseHeading` an `h2`. `CardTitle` and a tile's title are always `h3`, so they stand under an `h2`. `DialogTitle` is an `h2`.

### States every control shows

| State | How it shows |
| --- | --- |
| Rest | It looks like a control by more than its colour: a border, a fill, an underline or an icon |
| Hover | A change of fill or ink, never of size or place |
| Keyboard focus | See below. Shown on `focus-visible`, not on a mouse press |
| Pressed, chosen, current | A fill, a line or a mark as well as the colour, and the attribute that says it: `aria-pressed`, `aria-selected`, `aria-current` |
| Disabled | Faded as the component fades it, no pointer; a line of text says why when it is not obvious |
| Invalid | `aria-invalid`, which `Button`, `Toggle` and `Input` style, and words that say what is wrong |
| Working, empty, failed | Words in the place the result will take. No library control has a loading state: do not invent one in a page, add it to the component |

### Focus

The focus line comes from `globals.css`. Write no focus class. In a box that cuts at its edge add `-outline-offset-2`. `outline-none` is only for a popup's own container.

### Size and names

- A target is at least 24 by 24px; `size='xs'` and `icon-xs` are exactly that, so nothing presses smaller. Make a page's main actions 44px high below the `lg` width (`max-lg:h-11`), as `/factory` does. A link inside a sentence is exempt.
- An icon-only control has an `aria-label`. So does every `TabsList`, `SelectTrigger` and `SelectContent`, and a `Table` with no visible title. Every dialog and sheet has its title part, `sr-only` when the design shows none.
- Colour is never the only sign of a state. A status has a word beside it.

## Rule 3 — a missing component is added to the library, never hand-rolled in a page

When the component a page needs does not exist in `packages/ui` — a checkbox, a switch, a textarea, an accordion, a hover card — it is added to the library, built on its Ariakit primitive, under shadcn's name and props, and then imported. It is never improvised in the page from a `Button` plus state, a `div` plus a click handler, or a hand-positioned box.

| What you need | Where it goes |
| --- | --- |
| Something in the library's index does it, or does it with another `variant` | Use that. No new file |
| A new look of an existing component, wanted by more than one call site | A variant inside that component |
| Behaviour the library lacks: it opens, picks, toggles, moves focus | A new library component, through the `ui-new-component` skill |
| An arrangement of library parts for one page | That page's `_components` |
| The same arrangement on several pages of one app | That app's `src/ui`, or the site's shared `_components` |
| The same arrangement in two apps | `packages/ui` |
| A frame for pages of the public site: a head, a panel, a grid, tabs | It exists as `Showcase*` in the library. Extend it there |

These thoughts mean a hand-rolled component is about to be written; stop and add it to the library instead:

- "A quick tab bar out of a few `Button`s is enough here."
- "A `div` with `onClick` will do for this one."
- "I'll wrap this in `motion.div` myself, the library has nothing for it."
- "It's only this one page, I'll inline it."

A composite the library lacks — a banner, a rail, a choice card — is composed in the app from library components (`Card`, `Button`, `Text`), never drawn from raw elements.

## What the check does not see

`atta-labs/ui-rules` reads added lines for known patterns. It refuses palette and absolute colour classes, colour literals after a colour property, CSS variable declarations, other icon packages, raw interactive elements in app code, a card or a table built by hand anywhere outside `packages/ui/src/components`, and arbitrary type sizes, tracking, leading, radii and spacing. **Green means none of those were found. It does not mean the page is right.**

- **A new file is invisible until git knows it.** Run `git add -N <files>` first, then `bun scripts/vinaya-checks/ui-rules.ts`.
- **It does not see** a missing focus line, weak contrast, a missing name, a skipped heading level, motion with no still, a small target, or a material on the wrong surface.
- **It does not see these broken rules:** a click handler or a `role` on a `div`, `next/link` or Ariakit imported in an app, a colour in a constant or a canvas script, a named colour (`'red'`), a gradient or shadow with a literal inside, a variable the theme does not render, a font named in a class, a fixed inline style, a new CSS module, an icon drawn inline.
- **It sees a hand-built card or table only on one line:** a radius, `border` and `bg-card` in one class string, a raw table tag, a table `role`, `gridTemplateColumns`. Classes split over several strings, another fill, or columns made with `grid-cols-*` pass unseen.
- Inside `packages/ui` it allows raw interactive elements, and an app's own `src/ui/styles` folder is skipped for colours and variables. The rules hold there all the same.

For these, look at the page: the list is under "Look at it rendered" in the `ui-design-page` skill (`.agents/skills/ui-design-page/SKILL.md`).

## Code that already breaks a rule

Some of the portal's code predates these rules. The rules still hold for every line written from now on: new code follows them, an edit to an existing file does not add a violation, and where the edit touches a violation it is fixed rather than copied.
