'use client'

import type { MissionControlState } from '@vinaya/mission-control'
import { DEFAULT_STATISTICS_FILTERS, type StatisticsAnswer } from '@vinaya/statistics'
import { demoStatisticsPicture } from '@vinaya/statistics/demo'
import { useRef } from 'react'

/* The demo's data, as the Brain's own pages on the site read it. */

const picture = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)

export const ANSWERS: readonly StatisticsAnswer[] = picture.kind === 'answers' ? picture.answers : []
export const COUNTS = picture.kind === 'answers' ? picture.counts : []

/** The newest lines of each task that a feed here draws. */
const LINES_EACH = 5

/** The feed's picture: only each task's newest lines, and one object until a line arrives, so a tick redraws nothing. */
export function useFeedState(state: MissionControlState): MissionControlState {
  const shown = useRef<{ key: string; state: MissionControlState } | null>(null)
  const { mock } = state.repositories
  if (!mock) return state
  const tasks = Object.values(mock.tasks)
  const key = tasks.map(({ task, story }) => `${task}:${story.at(-1)?.id}`).join()
  if (shown.current?.key !== key)
    shown.current = {
      key,
      state: {
        ...state,
        repositories: {
          mock: {
            ...mock,
            tasks: Object.fromEntries(
              tasks.map((task) => [task.task, { ...task, story: task.story.slice(-LINES_EACH) }])
            )
          }
        }
      }
    }
  return shown.current.state
}
