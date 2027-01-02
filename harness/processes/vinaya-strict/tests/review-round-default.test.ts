import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { liveTaskInput } from '../bin/run-engine'
import { VINAYA_CATALOGUE } from '../integration/config/catalogue-all'
import { resolveReviewPolicy } from '../integration/config/compose'
import { reviewPolicyForLoop } from '../loops/dev-review/driver/developer-dispatch'
import { DEFAULT_MAX_ROUNDS, DEFAULT_REVIEW_POLICY } from '../tools/task-contract/review-policy'
import { testForge } from './round-fakes'

const ABSENT = [null, {}, { reviewPolicy: {} }, { reviewPolicy: { codeReviewThreshold: 'MAJOR' as const } }]

const runPolicy = async (
  flow: 'v1' | 'v2',
  config: (typeof ABSENT)[number] | { reviewPolicy: { maxRounds: number } }
) => {
  const input = await liveTaskInput({ task: 9, agent: 'claude', dryRun: false, flow }, '/repo', '/runtime', 'l', {
    loadTrustedConfig: () => config,
    fetchLabels: () => [],
    fetchTitle: () => 'a backlog Issue',
    forge: testForge()
  })
  return { policy: input.reviewPolicy?.().maxRounds, state: input.loopState.config.maxRounds }
}

describe('the one review-round default', () => {
  test('an absent limit resolves to eight for every flow', async () => {
    expect(DEFAULT_REVIEW_POLICY.maxRounds).toBe(8)
    for (const config of ABSENT) {
      expect(resolveReviewPolicy(config).maxRounds).toBe(8)
      expect(reviewPolicyForLoop(() => config).maxRounds).toBe(8)
      for (const flow of ['v1', 'v2'] as const) expect(await runPolicy(flow, config)).toEqual({ policy: 8, state: 8 })
    }
  })

  test('an explicit three stays three', async () => {
    const config = { reviewPolicy: { maxRounds: 3 } }
    expect(resolveReviewPolicy(config).maxRounds).toBe(3)
    expect(reviewPolicyForLoop(() => config).maxRounds).toBe(3)
    for (const flow of ['v1', 'v2'] as const) expect(await runPolicy(flow, config)).toEqual({ policy: 3, state: 3 })
  })

  // Read as text: the screen's package depends on this one, so it is not imported from here.
  test('the screen’s default equals the policy’s', () => {
    const screen = (file: string) =>
      readFileSync(join(import.meta.dir, '../../../../packages/configuration/src', file), 'utf-8')
    // the value the screen reads for a file that sets no limit is the catalogue's own
    expect(VINAYA_CATALOGUE.settings.get('reviewPolicy.maxRounds')?.default).toBe(DEFAULT_MAX_ROUNDS)
    const setting = /id: 'reviewPolicy\.maxRounds',[\s\S]*?standard: '([^']*)'/.exec(screen('settings.ts'))
    expect(setting?.[1]).toBe(`${DEFAULT_MAX_ROUNDS} rounds`)
  })
})
