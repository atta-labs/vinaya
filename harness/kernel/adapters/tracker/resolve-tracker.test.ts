import { describe, expect, it } from 'bun:test'
import type { ForgeRunner } from '@harness/kernel/adapters/code-host/github/forge-read'
import { resolveTracker } from './resolve-tracker'

/** Answers every request with an empty list, and records what was asked. */
function recorder(): { runner: ForgeRunner; asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    runner: (args) => {
      asked.push(args.join(' '))
      return args.includes('user') ? JSON.stringify({ login: 'tester' }) : '[]'
    }
  }
}

describe('resolveTracker', () => {
  it('returns a working tracker for a repository without any credential or setting', async () => {
    const { runner, asked } = recorder()
    const tracker = resolveTracker('acme/widgets', { runner, env: {} })
    expect(await tracker.listLabels()).toEqual([])
    expect(await tracker.authenticatedUser()).toBe('tester')
    expect(asked.length).toBe(2)
  })

  it('passes promised runner results and a custom deadline to the adapter', async () => {
    const tracker = resolveTracker('acme/widgets', {
      runner: async (args) => (args.includes('user') ? '{"login":"tester"}' : new Promise<string>(() => {})),
      timeoutMs: 20,
      env: {}
    })
    expect(await tracker.authenticatedUser()).toBe('tester')
    await expect(tracker.listLabels()).rejects.toMatchObject({
      operation: 'listLabels',
      message: expect.stringContaining('timed out after 20 ms')
    })
    await expect(tracker.getGroup('1')).rejects.toMatchObject({
      operation: 'getGroup',
      message: expect.stringContaining('timed out after 20 ms')
    })
  })

  it('keeps two repositories apart: each tracker asks only its own', async () => {
    const first = recorder()
    const second = recorder()
    const a = resolveTracker('acme/widgets', { runner: first.runner, env: {} })
    const b = resolveTracker('other/gadgets', { runner: second.runner, env: {} })
    await a.listLabels()
    expect(await b.listGroups()).toEqual([])
    await a.listTasks()
    expect(first.asked.every((request) => request.includes('repos/acme/widgets/'))).toBe(true)
    expect(second.asked.every((request) => request.includes('repos/other/gadgets/'))).toBe(true)
    expect([...first.asked, ...second.asked].some((request) => request.includes('{owner}'))).toBe(false)
    expect(second.asked.some((request) => request.includes('acme/widgets'))).toBe(false)
  })

  it('returns a separate tracker on each call', () => {
    const { runner } = recorder()
    expect(resolveTracker('acme/widgets', { runner })).not.toBe(resolveTracker('acme/widgets', { runner }))
  })

  it('refuses a repository that is not written owner/name', () => {
    for (const bad of ['', 'widgets', 'a/b/c', ' /x']) expect(() => resolveTracker(bad)).toThrow('owner/name')
  })
})
