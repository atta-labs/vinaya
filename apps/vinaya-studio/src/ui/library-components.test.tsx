import { describe, expect, it } from 'bun:test'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@vinaya/ui'
import { createElement } from 'react'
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
