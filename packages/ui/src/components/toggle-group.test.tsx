import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { ToggleGroup, ToggleGroupItem } from './toggle-group'

/* A page of its own for these tests, taken away after them, so no other test finds a browser. */
const page = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true
}).window
const values: Record<string, unknown> = {
  window: page,
  document: page.document,
  navigator: page.navigator,
  getComputedStyle: page.getComputedStyle.bind(page),
  requestAnimationFrame: page.requestAnimationFrame.bind(page),
  cancelAnimationFrame: page.cancelAnimationFrame.bind(page),
  IS_REACT_ACT_ENVIRONMENT: true
}
for (const name of ['Node', 'Element', 'HTMLElement', 'MutationObserver', 'Event', 'FocusEvent'])
  values[name] = (page as unknown as Record<string, unknown>)[name]
const before = new Map(Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
let root: Root | undefined

beforeAll(() => {
  // jsdom lays nothing out, so it says everything is hidden; here everything drawn can take the focus
  Object.assign(page.Element.prototype, { checkVisibility: () => true, scrollIntoView: () => undefined })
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

const picked: string[] = []
const draw = async () => {
  picked.length = 0
  const { createRoot } = await import('react-dom/client')
  const made = createRoot(page.document.body.appendChild(page.document.createElement('div')))
  root = made
  await act(async () =>
    made.render(
      <ToggleGroup type='single' defaultValue='model' aria-label='Read' onValueChange={(value) => picked.push(value)}>
        <ToggleGroupItem value='model'>By model</ToggleGroupItem>
        <ToggleGroupItem value='run'>By run</ToggleGroupItem>
      </ToggleGroup>
    )
  )
}
const items = () => [...page.document.querySelectorAll<HTMLElement>('[role=radio]')]
const on = () => items().map((item) => item.getAttribute('aria-checked'))
const wait = () => act(() => new Promise<void>((done) => setTimeout(done, 30)))

describe('ToggleGroup', () => {
  test('is a named group of real buttons, one of them on', async () => {
    await draw()
    expect(page.document.querySelector('[role=radiogroup]')?.getAttribute('aria-label')).toBe('Read')
    expect(items().map(({ tagName, textContent }) => [tagName, textContent])).toEqual([
      ['BUTTON', 'By model'],
      ['BUTTON', 'By run']
    ])
    expect(on()).toEqual(['true', 'false'])
  })

  test('says all of that in the server’s page too', () => {
    const drawn = new JSDOM(
      renderToStaticMarkup(
        <ToggleGroup type='single' value='run' aria-label='Read'>
          <ToggleGroupItem value='model'>By model</ToggleGroupItem>
          <ToggleGroupItem value='run'>By run</ToggleGroupItem>
        </ToggleGroup>
      )
    ).window.document
    expect(drawn.querySelectorAll('[role=radio]')).toHaveLength(2)
    expect(drawn.querySelector('[aria-checked=true][data-checked]')?.textContent).toBe('By run')
  })

  test('a press picks, and pressing the one that is on leaves it on', async () => {
    await draw()
    await act(async () => items()[1]?.click())
    expect(on()).toEqual(['false', 'true'])
    await act(async () => items()[1]?.click())
    expect(on()).toEqual(['false', 'true'])
    expect(new Set(picked)).toEqual(new Set(['run']))
  })

  test('is one stop for the Tab key, and the arrows move and pick', async () => {
    await draw()
    await wait()
    expect(
      items()
        .filter((item) => item.tabIndex === 0)
        .map(({ textContent }) => textContent)
    ).toEqual(['By model'])
    await act(async () => items()[0]?.focus())
    await act(async () => {
      items()[0]?.dispatchEvent(
        new page.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })
      )
    })
    await wait()
    expect(page.document.activeElement?.textContent).toBe('By run')
    expect(on()).toEqual(['false', 'true'])
    expect(picked.at(-1)).toBe('run')
  })
})
