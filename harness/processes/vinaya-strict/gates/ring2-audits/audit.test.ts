import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSyncBudgeted, stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { label } from '../../tools/task-contract/forge/labels'
import { findDeadBranchPushes } from '@harness/kernel/gates/ring2-audits/dead-branch-push-audit'
import type { AuditDeps } from './audit.js'
import { runAudit } from './audit.js'

function auditDeps(overrides: Partial<AuditDeps> = {}): AuditDeps {
  return {
    detectRepo: async () => ({ repoRoot: '/tmp/does-not-matter', owner: 'acme', repo: 'widget' }),
    ...overrides
  }
}

describe('vinaya audit — pre-flight', () => {
  it('refuses when not a git repository', async () => {
    const exit = await runAudit([], auditDeps({ detectRepo: async () => null }))
    expect(exit).toBe(1)
  })

  it('refuses when no GitHub owner/repo can be resolved from `origin`', async () => {
    const exit = await runAudit(
      [],
      auditDeps({ detectRepo: async () => ({ repoRoot: '/tmp/does-not-matter', owner: '', repo: '' }) })
    )
    expect(exit).toBe(1)
  })
})

// rings.ring2_asyncAudits means what it says (issue-545, O2): `true`/absent
// RUNS the async audits, so dead-branch-push's real work runs. `false` is
// the opt-OUT that skips it.
//
// Deliberately scoped to dead-branch-push only (security review finding,
// HIGH, fixed here): direct-main-push-detection is a real pass/fail that
// catches a branch-protection bypass, so it is NEVER gated by this flag —
// reading its on/off switch from ordinary, PR-reachable config would let the
// exact actor it exists to catch silently blind it in the same push.
describe('vinaya audit — rings.ring2_asyncAudits', () => {
  let cwd: string
  let originalCwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-audit-ring2-test-'))
    originalCwd = process.cwd()
    process.chdir(cwd)
  })
  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(cwd, { recursive: true, force: true })
  })

  function writeConfig(config: unknown): void {
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify(config), 'utf8')
  }

  it('`false` skips dead-branch-push, but direct-main-push-detection still runs for real', async () => {
    writeConfig({ rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: false } })
    let detectRepoCalled = false
    let directPushChecked = false
    const exit = await runAudit(
      ['--sha=abc123'],
      auditDeps({
        detectRepo: async () => {
          detectRepoCalled = true
          return { repoRoot: cwd, owner: 'acme', repo: 'widget' }
        },
        fetchAssociatedMergedPrs: () => {
          directPushChecked = true
          return [42]
        }
      })
    )
    expect(exit).toBe(0)
    expect(detectRepoCalled).toBe(true)
    expect(directPushChecked).toBe(true)
  })

  it('`false` — a genuine direct-push violation still fails and still opens the incident (the strongest proof: not just that the check runs, but that its real verdict survives)', async () => {
    writeConfig({ rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: false } })
    let incidentOpened = 0
    const exit = await runAudit(
      ['--sha=abc123'],
      auditDeps({
        detectRepo: async () => ({ repoRoot: cwd, owner: 'acme', repo: 'widget' }),
        fetchAssociatedMergedPrs: () => [],
        pollAttempts: 2,
        pollDelayMs: 1,
        sleep: async () => {},
        openDirectPushIncident: () => {
          incidentOpened++
        }
      })
    )
    expect(exit).toBe(1)
    expect(incidentOpened).toBe(1)
  })

  it('`false` with `--only=dead-branches` — dead-branch-push is the only work requested, and it is skipped', async () => {
    writeConfig({ rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: false } })
    const exit = await runAudit(
      ['--only=dead-branches', '--sha=abc123'],
      auditDeps({ detectRepo: async () => ({ repoRoot: cwd, owner: 'acme', repo: 'widget' }) })
    )
    expect(exit).toBe(0)
  })

  it('`false` with `--only=direct-push` — unaffected by the flag, runs for real', async () => {
    writeConfig({ rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: false } })
    let calls = 0
    const exit = await runAudit(
      ['--only=direct-push', '--sha=abc123'],
      auditDeps({
        detectRepo: async () => ({ repoRoot: cwd, owner: 'acme', repo: 'widget' }),
        fetchAssociatedMergedPrs: () => {
          calls++
          return [42]
        }
      })
    )
    expect(exit).toBe(0)
    expect(calls).toBe(1)
  })

  it('`true` is a no-op — dead-branch-push still runs (fails pre-flight the same as before the flag existed)', async () => {
    writeConfig({ rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: true } })
    const exit = await runAudit([], auditDeps({ detectRepo: async () => null }))
    expect(exit).toBe(1)
  })
})

describe('vinaya audit — direct-main-push bounded poll (#870)', () => {
  it('finds the association on a later attempt and returns legitimate without exhausting the ceiling', async () => {
    let calls = 0
    const exit = await runAudit(
      ['--only=direct-push', '--sha=abc123'],
      auditDeps({
        fetchAssociatedMergedPrs: () => {
          calls++
          return calls < 3 ? [] : [42]
        },
        pollAttempts: 6,
        pollDelayMs: 1,
        sleep: async () => {}
      })
    )
    expect(exit).toBe(0)
    expect(calls).toBe(3)
  })

  it('still returns direct-push after the ceiling when genuinely no association ever appears', async () => {
    let calls = 0
    let incidentOpened = 0
    const exit = await runAudit(
      ['--only=direct-push', '--sha=def456'],
      auditDeps({
        fetchAssociatedMergedPrs: () => {
          calls++
          return []
        },
        pollAttempts: 3,
        pollDelayMs: 1,
        sleep: async () => {},
        openDirectPushIncident: () => {
          incidentOpened++
        }
      })
    )
    expect(exit).toBe(1)
    expect(calls).toBe(3)
    expect(incidentOpened).toBe(1)
  })
})

// The default full run (no `--only`, ring2 off) exercises `runDeadBranchAudit`
// for real — its own internals (`listTaskBranches`, `mostRecentPr`,
// `commentDate`, …) shell out to `git`/`gh` directly and are NOT reachable
// through `AuditDeps`. Running it from a directory with no `origin` remote is
// a real, deterministic exercise of `shSoft`'s own catch (it never throws;
// `git ls-remote` fails immediately, locally, the moment it finds no
// `origin` to resolve, and `listTaskBranches` sees an empty string back) —
// which in turn drives `runDeadBranchAudit` down its normal, no-findings
// success return, not its own outer catch. No network, no `gh` auth, no hang.
describe('vinaya audit — default full run (dead-branch + direct-push together)', () => {
  let cwd: string
  let originalCwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-audit-full-run-test-'))
    originalCwd = process.cwd()
    process.chdir(cwd)
  })
  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(cwd, { recursive: true, force: true })
  })

  it('runs both audits by default; dead-branch soft-fails outside a git remote, direct-push legitimate → exit 0', async () => {
    const exit = await runAudit(
      ['--sha=cafefeed'],
      auditDeps({
        detectRepo: async () => ({ repoRoot: cwd, owner: 'acme', repo: 'widget' }),
        fetchAssociatedMergedPrs: () => [42]
      })
    )
    expect(exit).toBe(0)
  })

  it('runs both audits by default; direct-push fails → exit 1, incident opened once', async () => {
    let incidentOpened = 0
    const exit = await runAudit(
      ['--sha=deadbeef'],
      auditDeps({
        detectRepo: async () => ({ repoRoot: cwd, owner: 'acme', repo: 'widget' }),
        fetchAssociatedMergedPrs: () => [],
        pollAttempts: 1,
        pollDelayMs: 1,
        sleep: async () => {},
        openDirectPushIncident: () => {
          incidentOpened++
        }
      })
    )
    expect(exit).toBe(1)
    expect(incidentOpened).toBe(1)
  })
})

describe('vinaya audit — `--json` output mode', () => {
  // §10 stop condition: "a test that cannot assert anything meaningful ...
  // leave it uncovered with a comment." The `skipped`/`reason` payload text
  // for this branch is only observable via the JSON stdout body — `AuditDeps`
  // has no injectable writer — so this only asserts the exit code, not that
  // payload, per §6 Part 2's "never on console output."
  it('with `--only=dead-branches` and ring2 opted out (no subprocess reachable at all) → exit 0', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-audit-json-test-'))
    const originalCwd = process.cwd()
    process.chdir(cwd)
    try {
      writeFileSync(
        join(cwd, 'vinaya.config.json'),
        JSON.stringify({ rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: false } }),
        'utf8'
      )
      const exit = await runAudit(
        ['--json', '--only=dead-branches', '--sha=cafefeed'],
        auditDeps({ detectRepo: async () => ({ repoRoot: cwd, owner: 'acme', repo: 'widget' }) })
      )
      expect(exit).toBe(0)
    } finally {
      process.chdir(originalCwd)
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('with `--only=direct-push` and a violation → exit 1, incident opened once (dead-branch untouched)', async () => {
    let incidentOpened = 0
    const exit = await runAudit(
      ['--json', '--only=direct-push', '--sha=cafebabe'],
      auditDeps({
        fetchAssociatedMergedPrs: () => [],
        pollAttempts: 1,
        pollDelayMs: 1,
        sleep: async () => {},
        openDirectPushIncident: () => {
          incidentOpened++
        }
      })
    )
    expect(exit).toBe(1)
    expect(incidentOpened).toBe(1)
  })
})

describe('vinaya audit — dead-branch-push detection parity', () => {
  it('flags a branch whose tip commit lands after its own PR already resolved, via the same pure findDeadBranchPushes @attalabs/process-vinaya exports to harness/processes/vinaya-strict/checks/standalone/dead-branch-audit.ts', () => {
    const findings = findDeadBranchPushes([
      {
        branch: 'task/scratch/1',
        prNumber: 1,
        prState: 'MERGED',
        resolvedAt: '2026-01-01T00:00:00Z',
        latestCommitAt: '2026-01-02T00:00:00Z'
      },
      {
        branch: 'task/scratch/2',
        prNumber: 2,
        prState: 'CLOSED',
        resolvedAt: '2026-01-02T00:00:00Z',
        latestCommitAt: '2026-01-01T00:00:00Z'
      }
    ])
    expect(findings).toEqual([
      {
        branch: 'task/scratch/1',
        prNumber: 1,
        prState: 'MERGED',
        resolvedAt: '2026-01-01T00:00:00Z',
        latestCommitAt: '2026-01-02T00:00:00Z'
      }
    ])
  })
})

// The audit command and both standalone programs, each run as its own process
// against a `gh` and a `git` that answer as the real commands do, in a
// repository with more than 200 labels.
describe('the audits and their labels', () => {
  const DEAD = label('dead-branch-push')
  const DIRECT = label('direct-main-push')
  const STANDALONE = join(import.meta.dir, '..', '..', 'checks', 'standalone')
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vinaya-audit-labels-'))
    const stub = (name: string, body: string): void => {
      writeFileSync(join(dir, name), `#!/usr/bin/env bun\n${body}`)
      chmodSync(join(dir, name), 0o755)
    }
    stub(
      'git',
      `const args = process.argv.slice(2)
if (args[0] === 'ls-remote') console.log('abc123\\trefs/heads/task/x/1')
else if (args[0] === 'remote') console.log('git@github.com:acme/widget.git')
`
    )
    stub(
      'gh',
      `const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs')
const args = process.argv.slice(2)
const fail = (text) => { process.stderr.write(text + '\\n'); process.exit(1) }
const filler = Array.from({ length: 250 }, (_, i) => 'label-' + i)
const labels = process.env.STUB_LABELS === 'missing' ? filler : [...filler, ${JSON.stringify(DEAD)}, ${JSON.stringify(DIRECT)}]
const path = args[1] ?? ''
const issues = ${JSON.stringify(join(dir, 'issues'))}
const comment = ${JSON.stringify(join(dir, 'comment'))}
const field = (name) => args.find((arg) => arg.startsWith(name + '='))?.slice(name.length + 1)
const rows = () => existsSync(issues) ? readFileSync(issues, 'utf8').trim().split('\\n').map((line) => JSON.parse(line)) : []
if (args[0] === 'api' && path.startsWith('repos/acme/widget/labels?')) {
  if (process.env.STUB_LABELS === 'unreadable') fail('gh: Server Error (HTTP 500)')
  const page = Number(new URLSearchParams(path.split('?')[1]).get('page'))
  console.log(JSON.stringify(labels.slice((page - 1) * 100, page * 100).map((name) => ({ name }))))
} else if (args[0] === 'api' && path.startsWith('repos/acme/widget/labels/')) {
  fail('gh: Not Found (HTTP 404)')
} else if (args[0] === 'api' && args[2] === 'POST' && args[3] === 'repos/acme/widget/labels') {
  const label = { name: field('name'), color: field('color'), description: field('description') }
  appendFileSync(${JSON.stringify(join(dir, 'created'))}, JSON.stringify(label) + '\\n')
  console.log(JSON.stringify(label))
} else if (args[0] === 'api' && path.startsWith('search/issues?')) {
  const query = new URLSearchParams(path.split('?')[1]).get('q')
  if (!query?.includes('"abc123"')) fail('missing phrase search')
  const items = rows()
  console.log(JSON.stringify({ items, total_count: items.length, incomplete_results: process.env.STUB_SEARCH === 'incomplete' }))
} else if (args[0] === 'api' && args[2] === 'POST' && args[3] === 'repos/acme/widget/issues') {
  const issue = {
    number: rows().length + 1,
    html_url: 'https://github.com/acme/widget/issues/' + (rows().length + 1),
    created_at: '2026-02-01T00:00:00Z',
    updated_at: '2026-02-01T00:00:00Z',
    user: { login: process.env.STUB_ACTOR ?? 'github-actions[bot]' },
    state: 'open',
    title: field('title'),
    body: field('body'),
    labels: args.filter((arg) => arg.startsWith('labels[]=')).map((arg) => arg.slice('labels[]='.length))
  }
  appendFileSync(issues, JSON.stringify(issue) + '\\n')
  console.log(JSON.stringify(issue))
} else if (args[0] === 'api' && path === 'user') {
  console.log(JSON.stringify({ login: process.env.STUB_ACTOR ?? 'github-actions[bot]' }))
} else if (args[0] === 'api' && path.includes('/collaborators/')) {
  if (process.env.STUB_PERMISSION === 'fail') fail('permission lookup refused')
  const login = path.split('/').at(-2)
  console.log(JSON.stringify({ permission: login === 'maintainer-a' ? 'write' : 'read' }))
}
else if (args[0] === 'api' && path.endsWith('/pulls')) console.log('[]')
else if (args[0] === 'api' && path === 'repos/acme/widget/issues/comments/42' && args.includes('PATCH')) {
  if (process.env.STUB_COMMENT === 'fail') fail('comment write refused')
  writeFileSync(comment, readFileSync(0, 'utf8'))
  appendFileSync(comment + '-writes', 'update\\n')
} else if (args[0] === 'api') console.log(JSON.stringify({ commit: { committer: { date: '2026-02-01T00:00:00Z' } } }))
else if (args[0] === 'pr' && args[1] === 'list')
  console.log(JSON.stringify([{ number: 1, state: 'MERGED', mergedAt: '2026-01-01T00:00:00Z', closedAt: null }]))
else if (args[0] === 'pr' && args[1] === 'view') {
  const comments = []
  if (process.env.STUB_COMMENT === 'foreign') comments.push({
    body: '<!-- ' + ${JSON.stringify(DEAD)} + ' -->\\nCopied report',
    url: 'https://github.com/acme/widget/pull/1#issuecomment-41',
    viewerDidAuthor: false
  })
  if (existsSync(comment)) comments.push({
    body: readFileSync(comment, 'utf8'),
    url: 'https://github.com/acme/widget/pull/1#issuecomment-42',
    viewerDidAuthor: true
  })
  console.log(JSON.stringify({ comments }))
} else if (args[0] === 'pr' && args[1] === 'comment') {
  if (process.env.STUB_COMMENT === 'fail') fail('comment write refused')
  writeFileSync(comment, readFileSync(args[args.indexOf('--body-file') + 1], 'utf8'))
  appendFileSync(comment + '-writes', 'post\\n')
} else if (args[0] !== 'pr' || args[1] !== 'edit') fail('unexpected gh invocation: ' + args.join(' '))
`
    )
    writeFileSync(
      join(dir, 'audit-command.ts'),
      `import { runAudit } from ${JSON.stringify(join(import.meta.dir, 'audit.ts'))}
process.exit(await runAudit(['--sha=abc123'], {
  detectRepo: async () => ({ repoRoot: process.cwd(), owner: 'acme', repo: 'widget' }),
  pollAttempts: 1
}))
`
    )
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const lines = (file: string): string[] =>
    existsSync(join(dir, file)) ? readFileSync(join(dir, file), 'utf8').trim().split('\n') : []

  function run(
    program: string,
    labels: 'present' | 'missing' | 'unreadable',
    options: { actor?: string; comment?: 'fail' | 'foreign'; permission?: 'fail'; search?: 'incomplete' } = {}
  ) {
    const result = spawnSyncBudgeted(process.execPath, [program], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...stripVinayaEnv(),
        PATH: `${dir}:${process.env.PATH}`,
        STUB_LABELS: labels,
        STUB_ACTOR: options.actor,
        STUB_COMMENT: options.comment,
        STUB_PERMISSION: options.permission,
        STUB_SEARCH: options.search,
        VINAYA_REPO: 'acme/widget',
        GITHUB_SHA: 'abc123'
      }
    })
    return { status: result.status, output: `${result.stdout}${result.stderr}` }
  }

  const programs = () => [
    { program: join(dir, 'audit-command.ts'), expected: [DEAD, DIRECT], status: 1 },
    { program: join(STANDALONE, 'dead-branch-audit.ts'), expected: [DEAD], status: 0 },
    { program: join(STANDALONE, 'check-direct-main-push.ts'), expected: [DIRECT], status: 1 }
  ]

  it('create no label that exists past the 200th', () => {
    for (const { program, status } of programs()) {
      expect(run(program, 'present').status).toBe(status)
    }
    expect(lines('created')).toEqual([])
  })

  it('creates each absent label with its existing metadata', () => {
    const descriptions = {
      [DEAD]: 'daily-drift: commits landed on this branch after its PR already resolved',
      [DIRECT]: 'A commit landed on main with no associated merged PR (ring-2 detection)'
    }
    for (const { program, expected, status } of programs()) {
      rmSync(join(dir, 'created'), { force: true })
      rmSync(join(dir, 'issues'), { force: true })
      const result = run(program, 'missing')
      expect(result.status).toBe(status)
      expect(result.output).not.toContain('command failed')
      expect(lines('created').map((line) => JSON.parse(line))).toEqual(
        expected.map((name) => ({ name, color: 'B60205', description: descriptions[name] }))
      )
    }
  })

  it('both direct-push entry points report the same commit only once', () => {
    const command = join(dir, 'audit-command.ts')
    const standalone = join(STANDALONE, 'check-direct-main-push.ts')
    expect(run(command, 'present').status).toBe(1)
    expect(run(standalone, 'present').output).toContain('incident already reported')
    expect(run(command, 'present').output).toContain('incident already reported')
    expect(lines('issues').map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ title: 'Direct push to main detected: abc123', labels: [DIRECT] })
    ])
  })

  it('opens an incident after a rejected label read and finds it again without the label', () => {
    const command = join(dir, 'audit-command.ts')
    const standalone = join(STANDALONE, 'check-direct-main-push.ts')
    for (const program of [command, standalone]) {
      rmSync(join(dir, 'issues'), { force: true })
      const { status, output } = run(program, 'unreadable')
      expect(status).toBe(1)
      expect(output).toContain('HTTP 500')
      expect(lines('created')).toEqual([])
      expect(lines('issues').map((line) => JSON.parse(line))).toEqual([expect.objectContaining({ labels: [] })])
      expect(run(program, 'unreadable').output).toContain('incident already reported')
      expect(lines('issues')).toHaveLength(1)
    }
  })

  it('reports an incomplete incident search as an error and still reports the violation', () => {
    const { status, output } = run(join(dir, 'audit-command.ts'), 'present', { search: 'incomplete' })
    expect(status).toBe(1)
    expect(output).toContain('incomplete Issue search')
    expect(output).toContain('VIOLATION')
    expect(lines('issues')).toEqual([])
  })

  it('reconciles an unlabeled incident across different maintainers and the workflow', () => {
    const command = join(dir, 'audit-command.ts')
    const standalone = join(STANDALONE, 'check-direct-main-push.ts')
    expect(run(command, 'unreadable', { actor: 'maintainer-a' }).status).toBe(1)
    for (const actor of ['maintainer-b', 'github-actions[bot]']) {
      expect(run(standalone, 'unreadable', { actor }).output).toContain('incident already reported')
    }
    expect(lines('issues').map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ labels: [], user: { login: 'maintainer-a' } })
    ])
  })

  it('still reports when a public unlabeled Issue copies the incident body', () => {
    const command = join(dir, 'audit-command.ts')
    expect(run(command, 'unreadable').status).toBe(1)
    const [incident] = lines('issues')
    expect(incident).toBeDefined()
    writeFileSync(
      join(dir, 'issues'),
      JSON.stringify({ ...JSON.parse(incident ?? ''), user: { login: 'stranger' } }) + '\n'
    )
    expect(run(command, 'unreadable').output).toContain('VIOLATION')
    expect(lines('issues')).toHaveLength(2)
  })

  it('reports the incident when it cannot verify the author of a matching public Issue', () => {
    const command = join(dir, 'audit-command.ts')
    expect(run(command, 'unreadable', { actor: 'stranger' }).status).toBe(1)
    const { status, output } = run(command, 'unreadable', { permission: 'fail' })
    expect(status).toBe(1)
    expect(output).toContain('permission lookup refused')
    expect(lines('issues')).toHaveLength(2)
  })

  it('posts and updates its own marked comment when another participant used the marker', () => {
    const standalone = join(STANDALONE, 'dead-branch-audit.ts')
    expect(run(standalone, 'present', { comment: 'foreign' }).status).toBe(0)
    expect(lines('comment')[0]).toBe(`<!-- ${DEAD} -->`)
    expect(run(join(dir, 'audit-command.ts'), 'present', { comment: 'foreign' }).status).toBe(1)
    expect(lines('comment-writes')).toEqual(['post', 'update'])
    expect(lines('comment')[1]).toContain('vinaya audit')
  })

  it('reports the finding even when label reads and comment writes fail', () => {
    const { status, output } = run(join(STANDALONE, 'dead-branch-audit.ts'), 'unreadable', { comment: 'fail' })
    expect(status).toBe(0)
    expect(output).toContain('FLAGGED: task/x/1')
    expect(output).toContain('HTTP 500')
    expect(output).toContain('comment write refused')
    expect(lines('comment-writes')).toEqual([])
  })
})
