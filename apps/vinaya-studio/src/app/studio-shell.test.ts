import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { existsSync } from 'node:fs'
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { createElement, isValidElement, type ReactElement, type ReactNode, useContext } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { CMSTheme, ProductCms, ProductKey } from '@vinaya/cms'

mock.module('server-only', () => ({}))
mock.module('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
// Bun's module mocks last for the whole test run, so every later test file gets this module too. Its
// search params come from Next's own context when a test provides one, and are empty otherwise.
mock.module('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ replace: () => {} }),
  useSearchParams: () => useContext(SearchParamsContext) ?? new URLSearchParams()
}))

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
const { STUDIO_SCREENS, isOnScreen } = await import('@/ui/header/screens')
const { default: MissionControlPage } = await import('./page')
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

describe('Studio root layout', () => {
  it('renders through the shared web shell with the theme read under the vinayaStudio key', async () => {
    cmsResult = {
      config: { _id: 'vinayaStudioConfig', userInterface: { theme, colorScheme: 'dark', library: null } },
      branding: null
    }
    const { element, html } = await renderLayout()
    expect(element.type).toBe(NextWebShell)
    expect(readKeys).toEqual(['vinayaStudio'])
    expect(element.props.config).toBe(cmsResult.config)
    expect(html).toContain('<style id="vinaya-studio-theme">')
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

  it("puts Studio's header above every screen, on the one shared live connection", async () => {
    cmsResult = { config: null, branding: null }
    const { element } = await renderLayout()
    const { StudioHeader } = await import('@/ui/header')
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
    expect(types).toContain(StudioHeader)
  })
})

describe("Studio's screens", () => {
  it('has Mission Control, Statistics, Findings and Proposals in its navigation, with Mission Control at the root', () => {
    expect(STUDIO_SCREENS.map((screen) => [screen.label, screen.href])).toEqual([
      ['Mission Control', '/'],
      ['Statistics', '/statistics'],
      ['Findings', '/findings'],
      ['Proposals', '/proposals']
    ])
  })

  it('marks the screen the path is on, and the landing screen only at the root', () => {
    expect(isOnScreen('/', '/')).toBe(true)
    expect(isOnScreen('/findings', '/')).toBe(false)
    expect(isOnScreen('/findings', '/findings')).toBe(true)
    expect(isOnScreen('/findings/12', '/findings')).toBe(true)
    expect(isOnScreen('/findingsx', '/findings')).toBe(false)
    expect(isOnScreen(null, '/')).toBe(false)
  })

  it('says Statistics, Findings and Proposals are not built yet, and has no Milestones or Tasks page', async () => {
    expect(renderToStaticMarkup(createElement(StatisticsPage))).toContain('Statistics is not built yet.')
    expect(renderToStaticMarkup(createElement(FindingsPage))).toContain('Findings is not built yet.')
    expect(renderToStaticMarkup(createElement(ProposalsPage))).toContain('Proposals is not built yet.')
    expect(existsSync(new URL('./milestones/page.tsx', import.meta.url))).toBe(false)
    expect(existsSync(new URL('./tasks/page.tsx', import.meta.url))).toBe(false)
  })

  it("lands on Mission Control's live list, connecting until the page hears from Studio", () => {
    const html = renderToStaticMarkup(createElement(MissionControlPage))
    expect(html).not.toContain('data-board-field="branch"')
    expect(html).toContain('data-board-part="status"')
    expect(html).toContain('data-board-part="list"')
    expect(html).toContain('data-board-status="connecting"')
    expect(html).toContain('Connecting; no tasks received yet.')
    expect(html).not.toContain('No tasks in this Log')
  })
})
