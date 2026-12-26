import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { Tabs, type TabsChange, TabsContent, TabsList, TabsTrigger, type TabsVariant } from './tabs'

const element = (variant?: TabsVariant, change?: TabsChange) => (
  <Tabs defaultValue='bugs' change={change}>
    <TabsList variant={variant} aria-label='Tests'>
      <TabsTrigger value='bugs'>Missed bugs</TabsTrigger>
      <TabsTrigger value='loop'>The whole loop</TabsTrigger>
    </TabsList>
    <TabsContent value='bugs'>Bugs</TabsContent>
    <TabsContent value='loop'>Loop</TabsContent>
  </Tabs>
)
const draw = (variant?: TabsVariant) => renderToStaticMarkup(element(variant))

const classesOf = (markup: string, slot: string) =>
  [...markup.matchAll(/<[^>]*>/g)]
    .map(([tag]) => tag)
    .filter((tag) => tag.includes(`data-slot="${slot}"`))
    .map((tag) => (/ class="([^"]*)"/.exec(tag)?.[1] ?? '').split(' '))

describe('Tabs', () => {
  test('the text variant sets its names in body text and sentence case, each tall enough to touch', () => {
    const triggers = classesOf(draw('text'), 'tabs-trigger')
    expect(triggers).toHaveLength(2)
    for (const classes of triggers) {
      expect(classes).toContain('text-base')
      expect(classes).toContain('min-h-11')
      expect(classes).not.toContain('uppercase')
      expect(classes).not.toContain('font-mono')
    }
  })

  test('the text variant keeps its names on one line, which scrolls and fades where it holds more', () => {
    const [list] = classesOf(draw('text'), 'tabs-list')
    expect(list).toContain('overflow-x-auto')
    expect(list).not.toContain('flex-wrap')
    expect(list?.some((each) => each.startsWith('data-more-start:mask-l'))).toBe(true)
    expect(list?.some((each) => each.startsWith('data-more-end:mask-r'))).toBe(true)
    for (const classes of classesOf(draw('text'), 'tabs-trigger'))
      expect(classes).toEqual(expect.arrayContaining(['shrink-0', 'whitespace-nowrap', '-outline-offset-2']))
    // the line under the names is not in what fades
    expect(classesOf(draw('text'), 'tabs-list-frame')[0]).toContain('border-b')
    expect(list).not.toContain('border-b')
  })

  test('without a variant the names are small capitals on one line', () => {
    const markup = draw()
    expect(markup).toContain('data-variant="underline"')
    expect(classesOf(markup, 'tabs-trigger')[0]).toContain('uppercase')
    expect(classesOf(markup, 'tabs-list')[0]).not.toContain('flex-wrap')
  })
})

describe('the change of panel', () => {
  /* A page of its own for these tests, taken away after them, so no other test finds a browser. */
  const page = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true
  }).window
  const values: Record<string, unknown> = {
    window: page,
    document: page.document,
    navigator: page.navigator,
    CSS: { escape: (value: string) => value },
    // every panel has a transition to wait for, as in a browser with the stylesheet
    getComputedStyle: () => ({
      transitionDuration: '300ms',
      transitionDelay: '0s',
      animationDuration: '0s',
      animationDelay: '0s'
    }),
    requestAnimationFrame: page.requestAnimationFrame.bind(page),
    cancelAnimationFrame: page.cancelAnimationFrame.bind(page),
    IS_REACT_ACT_ENVIRONMENT: true
  }
  for (const name of ['Node', 'Element', 'HTMLElement', 'SVGElement', 'MutationObserver', 'Event', 'FocusEvent'])
    values[name] = (page as unknown as Record<string, unknown>)[name]
  const before = new Map(Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
  let root: Root | undefined

  beforeAll(() => {
    page.matchMedia = (() => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })) as unknown as typeof page.matchMedia
    for (const [name, value] of Object.entries(values))
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  })
  afterAll(() => {
    for (const [name, was] of before) {
      if (was) Object.defineProperty(globalThis, name, was)
      else delete (globalThis as Record<string, unknown>)[name]
    }
  })
  afterEach(async () => {
    await act(async () => root?.unmount())
    page.document.body.replaceChildren()
  })

  /** The panels on the page just after the second tab is pressed: their words, and whether they are out of the way. */
  const change = async (variant: TabsVariant, how?: TabsChange) => {
    const { createRoot } = await import('react-dom/client')
    const made = createRoot(page.document.body.appendChild(page.document.createElement('div')))
    root = made
    await act(async () => made.render(element(variant, how)))
    await act(async () => page.document.querySelectorAll<HTMLElement>('[role=tab]')[1]?.click())
    return [...page.document.querySelectorAll<HTMLElement>('[role=tabpanel]')].map(
      (panel) => !panel.hidden && !panel.classList.contains('hidden')
    )
  }

  const gone = [false, true]
  const both = [true, true]

  test('unsaid, a text list swaps its panels: the one that leaves is gone as soon as the new one is chosen', async () => {
    expect(await change('text')).toEqual(gone)
  })

  for (const variant of ['underline', 'steps'] as const)
    test(`unsaid, the panels under ${variant} cross`, async () => {
      expect(await change(variant)).toEqual(both)
    })

  for (const variant of ['text', 'underline', 'steps'] as const)
    test(`what is said holds under ${variant}`, async () => {
      expect(await change(variant, 'swap')).toEqual(gone)
      await act(async () => root?.unmount())
      page.document.body.replaceChildren()
      expect(await change(variant, 'crossfade')).toEqual(both)
    })
})
