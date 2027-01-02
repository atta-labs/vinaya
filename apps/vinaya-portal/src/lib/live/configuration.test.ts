import { afterEach, describe, expect, it, mock } from 'bun:test'
import { CONFIGURATION_PARTS } from '@vinaya/configuration'
import { createLiveConfiguration } from './configuration'

const answering = (body: string, status = 200) => {
  const asked: [string, RequestInit][] = []
  const fetch = async (url: string, init: RequestInit) => {
    asked.push([url, init])
    return new Response(body, { status })
  }
  return { asked, fetch }
}

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

describe('the live Configuration', () => {
  it('reads the one public file of Vinaya’s own repository, with no credential', async () => {
    const { asked, fetch } = answering(JSON.stringify({ factoryMode: true }))
    const answer = await createLiveConfiguration({ fetch })()
    expect(asked.map(([url]) => url)).toEqual([
      'https://raw.githubusercontent.com/atta-labs/vinaya/HEAD/vinaya.config.json'
    ])
    expect(asked[0]![1].headers).toBeUndefined()
    if (answer.state !== 'read') throw new Error(answer.reason)
    const settings = CONFIGURATION_PARTS.flatMap((part) => part.sections.flatMap((section) => section.settings))
    const shown = settings.map((setting) => setting.id).filter((id) => !answer.hidden!.includes(id))
    expect(Object.keys(answer.readings).sort()).toEqual(shown.sort())
    expect(answer.readings.factoryMode).toEqual({ value: true })
    expect(answer.readings['where-this-website-runs']).toEqual({ value: 'On the Vinaya website' })
  })

  it('speaks of no computer: nothing is changed on one, and no key is said to be there', async () => {
    const { fetch } = answering('{}')
    const answer = await createLiveConfiguration({ fetch })()
    if (answer.state !== 'read') throw new Error(answer.reason)
    expect(answer.changedHere).toBe(0)
    expect(answer.readings['keys-for-the-log-server']).toEqual({ value: 'On each computer' })
  })

  it('says so when GitHub gives no usable file', async () => {
    for (const { fetch } of [answering('', 404), answering('{ no')])
      expect((await createLiveConfiguration({ fetch })()).state).toBe('not-read')
  })

  it('asks no second address when GitHub gives nothing, and lets nobody keep that answer', async () => {
    const { asked, fetch } = answering('', 404)
    globalThis.fetch = fetch as unknown as typeof globalThis.fetch
    mock.module('server-only', () => ({}))
    const { GET } = await import('@/app/api/live/configuration/route')
    const response = await GET()
    expect(((await response.json()) as { state: string }).state).toBe('not-read')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(asked.length).toBe(1)
  })
})
