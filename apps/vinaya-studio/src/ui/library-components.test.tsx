import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from '@vinaya/ui'
import { JSDOM } from 'jsdom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

function render(open: boolean) {
  return renderToStaticMarkup(
    createElement(
      DropdownMenu,
      { defaultOpen: open },
      createElement(DropdownMenuTrigger, null, 'Open'),
      createElement(
        DropdownMenuContent,
        { portal: false },
        createElement(DropdownMenuItem, null, 'Plain'),
        createElement(DropdownMenuSeparator),
        createElement(DropdownMenuCheckboxItem, { checked: true }, 'Check'),
        createElement(DropdownMenuRadioGroup, { value: 'a' }, createElement(DropdownMenuRadioItem, { value: 'a' }, 'A'))
      )
    )
  )
}

describe('DropdownMenu interaction', () => {
  const keys = [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'FocusEvent',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'IS_REACT_ACT_ENVIRONMENT'
  ]
  const saved = new Map<string, unknown>()
  beforeAll(() => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
    const win = dom.window as unknown as Record<string, unknown>
    for (const key of keys) saved.set(key, (globalThis as Record<string, unknown>)[key])
    for (const key of keys) if (key in win) (globalThis as Record<string, unknown>)[key] = win[key]
    Object.assign(globalThis, { window: dom.window, IS_REACT_ACT_ENVIRONMENT: true })
  })
  afterAll(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete (globalThis as Record<string, unknown>)[key]
      else (globalThis as Record<string, unknown>)[key] = value
    }
  })

  it('a click on a radio item reports its value, and on a checkbox item its checked state', async () => {
    const values: string[] = []
    const checks: boolean[] = []
    const host = document.getElementById('root') as HTMLElement
    const root = createRoot(host)
    await act(async () => {
      root.render(
        createElement(
          DropdownMenu,
          { defaultOpen: true },
          createElement(DropdownMenuTrigger, null, 'Open'),
          createElement(
            DropdownMenuContent,
            { portal: false },
            createElement(
              DropdownMenuCheckboxItem,
              { checked: false, onCheckedChange: (c: boolean) => checks.push(c) },
              'Check'
            ),
            createElement(
              DropdownMenuRadioGroup,
              { value: 'a', onValueChange: (v: string) => values.push(v) },
              createElement(DropdownMenuRadioItem, { value: 'a' }, 'A'),
              createElement(DropdownMenuRadioItem, { value: 'b' }, 'B')
            )
          )
        )
      )
    })
    const radios = host.querySelectorAll('[role="menuitemradio"]')
    await act(async () => {
      ;(radios[1] as HTMLElement).click()
    })
    expect(values).toEqual(['b'])
    const box = host.querySelector('[role="menuitemcheckbox"]') as HTMLElement
    await act(async () => {
      box.click()
    })
    expect(checks).toEqual([true])
    await act(async () => root.unmount())
  })
})

describe('DropdownMenu', () => {
  it('trigger carries aria-haspopup="menu" and its data-slot', () => {
    const html = render(false)
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('data-slot="dropdown-menu-trigger"')
  })

  it('an open menu renders menuitem, menuitemcheckbox and menuitemradio items', () => {
    const html = render(true)
    expect(html).toContain('role="menuitem"')
    expect(html).toContain('role="menuitemcheckbox"')
    expect(html).toContain('role="menuitemradio"')
    expect(html).toContain('data-slot="dropdown-menu-item"')
    expect(html).toContain('data-slot="dropdown-menu-checkbox-item"')
    expect(html).toContain('data-slot="dropdown-menu-radio-item"')
  })
})

describe('Input and Tooltip', () => {
  it('the input carries its data-slot and its type', () => {
    const html = renderToStaticMarkup(createElement(Input, { type: 'search', placeholder: 'Find' }))
    expect(html).toContain('data-slot="input"')
    expect(html).toContain('type="search"')
  })

  it('the tooltip trigger carries its data-slot, and an open tooltip renders role="tooltip" content', () => {
    const html = renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(
          Tooltip,
          { defaultOpen: true },
          createElement(TooltipTrigger, null, 'Hover'),
          createElement(TooltipContent, { portal: false }, 'Name')
        )
      )
    )
    expect(html).toContain('data-slot="tooltip-trigger"')
    expect(html).toContain('role="tooltip"')
    expect(html).toContain('data-slot="tooltip-content"')
  })
})
