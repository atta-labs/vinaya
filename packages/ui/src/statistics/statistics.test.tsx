import { describe, expect, test } from 'bun:test'
import {
  DEFAULT_STATISTICS_FILTERS,
  type StatisticsGap,
  type StatisticsPicture,
  statisticsPageLinks
} from '@vinaya/statistics'
import { demoStatisticsDetail, demoStatisticsPicture } from '@vinaya/statistics/demo'
import { renderToStaticMarkup } from 'react-dom/server'
import { StatisticsAnswerPage } from './answer-page'
import { StatisticsBoard } from './board'

const links = statisticsPageLinks('/statistics', null)

describe('the opened answer', () => {
  const detail = demoStatisticsDetail('q1')
  if (!detail) throw new Error('the demo has no first answer')
  const markup = renderToStaticMarkup(<StatisticsAnswerPage detail={detail} links={links} />)

  test('lists its keys in a named table, each a button that picks its row, one of them pressed', () => {
    const table = markup.match(/<table[^>]*>/g)?.find((tag) => tag.includes(`aria-label="${detail.tableLabel}"`))
    expect(table).toBeDefined()
    for (const { label } of detail.columns) expect(markup).toMatch(new RegExp(`<th[^>]*>${label}</th>`))
    expect(markup.match(/<button[^>]*aria-pressed="(?:true|false)"/g)).toHaveLength(detail.rows.length)
    expect(markup.match(/<button[^>]*aria-pressed="true"/g)).toHaveLength(1)
  })

  test('is a heading on a page of its own, and none inside a picture', () => {
    expect(markup).toContain('<h1')
    const picture = renderToStaticMarkup(<StatisticsAnswerPage detail={detail} links={links} picture />)
    expect(picture).not.toMatch(/<h\d/)
  })
})

describe('the board', () => {
  test('picks its period with a select that has a spoken name', () => {
    const picture = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
    const markup = renderToStaticMarkup(<StatisticsBoard picture={picture} links={links} />)
    const trigger = /<button[^>]*data-statistics-control="period"[^>]*>/.exec(markup)?.[0] ?? ''
    expect(trigger).toContain('role="combobox"')
    expect(trigger).toContain('aria-label="Period"')
  })

  test('says what ran, and what no run or only some recorded', () => {
    const picture = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
    if (picture.kind !== 'answers') throw new Error('no answers')
    const ran = [
      { what: 'Vinaya', value: '0.49.0, 0.50.0', notRecorded: 1 },
      { what: 'Engine', value: null, notRecorded: 3 }
    ]
    const markup = renderToStaticMarkup(<StatisticsBoard picture={{ ...picture, ran }} links={links} />)
    expect(markup).toContain('0.49.0, 0.50.0')
    expect(markup.replace(/<!-- -->/g, '')).toContain('not recorded in 1 run<')
    expect(markup).toContain('>not recorded<')
  })

  test('says a count over a thousand whole in its bar, and how old a kept reading is at its foot', () => {
    const demo = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
    if (demo.kind !== 'answers') throw new Error('the demo has answers')
    const picture = {
      ...demo,
      coverage: { ...demo.coverage, used: 1204 },
      footLine: 'Read 5m ago; newer runs are being read.'
    }
    const html = renderToStaticMarkup(<StatisticsBoard picture={picture} links={links} />)
    const bar = html.slice(html.indexOf('data-slot="statistics-head"'), html.indexOf('</section>'))
    expect(bar).toContain('1,204 runs')
    expect(html).toContain('Read 5m ago; newer runs are being read.')
  })

  test('says a fixed period in words and offers no choice of one', () => {
    const picture = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
    const markup = renderToStaticMarkup(<StatisticsBoard picture={picture} links={links} fixedPeriod='Since May' />)
    expect(markup.replace(/<!-- -->/g, '')).toContain('since May')
    expect(markup).not.toContain('data-statistics-control="period"')
  })
})

describe('the vibe issues', () => {
  const picture = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
  if (picture.kind !== 'answers') throw new Error('the demo has no answers')
  const [answer] = picture.answers
  if (!answer) throw new Error('the demo has no first answer')
  const vibe = {
    coverage: '2 issues · 3 reviews',
    cards: [{ ...answer, id: 'vibe-v1', number: 'V1', question: 'How many vibe issues are approved?' }],
    notRecorded: [{ what: 'Area changed', why: 'a review names no files' }]
  }

  const vibeShown = { view: 'overview', kind: 'vibe', topic: null, picked: null } as const

  test('stand in a view of their own, apart from the answers, with what is not recorded, and open nothing', () => {
    const markup = renderToStaticMarkup(
      <StatisticsBoard picture={{ ...picture, vibe }} links={links} shown={vibeShown} />
    )
    expect(markup).toContain('data-slot="statistics-vibe"')
    expect(markup).not.toContain('data-slot="statistics-answer-grid"')
    expect(markup).toContain('How many vibe issues are approved?')
    expect(markup).toContain('Not recorded yet')
    expect(markup).not.toContain('aria-label="Open V1"')
    // no line of a run and no topics for this work
    expect(markup).not.toContain('>Line</button>')
    expect(markup).not.toContain('aria-label="Topic"')
  })

  test('are not drawn when the picture has none', () => {
    const { vibe: _, ...none } = picture
    const markup = renderToStaticMarkup(<StatisticsBoard picture={none} links={links} shown={vibeShown} />)
    expect(markup).not.toContain('Vibe issues')
    expect(markup).toContain('data-slot="statistics-answer-grid"')
  })
})

describe('a board still being read', () => {
  test('says what it does, and keeps the jokes under it from assistive technology', () => {
    const markup = renderToStaticMarkup(
      <StatisticsBoard
        picture={{ kind: 'reading', filters: DEFAULT_STATISTICS_FILTERS, progress: null }}
        links={links}
      />
    )
    expect(markup).toContain('Reading the Log')
    expect(markup).toMatch(/<div aria-hidden="true" data-slot="idle-log"/)
  })
})

describe('the views', () => {
  const picture = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
  if (picture.kind !== 'answers') throw new Error('the demo has no answers')
  const draw = (view: 'overview' | 'list', topic: string | null = null) =>
    renderToStaticMarkup(
      <StatisticsBoard picture={picture} links={links} shown={{ view, kind: 'loop', topic, picked: null }} />
    )
  const cards = (markup: string) => markup.match(/data-slot="statistics-answer-card"/g)?.length ?? 0

  test('show every answer once on the overview', () => {
    expect(cards(draw('overview'))).toBe(picture.answers.length)
  })

  test('list every question with the first one open', () => {
    const markup = draw('list')
    for (const answer of picture.answers) expect(markup).toContain(`data-answer="${answer.id}"`)
    expect(markup.match(/aria-pressed="true"[^>]*data-answer|data-answer="q1"[^>]*aria-pressed="true"/g)).not.toBeNull()
  })

  test('keep one topic when one is chosen', () => {
    expect(cards(draw('overview', 'time'))).toBe(2)
  })
})

describe('a board with no answer to show', () => {
  const gap = (...reached: boolean[]): StatisticsGap => ({
    title: 'Log server not reached.',
    text: 'Answers use the sources that were read.',
    sources: reached.map((yes, n) => ({ name: `source ${n}`, reached: yes, detail: yes ? 'read' : 'answered 500' }))
  })
  const draw = (missed: StatisticsGap | null, picture: Partial<StatisticsPicture> = {}) =>
    renderToStaticMarkup(
      <StatisticsBoard
        picture={
          {
            kind: 'empty',
            filters: DEFAULT_STATISTICS_FILTERS,
            processRuns: { 'vinaya-strict': 0, superpowers: 0, gsd: 0 },
            gap: missed,
            ...picture
          } as StatisticsPicture
        }
        links={links}
        onRetry={() => {}}
      />
    )

  test('says there are no runs only when the whole Log was read', () => {
    const empty = draw(null)
    expect(empty).toContain('data-state="empty"')
    expect(empty).toContain('No finished Vinaya strict runs in the last 30 days')
    expect(empty).not.toContain('Try again')
    expect(empty).not.toContain('role="alert"')
  })

  test('says it could not be read when nothing was reached: no word on runs, no count, and another try', () => {
    const failed = draw(gap(false))
    expect(failed).toContain('data-state="failed"')
    expect(failed).toContain('role="alert"')
    expect(failed).toContain('Statistics could not be read')
    expect(failed).toContain('answered 500')
    expect(failed).toContain('>Try again</button>')
    expect(failed).not.toContain('No finished')
    // the process chips print no run count
    expect(failed).not.toMatch(/<span>0<\/span>/)
    expect(draw(null)).toMatch(/<span>0<\/span>/)
  })

  test('says what it read held none when one source was missed', () => {
    const partial = draw(gap(true, false))
    expect(partial).toContain('data-state="partial"')
    expect(partial).toContain('No finished run in what was read')
    expect(partial).toContain('it may hold runs')
    expect(partial).not.toContain('No finished Vinaya strict runs')
    expect(partial).toContain('>Try again</button>')
  })

  test('keeps its answers and names the gap when some of the Log was read', () => {
    const answers = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
    const markup = renderToStaticMarkup(
      <StatisticsBoard picture={{ ...answers, gap: gap(true, false) } as StatisticsPicture} links={links} />
    )
    expect(markup).toContain('data-state="answers"')
    expect(markup).toContain('Log server not reached.')
    expect(markup).toMatch(
      /data-emphasis="quiet"[^>]*data-slot="statistics-gap"|data-slot="statistics-gap"[^>]*data-emphasis="quiet"/
    )
    expect(markup).toContain('data-slot="statistics-answer-card"')
  })
})
