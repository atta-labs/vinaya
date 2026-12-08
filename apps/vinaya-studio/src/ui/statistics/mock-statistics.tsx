'use client'

import { StatisticsAnswerPage, StatisticsBoard } from '@vinaya/ui'
import {
  DEFAULT_STATISTICS_FILTERS,
  mockEmptyPicture,
  mockGapPicture,
  mockReadingPicture,
  mockStatisticsDetail,
  mockStatisticsLinks,
  mockStatisticsPicture,
  type StatisticsAnswerId,
  type StatisticsFilters
} from '@vinaya/statistics'
import { useMemo, useState } from 'react'

/** The demo's links: answers under `/demo/statistics`, a run's task under the demo task page. */
const DEMO_LINKS = mockStatisticsLinks('/demo/statistics', '/demo/task')

/** The state the demo board shows: its answers, or one of the states a real Log can put it in. */
export type MockStatisticsState = 'answers' | 'reading' | 'empty' | 'gap'

const PICTURES = {
  answers: mockStatisticsPicture,
  reading: mockReadingPicture,
  empty: mockEmptyPicture,
  gap: mockGapPicture
} as const

/** The shared Statistics board fed the mock picture, exactly as a landing page would render it. */
export function MockStatisticsBoard({ state = 'answers' }: { state?: MockStatisticsState }) {
  const [filters, setFilters] = useState<StatisticsFilters>(DEFAULT_STATISTICS_FILTERS)
  const picture = useMemo(() => PICTURES[state](filters), [state, filters])
  return <StatisticsBoard picture={picture} links={DEMO_LINKS} onFiltersChange={setFilters} />
}

/** One mock answer opened. */
export function MockStatisticsAnswer({ id }: { id: StatisticsAnswerId }) {
  const detail = useMemo(() => mockStatisticsDetail(id), [id])
  if (!detail) return null
  return <StatisticsAnswerPage detail={detail} links={DEMO_LINKS} defaultPicked={id === 'q1' ? 'sol' : undefined} />
}
