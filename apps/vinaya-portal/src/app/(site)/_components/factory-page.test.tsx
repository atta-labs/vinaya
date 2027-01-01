import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { CONFIG_REFERENCE } from '@attalabs/process-vinaya/config-reference'
import { JSDOM } from 'jsdom'
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { act, type ReactElement } from 'react'
import type { Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { TopBar } from '@/ui/topbar'
import { findDocsPage, sectionId } from '../docs/_lib/portal-docs'
import { configFile, LIMITS } from '../factory/_components/factory-line'
import { Limits, Line } from '../factory/_components/FactorySections'
import { FactorySwitches } from '../factory/_components/FactorySwitches'
import { FACTORY, PRODUCTS } from '../factory/_components/FactoryTilesHero'
import FactoryPage, { metadata } from '../factory/page'
import { SITE_ACTIONS, SITE_LINKS, SITE_MENUS } from './site-nav'

const dom = (element: ReactElement) => new JSDOM(renderToStaticMarkup(element)).window.document

describe('the factory page', () => {
  const page = dom(<FactoryPage />)

  it('tells its five sections in order, each one numbered', () => {
    const eyebrows = [...page.querySelectorAll('main section[aria-labelledby$="-title"]')]
      .map((section) => section.querySelector('span')?.textContent)
      .filter((words) => words?.includes('·'))
    expect(eyebrows).toEqual(['01 · The line', '02 · Limits', '03 · Switches', '04 · Today', '05 · Products'])
    expect([...page.querySelectorAll('h1')].map((h1) => h1.textContent)).toEqual(['Document in. Merged code out.'])
    expect(metadata.title).toBe('The software factory')
  })

  it('holds every anchor the page and the footer point at', () => {
    const footer =
      SITE_MENUS.find((menu) => menu.name === 'Vinaya Factory')?.sections.flatMap(({ items }) => items) ?? []
    expect(footer.length).toBeGreaterThan(0)
    for (const { href } of footer) expect(page.getElementById(href.split('#')[1] ?? '')).not.toBeNull()
    expect(page.querySelector('a[href="#the-line"]')?.textContent).toBe('See the line')
  })

  it('links only to docs pages that exist, and to headings those pages have', () => {
    const links = [...page.querySelectorAll('a[href^="/docs/"]')].map((a) => a.getAttribute('href') ?? '')
    expect(links).toContain('/docs/process/guides/from-a-document')
    expect(links.some((href) => href.includes('#'))).toBe(true)
    for (const href of links) {
      const [at = '', anchor] = href.split('#')
      const source = findDocsPage(at)?.source
      if (!source) throw new Error(`${href} leads to no page of docs-tree`)
      const text = readFileSync(join(import.meta.dir, '../../../content/docs-tree', source), 'utf8')
      const headings = [...text.matchAll(/^#{2,3} (.+)$/gm)].map(([, title = '']) =>
        sectionId(title.replaceAll('`', ''))
      )
      if (anchor) expect(headings).toContain(anchor)
    }
  })

  it('opens on the factory with its two products, each a tile that leads to its own page', () => {
    expect(PRODUCTS.tiles.map(({ word, crest, link }) => [word, crest, link?.href])).toEqual([
      ['Harness', 'harness', '/harness'],
      ['Brain', 'brain', '/brain']
    ])
    expect(FACTORY.word).toBe('Factory')
    const stage = page.querySelector('section[aria-labelledby="factory-hero-title"] [role="img"]')
    expect(stage?.getAttribute('aria-label')).toContain('two products it is made of, Harness and Brain')
    // the factory itself leads nowhere
    expect(stage?.closest('a')).toBeNull()
    expect(stage?.querySelector('a')).toBeNull()
  })

  it('tells the five stages in the line, and no more in the hero', () => {
    const hero = page.querySelector('section[aria-labelledby="factory-hero-title"]')
    const line = page.querySelector('ol[aria-label="The factory line"]')
    for (const stage of ['Define', 'Build', 'Merge', 'Learn', 'Propose']) {
      expect(PRODUCTS.tiles.some(({ word }) => word === stage)).toBe(false)
      expect(line?.textContent).toContain(stage)
    }
    expect(hero?.textContent).not.toContain('Propose')
  })

  it('has a still of the hero at rest for whoever asked for less motion', () => {
    expect(page.querySelectorAll('img[data-still="rest"]').length).toBeGreaterThan(0)
  })
})

describe('what the factory page says is true today', () => {
  const page = dom(<FactoryPage />)
  const rows = [...page.querySelectorAll('#limits dl > div')]
  const row = (name: string) => rows.find((each) => each.textContent?.includes(name))
  const card = (title: string) =>
    [...page.querySelectorAll('#today [data-slot="card"]')].find(
      (each) => each.querySelector('h3')?.textContent === title
    )

  it('says of three limits, and no other, that they stop and ask', () => {
    const asking = rows.filter((each) => each.textContent?.includes('Then it stops and asks you'))
    expect(asking.map((each) => each.querySelector('dt')?.textContent)).toEqual([
      'Plan review rounds',
      'Rounds of build and review',
      'Time per task'
    ])
    for (const name of ['Code review blocks at', 'Security review blocks at'])
      expect(row(name)?.textContent).toContain('blocks approval')
    expect(row('Most tasks at the same time')?.textContent).toContain('vinaya build runs one')
  })

  it('shows each limit once in the table, by its key and its value', () => {
    expect(
      rows.map((each) => {
        const [value, key] = [...each.querySelectorAll('dd')].map((dd) => dd.textContent)
        return [key, value]
      })
    ).toEqual(LIMITS.map(({ key, value, unit }) => [key, unit ? `${value} ${unit}` : `${value}`]))
  })

  it('shows in the file the same limits, at the same values', () => {
    const lines = [...page.querySelectorAll('#limits [data-line]')].map((line) => line.lastElementChild?.textContent)
    const file = JSON.parse(lines.join('\n'))
    const inFile = (key: string) => key.split('.').reduce((at, part) => at?.[part], file)
    expect(LIMITS.map(({ key }) => [key, inFile(key)])).toEqual(LIMITS.map(({ key, value }) => [key, value]))
    // and nothing beside them but the merge switch, off
    expect(file).toEqual(JSON.parse(configFile(false)))
    expect(file.factoryMode).toBe(false)
  })

  it.each(LIMITS.map(({ key, value }) => [key, value] as const))(
    'gives %s the default the product has',
    (key, value) => {
      const says = CONFIG_REFERENCE.find((field) => field.key === key)?.semantics.join(' ') ?? ''
      /** where the reference words a default in its own way: the rounds by the flow, the capacity in letters */
      const OWN_WAY: Record<string, RegExp> = {
        'reviewPolicy.maxRounds': /and (8) for the Engine's version-2 flow/,
        'batch.maxCapacity': /Omit this key to cap capacity at (one)\b/
      }
      const found = (OWN_WAY[key] ?? /(?:Absent → |Defaults to |Absent means )`?(\w+)`?/).exec(says)?.[1]
      expect(found === 'one' ? '1' : found).toBe(`${value}`)
    }
  )

  it('names its two steps, each over the command it runs, in the library’s own terminal command', () => {
    const steps = [...page.querySelectorAll('section[aria-label="The command"] li')]
    expect(
      steps.map((step) => [
        step.querySelector('a[href="/docs/process/guides/from-a-document"]')?.textContent,
        step.querySelector('button[data-slot="terminal-command"]')?.getAttribute('aria-label')
      ])
    ).toEqual([
      ['1 Plan', 'Copy vinaya build <document> --agent claude'],
      ['2 Approve', 'Copy vinaya build --approve <fingerprint>']
    ])
    const band = page.querySelector('section[aria-label="The command"] [data-slot="command-band"]')
    expect(band?.querySelector('h2')?.textContent).toBe('One command, twice')
    expect([...(band?.querySelectorAll('li > p') ?? [])].map((p) => p.textContent?.split(' ')[0])).toEqual([
      'Plans',
      'Only'
    ])
    // the terminal command copies by itself: no other button stands beside it
    expect(page.querySelectorAll('section[aria-label="The command"] button')).toHaveLength(2)
  })

  it('says who approves, what the merge switch leaves to a person, and that every act is recorded', () => {
    expect(page.body.textContent).toContain('Only a named Principal can approve that exact plan.')
    expect(page.body.textContent).toContain(
      'A person still merges a release, and a vibe issue unless its own switch is on.'
    )
    expect(page.getElementById('switches')?.textContent).toContain('Every act is in the Log')
    expect(page.getElementById('switches')?.textContent).toContain('Read from the default branch only')
  })

  it('names what a person does whatever the merge switch says', () => {
    const always = [...page.querySelectorAll('#limits [data-slot="card"]')].find((each) =>
      each.textContent?.includes('Always a person')
    )
    expect([...(always?.querySelectorAll('li') ?? [])].map((li) => li.textContent)).toEqual([
      'Approving the plan',
      'A ruling when a run stops',
      'Merging a release or a vibe issue'
    ])
  })

  it('numbers its four rules in one panel, each title whole', () => {
    const items = [...page.querySelectorAll('#switches ol > li')]
    expect(items.map((item) => item.querySelector('h3')?.textContent)).toEqual([
      'Off by default',
      'Read from the default branch only',
      'Every check and review still runs',
      'Every act is in the Log'
    ])
    expect(items.map((item) => item.querySelector('span:not(:has(svg))')?.textContent)).toEqual([
      '01',
      '02',
      '03',
      '04'
    ])
  })

  it('says under both lists that no full run has happened yet', () => {
    expect(page.querySelector('#today [data-slot="paired-lists-note"]')?.textContent).toBe(
      'Planning, review and the stop have run on a real document. A full run from a document to merged code has not happened yet.'
    )
  })

  it('sets every command it lists apart as code', () => {
    const rows = [...(card('Built today')?.querySelectorAll('li') ?? [])]
    expect(
      rows.map((row) => [
        row.querySelector('p, span:not([aria-hidden])')?.textContent,
        row.querySelector('code')?.textContent
      ])
    ).toEqual([
      ['The command', 'vinaya build'],
      ['The limits on this page', undefined],
      ['The merge switch', 'factoryMode'],
      ['Findings from the runs', 'vinaya findings'],
      ['A first Council, one proposal for one finding', 'vinaya council']
    ])
  })

  it('tells the Brain’s commands, built, from its screens, coming', () => {
    expect(card('Built today')?.textContent).toContain('vinaya findings')
    expect(card('Built today')?.textContent).toContain('vinaya council')
    expect(card('Coming')?.textContent).toContain('Findings and proposals on the website, with approval there')
  })
})

describe('the factory in the site’s menus', () => {
  const bar = (at: string) =>
    dom(
      <PathnameContext.Provider value={at}>
        <TopBar links={SITE_LINKS} actions={SITE_ACTIONS} />
      </PathnameContext.Provider>
    )

  it('comes after the two products in the bar, as a plain link and not a menu', () => {
    expect(SITE_LINKS[2]).toEqual({ label: 'Factory', href: '/factory' })
    const link = bar('/harness').querySelector('a[href="/factory"]')
    expect(link?.textContent).toBe('Factory')
    expect(link?.querySelector('svg')).toBeNull()
    expect(link?.hasAttribute('aria-current')).toBe(false)
    expect(SITE_LINKS).toHaveLength(4)
  })

  it('is marked as the page being read on its own page', () => {
    expect(bar('/factory').querySelector('a[href="/factory"]')?.getAttribute('aria-current')).toBe('page')
  })

  it('has the evals apart from the bar’s links, in no menu, and marks them alone on their page', () => {
    expect(SITE_ACTIONS.map((action) => action.href)).toEqual(['/evals', '/live'])
    expect(SITE_ACTIONS[0]?.label).toBe('Evals')
    const rows = SITE_MENUS.flatMap(({ sections }) => sections.flatMap(({ items }) => items.map(({ href }) => href)))
    expect(rows).not.toContain('/evals')
    const page = bar('/evals')
    expect(page.querySelectorAll('a[href="/evals"]')).toHaveLength(1)
    expect([...page.querySelectorAll('[aria-current]')].map(({ textContent }) => textContent)).toEqual(['Evals'])
    const lit = [...page.querySelectorAll('button')].filter(({ classList }) => classList.contains('text-primary'))
    expect(lit).toHaveLength(0)
  })

  it('lists the evals, then the live page, first in the phone’s menu', () => {
    // a page of its own: a dialog needs a whole browser round it, which no other test here should find
    const child = Bun.spawnSync(
      [
        process.execPath,
        '--eval',
        `
      import { JSDOM } from 'jsdom'
      import { act, createElement } from 'react'
      const { window } = new JSDOM('<body></body>', { pretendToBeVisual: true, url: 'http://localhost/' })
      window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
      // the color scheme switch draws on a canvas, which this browser has none of
      const pen = new Proxy({}, { get: () => () => ({ data: [] }), set: () => true })
      window.HTMLCanvasElement.prototype.getContext = () => pen
      class NeverSeen { observe() {} unobserve() {} disconnect() {} }
      for (const name of Object.getOwnPropertyNames(window)) if (!(name in globalThis)) globalThis[name] = window[name]
      Object.assign(globalThis, {
        window, document: window.document, Event: window.Event, MouseEvent: window.MouseEvent,
        IntersectionObserver: NeverSeen, ResizeObserver: NeverSeen, IS_REACT_ACT_ENVIRONMENT: true
      })
      const { createRoot } = await import('react-dom/client')
      const { TopBar } = await import(${JSON.stringify(new URL('../../../ui/topbar/index.tsx', import.meta.url).href)})
      const { SITE_ACTIONS, SITE_LINKS } = await import(${JSON.stringify(new URL('./site-nav.tsx', import.meta.url).href)})
      const { PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime')
      const host = document.body.appendChild(document.createElement('div'))
      const bar = createElement(TopBar, { links: SITE_LINKS, actions: SITE_ACTIONS })
      await act(async () => createRoot(host).render(createElement(PathnameContext.Provider, { value: '/' }, bar)))
      await act(async () => host.querySelector('button[aria-label="Open menu"]').click())
      const rows = [...document.querySelectorAll('nav[aria-label="Main menu"] a')]
      console.log(JSON.stringify(rows.slice(0, 2).map((row) => [row.textContent, row.getAttribute('href')])))
      process.exit(0)
    `
      ],
      { cwd: import.meta.dir }
    )
    if (child.exitCode !== 0) throw new Error(child.stderr.toString())
    expect(JSON.parse(child.stdout.toString())).toEqual([
      ['Evals', '/evals'],
      ['Live, not receiving from the Log', '/live']
    ])
  }, 15_000)

  it('opens the line from its own footer column, and from no other', () => {
    const lines = SITE_MENUS.flatMap((menu) =>
      (menu.footer ?? menu.sections).flatMap(({ items }) =>
        items.filter(({ href }) => href === '/factory#the-line').map(({ label }) => [menu.name, label])
      )
    )
    expect(lines).toEqual([['Vinaya Factory', 'The line']])
  })
})

describe('the switches', () => {
  /* a page of its own for these tests, taken away after them, so no other test finds a browser */
  const names = ['window', 'document', 'navigator', 'IntersectionObserver', 'IS_REACT_ACT_ENVIRONMENT'] as const
  const before = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
  let createRoot: typeof import('react-dom/client').createRoot
  let root: Root
  let host: HTMLElement

  beforeAll(async () => {
    const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' })
    window.matchMedia = ((media: string) => ({
      media,
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    })) as unknown as typeof window.matchMedia
    class NeverSeen {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const values = {
      window,
      document: window.document,
      navigator: window.navigator,
      IntersectionObserver: NeverSeen,
      IS_REACT_ACT_ENVIRONMENT: true
    }
    for (const name of names)
      Object.defineProperty(globalThis, name, { value: values[name], configurable: true, writable: true })
    createRoot = (await import('react-dom/client')).createRoot
  })

  afterAll(() => {
    for (const [name, was] of before) {
      if (was) Object.defineProperty(globalThis, name, was)
      else delete (globalThis as Record<string, unknown>)[name]
    }
  })

  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    act(() =>
      root.render(
        <FactorySwitches>
          <Line />
          <Limits />
        </FactorySwitches>
      )
    )
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const button = (starts: string) => {
    const found = [...host.querySelectorAll('button')].find((each) =>
      (each.getAttribute('aria-label') ?? each.textContent ?? '').startsWith(starts)
    )
    if (!found) throw new Error(`no button ${starts}`)
    return found
  }
  const press = (starts: string) => act(() => button(starts).click())
  const pressed = () =>
    ['Plan approval', 'Merge', 'Proposal approval'].map((name) => button(name).getAttribute('aria-checked'))
  /** what a screen reader is told: the newest words alone */
  const words = () => host.querySelector('[aria-live]')?.textContent
  /** the newest words shown under the line: the ones they replace may still be fading out */
  const shown = () => host.querySelector('[data-slot="fade-swap"]')?.lastElementChild?.textContent
  const config = () => host.querySelector('[data-slot="code-window-code"]')?.textContent
  /** the station the line waits at */
  const waitsAt = () => host.querySelector('ol[aria-label="The factory line"] [aria-current="step"]')?.textContent

  it('start with a person at every station', () => {
    expect(pressed()).toEqual(['false', 'false', 'false'])
    expect(words()).toContain('3 stations have a person')
    expect(words()).toContain('It waits for you to approve the plan.')
    expect(config()).toContain('"factoryMode": false')
  })

  it('change the words under the line and the file with the merge', () => {
    press('Merge')
    expect(pressed()).toEqual(['false', 'true', 'false'])
    expect(words()).toContain('2 stations have a person')
    expect(words()).toContain("Vinaya merges each task's pull request once it is green and approved.")
    expect(words()).not.toContain('Preview')
    expect(config()).toContain('"factoryMode": true')
  })

  it.each([
    ['Plan approval', 'It waits for you to merge.', 'Preview: the plan switch is coming.'],
    ['Proposal approval', 'It waits for you to approve the plan.', 'Preview: the proposal switch is coming.']
  ])('leave the file alone with the %s, which is a preview', (name, title, preview) => {
    press(name)
    expect(button(name).getAttribute('aria-checked')).toBe('true')
    expect(words()).toContain(title)
    expect(words()).toContain(preview)
    expect(config()).toContain('"factoryMode": false')
    press(name)
    expect(words()).not.toContain('Preview')
  })

  it('move the station the line waits at', () => {
    expect(waitsAt()).toStartWith('Plan approval')
    press('Plan approval')
    expect(waitsAt()).toStartWith('Merge')
    press('Merge')
    expect(waitsAt()).toStartWith('Proposal approval')
    expect(words()).toContain('Preview: the plan switch is coming.')
    press('Proposal approval')
    expect(waitsAt()).toBeUndefined()
    expect(words()).toContain('Preview: the plan and proposal switches are coming.')
  })

  it('tell a screen reader the words that are shown', () => {
    press('Merge')
    for (const part of ['2 stations have a person', 'It waits for you to approve the plan.']) {
      expect(words()).toContain(part)
      expect(shown()).toContain(part)
    }
  })

  it('are all set by each preset', () => {
    press('All switches on')
    expect(pressed()).toEqual(['true', 'true', 'true'])
    expect(button('All switches on').getAttribute('aria-pressed')).toBe('true')
    expect(words()).toContain('no station waits for a person')
    expect(words()).toContain('When rounds or time run out, it still stops and asks you.')
    press('A person at every station')
    expect(pressed()).toEqual(['false', 'false', 'false'])
  })

  it('keep the mark of what is not built, flipped or not', () => {
    const marks = () =>
      [...host.querySelectorAll('ol[aria-label="The factory line"] li')]
        .map((li) => /Built|Coming/.exec(li.textContent ?? '')?.[0])
        .filter(Boolean)
    expect(marks()).toEqual(['Coming', 'Built', 'Coming'])
    press('Plan approval')
    expect(marks()).toEqual(['Coming', 'Built', 'Coming'])
    expect(words()).toContain('Preview: the plan switch is coming. Today a person always does this.')
  })
})
