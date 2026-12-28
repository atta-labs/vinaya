# The process components

Reference for the components under `apps/vinaya-portal/src/process`: the box-and-arrow process diagram of the docs guides, the chat window drawn inside it, and their data. They are not the look of the public pages: for that, and for which pattern to reuse, read [`DESIGN.md`](DESIGN.md).

Paths below are relative to `apps/vinaya-portal/src/process`.

## 1. Tones

One hue per stage family, each a theme variable. There are no tone variables and no `data-tone`. A component that belongs to a stage takes a `tone` prop and picks its classes from the maps in `tone.ts`, which write each class out whole for Tailwind.

| Tone | Theme token | Stage family |
|---|---|---|
| `product` | `chart-5` | outside Vinaya: Linear, Jira, the engineering need |
| `think` | `chart-3` | Architect, Planner |
| `exec` | `chart-4` | loop, gates, merge |
| `retro` | `chart-2` | archive, Improver |
| `hot` | `destructive` | vibe issue |
| `log` | `primary` | the Log, the Brain |
| `neutral` | `muted-foreground` | cards that belong to no stage |

## 2. The data

`types.ts` holds the tones and the four flows. `diagram/nodes.ts` holds the diagram's cards, stages and arrows. `fixtures/` holds the sample figures.

| Flow | Diagram's name |
|---|---|
| `feature` | Deploy complex work |
| `medium` | Deploy medium work |
| `backlog` | Deploy backlog issues |
| `hot` | Deploy a vibe issue |

- `fixtures/records.ts`: what a finished run of each flow leaves, for the Log and Mission Control cards: its loops, how many events, and the last four.
- `fixtures/lifecycle.ts`: the report's figures and the proposals. The diagram, the menu's previews and the milestone report all read them.
- Log event names are the real families, such as `gate.summary` and `dispatch.dispatched`.
- Copy is for a first-time reader: plain words, no insider vocabulary.

## 3. The diagram (`diagram/`)

- **FlowOnlyDiagram** `{ flow, scale? }` and **WholeProcessDiagram** (`ProcessFlows.tsx`) are what a page renders: still pictures, nothing in them is picked or played.
- **ProcessDiagram** `{ drawn, scale? }` stacks the stage components of `stages.tsx`, with the Log and the Brain side by side under them. `drawn` is one flow, or `all`. Arrows are `react-archer` relations (`links.tsx`). Nodes and arrows are data in `nodes.ts`; each declares `flows`, the flows that pass through it, and only those of the drawn flow are drawn.
- **DiagramCard** `{ node }` is one card. The small drawings inside a card come from `mocks.tsx`, picked by the node's `mock`.
- The frames light as the reader scrolls to them, and stay lit.
- A change to a layer in `stages.tsx` reaches every diagram that draws it.

## 4. The chat window (`components/ChatWindow.tsx`)

**ChatWindow** `{ lines }` draws a session in the Claude Code desktop app on the library `Card`, for the vibe issue's card. It holds dense mono text, so it stays flat.

## 5. Shared pieces

- **BrandIcon** (`components/BrandIcon.tsx`): other companies' marks, used across the site.
- **CastPlayer** (`components/CastPlayer.tsx`): a terminal recording as text, drawn in the product sections (`SectionVisuals.tsx`).

## 6. Do and don't

- Do pass `tone` to a component that belongs to a stage. Don't add colour variables.
- Do name events as the Log names them. Don't invent families.
- Do change the props here in the change that adds one.
- Don't use this family outside the docs guides. On any other public page, draw stations on a wire instead.
