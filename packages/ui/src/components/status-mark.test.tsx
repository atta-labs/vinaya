import { describe, expect, test } from 'bun:test'
import {
  PULL_REQUEST_STATE_NAMES,
  SEAT_STATE_NAMES,
  TASK_STATE_NAMES,
  type TaskStateName
} from '@vinaya/mission-control'
import { renderToStaticMarkup } from 'react-dom/server'
import { StatusMark, type StatusMarkProps } from './status-mark'
import { STATUS_INK, STATUS_TABLE, statusOf } from './status-table'

/** Every kind with every one of its states, as the props that draw it. */
const ALL = Object.entries(STATUS_TABLE).flatMap(([kind, states]) =>
  Object.keys(states).map(
    (state) =>
      ({ kind, state, ...(kind === 'seat' ? { seat: 'Developer', mark: 'developer' } : {}) }) as StatusMarkProps
  )
)
const entryOf = ({ kind, state }: StatusMarkProps) => statusOf(kind, state)

describe('the status table', () => {
  test('gives every state a word, a colour role the theme has and a drawing', () => {
    expect(ALL.length).toBe(8 + 5 + 3 + 4 + 3 + 6)
    for (const props of ALL) {
      const { word, name, role, drawing } = entryOf(props)
      expect(word).toMatch(/^[A-Z]/)
      expect(name).toMatch(/^[A-Z]/)
      expect(drawing).not.toBe('')
      expect(Object.keys(STATUS_INK)).toContain(role)
    }
  })

  test('holds every state the server sends', () => {
    expect(Object.keys(STATUS_TABLE.task)).toEqual([...TASK_STATE_NAMES])
    expect(Object.keys(STATUS_TABLE['pull-request']).sort()).toEqual(['none', ...PULL_REQUEST_STATE_NAMES].sort())
    expect(Object.keys(STATUS_TABLE.seat)).toEqual([...SEAT_STATE_NAMES])
  })

  test('merged is purple, for a task and for its pull request', () => {
    expect(STATUS_TABLE.task.merged.role).toBe('chart-5')
    expect(STATUS_TABLE['pull-request'].merged.role).toBe('chart-5')
  })

  test('what waits for a person or a look is amber, in ink that reads', () => {
    for (const state of ['needs_you', 'needs_a_look'] satisfies TaskStateName[]) {
      expect(statusOf('task', state).ink).toBe('text-warning-ink')
    }
  })
})

describe('StatusMark', () => {
  test('writes the word beside an icon that is then silent, in the one colour', () => {
    for (const props of ALL) {
      const { word, ink } = entryOf(props)
      const markup = renderToStaticMarkup(<StatusMark {...props} />)
      expect(markup).toContain(`>${word}</span>`)
      expect(markup).toContain('<svg')
      expect(markup).toContain('<span aria-hidden="true" class="inline-flex shrink-0">')
      expect(/^<span[^>]*class="([^"]*)"/.exec(markup)?.[1]?.split(' ')).toContain(ink)
    }
  })

  test('an icon on its own is named', () => {
    for (const props of ALL) {
      const markup = renderToStaticMarkup(<StatusMark {...props} iconOnly />)
      const label = /role="img" aria-label="([^"]*)"/.exec(markup)?.[1] ?? ''
      expect(label.toLowerCase()).toContain(entryOf(props).name.toLowerCase())
      expect(markup).not.toContain('aria-hidden="true" class="inline-flex shrink-0"')
    }
  })

  test('words of the caller’s own keep the icon named', () => {
    const markup = renderToStaticMarkup(
      <StatusMark kind='verdict' state='changes_requested'>
        2 blocking
      </StatusMark>
    )
    expect(markup).toContain('aria-label="Changes requested"')
    expect(markup).toContain('>2 blocking</span>')
  })
})
