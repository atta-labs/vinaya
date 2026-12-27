import type { ReviewerView, RoundView } from '@vinaya/mission-control'
import type { StatisticsRunState } from '@vinaya/statistics'
import type { ActivityGlyphState, PullRequestIconState, TaskStateIconName } from './activity-glyph'

// The one definition of every status the Brain shows: its word, its colour and its drawing. `StatusMark` draws it, the
// drawings in `activity-glyph.tsx` take their colours and names from it, and a page can print it. No React in it, so a
// server page reads it too.

/** The theme colour a status takes, by its variable's name. */
export type StatusRole = 'foreground' | 'muted-foreground' | 'success' | 'warning' | 'destructive' | 'chart-5'

/** Each role as ink. The warning is darkened in the light scheme, so its words read. */
export const STATUS_INK: Record<StatusRole, string> = {
  foreground: 'text-foreground',
  'muted-foreground': 'text-muted-foreground',
  success: 'text-success',
  warning: 'text-warning-ink',
  destructive: 'text-destructive',
  'chart-5': 'text-chart-5'
}

export type StatusEntry = {
  /** The one word for it, wherever the status is written. */
  word: string
  /** What the icon is called where it stands alone; the word when absent. */
  name?: string
  role: StatusRole
  /** What the icon shows, in words. */
  drawing: string
}

/** The states of each kind of thing that has a status. */
export type StatusStates = {
  task: TaskStateIconName
  /** `none` is a task with no pull request yet. */
  'pull-request': PullRequestIconState | 'none'
  /** How a review round ended. */
  round: NonNullable<RoundView['outcome']>
  /** How a finished run ended, as Statistics counts it. */
  run: StatisticsRunState
  verdict: ReviewerView['outcome']
  /** What an agent is doing in a round. */
  seat: ActivityGlyphState
}
export type StatusKind = keyof StatusStates

export const STATUS_TABLE: { readonly [K in StatusKind]: Readonly<Record<StatusStates[K], StatusEntry>> } = {
  task: {
    needs_you: { word: 'Needs you', role: 'warning', drawing: 'a person, a ping going out from the hexagon' },
    presumed_dead: { word: 'Presumed dead', role: 'destructive', drawing: 'a flat line in a dashed hexagon' },
    stopped_itself: { word: 'Stopped itself', role: 'destructive', drawing: 'an octagon with a bar across it' },
    needs_a_look: { word: 'Needs a look', role: 'warning', drawing: 'an eye' },
    running: { word: 'Running', role: 'foreground', drawing: 'a heartbeat, a pulse running along it' },
    ready_to_merge: { word: 'Ready to merge', role: 'success', drawing: 'a merge with its branch dashed, and a tick' },
    merged: { word: 'Merged', role: 'chart-5', drawing: 'a merge with its branch joined, and a tick' },
    closed: { word: 'Closed', role: 'muted-foreground', drawing: 'a closed pull request' }
  },
  'pull-request': {
    none: { word: 'No pull request', role: 'muted-foreground', drawing: 'a pull request in a dashed hexagon' },
    in_review: {
      word: 'In review',
      name: 'Pull request in review',
      role: 'muted-foreground',
      drawing: 'a pull request in a hexagon'
    },
    approved: {
      word: 'Approved',
      name: 'Pull request approved by every reviewer',
      role: 'success',
      drawing: 'a pull request in a hexagon'
    },
    merged: { word: 'Merged', name: 'Pull request merged', role: 'chart-5', drawing: 'a merge in a hexagon' },
    closed: {
      word: 'Closed',
      name: 'Pull request closed without merging',
      role: 'muted-foreground',
      drawing: 'a closed pull request in a hexagon'
    }
  },
  round: {
    green: { word: 'Green', role: 'success', drawing: 'a tick' },
    changes_requested: { word: 'Changes requested', role: 'destructive', drawing: 'a cross' },
    escalated: { word: 'Escalated', name: 'Escalated to a person', role: 'warning', drawing: 'a raised hand' }
  },
  run: {
    green: { word: 'Green', role: 'success', drawing: 'a tick in a hexagon' },
    escalated: {
      word: 'Escalated',
      name: 'Escalated to a person',
      role: 'warning',
      drawing: 'a raised hand in a hexagon'
    },
    paused: { word: 'Paused', role: 'muted-foreground', drawing: 'a pause sign in a hexagon' },
    stopped: { word: 'Stopped', role: 'destructive', drawing: 'a cross in a hexagon' }
  },
  verdict: {
    approve: { word: 'Approved', role: 'success', drawing: 'a tick' },
    changes_requested: { word: 'Changes requested', role: 'destructive', drawing: 'a cross' },
    not_reviewed: { word: 'Not reviewed', role: 'muted-foreground', drawing: 'a dash' }
  },
  seat: {
    not_started: { word: 'Not started', role: 'muted-foreground', drawing: 'the agent’s icon, dim' },
    working: { word: 'Working', role: 'foreground', drawing: 'the agent’s icon, pulsing' },
    done: { word: 'Done', role: 'success', drawing: 'the agent’s icon' },
    changes_requested: { word: 'Changes requested', role: 'destructive', drawing: 'the agent’s icon, dashed' },
    needs_you: { word: 'Needs a person', role: 'warning', drawing: 'the agent’s icon' },
    no_word: { word: 'No word back', role: 'muted-foreground', drawing: 'the agent’s icon, dashed' },
    no_verdict: { word: 'Finished, no verdict recorded', role: 'muted-foreground', drawing: 'the agent’s icon' }
  }
}

/** One status: its word, its name on its own, its colour's role and its ink. */
export function statusOf<K extends StatusKind>(
  kind: K,
  state: StatusStates[K]
): Required<StatusEntry> & { ink: string } {
  const entry: StatusEntry = STATUS_TABLE[kind][state]
  return { ...entry, name: entry.name ?? entry.word, ink: STATUS_INK[entry.role] }
}
