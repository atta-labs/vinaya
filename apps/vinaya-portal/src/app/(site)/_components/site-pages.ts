/**
 * The plain pages the top bar's menus lead to. Each menu column is one page, and each item of the column is a section
 * of it: the item opens the page at its section. A few items are a page of their own. One route renders them all, so
 * a page's address is written once, here.
 */

/** What one menu item says: the menu block it belongs to, its title, its one line, and what it shows. */
export interface SiteItem {
  tag: string
  title: string
  line: string
  shows: readonly string[]
}

/** A menu item with the address it opens: its own page, or its section on its column's page. */
export interface SiteTarget extends SiteItem {
  href: string
}

/**
 * A view the site already draws, by name: a live view (the Log terminal, the milestone report, the Improver's
 * proposals, the configuration file, Studio), one of the demo's agent sessions, or a size of work's flow diagram.
 */
export type SiteVisual =
  | 'log'
  | 'telemetry'
  | 'improver'
  | 'config'
  | 'studio'
  | 'flow-feature'
  | 'flow-medium'
  | 'flow-backlog'
  | 'flow-hot'
  | 'session-terminal'
  | 'session-desktop'
  | 'session-codex'
  | 'session-planner'

/**
 * One section of a page: the item it comes from, at its anchor, what it shows when the site has a view for it, and
 * the docs page that explains it, if one does.
 */
export interface SiteSection extends SiteItem {
  id: string
  visual?: SiteVisual
  docs?: string
}

/** A page: its address, the menu it belongs to, its big title, its one line, then its sections or what it shows. */
export interface SitePage {
  href: string
  tag: string
  title: string
  line: string
  /** The drawn icon beside the title, by name; none when the title names no icon. */
  icon?: string
  shows?: readonly string[]
  sections?: readonly SiteSection[]
  /** What a page of one item shows, and the docs page that explains it, when either exists. */
  visual?: SiteVisual
  docs?: string
}

const ITEMS = {
  cli: {
    tag: 'How you work with it',
    title: 'From your CLI',
    line: 'Vinaya has no app of its own to work in. You drive it from the terminal you already use.',
    shows: [
      'Claude Code or Codex, in your terminal',
      'Load a role and talk to it: Architect, Planner, Operator',
      'Dispatch, close the window: the run carries on',
      'Studio is where you watch; it never drives'
    ]
  },
  desktop: {
    tag: 'How you work with it',
    title: 'From your desktop app',
    line: 'Prefer a window to a terminal? The Claude and Codex desktop apps drive Vinaya the same way.',
    shows: [
      'The Claude desktop app or the Codex app',
      'The same roles: Architect, Planner, Operator',
      'The same commands and the same checks as the terminal',
      'Dispatch, close the window: the run carries on'
    ]
  },
  sandbox: {
    tag: 'How you work with it',
    title: 'Agents in a sandbox',
    line: 'Every agent works confined.',
    shows: [
      'Its own worktree and its own sandbox',
      'Only the tools its role is granted',
      'No credentials: it cannot push, rule or merge on its own'
    ]
  },
  switch: {
    tag: 'How you work with it',
    title: 'Claude Code or Codex',
    line: 'The workflow stays the same; Claude Code or Codex can do each role, and you can change which.',
    shows: [
      'Claude Code or Codex for each role',
      'Out of quota on one? Switch and carry on',
      'Use your own reviewer: Greptile, CodeRabbit',
      'Your own subscription login; no API keys'
    ]
  },
  tracker: {
    tag: 'From tracker to forge',
    title: 'From your tracker',
    line: 'Connect Linear, Jira or GitHub Issues. Vinaya agents do the tracker work for you.',
    shows: [
      'Architect reads your product docs and opens the milestone',
      'Planner writes every task as an issue',
      'The loop reads each task and writes back any stop',
      'Archivist closes tasks, tranches and the milestone',
      'Improver files proposals for a person to approve'
    ]
  },
  forge: {
    tag: 'From tracker to forge',
    title: 'To your forge',
    line: 'Connect GitHub or GitLab. Agents carry each task to a pull request ready to merge.',
    shows: [
      'Developer opens the pull request and keeps it up to date',
      'Fixes failing checks, resolves conflicts with main',
      'Two reviewers post verdicts every round',
      'Checks run on every pull request; merge waits',
      'Audits after merge; branches cleaned'
    ]
  },
  machine: {
    tag: 'From tracker to forge',
    title: 'Local or remote',
    line: 'Runs where you choose: on your own machine, or on a server you reach from it.',
    shows: [
      'Locally: your laptop or workstation',
      'Remotely: your own server',
      'macOS and Linux',
      'No hosted service',
      'Your agents under your own subscription'
    ]
  },
  checks: {
    tag: 'What it guarantees',
    title: 'All the checks',
    line: 'Seven guarantees, held by 37 checks that run on your machine, on the pull request and after merge.',
    shows: [
      'Nothing lands without a pull request',
      'Every task stays in scope',
      'Nothing merges unreviewed',
      'Evidence is always current',
      'Docs and releases keep up with the code',
      'Every task is written so an agent can finish it',
      'After merge, finished work is closed and drift is reported',
      'Add your own checks; none can be switched off silently'
    ]
  },
  reviewed: {
    tag: 'What it guarantees',
    title: 'Nothing merges unreviewed',
    line: 'A code review and a security review of the code as it stands now, or a person waives it by name.',
    shows: [
      'Two reviewers, each in a fresh copy of the work',
      'A review of an older version does not count',
      'A missing or broken review counts as no review'
    ]
  },
  inScope: {
    tag: 'What it guarantees',
    title: 'Every task stays in scope',
    line: 'A task may change only the files it was given.',
    shows: [
      'Each task names the files it may touch',
      'Anything outside is refused, or recorded openly for the reviewers',
      'A branch must belong to a real, ready task',
      'No pushes to work that is already finished'
    ]
  },
  evidence: {
    tag: 'What it guarantees',
    title: 'Evidence is always current',
    line: 'What a pull request claims must be true of the code being merged.',
    shows: [
      'Every pull request says how it was tested',
      'Test results must match the current code, not an earlier version',
      'A stated fact about the code is re-checked; if it stops being true, the merge stops',
      'Items only a person can do keep the merge waiting'
    ]
  },
  factory: {
    tag: 'Fully configurable',
    title: 'Factory mode',
    line: 'One setting between a governed harness and a software factory.',
    shows: [
      'The setting: who merges',
      'Who writes, reviews and merges, before and after',
      'What a person still does',
      'Why it is safe to switch on'
    ]
  },
  loopSettings: {
    tag: 'Fully configurable',
    title: 'The loop',
    line: 'Set how far a task may go before it stops and asks.',
    shows: [
      'Maximum rounds of build and review',
      'Time allowed per task',
      'What a reviewer must find to block a merge: code and security, set apart',
      'Which agent and model does each role',
      'Whether the Operator may rule on a stop'
    ]
  },
  logServer: {
    tag: 'Fully configurable',
    title: 'Your log server',
    line: 'Decide where the Log goes.',
    shows: ['A folder on your machine', 'Your own log server', 'Nowhere: recording can be switched off']
  },
  ownChecks: {
    tag: 'Fully configurable',
    title: 'Your own checks',
    line: 'Your standards become checks every change must pass.',
    shows: [
      'Add a check; it runs in the same three rings',
      'Replace a built-in check, visibly',
      'A ring can never be switched off'
    ]
  },
  thinking: {
    tag: 'Vinaya harness',
    title: 'Thinking',
    line: 'Product work becomes tasks an agent can finish.',
    shows: [
      'Architect reads your product docs, sets the milestone',
      'Planner reads the code, writes every task as an issue',
      'Every claim is checked, then the brief is frozen',
      'You approve the plan'
    ]
  },
  executing: {
    tag: 'Vinaya harness',
    title: 'Executing',
    line: 'Each task runs in a loop until it is ready to merge.',
    shows: [
      'Developer builds in its own worktree',
      'Two fresh reviewers every round: code and security',
      'The Operator starts, holds, resumes and cancels',
      'A stop always says why and who must act'
    ]
  },
  retrospecting: {
    tag: 'Vinaya harness',
    title: 'Retrospecting',
    line: 'On every merge the work is closed and archived.',
    shows: [
      'Archivist closes each task',
      'Tranche Archivist closes tranches and the milestone',
      'Audits after merge catch drift'
    ]
  },
  complexWork: {
    tag: 'Ways of work',
    title: 'Complex work',
    line: 'A feature with product specs: one milestone, several tranches, many tasks.',
    shows: [
      'The Architect designs the feature and opens the milestone',
      'The Planner turns it into tranches of tasks',
      'The loop runs every task, tranche by tranche',
      'Tasks, tranches and the milestone are closed and archived'
    ]
  },
  mediumWork: {
    tag: 'Ways of work',
    title: 'Medium work',
    line: 'An engineering need with several tasks: one standalone tranche.',
    shows: [
      'The Planner plans one tranche: a series of tasks with their briefs',
      'The loop runs each task',
      'The tranche is closed and archived'
    ]
  },
  simpleTask: {
    tag: 'Ways of work',
    title: 'Simple task',
    line: 'A single fix found while working: one backlog issue.',
    shows: ['The Planner writes one backlog issue', 'The loop runs once', 'The task is closed and archived']
  },
  hotIssue: {
    tag: 'Ways of work',
    title: 'Hot issue',
    line: 'Urgent: a light brief, no Planner, the same gates and the same record.',
    shows: [
      'You and one agent, live, in Claude Code or Codex',
      'A light brief, no planning step',
      'The same three rings of checks',
      'The same record in the Log'
    ]
  },
  plan: {
    tag: 'Vinaya harness',
    title: 'Architect and Planner',
    line: 'Plan the work.',
    shows: [
      'The Architect reads your product docs and sets the milestone and its tranches',
      'The Planner reads the real code and writes every task as an issue',
      'Both work with you in Claude Code or Codex'
    ]
  },
  build: {
    tag: 'Vinaya harness',
    title: 'Developer and reviewers',
    line: 'Build it and check it, round after round.',
    shows: [
      'The Developer builds the task in its own worktree and sandbox',
      'A code reviewer and a security reviewer, each fresh every round',
      'Rounds go on until both approve, or the task stops and says why'
    ]
  },
  run: {
    tag: 'Vinaya harness',
    title: 'Operator',
    line: 'Starts, watches and lands the work.',
    shows: [
      'Starts, holds, resumes and cancels runs',
      'Brings each stop to whoever must act',
      'Merges when factory mode is on'
    ]
  },
  close: {
    tag: 'Vinaya harness',
    title: 'Archivist',
    line: 'Close it and archive it.',
    shows: [
      'The Archivist closes each task on merge',
      'The Tranche Archivist closes tranches and the milestone',
      'What the work taught goes to Studio'
    ]
  },
  tools: {
    tag: 'Vinaya harness',
    title: 'The tool catalogue',
    line: 'Everything the agents do for you, tool by tool.',
    shows: [
      'In your tracker: write, read, close issues',
      'On your forge: open, edit, fix and land pull requests',
      'On your machine: worktrees, sandboxes, clean-up',
      'Run control: start, hold, resume, cancel'
    ]
  },
  missionControl: {
    tag: 'Vinaya Brain',
    title: 'Mission Control',
    line: 'Every agent and every task, live.',
    shows: [
      'One row per task: who is working, which round, what it waits on',
      'A live clock: silent runs turn amber, then presumed dead',
      'Stops: why, and who must act',
      'Your own agents by their own names'
    ]
  },
  sdk: {
    tag: 'Vinaya Brain',
    title: 'Log SDK',
    line: 'Keep your own loop. Add a few report calls. Get the Log and everything built on it.',
    shows: [
      'What lights up: run row, live clock, rounds, your agents by name, cost per task',
      'The nine calls; three are enough to start',
      'What it never does'
    ]
  },
  logEvents: {
    tag: 'Vinaya Brain',
    title: 'Events',
    line: 'One event contract for every loop.',
    shows: [
      'Every check, review, decision and stop',
      'Typed, with who made it',
      'Marked governed or reported',
      'Your own custom events'
    ]
  },
  logDelivery: {
    tag: 'Vinaya Brain',
    title: 'Delivery',
    line: 'Where the Log goes.',
    shows: ['Live, as it happens', 'To a folder or your own log server', 'Nothing sensitive: no prompts, no reasoning']
  },
  findings: {
    tag: 'Vinaya Brain',
    title: 'Findings',
    line: 'What keeps costing you, with the evidence.',
    shows: [
      'Patterns across many runs, never one',
      'Each with the runs and events behind it',
      'Where rounds are lost, which check catches most, which findings recur',
      'A finding becomes a proposal you approve'
    ]
  },
  planReview: {
    tag: 'Vinaya harness',
    title: 'Plan review loop',
    line: 'Draft, review, approve: no task is written before its plan is reviewed.',
    shows: [
      'The Planner drafts the plan from the real code',
      'Rule checks run on every draft',
      'A fresh Plan reviewer reads it, read-only, against six questions',
      'The Planner revises: two rounds by default',
      'You approve; only then are the tasks published as issues'
    ]
  },
  built: {
    tag: 'Docs',
    title: 'How it is built',
    line: 'The generic harness, for the reader who wants the architecture.',
    shows: [
      'The picture: harness, a process, tracker, forge',
      'One contract: a task in, a pull request or a stop out',
      'Three ways to run it',
      'Write your own process'
    ]
  }
} as const satisfies Record<string, SiteItem>

type ItemKey = keyof typeof ITEMS

/**
 * What each item shows on its page: a view the site already draws, so the pages reuse the landing's and the demo's
 * own pieces. An item with no view yet shows its points as a list.
 */
const VISUALS: Partial<Record<ItemKey, SiteVisual>> = {
  cli: 'session-terminal',
  desktop: 'session-desktop',
  switch: 'session-codex',
  tracker: 'session-planner',
  planReview: 'session-planner',
  forge: 'log',
  checks: 'log',
  loopSettings: 'studio',
  logServer: 'log',
  ownChecks: 'config',
  thinking: 'session-terminal',
  executing: 'studio',
  retrospecting: 'log',
  complexWork: 'flow-feature',
  mediumWork: 'flow-medium',
  simpleTask: 'flow-backlog',
  hotIssue: 'flow-hot',
  plan: 'session-terminal',
  build: 'studio',
  close: 'log',
  missionControl: 'studio',
  findings: 'telemetry',
  logEvents: 'log',
  logDelivery: 'config'
}

/**
 * The docs page that explains each item, where one exists. The site page shows the item; the docs explain it, so
 * each section ends with a way into its docs. An item with no docs page yet has no entry.
 */
export const SITE_DOCS: Readonly<Partial<Record<ItemKey, string>>> = {
  cli: '/docs/process/working-with-it',
  desktop: '/docs/process/working-with-it',
  tracker: '/docs/process/integration/adapters',
  forge: '/docs/process/integration/adapters',
  machine: '/docs/start/get-started',
  checks: '/docs/process/checks',
  reviewed: '/docs/process/gates/ring1-pull-request-checks',
  inScope: '/docs/process/gates/ring1-pull-request-checks',
  evidence: '/docs/process/gates/ring1-pull-request-checks',
  loopSettings: '/docs/process/vinaya-keys',
  logServer: '/docs/features/log/delivery',
  ownChecks: '/docs/features/configuration/the-file-and-its-keys',
  thinking: '/docs/process/thinking',
  planReview: '/docs/process/thinking',
  executing: '/docs/process/executing',
  retrospecting: '/docs/process/retrospecting',
  complexWork: '/docs/process/guides/from-a-goal',
  mediumWork: '/docs/process/guides/from-a-tranche',
  simpleTask: '/docs/process/guides/from-one-issue',
  hotIssue: '/docs/process/guides/hot-issue',
  plan: '/docs/process/roles',
  build: '/docs/process/executing/the-loop',
  run: '/docs/process/executing/the-operator',
  close: '/docs/process/retrospecting',
  missionControl: '/docs/features/studio/mission-control',
  sdk: '/docs/features/log/sdk',
  logEvents: '/docs/features/log/event-contract',
  logDelivery: '/docs/features/log/delivery',
  built: '/docs/dev-process/overview'
}

/** Where each item lands, filled in as the pages below are declared. */
const placed: [ItemKey, string][] = []

const single = (href: string, key: ItemKey, title?: string): SitePage => {
  placed.push([key, href])
  return {
    href,
    ...ITEMS[key],
    icon: ITEMS[key].title,
    visual: VISUALS[key],
    docs: SITE_DOCS[key],
    ...(title ? { title } : {})
  }
}

// Only the pages a menu row opens have a route here: the Brain's two plain pages. Every other item is a section of
// the harness page, a hand-built page or lives in the docs.
export const SITE_ROUTES = {
  missionControl: single('/brain/mission-control', 'missionControl'),
  findings: single('/brain/findings', 'findings')
} as const satisfies Record<string, SitePage>

/** The two review loops' own pages, each built by hand under its address. */
export const PLAN_REVIEW_LOOP_HREF = '/harness/plan-review-loop'
export const DEV_REVIEW_LOOP_HREF = '/harness/dev-review-loop'

/** The items that have a page of their own, each with the address it opens. An item with no page has no entry. */
type PlacedKey = keyof typeof SITE_ROUTES
const targets = {} as Record<PlacedKey, SiteTarget>
for (const [key, href] of placed) targets[key as PlacedKey] = { ...ITEMS[key], href }
export const SITE_TARGETS: Readonly<Record<PlacedKey, SiteTarget>> = targets

/** The docs page that explains an item, or none yet. */
export function docsFor(key: ItemKey): string | undefined {
  return SITE_DOCS[key]
}

/** The page at an address, or none. */
export function findSitePage(href: string): SitePage | undefined {
  return Object.values(SITE_ROUTES).find((page: SitePage) => page.href === href)
}
