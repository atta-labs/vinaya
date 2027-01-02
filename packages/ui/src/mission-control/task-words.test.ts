import { describe, expect, test } from 'bun:test'
import type { RanView, TaskView } from '@vinaya/mission-control'
import { clockRound, latestRan, roundBudget, stationOf, taskSentence } from './task-words'

const ran = (loop: string): RanView => ({ release: '1.0.0', engine: null, loop, rules: null })
const task = (fields: Partial<TaskView>) =>
  ({ state: 'running', rounds: [], startedAt: null, ran: null, ...fields }) as TaskView

describe('what ran, as About names it', () => {
  const loop = task({ startedAt: 1, ran: ran('vinaya-dev-review-v2') })
  const vibe = task({ startedAt: 2, ran: ran('vibe') })

  test('passes over a newer vibe review for the newest loop run', () => {
    expect(latestRan([loop, vibe], 'vinaya-strict')?.loop).toBe('vinaya-dev-review-v2')
  })

  test('is unknown when only vibe reviews ran', () => {
    expect(latestRan([vibe], 'vinaya-strict')).toBeNull()
  })
})

describe('a task title', () => {
  test('drops the group, number and change type before the sentence', () => {
    expect(taskSentence('[log-v1] 3 — feat(log): The server retries', 3)).toBe('The server retries')
  })

  test('names a task without title by its number', () => {
    expect(taskSentence(null, 3)).toBe('Task 3')
  })
})

describe('the reviewers’ one tile', () => {
  const seats = (...states: string[]) => states.map((state, i) => ({ seat: `seat-${i}`, state })) as never

  test('shows what most needs a look, and done only when all are', () => {
    expect(stationOf(seats('done', 'changes_requested'))).toBe('back')
    expect(stationOf(seats('working', 'needs_you'))).toBe('waiting')
    expect(stationOf(seats('done', 'done'))).toBe('done')
    expect(stationOf(seats('done', 'not_started'))).toBe('idle')
  })
})

describe('the rounds left', () => {
  const rounds = [{ n: 2 }] as TaskView['rounds']

  test('counts down to the limit, and says when it is unknown', () => {
    expect(roundBudget(task({ rounds, roundLimit: 3 }))?.left).toBe('1 round left')
    expect(roundBudget(task({ rounds, roundLimit: 2 }))?.left).toBe('no rounds left')
    expect(roundBudget(task({ rounds }))?.left).toBe('round limit unknown')
    expect(roundBudget(task({ rounds, state: 'merged' }))).toBeNull()
  })
})

describe('the round text of a task with no round limit', () => {
  const rounds = [{ n: 2 }] as never
  const vibe = task({ rounds, ran: ran('vibe') })
  const loop = task({ rounds, ran: ran('vinaya-dev-review-v2') })

  test('never says unknown for a vibe task, in the clock or in the list', () => {
    expect(clockRound(vibe)).toBe('Round 2')
    expect(roundBudget(vibe)).toEqual({ left: 'Round 2', of: 'Round 2' })
  })

  test('names no round zero for a vibe task before its first round', () => {
    const unstarted = task({ ran: ran('vibe') })
    expect(clockRound(unstarted)).toBe('No round yet')
    expect(roundBudget(unstarted)).toBeNull()
  })

  test('says a loop task’s limit is unknown, and names a known one', () => {
    expect(clockRound(loop)).toBe('Round 2 of unknown')
    expect(roundBudget(loop)).toEqual({ left: 'round limit unknown', of: 'Round 2, limit unknown' })
    expect(clockRound(task({ rounds, roundLimit: 3 }))).toBe('Round 2 of 3')
  })
})
