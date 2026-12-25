import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ShowcaseTabs } from './showcase-tabs'

const TABS = [
  { label: 'Plan', title: 'It plans', picture: 'one' },
  { label: 'Ship', title: 'It ships', picture: 'two' }
]

/** The spoken name of the row of tabs. */
function nameOf(markup: string): string | undefined {
  const list = /<[^>]*role="tablist"[^>]*>/.exec(markup)?.[0] ?? ''
  return /aria-label="([^"]*)"/.exec(list)?.[1]
}

describe('ShowcaseTabs', () => {
  test('its row of tabs has a spoken name: the one given, or its tabs’ labels', () => {
    expect(nameOf(renderToStaticMarkup(<ShowcaseTabs tabs={TABS} label='What it does' />))).toBe('What it does')
    expect(nameOf(renderToStaticMarkup(<ShowcaseTabs tabs={TABS} />))).toBe('Plan, Ship')
  })
})
