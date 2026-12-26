/* The five parts' names and words, written once for the landing: the cards under the statement (which add a
   shorter line of their own, VinayaIntro.tsx), the parts' own sections and the Harness's and the Brain's portals at the foot all read from here, so a reader learns one set of
   names and verbs. The harness runs the work, the Log records it, the Brain reads the record (findings and proposals
   are commands today, their screens are planned); the Engine runs Vinaya's own workflow, and the Log SDK is how a team
   connects the workflow it already has. The harness's words stop at the merge, which a person makes unless the merge
   switch is on. */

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
    line: 'From the plan you approve to merged code. Agents build every task, and Vinaya checks and reviews it. You merge it, or Vinaya does with the merge switch on.',
    short: 'Runs your coding agents from plan to merged code.'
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
    line: 'Reads every run in the Log. Mission Control shows work in progress and Statistics measure it across runs. Two commands find what keeps failing and propose a fix. Their screens are planned.',
    short: 'Reads every run, finds what keeps failing, and proposes a fix for one finding at a time.'
  },
  engine: {
    id: 'part-engine',
    tag: 'Engine',
    title: 'Vinaya Engine',
    icon: 'Vinaya Engine',
    line: "Runs Vinaya's workflow, each step a Claude Code or Codex process. Your own workflow connects through the Log and gets Vinaya Brain on its runs.",
    short: "Runs Vinaya's workflow on Claude Code or Codex, with checkpoints, halt and resume."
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
