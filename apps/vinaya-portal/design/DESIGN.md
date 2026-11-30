# Vinaya Development Harness — DESIGN.md

The public site that explains Vinaya: a landing page, the Harness and Brain pages the top bar leads to, and the docs. Dark first, light supported. The CMS theme (shadcn tokens) is the base; the site adds one layer: a stage palette.

Files: `src/ui/styles/site.css` (tokens; the portal's stylesheet, which imports the shared global stylesheet `@vinaya/ui/styles/globals.css`), `packages/ui/src` at the repository root (the component library, `@vinaya/ui`, shared by every Vinaya web app), `src/ui/topbar` and `src/ui/footer` (the portal's own chrome), `src/process/types.ts` (the model), `src/process/fixtures/` (the only data), `src/process/components/` (the components), `src/process/diagram/` (the diagram), `src/process/system/` (the design system: a sidebar shell and one section page each under `/system`).

Rules inherited from the attalabs UI package, applied in full: components over raw primitives, theme tokens only (no palette classes, no hex, no `text-white`), no inline styles except computed numbers, named exports. The `animate` library is the one in use; `installed/` files are upstream pastes and are never edited.

**`installed/` is attalabs, byte for byte.** The library's installed pastes — `packages/ui/src/libraries/*/installed/` and `packages/ui/src/components/table/installed.tsx` in the shared `@vinaya/ui` package — are exact copies of their attalabs originals: never edited, never reformatted (excluded from Biome in `biome.json`, exempt from the UI rules check), never invented; they moved into the package unchanged. Any change in behaviour goes in the wrapper layer (`libraries/*/components/`). Not every file in `installed/` is a real animate-ui paste: only `installed/animate-ui/primitives/` is; `card.tsx`, `badge.tsx`, `dropdown-menu.tsx`, `popover.tsx`, `select.tsx` and `table.tsx` were hand-written in attalabs.

**Cards do not move.** The animate library's `Card` is written in the wrapper (`libraries/animate/components/card.tsx`): same markup, no hover lift. It does not import the hand-written `installed/card.tsx`, which lifts every card 2px on hover.

**Top-bar buttons do not move.** The animate `Button` scales on hover (1.05) and on tap (0.95); every top-bar button passes `hoverScale={1} tapScale={1}`, the component's own props.

**Atoms are not styled.** `Button`, `Badge`, `Card`, `Table`, `Tabs`, `Heading`, `Text` are used as the library ships them: their variants and sizes, nothing else. Tailwind classes on them are for layout only (grid, gap, margin, width). Type is set through `Text` and `Heading` props, never classes: `variant` picks a role (`Text`: `eyebrow`, `lead`, `intro`, `title`, `figure`, `stat`, `numeral`; `Heading`: `display`, `headline`, `page`, `title`, `subtitle`), and `size`, `weight`, `family`, `tone` (`muted`, `foreground`, `accent`) and `leading` adjust it. The other atoms work the same way: `Badge` (`variant` `label`, `code`, `status`; `size` `2xs`…`2xl`; `tone` `primary`, `accent`, `success`, `warning`, `destructive`, `retired`), `Card` (`variant` `flat`, `inset`, `terminal`, `link`, `square`, `hover`; `CardTitle` `size`, `weight`, `family`), `Button` (`variant` `subtle`, `field`, `code`, `inverse`, `inverse-outline`; `size` `xl`) `Table` (`variant` `docs`, `data`) and `NextLink` (`variant` `prose`, `link`, `nav`, `subtle`, `quiet`, `card`, `unstyled`, `button`). Stage colour stays the `tone.ts` maps. Type sizes, line heights and tracking come from the theme's scale steps only, never bracket values; the one exception is a scaled drawing (the CSS-zoomed diagram miniatures, the `--k`-scaled SVG scene, the pad screen's container units) and `Code`'s size relative to its text. A composite the library lacks (a Banner, a LogRail, a choice card) is composed from `Card` and the other atoms, never hand-drawn. Icons: `lucide-react` for everything generic; brand marks through `BrandIcon` (simple-icons paths in `currentColor`: Linear, Jira, Claude (Claude's own mark, `siClaude`), Anthropic, Codex (OpenAI), Apple, Linux, Asana, Cloudflare, GitHub), never inline SVG.

---

## 0. The portal

The site is the Vinaya portal. It borrows content and builds the rest: the doctrine and CLI data from the published `@attalabs/*` npm packages, the theme and branding from the shared Sanity project, read at build or render time.

**Structure.**

- **Top bar** (`src/ui/topbar`, its menus in `src/app/(site)/_components/site-nav.tsx`): Vinaya Harness ▾ (cards for the harness page's sections: Ways of work, Life cycle, Agents, Capabilities), Vinaya Brain ▾ (Mission Control, Statistics, Findings, Proposals, each with a live preview from `menu-previews.tsx`) and Docs ▾ (one row per docs group). Each menu's footer is a block of the site map. Footer: `src/ui/footer`; outside the docs it carries the site map (`SiteMap.tsx`).
- **Home** (`src/app/(site)/page.tsx`): one scroll over one sky (`SkyPage`): the hero, which plays on its own clock (`VinayaHeroEmblem` on `SELF_PLAYING_TIMELINE`, `hero-timeline.ts`), the five sections of what Vinaya is (`VinayaSections`), the product portals (`ProductPortals`), then Zero lock-in (`ZeroLockInSection`).
- **Harness** (`/harness`, with `/harness/plan-review-loop` and `/harness/dev-review-loop`): the harness page, built from `SitePageView` and the sections in `vinaya-process/_components/ProcessLanding.tsx`; each loop has its own hand-built page (`loop-page/`).
- **Brain** (`/brain/*`): Statistics and Proposals are hand-built `FeaturePage`s; Mission Control and Findings are plain pages declared in `site-pages.ts` and rendered by the one catch-all route (`[...slug]`).
- **Docs** (`/docs/*`, one sidebar layout, `docs/(guide)/`, nav in `docs/_lib/portal-docs.ts`, pages from `src/content/docs-tree/`). Only what a person runs is documented; commands the Operator and the agents call are not listed.
- **`/system`**: the design system, one section page per component family, each rendered with every fixture.

No old address redirects: a page that is gone is gone.

The repo root for the docs loaders is wherever the installed doctrine sits (`node_modules/@attalabs/vinaya/vinaya-strict`); the lab has no `vinaya.config.json`.

---

## 1. Tokens

**Base.** The CMS is the source of truth: the only theme variables are the ones the CMS theme renders (`packages/cms/src/utils/theme.ts`, field names mapped in `packages/cms/src/types.ts`). Local CSS only maps them into Tailwind (`--color-x: var(--x)` in the shared global stylesheet, `packages/ui/src/styles/globals.css`); it never defines a value or a variable of its own. The rendered set today:

- shadcn: `background`, `foreground`, `card(-foreground)`, `popover(-foreground)`, `primary(-foreground)`, `secondary(-foreground)`, `muted(-foreground)`, `accent(-foreground)`, `destructive(-foreground)`, `border`, `input`, `ring`, `chart-1`…`chart-5`, `sidebar-*`, `radius`, `font-sans`, `font-serif`, `font-mono`
- CMS extras: `success(-foreground)`, `warning(-foreground)`, `primary-hover`, `secondary-hover`, `shadow-color`, `shadow-2xs`…`shadow-2xl`, `header-background`, `gradient-primary`, `gradient-background`, `gradient-card`, `spacing`, `tracking-normal`

Shades are opacity on these (`bg-chart-3/10`). Nothing in `src/process` sets a raw colour.

**Stage palette.** One hue per stage family, each a shadcn theme token the CMS renders (theme Obsidian today). There are no tone variables and no `data-tone`: the only colour variables in the app are the CMS theme's. A component that belongs to a stage takes a `tone` prop and picks its classes from the maps in `src/process/tone.ts` (`toneText`, `toneBg`, `toneBorder`, `toneMarker`, `toneTint`, `toneBefore`), which write each class out whole for Tailwind. A component whose tone never changes uses the token class directly (`text-chart-3`). Chat lines read the window's tone from the `LineTone` context.

| Tone | Theme token | Stage family |
|---|---|---|
| `product` | `chart-5` | outside Vinaya: Linear, Jira, the engineering need |
| `think` | `chart-3` | Architect, Planner |
| `exec` | `chart-4` | loop, gates, merge |
| `retro` | `chart-2` | archive, Improver |
| `hot` | `destructive` | hot Issue, hot mode |
| `log` | `primary` | the Log, Studio |
| `ok` (no tone) | `chart-2` | a gate that passed: a chat line's `✓` |
| `neutral` | `muted-foreground` | cards that belong to no stage |

The 3D scene cannot read CSS classes, so it resolves the same theme tokens (`--chart-3`, `--chart-4`, `--chart-2`, `--primary`, `--destructive`) through a canvas (`resolveColor`) at mount and on every state change; oklch included.

**Type.** UI: the CMS sans. Everything that is a command, an event, a label, a figure or an identifier: Geist Mono (`font-mono`), `tabular-nums` on figures. Eyebrows are 11px mono, uppercase, +12% tracking.

| Style | Size / line / tracking | Use |
|---|---|---|
| `h1` | clamp(30, 4.4vw, 46) / 1.06 / −2% | the intro question |
| `h2` | clamp(24, 3vw, 34) / 1.12 / −2% | step titles |
| `body` | 15 / 1.5 | step text, muted |
| `chat` | 12.5 / 20 mono | every typed line |
| `label` | 11 / 16 / +12% caps mono | eyebrows, pills, chips, rail |

**Scrollbars** thin, in `muted-foreground` at 35%, on every element (`site.css`).

**Bar height** The top bar is `h-14`, 3.5rem, so its pixels follow the theme's root font size (18px here: 63px). Layout classes use `3.5rem`; the scroll code measures the bar. Never hard-code 56px.

**Spacing** base 4px. Gaps used: 1.5 2 2.5 3 4 (6 8 10 12 16px). Section gap on `/system`: 16 (64px).
**Radii** md 6 (chips) · lg 8 (stat tile) · xl 12 (cards, windows, rail) · 2xl 16 (overlay sheet) · full (pills, buttons).
**Motion** The interactive page has no clock: the reader's scroll drives every animation, forward and back. Each step owns a scroll runway (`max(640px, 40px × lines)`); its lines type in over the first 82% (`LINES_END`), word by word, and what the step produces shows for the rest. The note beside a step reveals letter by letter over the first 45% of the runway (`ScrubLetters`: each letter fades in and rises 4px; windows overlap). `site-in` 300ms ease-out when a line first mounts; `site-blink` 600ms for a running gate. `prefers-reduced-motion`: every step renders finished.

---

## 2. The model

`src/process/types.ts`. The four scenarios, one **Flow** each. Scenario copy (labels, tags, descriptions, Upstream) stays high level: no tranche, Architect or Milestone.

| Flow | Label | Title | Scope |
|---|---|---|---|
| `feature` | Complex work | Deploy complex work | Multiple projects or features |
| `medium` | Medium work | Deploy medium work | Complex features, fixes or refactors |
| `backlog` | Simple task | Deploy a backlog issue | Simple chore, feature, fix or refactor |
| `hot` | Hot issue | Deploy a hot issue | Hot chore, feature or fix (pair programming on the Issue's branch, not straight on main) |

A **Flow** has `tranches` and ordered `steps`. A **Step** has a `kind` (`intro`, `chat`, `exec`, `archive`, `improve`), a `stage`, its copy, and what the reader's scroll types: `lines` (chat or terminal), a `tranche` (exec derives the lines per task; `logFull` shows only that many tasks in full, then each tranche as one Operator dispatch line and one merge line — Complex work's 52 tasks show two in full), `closingLines`, `stats`, `proposals`. A **ChatLine** carries an optional **LineEffect**: Log events, a gate state. **SceneState** is the one object the 3D scene reads (on `/system` only for now).

**Replay** (`replay.ts`, pure). The page state is one **Cursor**: the step in view and the scroll progress through it. `replay(flow, agent, cursor)` re-applies every line effect up to the cursor and returns the Log, the gates and each task's state; scrolling back undoes what scrolling forward did. `stepLines`, `execLines`, `shownAt` live here too.

Rules:
- A component takes data and renders any flow. `/system` proves it by rendering with each fixture.
- Log event names are the real families: `gate.summary`, `dev_review_loop.round_started`, `dispatch.dispatched`, `forge_write.written`.
- Commands are real: `vinaya task run <tranche> <n> --agent <claude|codex>`, `--issue <n>`, `/vinaya architect`, `/vinaya planner`.
- Captions come from the Vinaya Development Harness document. New copy is a documented exception.
- Copy is for a first-time reader: plain words, no insider vocabulary (no doctrine, Surface, Ring numbers, Principal, tranche intents, briefs frozen). The role that runs the work and reads the report is the Operator, on both sides of the page. A task in full is nine lines: dispatch, the developer at work, checks before commit and push, the pull request, CI, two fresh reviewers, the merge, the audit.

---

## 3. Components

Props are the contract. When a prop is added, this file changes in the same commit.

### Primitives (`primitives.tsx`)
- **Eyebrow** `{ tone?, size? }` — muted by default; toned when a stage owns it. `size='xl'` makes it a headline (the scenario cards' title).
- **Pill** `{ tone?, lit? }` — HUD stage and flow labels. Lit = tone border and text.
- **BigBullets** `{ items, size?, stagger? }` — big, short bullets on the library `Text` (`lg` or `xl`); `stagger` fades them in one after another on mount. The setup and the flow cards use it.
- **Banner** `{ tone, title, children? }` — the one tinted callout; closing message of stage 3.
- **StatTiles** `{ stats: {value,label}[] }` — three figures; only on stage 4.

### Environment (`Environment.tsx`)
- **Environment** is five choices: OS, agent, where you drive it, the product management tool (`tracker`: Linear, Jira) and the Log server (`logServer`: Cloudflare, Grafana, Datadog). An environment stored before the last two existed reads back with the defaults (Linear, Cloudflare).
- **EnvironmentProvider** / **useEnvironment** (`environment-context.tsx`) — the reader's environment for any component that renders a choice; null outside the page, where components stay generic.
- **fillEnv** `(text, env)` — copy names the reader's tools: `{tracker}`, `{project}` (a Project in Linear, an Epic in Jira; the article follows), `{logServer}`. With no environment: "Linear or Jira", "Project", "Any log server". Step copy, the conversations, the notes and diagram card lines all go through it; the Log card's footer shows the chosen server's mark.
- **EnvironmentCards** `{ value, onChange }` — setup step 1: the environment as four cards, two by two, like step 2's scenarios. Each card: a label, a short title, then rows of library `Toggle`s (operating system; agent with where you drive it as a second row; product management; log server).
- **EnvironmentOptions** `{ value, onChange, hints? }` — the same choices and toggles as labelled rows, for the top-bar popover. Both read one grouped definition (`groupsFor`).
- **SetupSlide** `{ n, title, actions, children }` — every setup slide is designed at one fixed size (1296 × 900) and scaled down to fit the space under the bar, like a slide in a deck: it never scrolls at any window size, the buttons are always on screen, and content inside it uses no breakpoints. Every setup slide is this one structure: `Setup · n of 2` and the title pinned at the top, the content between, the buttons pinned bottom right with the primary one last. Step label, title and primary button land on the same pixels on every slide.
- **EnvironmentPicker** `{ value, onChange, onDone? }` — setup step 1 on SetupSlide: "Set up your work environment", EnvironmentCards, Continue.
- **EnvironmentMenu** `{ env, onChange }` — the top-bar control: the agent and OS marks and the mode as a word, opening a library `Popover` with EnvironmentOptions (no hints). Changing it keeps the reader where they are.

### Chat (`ChatWindow.tsx`)
- **ChatWindow** `{ surface: 'claude'|'terminal', lines, visible?, partial?, fixed?, env?, tone? }` — pure, on `Card`. `partial` (0..1) shows that share of the next line. A line the reader types (a message, a slash command) types into the window's input, letter by letter, and joins the transcript only once sent; a shell has no separate input, its prompt is the last line. Agent output arrives in the transcript word by word. In the TUIs the welcome header is the first thing in the scrollback and scrolls away, as in the real tools; footers stay one line. `fixed` keeps the height the caller sets; lines scroll inside and the window never grows. `chromeFor(surface, env)` picks one of six chromes. A `terminal` surface is a shell of the reader's OS: `mac-terminal` (traffic lights, zsh), `linux-terminal` (flat title bar). An agent session is `claude-tui` or `codex-tui` in terminal mode, the agent's real terminal UI: Claude Code's pixel mark, version line, `❯` input band, `●` answers, `✻` system lines, the footer with the context bar and auto mode; Codex's `>_` header, the dotted mark as a watermark, `›` input box, model footer. In chat mode it is `claude-app` or `codex-app`: a rail with the brand mark, title bar, bubbles, reply box.
- **TuiLine** `{ line, env }` — a line in an agent's TUI: you type on a band, it answers below. A bare launch command and the launch banner are not shown; the chrome already is them.
- **TerminalLine** `{ line, env }` — one line by `kind`: `cmd` (`$`), `me` (`you`), `ag` (agent name in tone), `skill` (think), `hook` (exec), `ok` (✓ ok), `ev` (log), `out`, `hl`.
- **ChatBubble** `{ line, env }` — the same line in an app: `me` right bubble, `ag` left bubble with the agent's name, a slash `cmd` as a chip, `skill` as a dashed system row, tool output as mono; a bare launch `cmd` is not shown.
- **LogTerminal** `{ events, env }` — the Log as the reader would tail it: a shell of their OS running `vinaya log tail --follow`, one line per event, fixed height.
- **ScrubLetters** `{ text, progress }` — text revealed letter by letter by a progress value, never a timer.

### Cards (`cards.tsx`)
- **ChoiceCard** `{ flow, pressed }` — the four entries: one title, said once, "DEPLOY COMPLEX WORK" (`flow.deploy` as an `lg` Eyebrow: uppercase mono, tone colour, the same size as the Scope line), a **Scope:** line (`flow.scope`), then the flow's `points` as BigBullets (`lg`). Pressed = tone border + inset ring.
- **OutputCard** `{ data: milestone | tranche | issue, status? }` — what a thinking step produces. A tranche is one line per task (number, Issue, title); the Surface is in the tooltip.
- **TaskChips** `{ tasks, status? }` — queued (border), running (exec), done (retro).
- **GatePills** `{ gates: [0|1|2 ×3] }` — Ring 0 hooks, Ring 1 CI, Ring 2 audit. 1 blinks exec, 2 is ok with glow.
- **LogRail** `{ events, total?, max? }` — last `max` events, newest at the bottom, name in tone, detail muted.
- **ProposalCard** `{ kind, title, text, target, created?, onCreate }` — the Improver's proposal; created = retro border, button disabled.
- **Crumbs** `{ active, tone, onPick?, only? }` — `only` lists the stages the flow has; the others are not shown. A diagram stage the flow lacks is mapped to the step the walk lands on, so the bar never lights a missing stage.
  With `onPick` each crumb is a library `Button` that moves the walk there; without it, a `Badge`.

### Steps (`StepSection.tsx`)
- **BriefHeader** `{ brief, tone, env?, progress? }` — a section said like a landing page: `Stage n`, the stage in big type with its command beside it as a **CommandLine**, an optional subtitle, then bullets at the largest Text size, `xl` (what it does, Output). A stage with no command (Self-improvement runs on its own) shows no command line and no "Automatic" bullet; its bullets say how it runs. Bullets appear one by one as the reader scrolls in; they hold their space, so nothing moves. A step with a `brief` shows it instead of its StepHeader. Complex work uses briefs on all five stages (Thinking, Planning, Executing, Retrospecting, Self-improvement) and ends on an `outro` step, back upstream outside Vinaya, laid out like the Upstream intro (the top bar lights Upstream again); the other flows still use StepHeader.
- **CommandLine** `{ command, progress? }` — the stage's command as a terminal line on the library `Card`: a terminal icon, the command typed in letter by letter over the first 12% of the step's scroll, a block cursor (`site-cursor`, in the stage tone) resting at its end. It wraps under the title when there is no room beside it. Reduced motion: typed and still.
- **StepHeader** `{ step }` — eyebrow, title, text, and `emphasis`: one bold sentence the reader must not miss (stage 3 uses it to say the Archivists act on merge, automatically, and what closes in this flow).
- **FlowChoice** `{ flow: FlowKey | null, onPick, onBack?, onStart }` — setup step 2, "What you have to deploy next": the four choices in a 2×2 grid, Back and Start. No description. No card is pressed until the reader clicks one; Start waits for it.
- **FlowMenu** `{ flow, onChange }` (`cards.tsx`) — the top-bar dropdown: the current flow as the trigger, the four flows inside as plain menu items. Hover keeps the menu's own highlight; the current flow is marked with a check (no radio bullets, no second highlight). Changing it restarts the walk at the top of the new flow. Never pass `align` to the animate `DropdownMenuContent`: the installed component forwards it to its div as an HTML attribute, which right-aligns the text.
- **StepView** `{ step, flow, env, progress }` — one step at a scroll progress, pure. It fills its parent's height: copy on top, and on the last step the diagram's own **ImproverCards** below (not for Complex work, whose animation draws the stats and the new Project) (outputs, task states and closing banners are the animation's to show, not a card's). The window takes the height left over (at least 144px), so a step always fits the screen. The Improver's cards hold their place from the start and fade in once the lines are done, so nothing moves.
- **noteFor** `(step, flow)` (`fixtures/notes.ts`) — the words that stand where each step's animation will go.

### The diagram (`diagram/`)
- **ProcessDiagram** `{ moment: { flow, stage, gates?, closed? }, onNode? }` — the document's whole diagram as one SVG component (viewBox 1540 × 1610). The flow runs down the left column; the **Observability & auditability** box on the right holds the Log and Studio, and a dashed arrow from every stage says that stage writes there as it happens, from the first Issue created. Nodes, bands and edges are data in `nodes.ts`; each node declares `flows` (which choices pass through it) and `at` (the stage where it is current).
- **DiagramCard** `{ node, state }` — one card. States from `moment.ts`: `impossible` (the flow never passes here: hatched cover, content hidden), `future` (muted 30%), `now` (lit, tone glow, 2px stroke), `done` (normal), `always` (the observed band). Mocks inside a card (task list, issue, chat, events, loops, stats, proposals) are drawn from the node's `mock`.
- **nodeState / statesAt** — the driver: flow membership first, then stage rank against the moment; the gates node reads the gate state instead.
- Edges carry `flows` too; an edge outside the flow is not drawn.
- **Executing holds everything after the work.** The Gates, Before closure and Retrospecting sections sit inside the Executing container (`StageGroup nested`): the same yellow tone, their borders at 30% until current, every card in them in the Executing tone. Arrows run gates → closure → retrospecting inside the container; the container hands on to Self-improvement, now Stage 3 in the diagram.
- **UpstreamCards** `{ moment }` — Linear, Jira and the engineer's own need. The diagram's upstream stage and the walk's first section render this one component.
- **ImproverCards** `{ moment }` — the Stats and Improver cards. Stage 4 of the diagram and the last step of the walk render this one component. Their contents (`StatRow`, `ProposalList`) read `fixtures/lifecycle.ts`, the same data the life-cycle animation's last altitudes draw.
- **MapView** `{ flow, stage, onFlow, onStage, flows? }`, **MapDialog** (MapView in the library `Dialog`, for `/system/diagram`'s Full screen) and **MomentPicker** (`flows` hides the flow tabs) — the full-screen diagram and its picker; `momentOf(flow, stage)` derives gates and closure from the stage.

### Studio (`StudioTable.tsx`)
- **StudioTable** `{ rows, tone }` — Mission Control columns: task, issue, PR, state, round, phase, gate.

### Scene (`ProcessScene.tsx`)
- **ProcessScene** `{ state: SceneState }` — three.js; reads one object. Stage nodes on a closed curve, task particles, loop orbit in a sandbox, three gate tori, milestone plane. Reduced motion renders once per state.

---

## 4. Do / Don't

- Do pass `tone` to the component that belongs to a stage and colour it from `src/process/tone.ts`; don't add colour variables or `data-tone`.
- Do add a fixture before a component; a component with no fixture state on `/system` does not exist.
- Do name events as the Log names them; don't invent families.
- Don't add a clock: scroll is the only input that moves the page.
- Don't let the scene decide; it draws `SceneState`.

---
