import { describe, expect, it } from 'bun:test'
import { Button, ShowcasePanel, ShowcasePiece, ShowcaseTabs } from '@vinaya/ui'
import { renderToStaticMarkup } from 'react-dom/server'

/* The shared showcase components the landing and the Brain part pages are built from, rendered to markup: what each
   promises its pages, checked without a browser. */

const TABS = [
  { label: 'First', title: 'First point', line: 'The first line.', picture: <p>first picture</p> },
  { label: 'Second', title: 'Second point', line: 'The second line.', picture: <p>second picture</p> },
  { label: 'Third', title: 'Third point', picture: <p>third picture</p> }
] as const

/** The light a panel's markup draws, by the side its glow falls from: the left lights sit under 50%, the right over. */
function lightSides(html: string): string[] {
  return [...html.matchAll(/bg-radial-\[[^\]]*_at_(\d+)%_\d+%\]/g)].map((match) =>
    Number(match[1]) < 35 ? 'left' : Number(match[1]) > 65 ? 'right' : 'middle'
  )
}

describe('ShowcaseTabs', () => {
  it('lists every point in the side bar with its count, the first one picked', () => {
    const html = renderToStaticMarkup(<ShowcaseTabs colors={['purple']} tabs={TABS} />)
    for (const tab of TABS) expect(html).toContain(tab.title)
    expect(html).toContain('01 / 03')
    expect(html).toContain('03 / 03')
    expect(html.match(/role="tab"/g)?.length).toBe(TABS.length)
    expect(html).toMatch(/aria-selected="true"[^>]*>(?:(?!role="tab").)*First point/)
  })

  it('shows the first point’s picture to begin with', () => {
    const html = renderToStaticMarkup(<ShowcaseTabs colors={['purple']} tabs={TABS} />)
    expect(html).toContain('first picture')
  })

  it('lights its panel on the side bar’s side', () => {
    for (let run = 0; run < 4; run++) {
      const right = renderToStaticMarkup(<ShowcaseTabs colors={['purple']} tabs={TABS} layout='words-right' />)
      const left = renderToStaticMarkup(<ShowcaseTabs colors={['purple']} tabs={TABS} layout='words-left' />)
      expect(lightSides(right)).toEqual(['right'])
      expect(lightSides(left)).toEqual(['left'])
    }
  })

  it('lays the side bar and the picture on one frame, on a panel with no band of its own, the side bar on either side', () => {
    const right = renderToStaticMarkup(<ShowcaseTabs colors={['purple']} tabs={TABS} layout='words-right' />)
    const left = renderToStaticMarkup(<ShowcaseTabs colors={['purple']} tabs={TABS} layout='words-left' />)
    for (const html of [right, left]) expect(html.match(/data-slot="frame"/g)).toHaveLength(1)
    const banded = renderToStaticMarkup(<ShowcaseTabs colors={['purple']} tabs={TABS} framed />)
    expect(banded.match(/data-slot="frame"/g)).toHaveLength(2)
    expect(right).toContain('lg:order-2')
    expect(left).not.toContain('lg:order-2')
  })
})

describe('ShowcasePanel', () => {
  it('draws exactly one grey light', () => {
    const html = renderToStaticMarkup(
      <ShowcasePanel colors={['green']}>
        <p>piece</p>
      </ShowcasePanel>
    )
    expect(lightSides(html).length).toBe(1)
    expect(html).not.toContain('data-slot="frame"')
    expect(html).toContain('piece')
  })

  it('stands in a band only when framed', () => {
    const html = renderToStaticMarkup(
      <ShowcasePanel colors={['green']} framed>
        <p>piece</p>
      </ShowcasePanel>
    )
    expect(html.match(/data-slot="frame"/g)).toHaveLength(1)
  })

  it('mirrors its pieces on a wide screen when flipped', () => {
    const flipped = renderToStaticMarkup(
      <ShowcasePanel colors={['green']} flip>
        <p>piece</p>
      </ShowcasePanel>
    )
    expect(flipped).toContain('md:-scale-x-100')
  })
})

describe('ShowcasePiece', () => {
  it('lays a piece in front over the one behind, in its own frame', () => {
    const back = renderToStaticMarkup(
      <ShowcasePiece height='md:h-150'>
        <p>behind</p>
      </ShowcasePiece>
    )
    const front = renderToStaticMarkup(
      <ShowcasePiece front height='md:h-130'>
        <p>in front</p>
      </ShowcasePiece>
    )
    expect(back).toContain('data-slot="showcase-piece"')
    expect(back).not.toContain('z-[2]')
    expect(front).toContain('z-[2]')
  })

  it('runs a tall piece in front down the panel’s whole height', () => {
    const tall = renderToStaticMarkup(
      <ShowcasePiece front tall height='md:h-130'>
        <p>drawer</p>
      </ShowcasePiece>
    )
    expect(tall).toContain('md:-top-2')
    expect(tall).toContain('drawer')
  })

  it('makes a picture inert', () => {
    const html = renderToStaticMarkup(
      <ShowcasePiece height='md:h-150' inert>
        <Button>open</Button>
      </ShowcasePiece>
    )
    expect(html).toMatch(/data-slot="showcase-piece"[^>]*inert|inert[^>]*data-slot="showcase-piece"/)
  })
})
