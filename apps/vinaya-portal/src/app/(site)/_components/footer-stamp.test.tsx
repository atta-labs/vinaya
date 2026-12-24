import { expect, test } from 'bun:test'
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { renderToStaticMarkup } from 'react-dom/server'
import { FooterStamp } from './FooterStamp'

const at = (pathname: string) =>
  renderToStaticMarkup(
    <PathnameContext.Provider value={pathname}>
      <FooterStamp />
    </PathnameContext.Provider>
  )

/* Next can regenerate the landing page under its internal name; the browser then reads `/`. Markup that differs between
   the two makes React throw the whole page away. */
test('the footer’s logo is off the landing page under both names the page is rendered by', () => {
  expect(at('/index')).toBe(at('/'))
  expect(at('/')).toBe('')
  expect(at('/harness')).toContain('<svg')
})
