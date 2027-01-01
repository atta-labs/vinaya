import { expect, test } from 'bun:test'
import { join } from 'node:path'
import config from './next.config'

// Next.js carries its matcher without types.
const picomatch: (
  patterns: string[],
  options: { dot: boolean; contains: boolean }
) => (path: string) => boolean = require('next/dist/compiled/picomatch')

// `next build` leaves out of a route's files whatever these patterns match, by the same rule as here. A route without
// its built code answers 500 on the site, and neither a local server nor another test shows it.
test('the build leaves out no built code of a route', () => {
  const app = '/repo/apps/vinaya-portal'
  const patterns = Object.values(config.outputFileTracingExcludes ?? {}).flat()
  const leavesOut = picomatch(
    patterns.map((pattern) => join(app, pattern)),
    { dot: true, contains: true }
  )
  expect(leavesOut(join(app, 'src/content/page.md'))).toBe(true)
  for (const file of ['chunks/[externals]__a._.js', 'chunks/node_modules_next_a._.js', 'app/api/live/route.js']) {
    expect(leavesOut(join(app, '.next/server', file))).toBe(false)
  }
})
