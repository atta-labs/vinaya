import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { STATE_PANEL_STATES, StatePanel, type StatePanelState } from './state-panel'

const STATES = Object.keys(STATE_PANEL_STATES) as StatePanelState[]

describe('StatePanel', () => {
  test('says each state in words, under its own role', () => {
    for (const state of STATES) {
      const markup = renderToStaticMarkup(
        <StatePanel state={state} title='What is so'>
          What to do
        </StatePanel>
      )
      expect(markup).toContain(`role="${state === 'failed' ? 'alert' : 'status'}"`)
      expect(markup).toContain(`data-state="${state}"`)
      expect(markup).toContain('What is so')
      expect(markup).toContain('What to do')
      expect(markup).not.toContain('<button')
    }
  })

  test('empty and failed do not look or speak alike', () => {
    expect(STATE_PANEL_STATES.empty.icon).not.toBe(STATE_PANEL_STATES.failed.icon)
    expect(STATE_PANEL_STATES.empty.role).not.toBe(STATE_PANEL_STATES.failed.role)
    expect(STATE_PANEL_STATES.empty.tone).not.toBe(STATE_PANEL_STATES.failed.tone)
  })

  test('offers another try only where there is one', () => {
    const markup = renderToStaticMarkup(<StatePanel state='failed' title='Not read' onRetry={() => {}} />)
    expect(markup).toMatch(/<button[^>]*>Try again<\/button>/)
  })

  test('only loading moves, and it holds still for a reader who asked for less motion', () => {
    for (const state of STATES) {
      const markup = renderToStaticMarkup(<StatePanel state={state} title='Words' />)
      expect(markup.includes('animate-spin motion-reduce:animate-none')).toBe(state === 'loading')
    }
  })

  test('is quiet: no box, a small sign, no bold word, and a colour only where a read failed or fell short', () => {
    for (const state of STATES)
      for (const size of ['panel', 'line'] as const) {
        const markup = renderToStaticMarkup(
          <StatePanel state={state} size={size} level={2} title='Words'>
            More words
          </StatePanel>
        )
        expect(markup).not.toMatch(/\b(border|bg-|shadow|font-(medium|semibold|bold))/)
        const sign = markup.match(/<svg[^>]*>/)?.[0]
        expect(sign).toContain(size === 'panel' ? 'size-5' : 'size-4')
        expect(sign).toContain(
          state === 'failed' ? 'text-destructive' : state === 'partial' ? 'text-warning-ink' : 'text-muted-foreground'
        )
        expect(markup.includes('text-center')).toBe(size === 'panel')
      }
  })

  test('its title is a heading only when it is given a level', () => {
    expect(renderToStaticMarkup(<StatePanel state='empty' title='Words' />)).not.toMatch(/<h\d/)
    expect(renderToStaticMarkup(<StatePanel state='empty' title='Words' level={2} />)).toContain('<h2')
  })
})
