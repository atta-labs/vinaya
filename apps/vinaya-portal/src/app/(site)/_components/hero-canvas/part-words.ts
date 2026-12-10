/* The five parts' names and words, written once for the landing: the summary tiles under the statement, the parts'
   own sections and the portals at the foot all read from here, so a reader learns one set of names and verbs. The
   harness runs the work, the Log records it, the Brain reads the record (proposing changes is planned); the Engine and the
   Log SDK are how a team brings its own workflow. The harness's words stop at the merge, which a person makes. */

export type PartKey = 'harness' | 'log' | 'brain' | 'engine' | 'sdk'

export const PART_WORDS: Record<
  PartKey,
  {
    /** The section's anchor on the landing. */
    id: string
    /** The part's short name: the section's eyebrow, and the name a portal sets after 'Vinaya'. */
    tag: string
    title: string
    /** The name whose drawn icon stands beside the title. */
    icon: string
    /** The section's line. */
    line: string
    /** The same line, short, for a tile or a portal. */
    short: string
  }
> = {
  harness: {
    id: 'part-harness',
    tag: 'Harness',
    title: 'Vinaya Harness',
    icon: 'Vinaya Harness',
    line: 'From product decision to merge. Agents build the change, Vinaya runs the checks and independent review. You merge.',
    short: 'Runs your coding agents from product decision to merge. Vinaya runs the checks; you merge.'
  },
  log: {
    id: 'part-log',
    tag: 'Log',
    title: 'Vinaya Log',
    icon: 'Log',
    line: 'Records every plan, review, check and merge as it happens, across every task at once.',
    short: 'Records every plan, review, check and merge as it happens.'
  },
  brain: {
    id: 'part-brain',
    tag: 'Brain',
    title: 'Vinaya Brain',
    icon: 'Vinaya Brain',
    line: 'Reads the Log: Mission Control shows work in progress and Statistics measure it across runs. Findings and proposals for your team to approve are planned.',
    short:
      'Reads the Log: Mission Control for work in progress, Statistics across runs. Findings and proposals are planned.'
  },
  engine: {
    id: 'part-engine',
    tag: 'Engine',
    title: 'Vinaya Engine',
    icon: 'Vinaya Engine',
    line: 'Run your own workflow: written as YAML, each step a Claude Code or Codex process, with checkpoints, halt and resume.',
    short: 'Run your own workflow, written as YAML, with checkpoints, halt and resume.'
  },
  sdk: {
    id: 'part-log-sdk',
    tag: 'Log SDK',
    title: 'Log SDK',
    icon: 'Log SDK',
    line: 'Send events from the workflow you already have to the same Log, with a few calls from Node.js or the command line.',
    short: 'Send events from your existing workflow to the same Log.'
  }
}
