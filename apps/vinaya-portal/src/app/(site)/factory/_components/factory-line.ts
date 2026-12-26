/* The factory line's three stations and what the line says for each way they can be set. One place, so the drawing, the
   words under it and the configuration file beside it never disagree. */

export type StationKey = 'plan' | 'merge' | 'proposal'

/** Who acts at each station: `true` is Vinaya, `false` a person. */
export type Switches = Readonly<Record<StationKey, boolean>>

export const PERSON_EVERYWHERE: Switches = { plan: false, merge: false, proposal: false }
export const ALL_SWITCHES_ON: Switches = { plan: true, merge: true, proposal: true }

interface SwitchStation {
  key: StationKey
  name: string
  /** whether Vinaya has this switch today; a station without one always has a person */
  built: boolean
  /** what happens at the station: with a person, with Vinaya */
  acts: readonly [string, string]
  /** the title under the line while the work waits here */
  waits: string
  /** the same as `acts`, as a whole sentence */
  says: readonly [string, string]
}

/** In the order the work reaches them. */
export const SWITCH_STATIONS: readonly SwitchStation[] = [
  {
    key: 'plan',
    name: 'Plan approval',
    built: false,
    acts: ['a person approves', 'build starts itself'],
    waits: 'It waits for you to approve the plan.',
    says: ['A person approves the plan.', 'The plan goes to build on its own.']
  },
  {
    key: 'merge',
    name: 'Merge',
    built: true,
    acts: ['a person merges', 'Vinaya merges'],
    waits: 'It waits for you to merge.',
    says: [
      'A person merges each pull request.',
      "Vinaya merges each task's pull request once it is green and approved."
    ]
  },
  {
    key: 'proposal',
    name: 'Proposal approval',
    built: false,
    acts: ['a person approves', 'work starts itself'],
    waits: 'It waits for you to approve the proposal.',
    says: ['A person approves each proposal.', 'A proposal becomes the next plan on its own.']
  }
]

/** What the line says under itself: how many stations have a person, the first of them, and what the others do. */
export function wordsOf(switches: Switches): { waiting: number; note: string; title: string; line: string } {
  const waits = SWITCH_STATIONS.filter(({ key }) => !switches[key])
  const first = waits[0]
  if (!first)
    return {
      waiting: 0,
      note: 'running: no station waits for a person',
      title: 'The line runs through to the next plan.',
      line: 'When rounds or time run out, it still stops and asks you.'
    }
  return {
    waiting: waits.length,
    note: `paused here: ${waits.length} ${waits.length === 1 ? 'station has' : 'stations have'} a person`,
    title: first.waits,
    line: SWITCH_STATIONS.filter(({ key }) => key !== first.key)
      .map(({ key, says }) => says[switches[key] ? 1 : 0])
      .join(' ')
  }
}

/** What to say when a switch that is not built yet has been flipped, or nothing. */
export function previewOf({ plan, proposal }: Switches): string | undefined {
  if (!plan && !proposal) return undefined
  const which =
    plan && proposal ? 'the plan and proposal switches are' : plan ? 'the plan switch is' : 'the proposal switch is'
  return `Preview: ${which} coming. Today a person always does this.`
}

export interface Limit {
  /** its key in `vinaya.config.json`, from the file's root */
  key: string
  /** what it is when the file does not name it */
  value: string | number
  unit?: string
  /** the stage it holds in */
  stage: 'Define' | 'Build'
  name: string
  /** what it does: three stop the run and ask, two decide what blocks an approval, the others are choices */
  note: string
}

/** The page's limits, once: the table and the configuration file beside it are both drawn from this list. */
export const LIMITS: readonly Limit[] = [
  {
    key: 'planning.reviewRoundLimit',
    value: 2,
    stage: 'Define',
    name: 'Plan review rounds',
    note: 'Then it stops and asks you'
  },
  {
    key: 'planning.reviewAgent',
    value: 'same',
    stage: 'Define',
    name: 'Plan reviewed by',
    note: 'A fresh session, on the same agent or the other'
  },
  {
    key: 'reviewPolicy.maxRounds',
    value: 8,
    stage: 'Build',
    name: 'Rounds of build and review',
    note: 'Then it stops and asks you'
  },
  {
    key: 'reviewPolicy.maxTaskMinutes',
    value: 180,
    unit: 'minutes',
    stage: 'Build',
    name: 'Time per task',
    note: 'Then it stops and asks you'
  },
  {
    key: 'reviewPolicy.codeReviewThreshold',
    value: 'BLOCKER',
    stage: 'Build',
    name: 'Code review blocks at',
    note: 'Only a BLOCKER blocks approval'
  },
  {
    key: 'reviewPolicy.securityThreshold',
    value: 'HIGH',
    stage: 'Build',
    name: 'Security review blocks at',
    note: 'HIGH or CRITICAL blocks approval'
  },
  {
    key: 'scopeBoundary',
    value: 'refuse',
    stage: 'Build',
    name: "Outside the task's files, after your ruling",
    note: 'Refuse, or record. Before a ruling, recorded'
  },
  {
    key: 'batch.maxCapacity',
    value: 1,
    stage: 'Build',
    name: 'Most tasks at the same time',
    note: 'A ceiling for batches. vinaya build runs one'
  }
]

/** The merge switch's line in the file: its first key. */
export const MERGE_LINE = 2

/** The configuration file: the merge switch as the line has it, then every limit at its default. */
export function configFile(merge: boolean): string {
  const file: Record<string, unknown> = { factoryMode: merge }
  for (const { key, value } of LIMITS) {
    const [group = key, field] = key.split('.')
    file[group] = field ? { ...(file[group] as object | undefined), [field]: value } : value
  }
  return JSON.stringify(file, null, 2)
}
