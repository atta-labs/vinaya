import { describe, expect, it, jest } from 'bun:test'
import { JSDOM } from 'jsdom'
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import { BrainHeader, BrainShell } from '@vinaya/ui'
import { TopBar } from '@/ui/topbar'
import type { LiveState } from '@/lib/live/status'
import { LiveMark } from '@vinaya/ui'
import { ASK_EVERY_MS, createLiveSignal } from './live-signal'
import { SITE_ACTIONS, SITE_LINKS } from './site-nav'

describe('the Live link', () => {
  it('stands at the bar’s right end, outside its menus, and claims nothing before an answer', () => {
    const { document } = new JSDOM(
      renderToStaticMarkup(
        <PathnameContext.Provider value='/'>
          <TopBar links={SITE_LINKS} actions={SITE_ACTIONS} />
        </PathnameContext.Provider>
      )
    ).window
    const link = document.querySelector<HTMLAnchorElement>('a[href="/live"]')
    expect(link?.textContent).toBe('Live')
    expect(link?.querySelector('[data-live-signal]')?.getAttribute('data-live-signal')).toBe('unknown')
    expect(link?.innerHTML).not.toContain('success')
    expect([...document.querySelectorAll('a')].at(-1)).toBe(link!)
  })

  it('is green only while the Log is sending', () => {
    expect(renderToStaticMarkup(<LiveMark signal='live' />)).toContain('fill-success')
    for (const signal of ['unknown', 'quiet', 'down'] as const) {
      expect(renderToStaticMarkup(<LiveMark signal={signal} />)).not.toContain('success')
    }
  })
})

describe('createLiveSignal', () => {
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
  }

  it('asks once for every link, slowly, not while hidden, and stops with the last link', async () => {
    jest.useFakeTimers()
    try {
      const { document } = new JSDOM('').window
      let hidden = false
      Object.defineProperty(document, 'hidden', { get: () => hidden })
      const turn = async (to: boolean) => {
        hidden = to
        document.dispatchEvent(new document.defaultView!.Event('visibilitychange'))
        await settle()
      }
      let now = 0
      let asked = 0
      let answer: LiveState = 'live'
      const pass = async (ms: number) => {
        now += ms
        jest.advanceTimersByTime(ms)
        await settle()
      }
      const signal = createLiveSignal(
        async () => {
          asked += 1
          return answer
        },
        () => document,
        () => now
      )
      let told = 0
      const leave = [signal.subscribe(() => told++), signal.subscribe(() => {})]
      await settle()
      expect([asked, told, signal.read()]).toEqual([1, 1, 'live'])

      await turn(true)
      await turn(false)
      expect(asked).toBe(1)

      answer = 'quiet'
      await pass(ASK_EVERY_MS)
      expect([asked, told, signal.read()]).toEqual([2, 2, 'quiet'])

      await turn(true)
      await pass(5 * ASK_EVERY_MS)
      expect(asked).toBe(2)
      await turn(false)
      expect(asked).toBe(3)

      for (const stop of leave) stop()
      await pass(5 * ASK_EVERY_MS)
      expect(asked).toBe(3)
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('the live Brain’s frame', () => {
  it('has the footer unless it is turned off', () => {
    expect(renderToStaticMarkup(<BrainShell brainHref='/'>x</BrainShell>)).toContain('<footer')
    expect(renderToStaticMarkup(<BrainShell footer={false}>x</BrainShell>)).not.toContain('<footer')
  })

  it('leads out only where it is given a way back', () => {
    const header = (back?: { href: string; label: string }) =>
      renderToStaticMarkup(
        <BrainHeader
          back={back}
          homeHref='/live'
          screens={[]}
          repositories={[]}
          chosen={null}
          onChoose={() => {}}
          workflow='vinaya-strict'
          onChooseWorkflow={() => {}}
          pulse={{ tone: 'live', text: 'live' }}
        />
      )
    expect(header()).not.toContain('Back to')
    expect(header({ href: '/', label: 'Vinaya' })).toMatch(/<a[^>]*aria-label="Back to Vinaya"[^>]*href="\/"/)
  })
})
