'use client'

import {
  boardStatus,
  ChromeFrame,
  LiveList,
  MotionProvider,
  STATE_PANEL_STATES,
  type StatePanelState,
  StatisticsBoard,
  TaskPageView,
  Toggle
} from '@vinaya/ui'
import type { MissionControlState } from '@vinaya/mission-control'
import { DEFAULT_STATISTICS_FILTERS, type StatisticsPicture, type StatisticsSource } from '@vinaya/statistics'
import { useEffect, useState } from 'react'

const STATES = Object.keys(STATE_PANEL_STATES) as StatePanelState[]
const RETRY_MS = 2_000

const READING: StatisticsPicture = {
  kind: 'reading',
  filters: DEFAULT_STATISTICS_FILTERS,
  progress: { read: 12, total: 32 }
}

/** A picture with no run, over the sources it was read from. */
const without = (...sources: StatisticsSource[]): StatisticsPicture => ({
  kind: 'empty',
  filters: DEFAULT_STATISTICS_FILTERS,
  processRuns: null,
  gap: { title: 'A source was not reached', text: 'It may hold runs that are not counted here.', sources }
})
const HOSTED: StatisticsSource = { name: 'Hosted Log', reached: false, detail: 'not reached' }
const FAILED = without(HOSTED)
const PARTIAL = without({ name: 'This machine', reached: true, detail: 'read · 0 runs' }, HOSTED)

const EMPTY: MissionControlState = {
  phase: 'open',
  generation: 1,
  repositories: {
    demo: {
      id: 'demo',
      remote: 'vinaya',
      status: { connection: 'live', live: true, reason: null },
      coverage: { complete: true, limits: [] },
      tasks: {}
    }
  },
  lastUpdateAt: 0,
  attempts: 0
}
const DROPPED: MissionControlState = { ...EMPTY, phase: 'failed', repositories: {} }
const CONNECTING: MissionControlState = { ...DROPPED, phase: 'connecting' }

const LINKS = {
  connectHref: '/docs',
  boardHref: '/brain/statistics',
  answerHref: () => '/brain/statistics',
  runHref: () => null
}
const NO_LINKS = {}
const noLines = async () => 'not-found' as const

/** The app's own screen in one state: what a visitor of Statistics, the board or a task's page would see. */
function Screen({ state, trying, onRetry }: { state: StatePanelState; trying: boolean; onRetry: () => void }) {
  const [filters, setFilters] = useState(DEFAULT_STATISTICS_FILTERS)
  switch (state) {
    case 'loading':
    case 'failed':
    case 'partial':
      return (
        <StatisticsBoard
          asPicture
          processChips={false}
          picture={{ ...(state === 'loading' ? READING : state === 'failed' ? FAILED : PARTIAL), filters }}
          links={LINKS}
          onFiltersChange={setFilters}
          onRetry={onRetry}
          retrying={trying}
        />
      )
    case 'empty':
    case 'disconnected':
      return (
        <LiveList
          state={state === 'empty' ? EMPTY : trying ? CONNECTING : DROPPED}
          now={0}
          links={NO_LINKS}
          onRetry={onRetry}
        />
      )
    case 'not-found':
      return (
        <TaskPageView
          picture
          repository='vinaya'
          taskNumber={7}
          task={undefined}
          now={0}
          read={noLines}
          backHref='/brain/mission-control'
          status={boardStatus(EMPTY)}
        />
      )
  }
}

/** One window of the app, put in each state a place can be in. Trying again reads for a moment, then ends the same way. */
export function ScreenStates() {
  const [state, setState] = useState<StatePanelState>('empty')
  const [trying, setTrying] = useState(false)
  useEffect(() => {
    if (!trying) return
    const timer = setTimeout(() => setTrying(false), RETRY_MS)
    return () => clearTimeout(timer)
  }, [trying])
  return (
    <div className='flex w-full flex-col gap-4'>
      <div role='group' aria-label='State of the screen' className='flex flex-wrap gap-1.5'>
        {STATES.map((each) => (
          <Toggle
            key={each}
            variant='chip'
            size='sm'
            className='px-3'
            pressed={each === state}
            onPressedChange={() => {
              setTrying(false)
              setState(each)
            }}
          >
            {STATE_PANEL_STATES[each].word}
          </Toggle>
        ))}
      </div>
      <MotionProvider>
        <ChromeFrame variant='window'>
          <div className='flex h-112 flex-col overflow-y-auto'>
            <Screen state={state} trying={trying} onRetry={() => setTrying(true)} />
          </div>
        </ChromeFrame>
      </MotionProvider>
    </div>
  )
}
