import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { CopyButton, CopyStatus } from './copy-button'

describe('CopyButton', () => {
  test('is named by what it copies, or by its own words', () => {
    expect(renderToStaticMarkup(<CopyButton value='x' label='Copy the command' />)).toContain(
      'aria-label="Copy the command"'
    )
    const words = renderToStaticMarkup(<CopyButton value='x'>Copy page</CopyButton>)
    expect(words).not.toContain('aria-label')
    expect(words).toContain('>Copy page</span>')
    // the other words hold their room and are not read
    expect(words).toMatch(/<span aria-hidden="true" class="invisible">Copied</)
    expect(words).toMatch(/<span aria-hidden="true" class="invisible">Copy failed</)
  })

  test('has a place to speak from, empty until there is something to say', () => {
    expect(renderToStaticMarkup(<CopyButton value='x' />)).toMatch(/role="status"[^>]*><\/span>$/)
    expect(renderToStaticMarkup(<CopyStatus answer='copied' />)).toContain('>Copied<')
    expect(renderToStaticMarkup(<CopyStatus answer='failed' />)).toContain('>Copy failed<')
  })
})
