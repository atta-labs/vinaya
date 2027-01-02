# The look of the public site

This file says what the public site (`apps/vinaya-portal`, live at https://vinaya.attalabs.dev) looks like, which page patterns exist and where their code is. Read it before designing, drawing or building anything for the site. How to build UI (which component, which variable) is in the three UI rule files under `.claude/rules/`; this file does not repeat them.

Short paths used below:

- `site/` is `apps/vinaya-portal/src/app/(site)/`
- `app/` is `apps/vinaya-portal/src/app/`
- `ui/` is `packages/ui/src/components/`

## Before you design or build

The same steps hold for code, a canvas, a mock-up or a drawing made outside the repository.

1. Read this file.
2. Open the live site and the page nearest to what you are making. Look at it in dark and in light, and scroll to the end: many sections play or pin as they pass.
3. Find the pattern you need in [Page patterns](#page-patterns), open its file, and reuse it.
4. Only then draw or write code.
5. Put your result and the live page side by side, in dark and in light, on a wide screen and a phone. For code, go through the whole list under "Look at it rendered" in the `ui-design-page` skill. Fix what differs before calling it done, and say which pages you compared with.

If you cannot open the live site, say so in your report. A description is not a substitute for looking.

## The look in ten lines

1. **Dark first, light supported.** Design in dark, then check light with equal care. Which scheme a first-time visitor gets is a setting in the CMS and can be either one; the code's own default, dark, applies only when the CMS names none. A visitor's own pick wins. The page's current scheme is `data-theme` on `<html>`.
2. **A quiet, near-empty page.** The page is the theme's `background`. Sections stand far apart in one centred column, one idea to a section, few words.
3. **One section shape, nearly everywhere.** A big centred sans headline, semibold and tightly tracked, one muted line under it, then one panel or one grid of tiles.
4. **Panels, not boxes.** Content sits on wide rounded panels (`rounded-3xl`) and tiles (`rounded-xl`), each set off by a thin border or hairline. Windows of the app inside them are smaller (`rounded-lg`), with a border and no shadow of their own. A soft shadow lifts only a showcase panel, the pieces laid on it and a few pictures.
5. **Every container is titanium by default**: a fine, even grain with one soft light from the top left, over the page's own colour. It has no lines. Brushed aluminium (fine lines) and flat appear only when a visitor picks them, in the footer's switch or, on the design system's pages, in the switch of their own bar, and the pick stays in that browser. The material looks the same on every component. One exception: the Brain's screens read for their data (Mission Control's board and task page, Statistics, Findings, Configuration) and its windows, such as About, keep the grain and take no light (`data-unlit`).
6. **Lit, machined metal is for heroes.** The landing's hexagon, in real 3D, and the metal tiles on `/harness`, `/brain` and `/factory`, flat plates drawn on a 2D canvas, are the only ones. Page bodies are drawn in two dimensions, apart from the other places listed under [Where 3D runs](#where-3d-runs).
7. **Sans for words, mono for facts.** Headlines and sentences are in the theme's sans. Commands, events, file names, counters and times are in its mono, small. Sentence case everywhere. A hero headline that is a full sentence ends with its full stop; section titles take none.
8. **Small mono eyebrows.** 12px, bold, capitals, widest tracking. A page's name is in the accent colour. A step in a sequence is muted and numbered, `01 · Build`: pass `eyebrowTone='muted'`, because the default is the accent. `tone='accent'` is darkened in light so it reads small. Still keep small accent words to the page's own eyebrow. Never write `text-ring` for words.
9. **One accent.** The accent is the theme's `ring`: page eyebrows, the current step, a spark on a wire, a decision that is a person's. The main button is `primary`. Green, amber and red mean passed, waiting and failed, never decoration.
10. **A process is drawn as icon tiles on one thin wire**: square tiles with a thin border and one outlined icon, the name under each, dashed lines for the ways back, one tile lit at a time, one short caption.

#**Mission Control and Statistics are never drawn twice.** Anything on the site or the design system that shows either, a whole screen or one small part of it, is the `@vinaya/ui` component the app uses, over data the app's own reading works out; only the Log records are made up (`@vinaya/mission-control`'s demo board, `@vinaya/statistics/demo`). Where one part of a screen is needed and is not a component of its own, take it out and use it in both. A new part of a screen gets its sample on `/design-system/product`. The building blocks' samples (notice, figure, fact list) say nothing the Brain says. Screens that are not built yet, and drawings that explain rather than picture a screen, are exempt.

## Shared lines

In a row of cards, the same things sit on the same lines: icon beside icon, title beside title, text beside text. No card is stretched past its content unless something is pinned to its foot. Four shapes in `ui/shared-lines.tsx` do this and bring their own spacing: `RuleStrip` for short equal items, `PairedLists` for lists side by side, `RowPanel` for texts of very different length, `FootedCards` for separate cards. Never hand-build a card grid.

### Where 3D runs

The landing's hero is the only one drawn by a 3D engine. The heroes of `/harness`, `/brain` and `/factory` are flat metal plates on a 2D canvas; they are listed here because they look like metal, too.

| Place | What moves | File |
| --- | --- | --- |
| Landing, hero | A machined hexagon that becomes a small factory, then the mark | `site/_components/hero-canvas/factory-scene.js` |
| `/harness` and `/brain`, hero | A metal hexagon that breaks into four tiles. Drawn on a flat canvas to look like metal; no 3D engine | `site/_components/hero-tiles/tiles-scene.js` |
| `/design-system/look`, under "Lit metal" | The Harness page's four metal tiles, the same drawing | `site/_components/hero-tiles/tiles-scene.js` |
| `/factory`, hero | Three flat metal plates, the Factory between Harness and Brain. One flat pipe on each side leaves the Factory, runs once round its product and goes back in, with a light running in it. Drawn on a flat canvas; no 3D engine. It keeps drawing while it is seen | `site/_components/hero-factory/deploy-scene.js` |
| Landing, `/factory`, the two review loop pages and the Engine page, behind everything | A slow sky of points | `site/_components/hero-canvas/sky-scene.js` |
| Landing, near the end | Three hexagon portals to the Harness, the Factory and the Brain. Behind the Factory’s stands the hero’s own factory, far off, its energy rising (`factory-model.js`) | `site/_components/hero-canvas/product-portals.js` |
| `/harness`, its three stages | The fabric walls the line crosses, between the panels | `site/vinaya-process/_components/fabric-wall.js` |
| `/brain`, where the Brain runs | The sky, the fabric and the particle Brain behind the drawing | `site/brain/_components/brain-sky.js` |

The review loop pages, the Engine page and the Brain's part pages open on words, with at most a drawn mark and no metal.

Three rules for the tile heroes on `/harness`, `/brain` and `/factory`:

- **The fabric lies below the plates.** Its horizon is under the lowest plate, it dips under each one, where that plate's soft shadow lies, and the cursor lights the lines round it (`site/_components/hero-tiles/tiles-below.js`).
- **What is carved takes light.** While a tile that leads somewhere is pointed at or focused from the keyboard, its mark and words are lit (`site/_components/hero-tiles/tiles-carve.js`), as under [Materials](#materials).
- **Pipes are the factory's own mark.** Only the Factory plate has them. The tiles on `/harness` and `/brain` are not connected.

### Colours

Colours come only from the CMS theme, through the variables listed in `.claude/rules/ui-theme-tokens.md`. The repository does not hold the live theme's values. To read the real ones, open the live page's source and find the style element with the id `vinaya-theme`: its first block is light, its `data-theme="dark"` block is dark. Fonts and the radius are in the first block too. A drawing made outside the repository copies its values from there. Never guess a value, and never take one from a screenshot.

Two names mislead. `Text`'s `tone='accent'` is the `ring` variable, the site's accent, darkened in the light scheme; the `accent` variable is the fill under a pointer. The orange, sand and near-black you see today belong to the theme in use, so name the variable, not the colour.

### Materials

`packages/ui/src/lib/texture.ts` names what containers and cards are made of. `packages/ui/src/lib/material.ts` keeps the visitor's pick. The switch is `ui/theme-switch.tsx`, with its samples in `ui/surface-items.tsx`. Its `compact` variant is the one in the design system's bar: one icon button that opens a small panel with three equal rows of hexagons, theme, surface and light or dark scheme. That panel wears the picked surface over a solid fill. The components apply the material themselves; a page does not set one. Outside the library only a few drawn pieces do, such as the cards of the small-picture kit.

| Material | Components |
| --- | --- |
| Worn, on the page's colour | `ShowcaseSection` and every `ShowcaseTile`, `FootedCards`, `ShowcasePanel`, `FrameSurface`, the footer's site map |
| Worn, on `muted` | The footer's bar |
| Worn, on the card colour | `Card` as `default` or `link` |
| Worn, on the popover colour | The panel of the `compact` switch, so a pick shows on the panel itself; every `DialogContent` that does not fill the screen |
| Never | The band of a `Frame` (plain `secondary`, unless it is `textured`), `Card` in every other variant, `ChromeFrame`, `CodeWindow`, `TerminalCommand`, `CodeBlock`, `Table`, dropdown menus, dialogs that fill the screen, sheets, fields, buttons, badges |

A `Frame` that is a whole pane may be `textured`: its band wears the material and what it holds is `plain` (`FrameSurface plain`), as the two panes of the Brain's Console are. A `plain` surface is filled and lined as a card is, so what stands on the two panes matches.

A `FrameSurface` with `edged` has a thin line round it in dark, where its own fill barely parts it from the frame behind it. Use it for cards that stand side by side, such as the answer cards of the Brain's Statistics.

A title and a few lines may sit on a material. Logs, code, tables and other dense or mono text may not: put them in a `ChromeFrame` window, or a `flat`, `inset` or `terminal` card. No component takes a material from its call site; `Card texture={false}` only leaves it off. Do not tile a metal picture of your own. A surface must still read when the visitor picks flat, so its border or hairline stays.

A mark carved into a material is `EngravedMark`: fire cuts it when it first comes into view, and again under the pointer where a page allows it. The tile heroes' carved words light on hover from one set of values in `packages/ui/src/lib/engraving.ts`: on a dark page a lit tile's carving turns to light grey with a thin black edge, the fire stays on the tile's rim, and the plate stays as dark as at rest.

## Page patterns

One row for each thing you may need to draw. Where a row names a piece inside a file, that is the exported component.

Status: **live** is on the site today. **By address** shows only with a query in the address. **Not rendered** has code but no page shows it.

Some names mislead. `hero-canvas/product-showcase/` holds pictures for page bodies, not the hero. `vinaya-process/` is not a page: its parts serve the landing, `/harness`, `/brain`, `/factory` and the loop pages. Three files are called `shots.tsx`, and two of them each export a different `ProposalShot` and `QuestionsShot`.

### Page and section frames

| You need | Pattern | Component and file | On the site | Status |
| --- | --- | --- | --- | --- |
| A page's opening words | Page head | `ShowcaseHead`, `ui/showcase.tsx` | `/factory`, `/harness`, `/brain`, loop and Engine pages, `/evals` (centred); Brain part pages (left) | live |
| The way to the live screen | A button with the live hexagon, green only while the Log is sending: “See live now” | `SeeLive`, `_components/SeeLive.tsx` (`Button variant='live'`) | `/brain` hero, the Mission Control and Statistics pages, the home page’s Brain sections, the docs on running the Brain | live |
| A section's words over its picture | Headline and grey line | `ShowcaseHeading`, `ui/showcase.tsx` | Every page but the docs | live |
| The column and the gaps of a page | Page column | `ShowcasePage`, `ui/showcase.tsx` | `/harness`, `/brain`, Brain part pages | live |
| The end of a page | Close: last title, line, actions | `ShowcaseClose`, `ui/showcase.tsx` | `/harness`, Brain part pages | live |
| A whole page told in numbered steps | Numbered story page | `PartLanding`, `site/_components/loop-page/PartLanding.tsx` | `/harness/plan-review-loop`, `/harness/dev-review-loop`, `/harness/engine` | live |
| Numbered sections that are read and used, not only looked at | Numbered heading and line over content at its own size, one glow behind | `NumberedSection`, `site/_components/loop-page/NumberedSection.tsx`, which the numbered story page uses too; `Line`, `Limits`, `Rules`, `Today`, `site/factory/_components/FactorySections.tsx` | `/factory` | live |
| Several surfaces read as one object | Band with surfaces | `Frame`, `FrameSurface`, `ui/frame.tsx` | `/harness` team, `/factory` line and limits, loop pages' figures, footer | live |
| A reference read section by section | Its own bar and foot, side navigation, page, "On this page" rail; a drawer on a phone | `DesignSystemShell`, `app/design-system/_components/shell/DesignSystemShell.tsx` | `/design-system` and its pages | live |
| A material shown whatever the visitor picked | Pinned plate | `MaterialPlate`, `app/design-system/_components/look/MaterialPlate.tsx` | `/design-system/look` | live |

The sentence under a page's title is also its description: search results and the card of a shared link repeat it. The three `/harness` part pages and the checks page read both from one constant, `LEAD`, in the page's own file. `/brain` holds the sentence twice, in its page file and in `BrainHero.tsx`, so change both; a test compares them. The card's picture is one for the whole site, `app/opengraph-image.tsx`: the mark, the site's name and its line on the theme's dark `background`.

### A process, a flow, a sequence

| You need | Pattern | Component and file | On the site | Status |
| --- | --- | --- | --- | --- |
| A whole process with its ways back | Stations on a wire, dashed loop-backs, one caption, driven by the scroll | `ShippingDetail`, `site/_components/hero-canvas/product-showcase/ShippingDetail.tsx` | `/harness`, its three stages | live |
| One step of a process | Station tile and its states: idle, working, done, back, waiting, quiet, finished | `StationTile`, `ui/station-tile.tsx`; the site's agents in it are `AgentStation`, `site/_components/hero-canvas/product-showcase/HarnessShot.tsx` | Inside the lines above and below, and Mission Control's rounds | live |
| A line with stations where a person or Vinaya acts | Stages on a wire with switches between them, dashed loop-back, one caption; across on a wide screen, down on a narrow one | `FactoryLine`, `site/factory/_components/FactoryLine.tsx` | `/factory` | live |
| The wire, a way back and the caption of any such line | Shared line parts | `Wire`, `WireLight`, `ui/station-wire.tsx`; `LoopArc`, `LoopWords`, `LineWords`, `site/_components/hero-canvas/product-showcase/line-parts.tsx` | `/harness` stages, `/factory`, Mission Control | live |
| A process in a few numbered steps | Step bar over a window of stations | `HarnessSteps`, `site/vinaya-process/_components/HarnessSteps.tsx` | Landing, Vinaya Harness | live |
| Two worlds and the hand-over between them | Pinned sideways track, the line drawn by the scroll | `TwoWorlds`, `site/vinaya-process/_components/ProcessLanding.tsx` | `/harness`, its three stages | live |
| The line that crosses between two panels | Loose strands that become one beam | `EnergyCrossing`, `site/vinaya-process/_components/EnergyCrossing.tsx` | `/harness`, its three stages | live |
| Several workflows feeding one place | Lanes with step icons, into the Log, into the Brain | `HowItLearns`, `site/brain/_components/HowItLearns.tsx` | `/brain`, under the hero | live |
| Where something runs | Laptop, server rack and browser running the real board | `Laptop`, `Rack`, `Browser`, `site/brain/_components/places.tsx` | `/brain`, Local Brain and Team Brain | live |
| One window feeding another | Short wire with sparks and a mono label | `FlowLink`, `site/_components/hero-canvas/product-showcase/FlowLink.tsx` | No page of the site; `/design-system/product` shows it as the piece Flow link | live |
| A graph with branches | Vertical graph: square agent nodes, diamond code nodes, two ways back | `EngineGraph`, `site/_components/hero-canvas/product-showcase/EngineGraph.tsx` | Landing, Vinaya Engine | live |
| An endless loop | Infinity loop with a running light | `LoopMark`, `site/_components/LoopPanel.tsx` | Harness menu, loop and Engine pages | live |
| The full process as boxes and arrows | Process diagram, for the docs only | `site/docs/_components/FlowDiagrams.tsx` | Docs guides | live |

### A small explaining picture

All of these are drawn with one kit, `site/_components/loop-page/loop-kit.tsx`: a fixed 520 by 304 stage (`ArtFrame`), cards (`ArtCard`), empty slots (`Slot`), thin threads (`Threads`), and a clock that loops while the picture is in view (`useLoopClock`). Draw a new one with the same kit.

| You need | File | On the site | Status |
| --- | --- | --- | --- |
| A document that turns into files and tasks | `site/_components/loop-page/DocToCodeArt.tsx` | Plan review loop, 01 | live |
| Questions asked over two rounds | `site/_components/loop-page/ReviewRoundsArt.tsx` | Plan review loop, 02 | live |
| An approval that releases work | `site/_components/loop-page/ApproveArt.tsx` | Plan review loop, 03 | live |
| Code being written and tested | `site/_components/loop-page/BuildArt.tsx` | Dev review loop, 01 | live |
| One thing fanned out to many checks | `site/_components/loop-page/GatesArt.tsx` | Dev review loop, 02 | live |
| One thing judged from two sides | `site/_components/loop-page/TwoReviewersArt.tsx` | Dev review loop, 03 | live |
| A file beside the graph it describes | `site/_components/engine-page/FlowArt.tsx` | Engine, 01 | live |
| What is allowed and what is denied | `site/_components/engine-page/GrantsArt.tsx` | Engine, 02 | live |
| A run that stops and picks up again | `site/_components/engine-page/RunArt.tsx` | Engine, 03 | live |

### The product on a panel

| You need | Pattern | Component and file | On the site | Status |
| --- | --- | --- | --- | --- |
| The product shown large | Lit panel, a big window behind, a small one in front | `ShowcasePanel`, `ShowcasePiece`, `ui/showcase.tsx` | Landing, Brain part pages | live |
| Any window | App window | `ChromeFrame` with `variant='window'`, `ui/chrome-frame.tsx` | Inside most panels | live |
| One section for each product | Title, line, link, panel | `ProductStory`, `site/_components/hero-canvas/ProductFamily.tsx` | Landing: Log, Brain, Engine, Log SDK | live |
| A live event list, code beside its record | Product pictures | `LogShot`, `SdkShot`, `EngineShot`, `BrainShot`, `site/_components/hero-canvas/product-showcase/PartShots.tsx` | Same four sections | live |
| A file | Its name in a bar over its code, with a copy button; several files take a tab each | `CodeWindow`, `ui/code-window.tsx` | Docs, `/factory`, landing | live |
| A code editor | A `CodeWindow` with file tabs, line numbers and coloured keys | `EngineEditor`, `site/_components/hero-canvas/product-showcase/EngineEditor.tsx` | Landing, Vinaya Engine | live |
| The config file beside its switch | Window with a file whose lit line follows a switch | `ConfigWindow`, `site/factory/_components/FactoryWindows.tsx` | `/factory` | live |
| Mission Control: board, task, feed | The real board on a mock clock | `BoardPanel`, `TaskPanel`, `FeedPanel`, `BoardPicture`, `site/brain/mission-control/_components/MissionControlShowcase.tsx` | `/brain/mission-control`; the board and feed on the landing | live |
| Vinaya Brain’s top bar and its two windows | Mark, screens (“Soon” for one not there), live hexagon, theme button (theme, surface, scheme, motion), About (this Brain) | `BrainHeader`, `BrainAbout`, `brain/brain-about.tsx` and `brain/brain-header.tsx` | `/live` and the Brain | live |
| One task on the board | State, title and run facts; rounds as stations on one wire; rounds left; pull request; what happens now | `LineRow`, `mission-control/line-row.tsx` | Mission Control’s Line view | live |
| Every task on one time axis | A round as a box, each seat’s turn as a bar at its recorded time, the facts and what happens now beside it | `ClockView`, `mission-control/board-clock.tsx` | Mission Control’s Clock view | live |
| Tasks by state beside one task in full | Two columns that scroll each on its own: the list, and the picked task on Overview (rounds beside its status and facts) and Terminal tabs, each in a textured frame of its own | `ConsoleView`, `mission-control/board-console.tsx` | Mission Control’s Console view | live |
| Every question beside the picked answer | Two columns that scroll each on its own: the questions, and the picked answer with its table | `StatisticsList`, `statistics/views.tsx` | Statistics’ List view | live |
| Statistics: questions, board, one answer | The real board on demo data | `StatisticsBoardPanel`, `StatisticsQuestionsPanel`, `StatisticsPeek`, `site/brain/statistics/_components/StatisticsShowcase.tsx` | `/brain/statistics`, `/brain` | live |
| The bar over a Brain screen | Name, what was read, filters and views in one slim bar that stays in view; two rows on a phone | `ScreenBar`, `brain/screen-bar.tsx` | Statistics and Findings; `/design-system/product` | live |
| A finding and its evidence | Cropped windows, run lists, bars | `site/brain/findings/_components/shots.tsx` | `/brain/findings`, `/brain` | live |
| A proposal and its approval | Cropped windows, icon rows, versions | `site/brain/proposals/_components/shots.tsx` | `/brain/proposals`, `/brain` | live |
| Details of a running task | Crops: waiting, silence, rounds, tokens, connection | `site/brain/mission-control/_components/shots.tsx` | `/brain/mission-control`, `/brain` | live |

### Grids, tabs, lists

| You need | Pattern | Component and file | On the site | Status |
| --- | --- | --- | --- | --- |
| Several features at a glance | Bento grid: picture tiles or icon-and-words tiles | `ShowcaseGrid`, `ShowcaseTile`, `ShowcaseTilePicture`, `ui/showcase.tsx` | Landing, `/harness`, Brain part pages | live |
| The whole product in one grid | One statement over six product cards | `VinayaIntro`, and its grid alone, `ProductCards`, `site/_components/hero-canvas/VinayaIntro.tsx` | Landing, first section; the grid alone on `/design-system/product`, as the piece Bento | live |
| A product told in one card | Its icon and name, one short line, one still picture of a few large shapes. Three over three on the landing, each a link; every picture as tall as the others and ending on the same line | `HarnessPicture`, `FactoryPicture`, `BrainPicture`, `LogPicture`, `EnginePicture`, `SdkPicture`, `site/_components/hero-canvas/product-showcase/CardPictures.tsx`, in the `ShowcaseTile`s of `VinayaIntro` | Landing, first section | live |
| The factory in one small picture | A document, one flat pipe with a soft light in it, the shipped code's tile. The pipe takes its measures from the `/factory` hero's | `FactoryPicture`, the same file | Landing, Factory card | live |
| Three or four choices, each a link | Separate cards on shared lines, a mono fact and an arrow at the foot of each | `FootedCards`, `ui/shared-lines.tsx`; used by `WaysOfWork`, `site/harness/_components/HarnessSections.tsx` | `/harness` | live |
| A few short, equal points | Numbered columns of one framed panel | `RuleStrip`, `ui/shared-lines.tsx`; used by `Rules`, `site/factory/_components/FactorySections.tsx` | `/factory` | live |
| Points with texts of very different length | Rows of one framed panel, titles left, texts right | `RowPanel`, `ui/shared-lines.tsx`; used by `Gates`, `site/harness/_components/HarnessSections.tsx`, and `Guidance`, `app/design-system/_components/guidance/Guidance.tsx` | `/harness`, `/evals`, `/design-system/guidance` | live |
| The same things compared across columns | Table in named groups: names stay in view, totals on shared lines, a legend, a row opens to its detail | `ComparisonTable`, `ui/comparison-table.tsx`; scores are `ScoreBadge`; used by `EvalResults`, `site/evals/_components/EvalResults.tsx` | `/evals` | live |
| One of two or three views | One segmented control | `ToggleGroup`, `ui/toggle-group.tsx`; used by `EvalResults` | `/evals` | live |
| What is there beside what is coming | Two lists, row beside row, one note under both | `PairedLists`, `ui/shared-lines.tsx`; used by `Today`, `site/factory/_components/FactorySections.tsx` | `/factory` | live |
| Several points about one picture | Numbered side bar beside a window | `ShowcaseTabs`, `ui/showcase-tabs.tsx`; used by `VinayaSections`, `site/_components/hero-canvas/VinayaPresentation.tsx` | `/harness`, wide screens | live |
| The same on a phone | Tabs as the panel's top edge | `ShowcasePanelTabs`, `ui/showcase-panel-tabs.tsx` | `/harness`, phones | live |
| Who does what | Columns of role icons, then a row of decisions | `Team`, `site/harness/_components/HarnessSections.tsx` | `/harness` | live |
| Rules or promises | Numbered lines between hairlines | `NeverSection`, `site/brain/_components/sections.tsx` | `/brain` | live |
| Settings with their values and keys | Quiet rows between hairlines on a band, level with the file beside them, what stays with a person in a strip under both | `Limits`, `site/factory/_components/FactorySections.tsx` | `/factory` | live |
| Big figures | Numbers that count up once | `Figures`, `site/_components/loop-page/Figures.tsx` | Loop and Engine pages | live |
| Commands to copy | Metal plate: a small label over each command, one muted sentence under it, the engraved mark beside them on the landing | `CommandBand`, `ui/command-band.tsx`; used by `ZeroLockInSection`, `site/_components/landing/ZeroLockInSection.tsx`, and `Command`, `site/factory/_components/FactorySections.tsx` | Landing, last section; `/factory` | live |
| One command under a title that names it | `TerminalCommand` alone | `TerminalCommand`, `ui/terminal-command.tsx` | `/harness`, the docs' command reference | live |
| A copy control | Copy sign, or words beside it, that says whether it worked | `CopyButton`, `ui/copy-button.tsx` | Docs, inside every `CodeWindow` that offers a copy | live |
| A choice between two sides | Two short words, the picked one filled | `Switch`, `ui/switch.tsx` | `/factory` | live |
| Whether Vinaya's own Log is sending | A small hexagon beside the word: green, breathing slowly, while it is; an outline otherwise. In Vinaya Brain's bar, three small hexagons taking turns while it is being updated, and a calm heartbeat line while it is quiet | `LiveMark`, `ui/live-mark.tsx`; the site's link is `LiveLabel`, `site/_components/LiveMark.tsx` | The top bar's "Live" link and Vinaya Brain's bar | live |
| A quiet link to another page | Words and an arrow | `ArrowLink`, `site/_components/ArrowLink.tsx` | Landing, `/harness`, `/brain`, `/factory` | live |
| A milestone report, a list of proposals | Report and list | `MilestoneReport`, `ImproverProposals`, `site/_components/landing/FeatureSections.tsx` | The presentation behind the landing's older openings | by address |

### Heroes, backdrops, marks

| You need | Pattern | Component and file | On the site | Status |
| --- | --- | --- | --- | --- |
| The landing's hero | Factory hexagon | `site/_components/hero-canvas/FactoryOpening.tsx`; its words in `site/_components/hero-canvas/FactoryCopy.tsx` | Landing | live |
| A product page's hero | Four metal tiles | `TilesStage`, `site/_components/hero-tiles/TilesStage.tsx` | `/harness`, `/brain` | live |
| The factory page's hero | Three flat plates, a pipe from the Factory round each of its two products | `FactoryStage`, `site/_components/hero-factory/FactoryStage.tsx`; its words and links in `site/factory/_components/FactoryTilesHero.tsx` | `/factory` | live |
| The landing's older openings | Mark and loop scene | `site/_components/hero-canvas/hero-scene.js` | `/?opening=retract`, `/?opening=original` | by address |
| One sky under a whole page | Drifting points, pinned; `density` thins them | `SkyPage`, `site/_components/hero-canvas/SkyPage.tsx` | Landing, `/factory`, loop and Engine pages | live |
| Colour behind a section | Soft glow | `AuraGlow`, `site/_components/AuraGlow.tsx` | `/factory`, `/harness`, loop and Engine pages | live |
| Doors to the products | Three hexagon portals | `ProductPortals`, `site/_components/hero-canvas/ProductPortals.tsx` | Landing, near the end | live |
| A mark on bare metal | Engraving burned in once | `EngravedMark`, `ui/engraved-mark.tsx`; drawings in `site/_components/engravings.ts` | Landing panels, Brain part panels, footer | live |
| An icon for a product, agent or subject | Name to icon | `NamedIcon`, `site/_components/icons/named-icon.tsx` | Everywhere | live |

A tile with detail is a hero's subject. Tiles with an icon and a name are products and parts. Pipes and flame are the factory that joins them.

The box-and-arrow process diagram in the docs guides has its own reference, [`process-components.md`](process-components.md). Colours, type and components, live and with their contrast, are on the design system page (`/design-system`). Every file that keeps this look, a rule, a skill, a check or a test, is listed under Guidance there (`/design-system/guidance`).

## House rules

- **Components first.** Compose from `@vinaya/ui`; set type through `Text` and `Heading` props. Classes at the call site are for layout only.
- **Variables only.** No colour literal, no palette class, no arbitrary size, no CSS module: the site has none.
- **Headings by role.** A page head is `display`, a section is `headline`, a panel or tile is smaller. A picture of the app adds no heading to the page's outline.
- **Icons.** The registry for products, agents and subjects, `lucide-react` for the rest, `BrandIcon` for other companies' marks. Icons are outlined and thin.
- **Shadows.** Leave them to the library's panels. Do not add one to a card, a tile or a window.
- **Motion.** Cards never move. Under a pointer a tile changes its light; only the picture inside a product card may move, as the next rule says. Content replaced in place uses `FadeSwap`. Section titles do not animate in, except the landing's last one. Every animation has a still state for reduced motion.
- **Motion in the six product cards.** At rest their pictures are still. While a card is pointed at or focused from the keyboard, its picture plays one quiet motion that ends on what the product gives, and holds or goes on slowly until the card is left: the pull request merged, the code shipped, the failing task passing, the Log written. All on the heroes’ one curve; none under reduced motion or on touch.
- **Names.** The product is the Vinaya Harness, with a capital H, wherever a reader sees it. A browser tab reads `<Page> · Vinaya <Part>`, as in `Findings · Vinaya Brain`.
- **Top bar.** It is `h-14`. Code that needs its height uses `3.5rem` or measures it, never 56px.
- **Words.** Plain and short, for a first-time reader.

## What not to do

- Do not draw a generic box-and-arrow diagram. Use stations on a wire, or the small-picture kit.
- Do not add metal, bevels or 3D depth to a page body beyond the places listed above.
- Do not invent colours, or copy them from memory.
- Before drawing a new way to show a kind of information (a command, a file, a status, a figure), find how the site already shows it and use that.
- Do not draw a new version of a pattern that exists. Extend its file, or say why it does not fit.
- Do not design in light only, or in dark only.
- Do not take the docs' process diagram as the look of the public pages.

## Keeping this file true

A change that adds, moves or retires a pattern, a material or a 3D place updates its row here in the same change.
