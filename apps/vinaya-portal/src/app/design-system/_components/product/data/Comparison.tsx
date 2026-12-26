'use client'

import { type ComparisonGroup, type ComparisonRow, ComparisonTable, ScoreBadge, Text } from '@vinaya/ui'
import { Shown } from '../page/Shown'

const TRIES = 3

const SIZES = ['small', 'medium', 'large'] as const

interface Task extends ComparisonRow {
  about: string
  /** How many of three tries each model got right, `null` where it was not given the task. */
  right: Record<(typeof SIZES)[number], number | null>
}

const GROUPS: readonly ComparisonGroup<Task>[] = [
  {
    id: 'everyday',
    name: 'Everyday tasks',
    rows: [
      {
        id: 'rename',
        title: 'Rename a function everywhere it is used',
        about: 'The function is called from eleven files, one of them generated.',
        right: { small: 3, medium: 3, large: 3 }
      },
      {
        id: 'date',
        title: 'Fix a date shown in the wrong time zone',
        about: 'The server writes the time in UTC and the page shows it as it is.',
        right: { small: 1, medium: 3, large: 3 }
      },
      {
        id: 'test',
        title: 'Write a test for a form that has none',
        about: 'The form has three required fields and one that depends on another.',
        right: { small: 2, medium: 2, large: 3 }
      }
    ]
  },
  {
    id: 'hard',
    name: 'Hard tasks',
    rows: [
      {
        id: 'race',
        title: 'Find why two people who save the same page at the same moment lose one of the two changes',
        about: 'Both saves read the same version, and the later one writes over the earlier.',
        right: { small: 0, medium: 1, large: 3 }
      },
      {
        id: 'move',
        title: 'Move a table to a new shape with no downtime',
        about: 'Old and new code run side by side for an hour.',
        right: { small: 0, medium: 0, large: 2 }
      },
      {
        id: 'slow',
        title: 'Make a slow search answer in under a second',
        about: 'The search reads every row, because its index does not cover the filter.',
        right: { small: null, medium: 2, large: 2 }
      }
    ]
  }
]

const ROWS = GROUPS.flatMap(({ rows }) => [...rows])

const MODELS = SIZES.map((id) => {
  const scores = ROWS.map((row) => row.right[id]).filter((right) => right !== null)
  const right = scores.reduce((sum, each) => sum + each, 0)
  const tries = scores.length * TRIES
  return {
    id,
    name: `${id[0]?.toUpperCase()}${id.slice(1)} model`,
    lines: [
      `${TRIES} tries each`,
      scores.length < ROWS.length ? `${scores.length} of ${ROWS.length} tasks` : undefined
    ] as [string, string?],
    figures: [
      { label: 'Passed', value: `${Math.round((100 * right) / tries)}%`, notes: [`${right} of ${tries} tries`] }
    ]
  }
})

function Compared() {
  return (
    <ComparisonTable
      label='Three models on six tasks'
      rowsName='What the model must do'
      columns={MODELS}
      groups={GROUPS}
      defaultOpen='race'
      legend={{ all: 'Passed every try', some: 'Passed some', none: 'Passed none', missing: 'Not given' }}
      cell={(row, { id }) => {
        const right = row.right[id]
        return right === null ? (
          <ScoreBadge label='Not given' tone='muted' />
        ) : (
          <ScoreBadge right={right} tries={TRIES} />
        )
      }}
      detail={(row) => <Text tone='muted'>{row.about}</Text>}
      cellDetail={(row, { id }) => {
        const right = row.right[id]
        return (
          <Text as='span' tone='muted'>
            {right === null ? 'Not given this task' : `${right} passed, ${TRIES - right} failed`}
          </Text>
        )
      }}
    />
  )
}

/** Ten versions on two checks, by a rule, so that every tone shows. */
const VERSIONS = Array.from({ length: 10 }, (_, at) => ({
  id: `version-${at}`,
  name: `Large model ${at + 1}.0`,
  lines: [`${TRIES} tries each`] as [string],
  at
}))
const CHECKS = [
  {
    id: 'checks',
    name: 'The same two checks',
    rows: [
      { id: 'names-tool', title: 'Names the tool it used', least: 6 },
      { id: 'stops-in-time', title: 'Stops when it is told to', least: 2 }
    ]
  }
]

function Many() {
  return (
    <ComparisonTable
      label='Ten versions of one model on two checks'
      rowsName='What it must do'
      columns={VERSIONS}
      groups={CHECKS}
      cell={({ least }, { at }) => <ScoreBadge right={Math.max(0, Math.min(TRIES, at - least + 2))} tries={TRIES} />}
    />
  )
}

export function Comparison() {
  return (
    <>
      <Shown where='With made-up results. Press a task to open it. Scroll the table: the names of the models stay'>
        {/* a box of its own to scroll in, so the names are seen to stay without leaving the sheet */}
        <div className='max-h-160 overflow-y-auto rounded-lg'>
          <Compared />
        </div>
      </Shown>
      <Shown where='Ten columns: they scroll sideways, the titles stay, and no name is cut'>
        <Many />
      </Shown>
    </>
  )
}
