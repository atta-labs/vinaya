import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { programSourceIn } from '@harness/workflow/tools/programs'
import { fixtureGit } from '@harness/workflow/tests/inner-repository-fixture'
import { AGENTS, confident, runV2, setUpWorld, tearDownWorld, TASK, type World } from './v2-world'

// One run of the review loop with the real check program. The world's real runner, flow and actions judge a real
// worktree with the real checks; only the forge is a local stand-in. A change that breaks a core check goes back to
// the Developer naming that check, and no reviewer or ready push sees it; the corrected change passes the same
// program and completes the run. The ready push stays the world's own stand-in.

const REAL_ROOT = resolve(import.meta.dir, '../../../../../..')
const REAL_CHECKS = programSourceIn(REAL_ROOT, 'check')
const SCRIPT = 'run.sh'
const CHECKS_NODE = 'run-mechanical-gates'
const ENV_KEYS = ['HOME', 'PATH', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']

const ISSUE_BODY = [
  '**Boundary** — Live: a test fixture.',
  '**Sizing** — one task.',
  "**Project(s) + blast radius** — the fixture's own files.",
  '**Dependency rationale** — `Depends-on: —`. `Conflicts-with: —`.',
  '**Traps to avoid** — none.',
  '**Suggested agent-class** — mid.',
  '**Stop-and-escalate** — none.',
  '**Docs to keep coherent** — no-doc-surface.'
].join('\n\n')

const saved: Record<string, string | undefined> = {}
let forgeDir = ''

/** The stand-in forge command line: it answers the reads the checks make, records every call, and refuses any other by name. */
const STAND_IN = (dir: string) => `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const line = process.argv.slice(2).join(' ')
appendFileSync(${JSON.stringify(join(dir, 'calls.log'))}, line + '\\n')
const answers = JSON.parse(readFileSync(${JSON.stringify(join(dir, 'answers.json'))}, 'utf8'))
const hit = answers.find((answer) => new RegExp(answer.match).test(line))
if (!hit) {
  appendFileSync(${JSON.stringify(join(dir, 'unknown.log'))}, line + '\\n')
  process.stderr.write('stand-in forge: no answer for gh ' + line + '\\n')
  process.exit(1)
}
process.stdout.write(readFileSync(join(${JSON.stringify(dir)}, hit.file), 'utf8'))
`

const readIfPresent = (name: string) =>
  existsSync(join(forgeDir, name)) ? readFileSync(join(forgeDir, name), 'utf8') : ''

beforeAll(() => {
  setUpWorld()
  for (const key of ENV_KEYS) saved[key] = process.env[key]
  forgeDir = fixtureDir('real-checks-forge-')
  mkdirSync(join(forgeDir, 'bin'))
  mkdirSync(join(forgeDir, 'home'))
  writeFileSync(join(forgeDir, 'bin', 'gh'), STAND_IN(forgeDir))
  chmodSync(join(forgeDir, 'bin', 'gh'), 0o755)
  // Files, not `echo`: the shell's own echo would turn the escaped newlines of a JSON body into real ones.
  writeFileSync(
    join(forgeDir, 'issue.json'),
    JSON.stringify({ number: TASK, state: 'OPEN', body: ISSUE_BODY, labels: [] })
  )
  writeFileSync(join(forgeDir, 'repository.txt'), 'attalabs/round-decisions\n')
  writeFileSync(
    join(forgeDir, 'task.json'),
    JSON.stringify({
      number: TASK,
      title: 'A test task',
      body: ISSUE_BODY,
      state: 'open',
      labels: [],
      html_url: `https://github.com/attalabs/round-decisions/issues/${TASK}`,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    })
  )
  writeFileSync(join(forgeDir, 'no-prs.json'), '[]')
  writeFileSync(
    join(forgeDir, 'config.b64'),
    Buffer.from(JSON.stringify({ principals: ['fixture-principal'] }), 'utf8').toString('base64')
  )
  writeFileSync(
    join(forgeDir, 'answers.json'),
    JSON.stringify([
      { match: `^issue view ${TASK} --json`, file: 'issue.json' },
      // The Engine's own read of its task goes through the tracker, which asks over REST.
      { match: '^repo view --json nameWithOwner ', file: 'repository.txt' },
      { match: `^api repos/[^/ ]+/[^/ ]+/issues/${TASK}( --include)?$`, file: 'task.json' },
      { match: '^pr list ', file: 'no-prs.json' },
      { match: '^api repos/[^ ]+/contents/vinaya\\.config\\.json ', file: 'config.b64' }
    ])
  )
  // The child checks get their own home folder and no forge token, and find the stand-in first on the path.
  process.env.HOME = join(forgeDir, 'home')
  process.env.PATH = `${join(forgeDir, 'bin')}:${process.env.PATH ?? ''}`
  for (const key of ENV_KEYS.slice(2)) delete process.env[key]
})

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  tearDownWorld()
})

// A check only the uncommitted settings file declares: started, it records the invented variable it was given.
const INVENTED_KEY = 'REAL_CHECKS_INVENTED'
const DECLARED_SCRIPT = 'declared-check.sh'
const DECLARED_SETTINGS = JSON.stringify({
  checks: {
    'fixture/reads-invented': {
      run: `./${DECLARED_SCRIPT}`,
      scope: 'full',
      env: { [INVENTED_KEY]: { optional: true } }
    }
  }
})

/** The Developer's turn ends: the commit is pushed to the fake remote and the pull request staged. */
const publishTurn = (world: World) => {
  const head = world.git('rev-parse', 'HEAD')
  world.remote = head
  world.staged = { title: 'Feat(sample): Do the thing', body: `Closes #${TASK}` }
  world.remoteAfterTurn.push(head)
  return head
}

describe('the review loop with the real checks', () => {
  for (const agent of AGENTS) {
    for (const name of ['vinaya.config.json', 'vendor/nested']) {
      test(`${agent}: ${name} is judged before the local checks`, async () => {
        const nested = name === 'vendor/nested'
        let publishedHead = ''
        let callsBeforeGate = ''
        let callsAtSendBack = ''
        let namedRunsAtSendBack = -1
        const readByCheck = join(forgeDir, `read-by-check-${agent}`)
        process.env[INVENTED_KEY] = 'invented-value'
        const observed = await runV2(agent, {
          checkProgram: REAL_CHECKS,
          namedTestCommand: 'bun test ./sample.test.ts -t "sample case"',
          setUp: (world) => {
            world.git('remote', 'add', 'origin', 'https://github.com/attalabs/round-decisions.git')
          },
          developer: (attempt, world) => ({
            output: confident(90),
            act: () => {
              const path = join(world.worktree, name)
              if (attempt === 1) {
                world.commitFiles(
                  {
                    'sample.ts': 'export const value = 2\n',
                    'sample.test.ts': 'import {test} from "bun:test"\ntest("sample case", () => {})\n'
                  },
                  false
                )
                publishedHead = publishTurn(world)
                callsBeforeGate = readIfPresent('calls.log')
                if (nested) {
                  mkdirSync(path, { recursive: true })
                  fixtureGit(path, 'init', '-q')
                  writeFileSync(join(path, 'note.txt'), 'fixture\n')
                  fixtureGit(path, 'add', '.')
                  fixtureGit(path, 'commit', '-qm', 'nested fixture')
                } else {
                  writeFileSync(path, `${DECLARED_SETTINGS}\n`)
                  const script = join(world.worktree, DECLARED_SCRIPT)
                  writeFileSync(script, `#!/bin/sh\nprintf '%s' "$${INVENTED_KEY}" > '${readByCheck}'\n`)
                  chmodSync(script, 0o755)
                }
              } else {
                callsAtSendBack = readIfPresent('calls.log')
                namedRunsAtSendBack = world.namedTestRuns.length
                rmSync(path, { recursive: nested })
                rmSync(join(world.worktree, DECLARED_SCRIPT), { force: true })
              }
            }
          })
        })
        delete process.env[INVENTED_KEY]
        // Never started, so the invented variable was never read.
        expect(existsSync(readByCheck)).toBe(false)
        const checks = observed.steps.filter((step) => step.node === CHECKS_NODE)
        expect(checks.map((step) => step.exitCode)).toEqual([1, 0])
        expect(checks[0]?.stdout).toContain(nested ? 'inner-repository' : 'protected-path')
        expect(checks[0]?.stdout).toContain(name)
        // The one read between is the Engine's, through the tracker; which repository it is asked once for a process.
        const asked = callsAtSendBack.slice(callsBeforeGate.length).split('\n')
        expect(asked.filter((line) => line !== '' && !line.startsWith('repo view '))).toEqual(
          nested ? [] : [`api repos/attalabs/round-decisions/issues/${TASK} --include`]
        )
        const next = observed.prompts.developer[1] ?? ''
        expect(next).toContain(name)
        expect(next).toContain(nested ? 'Remove each named folder' : 'Restore each file as the default branch has it')
        if (!nested) expect(next).toContain('widen_surface')
        expect(observed.spawns.developer).toBe(2)
        expect(namedRunsAtSendBack).toBe(0)
        expect(observed.world.namedTestRuns).toHaveLength(1)
        expect(observed.world.readyHeads).toEqual([publishedHead])
        expect(observed.world.prOpenAtReview).toEqual([false, false])
        expect(observed.outcome).toBe('completed')
      })
    }

    test(`${agent}: a script without its executable mode is refused by the real check, the corrected one completes`, async () => {
      let badHead = ''
      let goodHead = ''
      const observed = await runV2(agent, {
        checkProgram: REAL_CHECKS,
        // The checks read the repository's own address to name the forge repository.
        setUp: (world) => {
          world.git('remote', 'add', 'origin', 'https://github.com/attalabs/round-decisions.git')
        },
        developer: (attempt, world) => ({
          output: confident(90),
          act: () => {
            if (attempt === 1) {
              // A new file is staged with the mode the disk gives it: not executable.
              badHead = world.commitFiles({ [SCRIPT]: '#!/bin/sh\necho run\n' }, false)
            } else {
              // The index mode and the disk mode both change, so the worktree stays clean.
              chmodSync(join(world.worktree, SCRIPT), 0o755)
              world.git('update-index', '--chmod=+x', SCRIPT)
              world.git('commit', '-q', '-m', 'make the script executable')
            }
            const head = publishTurn(world)
            if (attempt > 1) goodHead = head
          }
        })
      })

      // The stand-in knows every forge command the checks made.
      expect(readIfPresent('unknown.log')).toBe('')
      // The real program ran: it asked the forge, and the scripted stand-in check never ran.
      expect(readIfPresent('calls.log')).toContain(`api repos/attalabs/round-decisions/issues/${TASK} --include`)
      expect(observed.gateRuns).toBe(0)

      // The refused head: the checks step failed naming the check, and nothing downstream saw that head.
      const checks = observed.steps.filter((step) => step.node === CHECKS_NODE)
      expect(checks[0]?.exitCode).toBe(1)
      expect(checks[0]?.stdout).toContain('exec-bits')
      expect(badHead).not.toBe('')
      expect(goodHead).not.toBe('')
      expect(goodHead).not.toBe(badHead)
      const reviewerPrompts = [...observed.prompts['code-reviewer'], ...observed.prompts['security-reviewer']]
      expect(reviewerPrompts.length).toBe(2)
      for (const prompt of reviewerPrompts) {
        expect(prompt).toContain(goodHead)
        expect(prompt).not.toContain(badHead)
      }
      expect(observed.world.readyHeads).toEqual([goodHead])

      // The Developer's next prompt holds the check's name and its finding.
      expect(observed.spawns.developer).toBe(2)
      const next = observed.prompts.developer[1] ?? ''
      expect(next).toContain('exec-bits')
      expect(next).toContain(SCRIPT)

      // The corrected head passes the same program, reaches both reviewers and completes the run.
      expect(checks.length).toBe(2)
      expect(checks[1]?.exitCode).toBe(0)
      expect(observed.outcome).toBe('completed')
      expect(observed.world.prsOpened).toBe(1)
      expect(observed.world.verdictHeads).toEqual([goodHead])
    })
  }
})
