import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { defaultBranchWorld, fingerprint, REPO } from '@harness/kernel/config/loader/default-branch-copy-world'
import { liveAdvisor, publicationReadyPolicies } from '../bin/run-engine'
import { liveLessonsForge } from '../integration/lessons-command'

const HELD = `${JSON.stringify({
  principals: ['someone'],
  council: { advisor: { agent: 'claude', model: 'a-model', checkerModel: 'b-model', perDay: 1 } }
})}\n`
const CONDITIONAL = `api repos/${REPO}/contents/vinaya.config.json --include -H If-None-Match: "${fingerprint(HELD)}"`

describe('the default fetches outside the loader, with a local copy', () => {
  let world: ReturnType<typeof defaultBranchWorld>

  beforeEach(() => {
    world = defaultBranchWorld({ content: HELD })
  })

  afterEach(() => {
    world.cleanup()
  })

  test('publicationReadyPolicies makes one conditional call and reads the local content', () => {
    publicationReadyPolicies(REPO).readyTestsPolicy()
    expect(world.calls()).toEqual([CONDITIONAL])
  })

  test('liveAdvisor makes one conditional call from its repository and reads the local content', () => {
    const repoRoot = world.root
    process.chdir(world.base)
    const start = liveAdvisor({
      repoRoot,
      runtimeDir: world.base,
      repository: REPO,
      task: 7,
      spawn: (() => ({ pid: 1, on: () => {}, unref: () => {} })) as never
    })
    expect(start()).toEqual({ kind: 'started' })
    expect(world.calls()).toEqual([CONDITIONAL])
  })

  test('the principals read of liveLessonsForge makes one conditional call and reads the local content', () => {
    expect(liveLessonsForge(REPO).principals()).toEqual(['someone'])
    expect(world.calls()).toEqual([CONDITIONAL])
  })
})
