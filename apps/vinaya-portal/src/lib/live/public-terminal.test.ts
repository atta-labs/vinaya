import { afterAll, expect, mock, test } from 'bun:test'
import * as terminal from './public-terminal'

const real = { ...terminal }
afterAll(() => {
  mock.module('@/lib/live/public-terminal', () => real)
})

test('switched off, the terminal route gives no line, and the board has no reader to open one with', async () => {
  mock.module('server-only', () => ({}))
  mock.module('@/lib/live/public-terminal', () => ({ TERMINAL_IS_PUBLIC: false }))
  const { GET } = await import('@/app/api/live/terminal/route')
  const reply = await GET(new Request('https://site.example/api/live/terminal?task=1&after=0'))
  expect(reply.status).toBe(404)
  expect(await reply.text()).not.toContain('lines')
  const { LIVE_LINKS } = await import('@/app/live/_components/live-picture')
  expect(LIVE_LINKS.readTerminal).toBeUndefined()
})
