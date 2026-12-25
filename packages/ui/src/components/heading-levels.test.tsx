import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { CardTitle } from './card'
import { ShowcaseHead } from './showcase'

test('a card’s title is an h3 unless its place in the page asks for another level, and looks the same', () => {
  const card = renderToStaticMarkup(<CardTitle>Words</CardTitle>)
  expect(card).toStartWith('<h3')
  expect(renderToStaticMarkup(<CardTitle level={2}>Words</CardTitle>)).toBe(card.replaceAll('h3', 'h2'))
})

test('a page head is the h1 unless it is shown inside a page', () => {
  const head = renderToStaticMarkup(<ShowcaseHead eyebrow='Part' title='Words' />)
  expect(head).toContain('<h1')
  expect(renderToStaticMarkup(<ShowcaseHead level={4} eyebrow='Part' title='Words' />)).toBe(
    head.replaceAll('h1', 'h4')
  )
})
