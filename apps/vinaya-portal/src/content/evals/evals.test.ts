import { describe, expect, test } from 'bun:test'
import { type EvalRun, type EvalSet, groupsOf, runsOf, scoreOf } from './index'

const SET: EvalSet = {
  id: 'one',
  name: 'One',
  order: 1,
  suite: 'step',
  casesInRepository: true,
  groups: { real: 'Real', clean: 'Clean' },
  line: '',
  scoring: 'named',
  cases: [
    { id: 'easy', group: 'real', kind: 'real', change: 'Easy' },
    { id: 'hard', group: 'real', kind: 'real', change: 'Hard' },
    { id: 'fine', group: 'clean', kind: 'clean', change: 'Fine' }
  ]
}

const RUN: EvalRun = {
  id: 'run',
  set: 'one',
  startedAt: '2026-01-01T00:00:00Z',
  model: 'Model',
  commit: 'abc',
  outputTokens: null,
  cases: {
    easy: { tries: 5, named: 5, blocked: 5, unfinished: 0 },
    hard: { tries: 4, named: 1, blocked: 3, unfinished: 1 },
    fine: { tries: 5, falseAlarms: 1, unfinished: 0 }
  }
}

describe('adding runs up', () => {
  test('a try that ran out of time counts, and is never right', () => {
    const run = { ...RUN, cases: { hard: { tries: 1, named: 1, blocked: 1, outOfTime: 1, unfinished: 0 } } }
    const hard = SET.cases.filter((item) => item.id === 'hard')
    expect(scoreOf([run], hard, 'named')).toEqual({
      right: 1,
      tries: 2,
      outOfTime: 1,
      unfinished: 0,
      cutOff: 0,
      notShown: 0
    })
  })

  test('a try that did not finish is neither right nor a try', () => {
    const hard = SET.cases.filter((item) => item.id === 'hard')
    expect(scoreOf([RUN], hard, 'named')).toEqual({
      right: 1,
      tries: 4,
      outOfTime: 0,
      unfinished: 1,
      cutOff: 0,
      notShown: 0
    })
    expect(scoreOf([RUN], hard, 'blocked')).toEqual({
      right: 3,
      tries: 4,
      outOfTime: 0,
      unfinished: 1,
      cutOff: 0,
      notShown: 0
    })
  })

  test('a try that was cut off is neither right nor a try', () => {
    const run = { ...RUN, cases: { hard: { tries: 0, named: 0, blocked: 0, unfinished: 0, cutOff: 1 } } }
    const hard = SET.cases.filter((item) => item.id === 'hard')
    expect(scoreOf([run], hard, 'named')).toEqual({
      right: 0,
      tries: 0,
      outOfTime: 0,
      unfinished: 0,
      cutOff: 1,
      notShown: 0
    })
  })

  test('a check that never came up is shown, and is not right', () => {
    const run = { ...RUN, cases: { hard: { tries: 0, named: 0, blocked: 0, unfinished: 0, notShown: 1 } } }
    const hard = SET.cases.filter((item) => item.id === 'hard')
    expect(scoreOf([run], hard, 'named')).toMatchObject({ right: 0, tries: 0, notShown: 1 })
  })

  test('a clean change is right when it was approved', () => {
    const fine = SET.cases.filter((item) => item.id === 'fine')
    expect(scoreOf([RUN], fine, 'named')).toEqual({
      right: 4,
      tries: 5,
      outOfTime: 0,
      unfinished: 0,
      cutOff: 0,
      notShown: 0
    })
  })

  test('the least often right case comes first', () => {
    expect(groupsOf(SET, [RUN]).map((group) => group.cases.map((item) => item.id))).toEqual([
      ['hard', 'easy'],
      ['fine']
    ])
  })

  test('a set never sees the runs of another', () => {
    expect(runsOf(SET, [RUN, { ...RUN, id: 'other', set: 'two' }])).toEqual([RUN])
  })
})
