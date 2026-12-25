import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { DescriptionItem, DescriptionList } from './description-list'

test('each fact is a term and its value, in one list', () => {
  const markup = renderToStaticMarkup(
    <DescriptionList>
      <DescriptionItem term='Model'>unknown</DescriptionItem>
      <DescriptionItem term='Hosted Log' tone='warning'>
        not reached
      </DescriptionItem>
    </DescriptionList>
  )
  expect(markup).toMatch(/^<dl/)
  expect([...markup.matchAll(/<dt[^>]*>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map((m) => [m[1], m[2]])).toEqual([
    ['Model', 'unknown'],
    ['Hosted Log', 'not reached']
  ])
  expect(markup.match(/text-warning-ink/g)).toHaveLength(1)
})
