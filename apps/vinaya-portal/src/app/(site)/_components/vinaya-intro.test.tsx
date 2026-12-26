import { describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { AppRouterContext, type AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import HomePage from '../page'
import { VinayaIntro } from './hero-canvas/VinayaIntro'
import { HeroLockupProvider } from './hero-lockup-context'

/* The landing's six cards: which they are, in which order, and where each one leads. */

const { document } = new JSDOM(renderToStaticMarkup(<VinayaIntro />)).window
const cards = [...document.querySelectorAll('[data-slot=showcase-grid] > a')]

describe('the landing’s six cards', () => {
  it('names the six products in order, each with one line and its own link', () => {
    expect(
      cards.map((card) => [
        card.querySelector('h3')?.textContent,
        card.querySelector('p')?.textContent,
        card.getAttribute('href')
      ])
    ).toEqual([
      ['Vinaya Harness', 'Runs your agents from plan to merge.', '#part-harness'],
      ['Vinaya Factory', 'Document in. Shipped code out.', '/factory'],
      ['Vinaya Brain', 'Proposes a fix for what keeps failing.', '#part-brain'],
      ['Vinaya Log', 'Records every step as it happens.', '#part-log'],
      ['Vinaya Engine', 'Runs the work on Claude Code or Codex.', '#part-engine'],
      ['Log SDK', 'Connects your own workflow to the Log.', '#part-log-sdk']
    ])
  })

  it('leads every card that stays on the page to a section that is there', () => {
    const page = new JSDOM(
      renderToStaticMarkup(
        <AppRouterContext value={{} as AppRouterInstance}>
          <HeroLockupProvider>
            <HomePage />
          </HeroLockupProvider>
        </AppRouterContext>
      )
    ).window.document
    const anchors = cards.map((card) => card.getAttribute('href') ?? '').filter((href) => href.startsWith('#'))
    expect(anchors).toHaveLength(5)
    for (const anchor of anchors) expect(page.getElementById(anchor.slice(1))).not.toBeNull()
  })

  it('has every picture in the page from the start, and keeps it out of the link’s name', () => {
    const pictures = cards.map((card) => card.querySelector('div[aria-hidden]'))
    expect(pictures.map((picture) => (picture?.textContent ?? '').length > 0)).toEqual(cards.map(() => true))
  })

  it('keeps the statement and the link to the line over them', () => {
    expect(document.querySelector('h2')?.textContent).toBe(
      'Approve the plan. Get merged code. Every run makes the next one better.'
    )
    expect(document.querySelector('a[href="/factory#the-line"]')?.textContent?.trim()).toBe('See the line')
  })

  /** What a script finds on the six cards, in a browser that asks for less motion or not: Motion reads that once, as it
   * loads, so each answer needs a process of its own. */
  const inBrowser = (reduced: boolean, script: string) => {
    const child = Bun.spawnSync(
      [
        process.execPath,
        '--eval',
        `
      import { JSDOM } from 'jsdom'
      import { act, createElement } from 'react'
      const { window } = new JSDOM('<body></body>', { pretendToBeVisual: true, url: 'http://localhost/' })
      window.matchMedia = () => ({ matches: ${reduced}, addEventListener() {}, removeEventListener() {} })
      class NeverSeen { observe() {} unobserve() {} disconnect() {} }
      Object.assign(globalThis, {
        window, document: window.document, HTMLElement: window.HTMLElement, SVGElement: window.SVGElement,
        Element: window.Element, MutationObserver: window.MutationObserver,
        IntersectionObserver: NeverSeen, ResizeObserver: NeverSeen,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window), IS_REACT_ACT_ENVIRONMENT: true
      })
      const { createRoot } = await import('react-dom/client')
      const { ProductCards } = await import(${JSON.stringify(new URL('./hero-canvas/VinayaIntro.tsx', import.meta.url).href)})
      const host = document.body.appendChild(document.createElement('div'))
      await act(async () => createRoot(host).render(createElement(ProductCards)))
      const cards = [...host.querySelectorAll('a')]
      const drawn = () => cards.map((card) => card.querySelector('div[aria-hidden]').innerHTML)
      const wait = (ms = 400) => new Promise((done) => setTimeout(done, ms))
      const [harness, factory, brain, log] = cards.map((card) => card.querySelector('div[aria-hidden]'))
      const point = (card, name, pointerType = 'mouse') =>
        act(async () => { card.dispatchEvent(Object.assign(new window.Event(name), { pointerType })) })
      ${script}
      process.exit(0)
    `
      ],
      { cwd: import.meta.dir }
    )
    if (child.exitCode !== 0) throw new Error(child.stderr.toString())
    return JSON.parse(child.stdout.toString())
  }
  /** The six pictures before their card is pointed at and a while after. */
  const pointedAt = (reduced: boolean) =>
    inBrowser(
      reduced,
      `
      const before = drawn()
      await wait()
      const rest = drawn()
      await act(async () => { for (const card of cards) card.dispatchEvent(new window.Event('pointerenter')) })
      await wait()
      // a picture moved when any look found it changed: one look can fall between two beats of a motion
      const moved = rest.map(() => false)
      const look = () => drawn().forEach((now, i) => { moved[i] ||= now !== rest[i] })
      look()
      const shown = (picture, of, prop = 'opacity') =>
        [...picture.querySelectorAll(of)].map((part) => Number(part.style[prop] || 1))
      const least = (of) => Math.min(...of)
      const bars = () => [...log.querySelectorAll('.origin-left')].map((bar) =>
        Number(bar.style.transform.match(/scaleX\\((.*?)\\)/)?.[1] ?? 1))
      // the furthest each picture gets, looked at until every one is through
      const seen = { shipped: 0, shortest: 1 }
      for (let n = 0; n < 60; n++) {
        await act(() => wait(50))
        look()
        seen.shipped = Math.max(seen.shipped, ...shown(factory, '.border-success'))
        seen.shortest = Math.min(seen.shortest, ...bars())
      }
      // a word is read where every part round it shows
      const reads = (picture, word) => [...picture.querySelectorAll('.grid > span')].some((part) =>
        part.textContent === word && Number(part.style.opacity || 1) === 1)
      const ends = {
        fixed: reads(brain, 'Fixed') && !reads(brain, 'Same failure') &&
          reads(brain, 'Fix merged') && !reads(brain, 'Proposed fix'),
        merged: least(shown(harness, '.border-chart-5')) === 1,
        shipped: seen.shipped > 0.8,
        passing: least(shown(brain, '[class*="border-success"]')) === 1 && Math.max(...shown(brain, '[class*="border-destructive"]')) === 0,
        written: seen.shortest < 0.2 && least(bars()) === 1
      }
      console.log(JSON.stringify({ atRest: before.map((was, i) => was !== rest[i]), pointed: moved, ends }))
    `
    )
  const none = Array(6).fill(false)
  const all = Array(6).fill(true)

  it('moves a picture only once its card is pointed at, to the end its product gives', () => {
    expect(pointedAt(false)).toEqual({
      atRest: none,
      pointed: Array(6).fill(true),
      ends: { fixed: true, merged: true, shipped: true, passing: true, written: true }
    })
  }, 15_000)

  it('moves no picture for a visitor who asked for less motion', () => {
    expect(pointedAt(true)).toEqual({
      atRest: none,
      pointed: none,
      ends: { fixed: false, merged: false, shipped: false, passing: false, written: false }
    })
  }, 15_000)

  it('answers the keyboard and not a finger, and is at rest again after a pointer that only passed over', () => {
    expect(
      inBrowser(
        false,
        `
      await wait()
      const rest = drawn()
      const same = () => drawn().map((now, i) => now === rest[i])
      for (const card of cards) await point(card, 'pointerenter', 'touch')
      await act(() => wait())
      const finger = same()
      for (const card of cards) await point(card, 'pointerleave', 'touch')
      const keyboard = []
      for (const [i, card] of cards.entries()) {
        await act(async () => card.focus())
        await act(() => wait(300))
        keyboard.push(same()[i])
        await act(async () => card.blur())
      }
      await act(() => wait(3000))
      const left = same()
      for (const card of cards) {
        await point(card, 'pointerenter')
        await point(card, 'pointerleave')
      }
      await act(() => wait(3000))
      console.log(JSON.stringify({ finger, keyboard, left, passed: same() }))
    `
      )
    ).toEqual({ finger: all, keyboard: none, left: all, passed: all })
  }, 20_000)

  it('writes the Log again each time it is pointed at, the live row waiting for it, and rests once it is left', () => {
    expect(
      inBrowser(
        false,
        `
      const card = cards[3]
      const halo = () => Number(log.querySelector('[class*="bg-ring/25"]').style.opacity || 0)
      const furthest = async (ms) => {
        let most = 0
        for (let gone = 0; gone < ms; gone += 50) {
          await act(() => wait(50))
          most = Math.max(most, halo())
        }
        return most
      }
      await wait()
      const rest = log.innerHTML
      const hovers = []
      for (let n = 0; n < 2; n++) {
        await point(card, 'pointerenter')
        // while it is written, and once it is
        const writing = await furthest(1500)
        const written = await furthest(2200)
        await point(card, 'pointerleave')
        await act(() => wait(1600))
        hovers.push([writing === 0, written > 0.5, log.innerHTML === rest])
      }
      console.log(JSON.stringify(hovers))
    `
      )
    ).toEqual(Array(2).fill([true, true, true]))
  }, 30_000)
})
