import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { existsSync } from 'node:fs'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { CMSTheme, ProductCms, ProductKey } from '@vinaya/cms'
import { mockNextNavigation } from '@/testing/next-navigation'

mock.module('server-only', () => ({}))
mock.module('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
mockNextNavigation()

// The real CMS package, with only its network read replaced: the shell's renderer stays the real one.
const realCms = await import('@vinaya/cms')
const readKeys: ProductKey[] = []
let cmsResult: ProductCms = { config: null, branding: null }
mock.module('@vinaya/cms', () => ({
  ...realCms,
  getProductCms: async (product: ProductKey) => {
    readKeys.push(product)
    return cmsResult
  }
}))

const { NextWebShell } = await import('@vinaya/ui/server')
const layout = await import('./layout')
const { BRAIN_SCREENS, isOnScreen, screenHref } = await import('@/ui/header/screens')
const { default: MissionControlPage } = await import('./mission-control/page')
const { default: BrainHome } = await import('./page')
const { default: DemoMissionControlPage } = await import('./demo/mission-control/page')
const { default: DemoStatisticsPage } = await import('./demo/statistics/page')
const { default: StatisticsPage } = await import('./statistics/page')
const { default: FindingsPage } = await import('./findings/page')
const { default: ProposalsPage } = await import('./proposals/page')

const theme = {
  light: { background: 'white', foreground: 'black', primary: 'navy' },
  dark: { background: 'black', foreground: 'white', primary: 'skyblue' }
} as unknown as CMSTheme

type ShellProps = Parameters<typeof NextWebShell>[0]

/** The layout's element, and the document the real shell renders from its props. */
async function renderLayout(): Promise<{ element: ReactElement<ShellProps>; html: string }> {
  const element = (await layout.default({ children: createElement('p', null, 'screen') })) as ReactElement<ShellProps>
  const document = await NextWebShell(element.props)
  return { element, html: renderToStaticMarkup(document) }
}

function childTypes(children: ReactNode): unknown[] {
  return (Array.isArray(children) ? children : [children]).filter(isValidElement).map((child) => child.type)
}

beforeEach(() => {
  readKeys.length = 0
})

describe('The Brain root layout', () => {
  it('renders through the shared web shell with the theme read under the vinayaStudio key', async () => {
    cmsResult = {
      config: { _id: 'vinayaStudioConfig', userInterface: { theme, colorScheme: 'dark', library: null } },
      branding: null
    }
    const { element, html } = await renderLayout()
    expect(element.type).toBe(NextWebShell)
    expect(readKeys).toEqual(['vinayaStudio'])
    expect(element.props.config).toBe(cmsResult.config)
    expect(html).toContain('<style id="vinaya-brain-theme">')
    expect(html).toContain(realCms.generateThemeCSSForScheme(theme, 'dark'))
    expect(html).toContain('data-theme="dark"')
  })

  it('is rendered per request, so the theme is read at runtime', () => {
    expect(layout.dynamic).toBe('force-dynamic')
  })

  it('renders unthemed, with no theme style of any kind, when the CMS cannot be reached', async () => {
    cmsResult = { config: null, branding: null }
    const { element, html } = await renderLayout()
    expect(element.props.config).toBeNull()
    expect(html).not.toContain('<style')
    expect(html).not.toContain('--primary')
  })

  it("puts the Brain's header above every screen, on the one shared live connection", async () => {
    cmsResult = { config: null, branding: null }
    const { element } = await renderLayout()
    const { BrainAppHeader } = await import('@/ui/header')
    const { MissionControlProvider } = await import('@/ui/mission-control/connection-provider')
    expect(childTypes(element.props.children)).toContain(MissionControlProvider)
    const provider = (Array.isArray(element.props.children) ? element.props.children : [element.props.children]).find(
      (child: unknown) => isValidElement(child) && child.type === MissionControlProvider
    ) as ReactElement<{ children: ReactNode }>
    const types: unknown[] = []
    const walk = (node: ReactNode) => {
      for (const child of Array.isArray(node) ? node : [node]) {
        if (!isValidElement(child)) continue
        types.push(child.type)
        walk((child.props as { children?: ReactNode }).children)
      }
    }
    walk(provider.props.children)
    expect(types).toContain(BrainAppHeader)
  })
})

describe("The Brain's screens", () => {
  it('has its five screens in its navigation, Configuration last, each an app under its own route', () => {
    expect(BRAIN_SCREENS.map((screen) => [screen.label, screen.href])).toEqual([
      ['Mission Control', '/mission-control'],
      ['Statistics', '/statistics'],
      ['Findings', '/findings'],
      ['Proposals', '/proposals'],
      ['Configuration', '/configuration']
    ])
  })

  it('marks the screen the path is on: its own route and everything under it', () => {
    expect(isOnScreen('/mission-control', '/mission-control')).toBe(true)
    expect(isOnScreen('/mission-control/task/acme/shop/7', '/mission-control')).toBe(true)
    expect(isOnScreen('/', '/mission-control')).toBe(false)
    expect(isOnScreen('/findings', '/mission-control')).toBe(false)
    expect(isOnScreen('/findings', '/findings')).toBe(true)
    expect(isOnScreen('/findings/12', '/findings')).toBe(true)
    expect(isOnScreen('/findingsx', '/findings')).toBe(false)
    expect(isOnScreen(null, '/mission-control')).toBe(false)
  })

  it("keeps a demo page's tabs in the demo, for the screens the demo has", () => {
    expect(screenHref('/demo/mission-control', '/statistics')).toBe('/demo/statistics')
    expect(screenHref('/demo/statistics/q1', '/mission-control')).toBe('/demo/mission-control')
    expect(screenHref('/demo/statistics', '/findings')).toBe('/findings')
    expect(screenHref('/statistics', '/mission-control')).toBe('/mission-control')
    expect(screenHref('/demonstration', '/statistics')).toBe('/statistics')
  })

  it('marks the screen a demo page stands in for', () => {
    expect(isOnScreen('/demo/statistics', '/statistics')).toBe(true)
    expect(isOnScreen('/demo/statistics/q1', '/statistics')).toBe(true)
    expect(isOnScreen('/demo/statistics', '/mission-control')).toBe(false)
    expect(isOnScreen('/demo/mission-control', '/mission-control')).toBe(true)
    expect(isOnScreen('/demo/mission-control/task/acme/shop/7', '/mission-control')).toBe(true)
    expect(isOnScreen('/demo/mission-control', '/statistics')).toBe(false)
    expect(isOnScreen('/demonstration', '/mission-control')).toBe(false)
  })

  it('says why a Superpowers or GSD board is empty, and asks Vinaya strict only to finish a task', async () => {
    const { StatisticsBoard } = await import('@vinaya/ui')
    const { DEFAULT_STATISTICS_FILTERS, statisticsPageLinks } = await import('@vinaya/statistics')
    const empty = (process: 'vinaya-strict' | 'superpowers' | 'gsd') =>
      renderToStaticMarkup(
        createElement(StatisticsBoard, {
          picture: {
            kind: 'empty',
            filters: { ...DEFAULT_STATISTICS_FILTERS, repository: 'acme/one', process },
            processRuns: null,
            gap: null
          },
          links: statisticsPageLinks('/statistics', null),
          processChips: false
        })
      )
    for (const [process, name] of [
      ['superpowers', 'Superpowers'],
      ['gsd', 'GSD']
    ] as const) {
      const html = empty(process)
      expect(html).toContain(`No finished ${name} runs`)
      expect(html).toContain(`A run counts as ${name} only when its run start names that workflow`)
    }
    expect(empty('vinaya-strict')).toContain('finish a task with Vinaya connected to the Log')
    expect(empty('vinaya-strict')).not.toContain('only when its run start names that workflow')
  })

  it('opens Statistics on its board, reading the Log until the answers arrive', () => {
    const html = renderToStaticMarkup(createElement(StatisticsPage))
    expect(html).toContain('data-slot="statistics-board"')
    expect(html).toContain('data-state="reading"')
    expect(html).not.toContain('not built yet')
  })

  it('opens Findings and Proposals reading the records, and has no Milestones or Tasks page', () => {
    for (const page of [FindingsPage, ProposalsPage]) {
      const html = renderToStaticMarkup(createElement(page))
      expect(html).toContain('Reading the Log')
      expect(html).not.toContain('not built yet')
    }
    expect(existsSync(new URL('./milestones/page.tsx', import.meta.url))).toBe(false)
    expect(existsSync(new URL('./tasks/page.tsx', import.meta.url))).toBe(false)
  })

  it('opens on Mission Control, keeping the chosen repository and workflow', async () => {
    const target = async (searchParams: Record<string, string>) => {
      try {
        await BrainHome({ searchParams: Promise.resolve(searchParams) })
      } catch (error) {
        return (error as { digest?: string }).digest?.split(';')[2]
      }
      return undefined
    }
    expect(await target({})).toBe('/mission-control')
    expect(await target({ repository: 'acme/shop', process: 'gsd' })).toBe(
      '/mission-control?repository=acme%2Fshop&process=gsd'
    )
  })

  it('draws each demo page with the same view as the real page, so only the Log differs', () => {
    expect(renderToStaticMarkup(createElement(DemoMissionControlPage))).toBe(
      renderToStaticMarkup(createElement(MissionControlPage))
    )
    expect(renderToStaticMarkup(createElement(DemoStatisticsPage))).toBe(
      renderToStaticMarkup(createElement(StatisticsPage))
    )
  })

  it("lands on Mission Control's live list, connecting until the page hears from the Brain", () => {
    const html = renderToStaticMarkup(createElement(MissionControlPage))
    expect(html).not.toContain('data-board-field="branch"')
    // reading the Log adds no notice to the page: the top bar says it
    expect(html).not.toContain('data-board-part="status"')
    expect(html).toContain('data-board-part="list"')
    expect(html).toContain('data-board-status="connecting"')
    expect(html).toContain('Reading the Log')
    expect(html).not.toContain('No task is on the board')
  })
})
