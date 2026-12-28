import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import {
  Button,
  CodeBlock,
  CopyButton,
  Dialog,
  DialogBody,
  DialogContent,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  StatePanel,
  Switch,
  TerminalCommand,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from '@vinaya/ui'
import { JSDOM } from 'jsdom'
import { act, createElement, useState } from 'react'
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

  it('a click on a radio item reports its value', async () => {
    const values: string[] = []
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
    await act(async () => root.unmount())
  })

  it('a click on a failed panel tries again', async () => {
    let tries = 0
    const host = document.getElementById('root') as HTMLElement
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(StatePanel, { state: 'failed', title: 'Not read', onRetry: () => (tries += 1) }))
    })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Not read')
    await act(async () => {
      host.querySelector('button')?.click()
    })
    expect(tries).toBe(1)
    await act(async () => root.unmount())
  })

  it('a switch reports what it was flipped to, and one that is controlled waits to be told', async () => {
    const said: boolean[] = []
    const host = document.getElementById('root') as HTMLElement
    const root = createRoot(host)
    const press = () => act(async () => host.querySelector<HTMLElement>('[role="switch"]')?.click())
    const isOn = () => host.querySelector('[role="switch"]')?.getAttribute('aria-checked')
    const onCheckedChange = (on: boolean) => said.push(on)
    await act(async () => root.render(createElement(Switch, { 'aria-label': 'Merge', onCheckedChange })))
    await press()
    expect([isOn(), ...said]).toEqual(['true', true])
    await press()
    expect([isOn(), ...said]).toEqual(['false', true, false])
    await act(async () =>
      root.render(createElement(Switch, { key: 'held', 'aria-label': 'Merge', checked: false, onCheckedChange }))
    )
    await press()
    expect([isOn(), said.at(-1)]).toEqual(['false', true])
    await act(async () => root.unmount())
  })

  it('a copy says whether it worked, on the button and in the page', async () => {
    const host = document.getElementById('root') as HTMLElement
    const root = createRoot(host)
    const copied: string[] = []
    const allow = (allowed: boolean) =>
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            if (!allowed) throw new Error('refused')
            copied.push(text)
          }
        }
      })
    const said = () => host.querySelector('[role="status"]')?.textContent
    const press = () => act(async () => host.querySelector('button')?.click())
    allow(true)
    await act(async () => root.render(createElement(CopyButton, { value: () => 'read at the press' })))
    expect(said()).toBe('')
    await press()
    expect([said(), ...copied]).toEqual(['Copied', 'read at the press'])
    // nothing to copy is not a copy
    await act(async () => root.render(createElement(CopyButton, { key: 'none', value: () => null })))
    await press()
    expect(said()).toBe('Copy failed')
    allow(false)
    await act(async () => root.render(createElement(TerminalCommand, { command: 'vinaya init' })))
    await press()
    expect(said()).toBe('Copy failed')
    await act(async () => root.unmount())
  })

  it('a working button cannot be pressed and keeps the focus', async () => {
    const host = document.getElementById('root') as HTMLElement
    const root = createRoot(host)
    let presses = 0
    const draw = (loading: boolean) =>
      act(async () => root.render(createElement(Button, { loading, onClick: () => (presses += 1) }, 'Send')))
    await draw(false)
    const button = host.querySelector('button') as HTMLButtonElement
    button.focus()
    await act(async () => button.click())
    await draw(true)
    await act(async () => button.click())
    expect(presses).toBe(1)
    expect(document.activeElement).toBe(button)
    await act(async () => root.unmount())
  })

  it('a block of code is a stop for the Tab key only when it is wider than its box', async () => {
    const host = document.getElementById('root') as HTMLElement
    const proto = window.HTMLElement.prototype
    const root = createRoot(host)
    const stopOf = async (width: number) => {
      Object.defineProperty(proto, 'scrollWidth', { configurable: true, get: () => width })
      await act(async () =>
        root.render(createElement(CodeBlock, { key: width, style: { overflowX: 'auto' } }, 'vinaya init'))
      )
      return host.querySelector('pre')?.getAttribute('tabindex')
    }
    try {
      expect(await stopOf(0)).toBeNull()
      expect(await stopOf(400)).toBe('0')
    } finally {
      Reflect.deleteProperty(proto, 'scrollWidth')
    }
    await act(async () => root.unmount())
  })

  it('a controlled radio group that takes each choice reports it once, and never reports the value it held before', async () => {
    const values: string[] = []
    const host = document.getElementById('root') as HTMLElement
    const root = createRoot(host)
    // Two groups in one menu, each controlled by a parent that takes every choice, as the Brain's scope menu does.
    function Scope() {
      const [repository, setRepository] = useState('r1')
      const [workflow, setWorkflow] = useState('a')
      return createElement(
        DropdownMenu,
        { defaultOpen: true },
        createElement(DropdownMenuTrigger, null, 'Open'),
        createElement(
          DropdownMenuContent,
          { portal: false },
          createElement(
            DropdownMenuRadioGroup,
            { value: repository, onValueChange: setRepository },
            createElement(DropdownMenuRadioItem, { value: 'r1' }, 'R1')
          ),
          createElement(
            DropdownMenuRadioGroup,
            {
              value: workflow,
              onValueChange: (v: string) => {
                values.push(v)
                setWorkflow(v)
              }
            },
            createElement(DropdownMenuRadioItem, { value: 'a' }, 'A'),
            createElement(DropdownMenuRadioItem, { value: 'b' }, 'B')
          )
        )
      )
    }
    await act(async () => {
      root.render(createElement(Scope))
    })
    const radios = () => host.querySelectorAll('[role="menuitemradio"]')
    await act(async () => {
      ;(radios()[2] as HTMLElement).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(values).toEqual(['b'])
    expect(radios()[2]?.getAttribute('aria-checked')).toBe('true')
    await act(async () => {
      ;(radios()[1] as HTMLElement).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(values).toEqual(['b', 'a'])
    await act(async () => root.unmount())
  })
})

describe('an overlay longer than the screen', () => {
  const classesOf = (html: string, slot: string) =>
    (new RegExp(`<[^>]*data-slot="${slot}"[^>]*>`).exec(html)?.[0].match(/class="([^"]*)"/)?.[1] ?? '').split(' ')
  const dialog = (className?: string) =>
    classesOf(
      renderToStaticMarkup(
        createElement(
          Dialog,
          { defaultOpen: true },
          createElement(DialogContent, { portal: false, className }, createElement(DialogTitle, null, 'Long'))
        )
      ),
      'dialog-content'
    )

  it('a dialog stops at the screen and scrolls inside itself; one told to fill the screen has no limit', () => {
    expect(dialog()).toEqual(expect.arrayContaining(['max-h-[calc(100dvh-2rem)]', 'overflow-y-auto']))
    expect(dialog('max-h-[88dvh] overflow-hidden')).toEqual(
      expect.arrayContaining(['max-h-[88dvh]', 'overflow-hidden'])
    )
    expect(dialog('max-h-[88dvh] overflow-hidden')).not.toContain('max-h-[calc(100dvh-2rem)]')
    expect(dialog('h-dvh w-screen').join(' ')).not.toMatch(/max-h-|overflow-y/)
  })

  it('what a dialog holds scrolls under its title and its cross, which stay', () => {
    const html = renderToStaticMarkup(
      createElement(
        Dialog,
        { defaultOpen: true },
        createElement(
          DialogContent,
          { portal: false },
          createElement(DialogTitle, null, 'Long'),
          createElement(DialogBody, null, 'Words')
        )
      )
    )
    expect(classesOf(html, 'dialog-body')).toEqual(expect.arrayContaining(['min-h-0', 'overflow-y-auto']))
    expect(classesOf(html, 'dialog-title')).toContain('shrink-0')
    const body = new JSDOM(html).window.document.querySelector('[data-slot="dialog-body"]')
    expect(body?.innerHTML).toBe('Words')
    expect(body?.nextSibling?.nodeName).toBe('BUTTON')
  })

  it('a menu stops at the room it has and scrolls inside itself', () => {
    expect(classesOf(render(true), 'dropdown-menu-content')).toEqual(
      expect.arrayContaining(['max-h-(--popover-available-height)', 'overflow-y-auto'])
    )
  })
})

describe('DropdownMenu', () => {
  it('trigger carries aria-haspopup="menu" and its data-slot', () => {
    const html = render(false)
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('data-slot="dropdown-menu-trigger"')
  })

  it('an open menu renders menuitem and menuitemradio items', () => {
    const html = render(true)
    expect(html).toContain('role="menuitem"')
    expect(html).toContain('role="menuitemradio"')
    expect(html).toContain('data-slot="dropdown-menu-item"')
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
