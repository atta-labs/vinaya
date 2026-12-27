import { describe, expect, it } from 'bun:test'
import { type ResolvedLogDestination, withoutRealServerInTests } from './log-sink'

const real: ResolvedLogDestination = { kind: 'server', url: 'https://logs.example/v1/events' }

describe('a test run and a real Log server', () => {
  it('sends nothing off this machine from a test file', () => {
    expect(withoutRealServerInTests(real).kind).toBe('none')
    expect(withoutRealServerInTests(real, '/repo/a.spec.tsx').kind).toBe('none')
  })

  it('keeps a server on this machine, a folder, and any run that is not a test', () => {
    const local: ResolvedLogDestination = { kind: 'server', url: 'http://127.0.0.1:8787/events' }
    const folder: ResolvedLogDestination = { kind: 'folder', folder: '/tmp/logs' }
    expect(withoutRealServerInTests(local)).toBe(local)
    expect(withoutRealServerInTests(folder)).toBe(folder)
    expect(withoutRealServerInTests(real, '/repo/apps/cli/src/index.ts')).toBe(real)
  })
})
