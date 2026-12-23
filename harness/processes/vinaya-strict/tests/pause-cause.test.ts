import { describe, expect, test } from 'bun:test'
import { LaunchContinuityLost } from '../loops/dev-review/standalone/dev-review-loop/developer-dispatch'
import { DispatchSignInRefused, DispatchUsageLimit } from '../loops/dev-review/standalone/dev-review-loop/round-assess'
import { pauseCauseOf } from '../executing/pause-cause'

const connectionFailure = (message: string) =>
  Object.assign(new Error(message), { code: 'ETIMEDOUT', hostname: 'api.github.com' })

describe('pauseCauseOf', () => {
  test('each typed fact names its cause', () => {
    expect(pauseCauseOf({ error: new DispatchSignInRefused('claude', 'the developer') })).toBe('sign-in-refused')
    expect(
      pauseCauseOf({
        error: new DispatchUsageLimit({ agent: 'claude', message: 'limit', resetAtMs: null }, 'the developer')
      })
    ).toBe('usage-limit')
    expect(pauseCauseOf({ error: new Error('API rate limit already exceeded for user ID 1') })).toBe('forge-rate-limit')
    expect(pauseCauseOf({ forgeRateLimited: true })).toBe('forge-rate-limit')
    // A code host that did not answer a call the site made is a forge timeout, never a rate limit.
    expect(pauseCauseOf({ forgeOutage: true })).toBe('forge-timeout')
    expect(pauseCauseOf({ error: connectionFailure('connect timed out') })).toBe('forge-timeout')
    expect(pauseCauseOf({ defaultBranchRed: true, error: new Error('x') })).toBe('ci-main-red')
    expect(pauseCauseOf({ error: new LaunchContinuityLost('session gone') })).toBe('agent-launch-failed')
  })

  test('two errors that differ only in message text name the same cause', () => {
    expect(pauseCauseOf({ error: connectionFailure('first wording') })).toBe(
      pauseCauseOf({ error: connectionFailure('another wording entirely') })
    )
    expect(pauseCauseOf({ error: new LaunchContinuityLost('one') })).toBe(
      pauseCauseOf({ error: new LaunchContinuityLost('two') })
    )
    expect(pauseCauseOf({ error: new Error('connect timed out') })).toBe(
      pauseCauseOf({ error: new Error('something else') })
    )
  })

  test("a site's own cause answers only where no typed fact names one", () => {
    expect(pauseCauseOf({ siteCause: 'run-setup-failed' })).toBe('run-setup-failed')
    expect(pauseCauseOf({ error: new Error('boom'), siteCause: 'evidence-not-written' })).toBe('evidence-not-written')
    // A typed error or fact wins over the site's cause.
    expect(
      pauseCauseOf({ error: new Error('API rate limit already exceeded for user ID 1'), siteCause: 'ci-not-finished' })
    ).toBe('forge-rate-limit')
    expect(pauseCauseOf({ error: connectionFailure('connect timed out'), siteCause: 'forge-unreadable' })).toBe(
      'forge-timeout'
    )
    expect(pauseCauseOf({ defaultBranchRed: true, siteCause: 'ci-setup-failed' })).toBe('ci-main-red')
  })

  test('an untyped error, a non-error value and no fact name unknown', () => {
    expect(pauseCauseOf({ error: new Error('boom') })).toBe('unknown')
    expect(pauseCauseOf({ error: 'a string' })).toBe('unknown')
    expect(pauseCauseOf({})).toBe('unknown')
  })
})
