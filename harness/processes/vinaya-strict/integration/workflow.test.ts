import { describe, expect, it } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { parse } from 'yaml'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import type { AgentVendor } from '@harness/kernel/adapters/agents/agent-vendors.js'
import {
  BODY_CHECKS_WORKFLOW_PATH,
  buildInitOps,
  CHECKS_WORKFLOW_PATH,
  REVIEW_VERDICT_WORKFLOW_PATH
} from './artifacts.js'
import type { VendoredVinaya } from '../tools/self-host.js'

// Task-files-v1 6, O2: no workflow uploads a log artifact or runs a
// collector — telemetry reaches its configured destination live instead
// (`harness/kernel/log/log.md` § The destination; § CI events reach the
// destination only through a configured server).
describe('generated vinaya-checks.yml: no log artifact, no collector', () => {
  function opsFor(selfHost: VendoredVinaya | null): ReturnType<typeof buildInitOps> {
    return buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
  }

  function contentOf(ops: ReturnType<typeof buildInitOps>, path: string): string {
    const op = ops.find((o) => o.kind === 'create-file' && o.path === path)
    if (op?.kind !== 'create-file') throw new Error(`expected create-file op for ${path}`)
    return op.content
  }

  it('vinaya-checks.yml carries no export/upload-artifact steps', () => {
    const checks = contentOf(opsFor(null), CHECKS_WORKFLOW_PATH)
    expect(checks).not.toContain('Export task-log artifact')
    expect(checks).not.toContain('Upload task-log artifact')
    expect(checks).not.toContain('log export-artifact')
    expect(checks).not.toContain('actions/upload-artifact')
  })

  it('the Closes wait matches the region by its field name, whatever its prefix', () => {
    const checks = contentOf(opsFor(null), CHECKS_WORKFLOW_PATH)
    expect(checks).toContain('<!-- [A-Z]*:CLOSES:START -->')
    expect(checks).toContain('<!-- [A-Z]*:CLOSES:END -->')
    expect(checks).not.toMatch(/<!-- [A-Z]{2,}:CLOSES:START -->/)
  })

  it('the generated workflow set carries no collector workflow', () => {
    const ops = opsFor(null)
    expect(ops.find((o) => o.kind === 'create-file' && o.path.includes('task-log-collector'))).toBeUndefined()
  })

  function stepOf(workflow: string, name: string): string {
    const start = workflow.indexOf(`      - name: ${name}\n`)
    if (start === -1) throw new Error(`expected a step named ${name}`)
    const next = workflow.indexOf('\n      - ', start + 1)
    return next === -1 ? workflow.slice(start) : workflow.slice(start, next + 1)
  }

  it('a Resolve the diff base step runs after the forge snapshot and before Run checks', () => {
    const checks = contentOf(opsFor(null), CHECKS_WORKFLOW_PATH)
    const snapshot = checks.indexOf('      - name: Write the forge snapshot\n')
    const resolve = checks.indexOf('      - name: Resolve the diff base\n')
    const run = checks.indexOf('      - name: Run checks\n')
    expect(snapshot).toBeGreaterThan(-1)
    expect(resolve).toBeGreaterThan(snapshot)
    expect(run).toBeGreaterThan(resolve)
  })

  it('the resolving step takes the merge commit first parent, falls back to the event base, validates and exports BASE_SHA', () => {
    const step = stepOf(contentOf(opsFor(null), CHECKS_WORKFLOW_PATH), 'Resolve the diff base')
    expect(step).toContain('EVENT_BASE_SHA: ${{ github.event.pull_request.base.sha }}')
    expect(step).toContain('git rev-parse --verify -q HEAD^2')
    expect(step).toContain('git rev-parse HEAD^1')
    expect(step).toContain('BASE="$EVENT_BASE_SHA"')
    expect(step).toContain('=~ ^[0-9a-f]{40}$ ]]')
    expect(step).toContain('::error::')
    expect(step).toContain('echo "Diff base: $BASE, from $SOURCE."')
    expect(step).toContain('echo "BASE_SHA=$BASE" >> "$GITHUB_ENV"')
    // The validation runs before the value reaches $GITHUB_ENV.
    expect(step.indexOf('=~ ^[0-9a-f]{40}$')).toBeLessThan(step.indexOf('>> "$GITHUB_ENV"'))
  })

  it('the Run checks step sets no BASE_SHA of its own, so the resolved job value reaches the checks', () => {
    const checks = contentOf(opsFor(null), CHECKS_WORKFLOW_PATH)
    expect(stepOf(checks, 'Run checks')).not.toMatch(/^\s+BASE_SHA:/m)
    // The event's base commit appears only as the resolving step's fallback.
    const uses = checks.split('\n').filter((l) => l.includes('github.event.pull_request.base.sha'))
    expect(uses).toEqual(['          EVENT_BASE_SHA: ${{ github.event.pull_request.base.sha }}'])
  })

  it('vinaya-checks.yml still holds no forge-write credential', () => {
    const checks = contentOf(opsFor(null), CHECKS_WORKFLOW_PATH)
    const permissionsBlock = checks.slice(checks.indexOf('permissions:'), checks.indexOf('steps:'))
    expect(permissionsBlock).not.toContain('issues: write')
    expect(permissionsBlock).not.toContain('pull-requests: write')
  })
})

// O2: `principal-test-plan-wait` is reported by its own job in
// `vinaya-body-checks.yml`, so a PR body edit (ticking a `[principal]` box)
// re-evaluates it — proven here by the job's own presence and by the
// workflow's shared trigger list, the same file `body-bare-digits`'s own job
// already lives in.
describe('vinaya-body-checks.yml: principal-test-plan-wait has its own job', () => {
  function bodyChecks(selfHost: VendoredVinaya | null): string {
    const ops = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
    const op = ops.find((o) => o.kind === 'create-file' && o.path === BODY_CHECKS_WORKFLOW_PATH)
    if (op?.kind !== 'create-file') throw new Error(`expected create-file op for ${BODY_CHECKS_WORKFLOW_PATH}`)
    return op.content
  }

  it('the workflow trigger list re-runs on a PR body edit — opened, reopened, AND edited', () => {
    const content = bodyChecks(null)
    expect(content).toContain('pull_request_target:')
    expect(content).toContain('types: [opened, reopened, edited]')
  })

  it('principal-test-plan-wait is its own job, separate from vinaya-body-checks', () => {
    const content = bodyChecks(null)
    expect(content).toContain('vinaya-principal-test-plan-wait:')
    expect(content).toContain('name: vinaya check principal-test-plan-wait')
    expect(content).toContain('check principal-test-plan-wait')
  })

  it('carries no write permission — read-only, same as the body-bare-digits job', () => {
    const content = bodyChecks(null)
    const jobStart = content.indexOf('vinaya-principal-test-plan-wait:')
    const job = content.slice(jobStart, content.indexOf('steps:', jobStart))
    expect(job).toContain('contents: read')
    expect(job).toContain('pull-requests: read')
    expect(job).not.toContain('write')
  })
})

describe('checks workflow on a loop draft', () => {
  const ops = buildInitOps({
    owner: 'acme',
    repo: 'widget',
    hookDir: '.husky',
    selfHost: null,
    ciSetup: null,
    agents: new Set<AgentVendor>()
  })
  const op = ops.find((o) => o.kind === 'create-file' && o.path === CHECKS_WORKFLOW_PATH)
  if (op?.kind !== 'create-file') throw new Error(`expected create-file op for ${CHECKS_WORKFLOW_PATH}`)
  const generated = parse(op.content) as {
    on: { pull_request: { types: string[] } }
    jobs: Record<string, { if?: string }>
  }

  it('starts when a draft is marked ready, beside the three events it already had', () => {
    expect(generated.on.pull_request.types).toEqual(['opened', 'reopened', 'edited', 'ready_for_review'])
  })

  it('skips its one job for a draft on a task branch, and for no other pull request', () => {
    expect(Object.values(generated.jobs).map((job) => job.if)).toEqual([
      "${{ !(github.event.pull_request.draft && startsWith(github.head_ref, 'task/')) }}"
    ])
  })
})

// The generated step is run as the shell text it is, with a stand-in `gh` and
// a stand-in `sleep` first on PATH: no call reaches the code host and nothing waits.
describe('a verdict starts the newest gate run', () => {
  const HEAD = 'a'.repeat(40)
  const TITLE = `Vinaya Review Gate PR #7 @ ${HEAD}`
  const STEP = 'Re-run the required review gate for this branch'

  // Answers each list read with the next `list-<n>` file, repeating the last.
  const GH = `#!/bin/sh
if [ "$1" = "api" ]; then
  echo "$3" >> "$STAND_IN/reads"
  n=$(wc -l < "$STAND_IN/reads" | tr -d ' ')
  while [ ! -f "$STAND_IN/list-$n" ]; do n=$((n - 1)); done
  if [ "$(cat "$STAND_IN/list-$n")" = "UNREADABLE" ]; then echo "HTTP 502" >&2; exit 1; fi
  cat "$STAND_IN/list-$n"
  exit 0
fi
echo "$3" >> "$STAND_IN/starts"
if [ -f "$STAND_IN/refuse" ]; then echo "run is already running" >&2; exit 1; fi
`
  const SLEEP = `#!/bin/sh
echo "$1" >> "$STAND_IN/sleeps"
`

  type Run = {
    id: number
    status: string
    conclusion: string | null
    display_title: string
    event: string
    created_at: string
  }

  function run(id: number, conclusion: string | null, title = TITLE): Run {
    const status = conclusion === null ? 'in_progress' : 'completed'
    const created_at = `2026-01-01T00:00:00.${id}Z`
    return { id, status, conclusion, display_title: title, event: 'pull_request_target', created_at }
  }

  function stepText(): string {
    const ops = buildInitOps({
      owner: 'acme',
      repo: 'widget',
      hookDir: '.husky',
      selfHost: null,
      ciSetup: null,
      agents: new Set<AgentVendor>()
    })
    const op = ops.find((o) => o.kind === 'create-file' && o.path === REVIEW_VERDICT_WORKFLOW_PATH)
    if (op?.kind !== 'create-file') throw new Error(`expected create-file op for ${REVIEW_VERDICT_WORKFLOW_PATH}`)
    const workflow = parse(op.content) as { jobs: { retrigger: { steps: { name?: string; run?: string }[] } } }
    const step = workflow.jobs.retrigger.steps.find((s) => s.name === STEP)
    if (!step?.run) throw new Error(`expected a run step named ${STEP}`)
    return step.run.replaceAll('${{ github.repository }}', 'acme/widget')
  }

  // `lists` are the code host's answers in order.
  function retrigger(lists: (Run[] | 'UNREADABLE')[], options: { refuse?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'verdict-retrigger-'))
    try {
      for (const [name, text] of [
        ['gh', GH],
        ['sleep', SLEEP]
      ] as const) {
        writeFileSync(join(dir, name), text)
        chmodSync(join(dir, name), 0o755)
      }
      lists.forEach((list, i) => {
        const answer = list === 'UNREADABLE' ? list : JSON.stringify({ workflow_runs: list })
        writeFileSync(join(dir, `list-${i + 1}`), answer)
      })
      if (options.refuse) writeFileSync(join(dir, 'refuse'), '')
      writeFileSync(join(dir, 'step.sh'), stepText())
      const result = spawnSyncBudgeted('bash', ['-e', join(dir, 'step.sh')], {
        encoding: 'utf8',
        env: stripVinayaEnv({
          PATH: `${dir}${delimiter}${process.env.PATH}`,
          STAND_IN: dir,
          PR_NUMBER: '7',
          HEAD_SHA: HEAD
        })
      })
      const lines = (name: string): string[] =>
        existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf-8').trim().split('\n') : []
      return {
        status: result.status,
        output: `${result.stdout}${result.stderr}`,
        starts: lines('starts'),
        reads: lines('reads').length,
        queries: lines('reads'),
        sleeps: lines('sleeps')
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const green = run(100, 'success')
  const cancelled = run(200, 'cancelled')

  it('starts the newest run when it is cancelled and an older one is green, and says why', () => {
    const result = retrigger([[cancelled, green]])
    expect(result.status).toBe(0)
    expect(result.starts).toEqual(['200'])
    expect(result.output).toContain('run 200')
    expect(result.output).toContain('highest id')
    expect(result.output).toContain('conclusion cancelled')
  })

  it('chooses by id when the answer lists the older run first', () => {
    expect(retrigger([[green, cancelled]]).starts).toEqual(['200'])
  })

  it('never starts a run of another head or another pull request', () => {
    const otherHead = run(900, 'cancelled', `Vinaya Review Gate PR #7 @ ${'b'.repeat(40)}`)
    const otherPr = run(901, 'cancelled', `Vinaya Review Gate PR #8 @ ${HEAD}`)
    expect(retrigger([[otherHead, otherPr, green]]).starts).toEqual(['100'])
    const none = retrigger([[otherHead, otherPr]])
    expect(none.starts).toEqual([])
    expect(none.output).toContain('nothing to re-run')
  })

  it('starts a run that appears afterwards and ends cancelled, once', () => {
    const result = retrigger([[green], [green, run(200, null)], [green, cancelled]])
    expect(result.status).toBe(0)
    expect(result.starts).toEqual(['100', '200'])
    expect(result.reads).toBe(3)
    expect(result.sleeps).toEqual(['10', '10'])
  })

  it('pages the whole history once, then asks only for runs created since the chosen one', () => {
    const [first, later] = retrigger([[green]]).queries
    expect(first).toEndWith('per_page=100')
    expect(later).toEndWith(`per_page=100&created=%3E%3D${green.created_at}`)
  })

  it('never starts a third time, also when the second run ends cancelled again', () => {
    const result = retrigger([[green], [green, cancelled], [green, cancelled, run(300, 'cancelled')]])
    expect(result.starts).toEqual(['100', '200'])
    expect(result.reads).toBe(2)
  })

  it('leaves alone a newer run that ends green', () => {
    const result = retrigger([[green], [green, run(200, null)], [green, run(200, 'success')]])
    expect(result.status).toBe(0)
    expect(result.starts).toEqual(['100'])
    expect(result.output).toContain('leaving it alone')
  })

  it('starts once and reads twice when no newer run appears', () => {
    const result = retrigger([[green]])
    expect(result.status).toBe(0)
    expect(result.starts).toEqual(['100'])
    expect(result.reads).toBe(2)
    expect(result.output).toContain('still the newest')
  })

  it('stops after seven readings when a newer run never ends', () => {
    const result = retrigger([[green], [green, run(200, null)]])
    expect(result.status).toBe(0)
    expect(result.starts).toEqual(['100'])
    expect(result.reads).toBe(7)
    expect(result.output).toContain('Stopping after 6 readings')
  })

  it('names a refused start and still looks again', () => {
    const result = retrigger([[green]], { refuse: true })
    expect(result.status).toBe(0)
    expect(result.output).toContain('Run 100 could not be started again')
    expect(result.reads).toBe(2)
  })

  it('names a list it cannot read, failing on the first reading and reading on after a later one', () => {
    const first = retrigger(['UNREADABLE'])
    expect(first.status).not.toBe(0)
    expect(first.starts).toEqual([])
    expect(first.output).toContain('could not be read')

    const later = retrigger([[green], 'UNREADABLE', [green, cancelled]])
    expect(later.output).toContain('Reading 1 of 6: the list of vinaya-review.yml runs could not be read')
    expect(later.starts).toEqual(['100', '200'])
  })
})
