import { describe, expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { BoardShot, ConnectionShot, NeedsYouShot, RoundsShot, SilenceShot, TokensShot } from './shots'

/* The pictures are the app's own parts over the demo's board, which the real Log reading writes (its own test fails
   when the committed board is behind). Each picture must still find the case it is there to show. */
describe('the pictures of Mission Control', () => {
  it('shows a round sent back and a round approved', () => {
    const html = renderToStaticMarkup(<RoundsShot />)
    expect(html).toContain('data-verdict="changes_requested"')
    expect(html).toContain('data-verdict="approve"')
  })

  it('shows why a task waits and the command to run', () => {
    const html = renderToStaticMarkup(<NeedsYouShot />)
    expect(html).toContain('WAITING ON YOU')
    expect(html).toContain('vinaya pr rule')
  })

  it('shows a count the Log does not hold as unknown', () => {
    expect(renderToStaticMarkup(<TokensShot />)).toContain('unknown')
  })

  it('shows a run at work, one that is late and one presumed dead', () => {
    const html = renderToStaticMarkup(<SilenceShot />)
    expect([...html.matchAll(/data-state="(\w+)"/g)].map((match) => match[1])).toEqual(
      expect.arrayContaining(['running', 'presumed_dead'])
    )
    expect(html).toContain('No sign of life for five minutes or more')
    expect(html).not.toContain('silent 0s')
  })

  it('shows the notices for a reading that is catching up and one that dropped', () => {
    const html = renderToStaticMarkup(<ConnectionShot />)
    expect(html).toContain('data-board-badge="catching-up"')
    expect(html).toContain('data-board-badge="disconnected"')
  })

  it('draws the board with no link inside it, for the card that is one', () => {
    const html = renderToStaticMarkup(<BoardShot />)
    expect(html).toContain('data-board-part="board"')
    expect(html).not.toContain('href=')
  })
})
