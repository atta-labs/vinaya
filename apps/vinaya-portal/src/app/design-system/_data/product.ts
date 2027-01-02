/* The pieces Vinaya is made of, in the order the Product page shows them. Each has its specimen, by its `id`, in `PIECES`
   (`_components/product/pieces.tsx`). A state the code does not have is never drawn. */

export interface Piece {
  id: string
  name: string
  /** Where it lives, in one line. */
  line: string
  /** Its specimen takes the whole width, under its name. */
  wide?: boolean
}

export interface PieceGroup {
  id: string
  name: string
  line: string
  pieces: readonly Piece[]
}

export const PRODUCT_GROUPS = [
  {
    id: 'layout',
    name: 'Layout',
    line: 'How a page is put together.',
    pieces: [
      {
        id: 'bento',
        name: 'Bento',
        line: 'Six product cards on the landing, and the picture tiles of the Brain’s part pages',
        wide: true
      },
      {
        id: 'showcase-panel',
        name: 'Showcase panel',
        line: 'The product shown large, on the landing and the Brain’s part pages',
        wide: true
      },
      { id: 'page-head', name: 'Page head', line: 'Opens a page: centred, or to the left on a Brain part', wide: true },
      {
        id: 'section-heading',
        name: 'Section heading',
        line: 'Opens every section: one headline, one grey line',
        wide: true
      },
      {
        id: 'rule-strip',
        name: 'Rule strip',
        line: 'Several short, equal items: columns of one panel',
        wide: true
      },
      {
        id: 'paired-lists',
        name: 'Paired lists',
        line: 'Two lists side by side, row beside row, with one note under both',
        wide: true
      },
      {
        id: 'row-panel',
        name: 'Row panel',
        line: 'Texts of very different length: a row each, as tall as its own text',
        wide: true
      },
      {
        id: 'footed-cards',
        name: 'Footed cards',
        line: 'Separate cards in a row, one fact pinned to the foot of each',
        wide: true
      },
      {
        id: 'command-band',
        name: 'Command band',
        line: 'Commands to copy on one plate, on the landing and the factory page',
        wide: true
      },
      {
        id: 'band',
        name: 'Band with surfaces',
        line: 'Several surfaces read as one, on the Harness page and in the footer',
        wide: true
      },
      { id: 'numbered-lines', name: 'Numbered lines', line: 'Rules between hairlines, on the Brain page', wide: true },
      {
        id: 'big-figures',
        name: 'Big figures',
        line: 'Count up once when they are seen, on the loop and Engine pages',
        wide: true
      }
    ]
  },
  {
    id: 'harness',
    name: 'Harness',
    line: 'How a task moves from a plan to merged code.',
    pieces: [
      {
        id: 'station-tile',
        name: 'Station tile',
        line: 'One station on a line of stages: the Harness page, the factory page and Mission Control'
      },
      { id: 'station-wire', name: 'Station wire', line: 'Joins two stations, with a light running while work does' },
      { id: 'live-hexagon', name: 'Live hexagon', line: 'Beside “Live”: green and breathing while the Log is sending' },
      { id: 'station-line', name: 'Station line', line: 'A round of review, with its one way back', wide: true },
      { id: 'flow-link', name: 'Flow link', line: 'Joins two windows of one picture, sparks running along it' },
      { id: 'small-picture', name: 'Small picture', line: 'One moment of a loop, on the pages of the two loops' },
      { id: 'loop-mark', name: 'Loop mark', line: 'Over the name of each loop’s page' },
      { id: 'hexagon-tile', name: 'Hexagon tile', line: 'In the switch for theme and surface' },
      { id: 'engraved-mark', name: 'Engraved mark', line: 'On the landing’s panels and in the footer' },
      {
        id: 'terminal-command',
        name: 'Terminal command',
        line: 'Wherever there is something to run. A click copies it'
      },
      { id: 'app-window', name: 'App window', line: 'Holds every picture of the app' }
    ]
  },
  {
    id: 'brain',
    name: 'Brain',
    line: 'The app: Mission Control and Statistics, on the demo’s data.',
    pieces: [
      {
        id: 'status-mark',
        name: 'Status mark',
        line: 'One icon, word and colour a state: a thing in a hexagon, a result on its own',
        wide: true
      },
      { id: 'state-counts', name: 'State counts', line: 'Tasks in each state, atop Mission Control', wide: true },
      { id: 'stat', name: 'Stat', line: 'One figure and what it counts, on every screen of the app', wide: true },
      { id: 'description-list', name: 'Description list', line: 'Facts about one task or one record' },
      { id: 'alert', name: 'Alert', line: 'A notice beside what it is about', wide: true },
      { id: 'figure-strip', name: 'Figure strip', line: 'Over the answers in Statistics', wide: true },
      {
        id: 'brain-bar',
        name: 'Brain top bar',
        line: 'Screens, live hexagon, look and About, open and closed',
        wide: true
      },
      {
        id: 'screen-bar',
        name: 'Screen bar',
        line: 'Over Statistics and Findings: name, what was read, filters and views',
        wide: true
      },
      {
        id: 'reading-bar',
        name: 'Reading bar',
        line: 'Over a long page: where the reader is, once the title has scrolled away',
        wide: true
      },
      { id: 'task-row', name: 'Task row', line: 'One task on the board’s Line view, in each state', wide: true },
      { id: 'board', name: 'Board', line: 'Mission Control. Press a count to filter, a task to open it', wide: true },
      { id: 'live-feed', name: 'Live feed', line: 'Every task’s lines in one stream, beside the board', wide: true },
      { id: 'task-drawer', name: 'Task drawer', line: 'Opens from a row of the board' },
      { id: 'task-head', name: 'Task head', line: 'What a task is and where it stands, atop its drawer' },
      { id: 'waiting-notice', name: 'Waiting notice', line: 'Why a task stopped, and the command to run' },
      {
        id: 'round-card',
        name: 'Round card',
        line: 'Each agent’s turn in a round, timed, with its verdict',
        wide: true
      },
      { id: 'task-tokens', name: 'Task tokens', line: 'Each role’s tokens in each round; unknown is not zero' },
      { id: 'terminal', name: 'Terminal', line: 'In the drawer and on a task’s own page', wide: true },
      {
        id: 'answer-card',
        name: 'Answer card',
        line: 'One question in Statistics, with a figure or without',
        wide: true
      },
      {
        id: 'answer-table',
        name: 'Answer table',
        line: 'The shared table with rows to pick; on a phone each row is a block',
        wide: true
      },
      { id: 'question-list', name: 'Question list', line: 'Every question at once, on the Statistics page' },
      {
        id: 'screen-states',
        name: 'Screen states',
        line: 'In Statistics and Mission Control, where the content would be',
        wide: true
      }
    ]
  },
  {
    id: 'data',
    name: 'Data',
    line: 'Results that are read, compared and opened.',
    pieces: [
      { id: 'tables', name: 'Tables', line: 'Which table to take, by what it has to show', wide: true },
      {
        id: 'score-badge',
        name: 'Score badge',
        line: 'Right out of tries, or the state that stands in its place',
        wide: true
      },
      {
        id: 'row-that-opens',
        name: 'Row that opens',
        line: 'A table row that shows more in place, one at a time',
        wide: true
      },
      {
        id: 'comparison-table',
        name: 'Comparison table',
        line: 'The same things compared across columns, in named groups',
        wide: true
      }
    ]
  }
] as const satisfies readonly PieceGroup[]

/** Addresses a place had before, by its id now: links to them still arrive. */
export const OLD_ANCHORS: Readonly<Record<string, string>> = {
  layout: 'page',
  bento: 'bento-grid',
  'row-panel': 'choice-tiles'
}

export type PieceId = (typeof PRODUCT_GROUPS)[number]['pieces'][number]['id']

export const PIECES_SHOWN: readonly (Piece & { id: PieceId })[] = PRODUCT_GROUPS.flatMap(
  ({ pieces }): (Piece & { id: PieceId })[] => [...pieces]
)
