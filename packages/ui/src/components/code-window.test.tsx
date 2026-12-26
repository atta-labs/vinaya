import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { CodeWindow } from './code-window'

const FILE = 'one\n\nthree\n'

describe('CodeWindow', () => {
  test('names its file in a bar, beside a status and a button that copies it', () => {
    const markup = renderToStaticMarkup(<CodeWindow name='flow.yaml' code={FILE} status='open' foot='Its foot' />)
    expect(markup).toContain('flow.yaml')
    expect(markup).toContain('aria-label="Copy flow.yaml"')
    expect(markup.indexOf('open')).toBeLessThan(markup.indexOf('aria-label="Copy'))
    expect(markup).toContain('Its foot')
    // one line to a row, the empty one too, and none for the file's last line end
    expect([...markup.matchAll(/data-line="(\d+)"/g)].map(([, n]) => n)).toEqual(['1', '2', '3'])
  })

  test('numbers and tints its lines only when asked, from the line it starts at', () => {
    expect(renderToStaticMarkup(<CodeWindow code={FILE} />)).not.toMatch(/data-highlighted=|select-none/)
    const markup = renderToStaticMarkup(<CodeWindow code={FILE} lineNumbers firstLine={10} highlight={[12]} />)
    expect(markup).toMatch(/data-line="12" data-highlighted=""/)
    expect(markup.match(/data-highlighted=""/g)).toHaveLength(1)
    expect(markup).toMatch(/select-none">10</)
  })

  test('draws a line as it is told to, or the whole code as it was given', () => {
    const lines = renderToStaticMarkup(<CodeWindow code={FILE} renderLine={(text, n) => <b>{`${n}:${text}`}</b>} />)
    expect(lines).toContain('<b>3:three</b>')
    const given = renderToStaticMarkup(
      <CodeWindow code={FILE}>
        <i>drawn before</i>
      </CodeWindow>
    )
    expect(given).toContain('<i>drawn before</i>')
    expect(given).not.toContain('data-line')
  })

  test('gives several files a named row of tabs, and shows the open one', () => {
    const files = [
      { name: 'a.md', code: 'first' },
      { name: 'b.md', code: 'second' }
    ]
    const markup = renderToStaticMarkup(<CodeWindow label='Files' files={files} defaultValue='b.md' />)
    expect(markup).toContain('aria-label="Files"')
    expect(markup.match(/role="tab"/g)).toHaveLength(2)
    expect(markup).toContain('aria-label="Copy b.md"')
    expect(markup).toContain('second')
  })

  test('scrolls inside itself, or is cut, and can go without its button', () => {
    expect(renderToStaticMarkup(<CodeWindow code={FILE} />)).toMatch(/<pre[^>]*overflow-auto/)
    const cut = renderToStaticMarkup(<CodeWindow code={FILE} cut copy={false} />)
    expect(cut).toMatch(/<pre[^>]*overflow-hidden/)
    expect(cut).not.toContain('<button')
  })
})
