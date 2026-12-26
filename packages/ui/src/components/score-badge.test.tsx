import { describe, expect, test } from 'bun:test'
import { JSDOM } from 'jsdom'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ScoreBadge } from './score-badge'
import { Table, TableBody, TableCell, TableRow } from './table'

const draw = (element: ReactElement) => {
  const badge = new JSDOM(renderToStaticMarkup(element)).window.document.querySelector('[data-slot=score-badge]')
  if (!badge) throw new Error('no badge')
  return badge
}

describe('ScoreBadge', () => {
  test('says right of tries, in its short form on a phone', () => {
    const [long, short, said] = draw(<ScoreBadge right={3} tries={5} />).children
    expect([long?.textContent, short?.textContent]).toEqual(['3 of 5', '3/5'])
    // what is heard is one whole phrase, the drawn forms are not read
    expect([long, short].map((each) => each?.getAttribute('aria-hidden'))).toEqual(['true', 'true'])
    expect(said?.textContent).toBe('3 of 5 right')
    expect(said?.className).toBe('sr-only')
    expect(long?.className).toBe('max-md:hidden')
    expect(short?.className).toBe('md:hidden')
  })

  test('is green for all, red for none, amber between, and neutral for no tries', () => {
    const tone = (right: number, tries: number) =>
      /before:bg-(success|destructive|warning)\b/.exec(draw(<ScoreBadge right={right} tries={tries} />).className)?.[1]
    expect([tone(5, 5), tone(0, 5), tone(1, 5), tone(0, 0)]).toEqual(['success', 'destructive', 'warning', undefined])
  })

  test('says a state in words in place of the score, in the tone it is given', () => {
    const neutral = draw(<ScoreBadge label='Stopped' />)
    expect(neutral.textContent).toBe('Stopped')
    expect(neutral.className).toContain('before:bg-muted-foreground')
    expect(draw(<ScoreBadge label='Ran out of time' tone='warning' right={2} tries={2} />).textContent).toBe(
      'Ran out of time'
    )
    expect(draw(<ScoreBadge label='Ran out of time' tone='warning' />).className).toContain('before:bg-warning')
  })

  test('plain is a dot and body text, with no edge and no fill, for a score and a state alike', () => {
    for (const mark of [
      <ScoreBadge key='score' variant='plain' right={3} tries={5} />,
      <ScoreBadge key='state' variant='plain' label='Ran out of time' tone='warning' />
    ]) {
      const plain = draw(mark)
      expect(plain.getAttribute('data-variant')).toBe('plain')
      const classes = plain.className.split(' ')
      expect(classes).toEqual(
        expect.arrayContaining(['text-base', 'tabular-nums', 'before:size-2', 'before:bg-warning'])
      )
      expect(classes.filter((each) => /^(border|bg-|rounded)/.test(each))).toEqual([])
    }
    // what never ran keeps its place in the line of dots, with a hollow one
    const missing = draw(<ScoreBadge variant='plain' label='Not run' tone='muted' />)
    expect(missing.className).toContain('before:border-muted-foreground')
    expect(missing.className).toContain('text-muted-foreground')
  })

  test('is plain inside a table unless told, and a pill anywhere else', () => {
    const inTable = (score: ReactElement) =>
      draw(
        <Table>
          <TableBody>
            <TableRow>
              <TableCell>{score}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      ).getAttribute('data-variant')
    expect(inTable(<ScoreBadge right={1} tries={2} />)).toBe('plain')
    expect(inTable(<ScoreBadge variant='pill' right={1} tries={2} />)).toBe('pill')
    expect(draw(<ScoreBadge right={1} tries={2} />).getAttribute('data-variant')).toBe('pill')
  })

  test('is quiet body text with no badge when muted', () => {
    const quiet = draw(<ScoreBadge label='Not run' tone='muted' />)
    expect(quiet.className).toContain('text-muted-foreground')
    expect(quiet.className).toContain('text-base')
    expect(quiet.className).not.toContain('border')
  })
})
