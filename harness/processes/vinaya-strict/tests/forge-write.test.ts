import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CheckError } from '@harness/kernel/gates/checks/contract'
import { DEFAULT_COLLISION_THRESHOLD, type TaskFileFacts } from '../tools/task-contract/issue-validation'
import type { BriefSection } from '../integration/config/compose'
import { resetTrustAnchorConfigMemo } from '@harness/kernel/log/log-sink.js'
import {
  ForgeArgError,
  buildCollisionPeers,
  collectBodyCheckErrors,
  collectTaskIssueErrors,
  type MilestoneSource,
  type TaskIssueValidationDeps,
  validateTaskIssueOutcome,
  extractLabels,
  extractTitle,
  locateBody,
  readCommandReference,
  readSharedPackages,
  resolveShippableArgs,
  runBodyChecks,
  runGhWrite,
  runGhWriteOutcome,
  runIssueChecks,
  validateForgeWrite,
  validateIssueContent
} from '../tools/task-contract/forge/forge-write'

/** Pull-request body fixtures, beside the process's other forge fixtures. */
const PR_FORGE_FIXTURES = join(import.meta.dir, '..', 'fixtures', 'forge')
/** Issue body fixtures, still beside the command line's Issue command tests. */
const FORGE_FIXTURES = join(import.meta.dir, '..', '..', '..', '..', 'apps', 'cli', 'tests', 'fixtures', 'forge')
/** The shared Issue fixtures say "already merged" in their Dependency rationale; the condition-word rule refuses that with no premise, and these tests are about other checks. */
function withoutConditionWord(body: string): string {
  return body.replace('is already merged', 'is merged')
}

const validPr = readFileSync(join(PR_FORGE_FIXTURES, 'pr-valid.md'), 'utf8')
const noTierPr = readFileSync(join(PR_FORGE_FIXTURES, 'pr-no-tier.md'), 'utf8')
const noRationaleIssue = readFileSync(join(FORGE_FIXTURES, 'issue-no-rationale.md'), 'utf8')
const validIssue = withoutConditionWord(readFileSync(join(FORGE_FIXTURES, 'issue-valid.md'), 'utf8'))
const blastRadiusViolationIssue = readFileSync(join(FORGE_FIXTURES, 'issue-blast-radius-violation.md'), 'utf8')
const briefContentIssue = withoutConditionWord(readFileSync(join(FORGE_FIXTURES, 'issue-brief-content.md'), 'utf8'))
const noDocPathIssue = withoutConditionWord(readFileSync(join(FORGE_FIXTURES, 'issue-no-doc-path.md'), 'utf8'))

const PR_SECTIONS: BriefSection[] = [
  { builtin: 'tier' },
  { builtin: 'testPlan' },
  { builtin: 'testPlanExclusivity' },
  { builtin: 'principalPlaceholder' },
  { builtin: 'surfaceMap' },
  { builtin: 'docUpdateList' },
  { builtin: 'worktreeStep0' },
  { builtin: 'stopConditions' },
  { builtin: 'autonomyClause' },
  { builtin: 'project' },
  { builtin: 'for' },
  { builtin: 'closesN' },
  { builtin: 'premiseCoverage' }
]

const base = {
  title: null,
  changedFiles: [] as string[],
  retryCommand: 'vinaya pr create --validate-only …'
}

it('gives the reason gh printed when it refuses an Issue write', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-refused-write-'))
  const path = process.env.PATH
  const reason = 'could not add label: label tier:1 not found'
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' '${reason}' >&2\nexit 1\n`, { mode: 0o755 })
  process.env.PATH = `${dir}:${path ?? ''}`
  try {
    const args = ['--title', 'A task title']
    const result = runGhWriteOutcome(['issue', 'create'], args, null)
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected a refused write')
    expect(result.errors.map((error) => error.message)).toEqual([`The forge write failed: ${reason}`])
    expect(result.cause).toEqual(new Error(`The forge write failed: ${reason}`))
    expect(String(result.cause)).not.toContain(args[1] as string)
    expect(() => runGhWrite(['issue', 'edit', '42'], args, null, false)).toThrow(`The forge write failed: ${reason}`)
  } finally {
    if (path === undefined) delete process.env.PATH
    else process.env.PATH = path
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('validateForgeWrite — brief-schema gate', () => {
  it('passes a fully-formed PR body against the full built-in section set', () => {
    const errors = validateForgeWrite({ ...base, body: validPr, sections: PR_SECTIONS })
    expect(errors).toEqual([])
  })

  it('refuses a PR body missing only Tier with exactly one finding', () => {
    const errors = validateForgeWrite({ ...base, body: noTierPr, sections: PR_SECTIONS })
    expect(errors.length).toBe(1)
    const [e] = errors
    expect(e?.check).toBe('brief-schema')
    expect(e?.schema).toBe(1)
    // The recovery prompt names the corrective command, and is NOT the diagnosis restated.
    expect(e?.agent_recovery_prompt).toContain('vinaya pr create')
    expect(e?.agent_recovery_prompt).not.toBe(e?.message)
  })

  it('emits one finding per missing rationale field for a task Issue', () => {
    const errors = validateForgeWrite({
      ...base,
      body: noRationaleIssue,
      sections: [{ builtin: 'issueRationale' }],
      retryCommand: 'task_issue_create --validate-only …'
    })
    expect(errors.length).toBe(8)
    for (const e of errors) {
      expect(e.check).toBe('brief-schema')
      expect(e.agent_recovery_prompt).toContain('task_issue_create')
    }
  })

  it('passes a task Issue carrying the full eight-field rationale', () => {
    const errors = validateForgeWrite({
      ...base,
      body: validIssue,
      sections: [{ builtin: 'issueRationale' }]
    })
    expect(errors).toEqual([])
  })

  it('refuses a body lacking an adopter-defined custom heading section', () => {
    const errors = validateForgeWrite({
      ...base,
      body: validPr,
      sections: [{ heading: 'Rollback Plan' }]
    })
    expect(errors.length).toBe(1)
    expect(errors[0]?.message).toContain('Rollback Plan')
    expect(errors[0]?.agent_recovery_prompt).toContain('Rollback Plan')
  })

  it('passes a body that carries the custom heading', () => {
    const withHeading = `${validPr}\n\n## Rollback Plan\n\nRevert the branch.\n`
    const errors = validateForgeWrite({ ...base, body: withHeading, sections: [{ heading: 'Rollback Plan' }] })
    expect(errors).toEqual([])
  })

  it('validates title grammar when a title is present', () => {
    const good = validateForgeWrite({ ...base, body: validPr, sections: [], title: 'Feat: valid title' })
    expect(good).toEqual([])
    const bad = validateForgeWrite({ ...base, body: validPr, sections: [], title: 'not a valid title' })
    expect(bad.length).toBe(1)
    expect(bad[0]?.check).toBe('forge-title')
  })

  it('premiseCoverage passes trivially when no files changed, fails when a surface is unpinned', () => {
    const empty = validateForgeWrite({ ...base, body: validPr, sections: [{ builtin: 'premiseCoverage' }] })
    expect(empty).toEqual([])
    const unpinned = validateForgeWrite({
      ...base,
      body: validPr,
      sections: [{ builtin: 'premiseCoverage' }],
      changedFiles: ['src/thing.ts']
    })
    expect(unpinned.length).toBe(1)
  })
})

describe('validateForgeWrite — milestoneShape builtin', () => {
  it('passes a well-formed milestone body', () => {
    const body = ['Ship the milestone model.', '', 'Release: 1.0.0'].join('\n')
    const errors = validateForgeWrite({ ...base, body, sections: [{ builtin: 'milestoneShape' }] })
    expect(errors).toEqual([])
  })

  it('refuses a milestone body with no goal', () => {
    const body = 'Release: 1.0.0'
    const errors = validateForgeWrite({ ...base, body, sections: [{ builtin: 'milestoneShape' }] })
    expect(errors.length).toBe(1)
    expect(errors[0]?.message).toContain('goal')
  })

  it('refuses a milestone body with a malformed Release:', () => {
    const body = 'The goal.\n\nRelease: soon'
    const errors = validateForgeWrite({ ...base, body, sections: [{ builtin: 'milestoneShape' }] })
    expect(errors.length).toBe(1)
    expect(errors[0]?.message).toContain('Release')
  })
})

// `runBodyChecks` below logs, so an unattended `log()` in THIS process reads
// the default branch's own config over the trust anchor and memoizes it for the
// whole `bun:test` process. A later file driving a temporary world of its own is
// then told the default branch declares a `logs.url` server and delivers its
// events there instead of to that world's folder, which it reads back empty —
// `lib/dev-review-loop/inproc-1.test.ts` fails its `journal_finalized` count
// exactly that way, and only when it runs after this file. The memo is dropped
// here, in the file that populates it, the same way `new-check.test.ts` drops
// its own.
afterEach(() => {
  resetTrustAnchorConfigMemo()
})

// The three forced-companion rules are exercised in
// `harness/processes/vinaya-strict/tools/task-contract/issue-validation.test.ts` against fixture references;
// here they are handed their dormant (nothing-in-this-tree) facts, so these
// cases keep grading exactly the check each one names.
const DORMANT_COMMAND_REFERENCE = { file: null, binary: 'vinaya', commands: [], text: '' }
const DORMANT_CONFIG_REFERENCE = { files: [], keys: [], text: '' }

// The Issue-only content checks `harness/processes/vinaya-strict/thinking/planner/tools/open-issue.ts` gates
// task Issues on, plus `checkSurfaceExcludesBoundDoc` (task-run-v1 9) —
// wired into `apps/cli`'s real validation path. `validateIssueContent` is
// pure over its inputs; `sharedPackages`/`projectPaths`/`docOwnersContent`
// are supplied directly here rather than resolved from disk (that
// resolution is exercised end-to-end by `tests/commands/issue.test.ts`'s
// "content gate" suite instead).
describe('validateIssueContent — the content checks', () => {
  const cmd = 'task_issue_create --validate-only …'

  it('refuses a rationale naming a shared domain no declared project owns', () => {
    const errors = validateIssueContent({
      body: blastRadiusViolationIssue,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: ['packages/ui'],
      projectPaths: [{ name: 'vinaya', path: '.' }],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    expect(errors.length).toBe(1)
    expect(errors[0]?.check).toBe('issue-content')
    expect(errors[0]?.message).toContain('blast radius')
    expect(errors[0]?.agent_recovery_prompt).toContain('task_issue_create')
  })

  it('passes the same body once a `blast-radius-ack:` line acknowledges the domain', () => {
    const withAck = `${blastRadiusViolationIssue}\n\n**blast-radius-ack:** single lens is enough here.\n`
    const errors = validateIssueContent({
      body: withAck,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: ['packages/ui'],
      projectPaths: [{ name: 'vinaya', path: '.' }],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    expect(errors).toEqual([])
  })

  it('refuses an Issue body carrying a brief-shaped section', () => {
    const errors = validateIssueContent({
      body: briefContentIssue,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    // The brief-shaped heading is also not a known Issue section, so the
    // section list refuses it by name too; this case grades the brief-content rule.
    const briefContent = errors.filter((e) => e.message.includes('brief content'))
    expect(briefContent.length).toBe(1)
    expect(briefContent[0]?.check).toBe('issue-content')
    expect(briefContent[0]?.message).toContain('Technical surface map')
  })

  it('refuses an Issue whose `## Premises` line the checkout does not hold', () => {
    const body =
      '**Boundary** — a task.\n\n**Dependency rationale** — `Depends-on: —` `Conflicts-with: —`\n\n**Traps to avoid** — see `doctrine/process.md`.\n\n## Premises\n\n`src/a.ts` contains `drainOutbox`\n'
    const errors = validateIssueContent({
      body,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: (path) => (path === 'src/a.ts' ? 'export const signal = 1\n' : null),
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    const premise = errors.find((e) => e.message.includes('premise 1 binds'))
    expect(premise).toBeDefined()
    expect(premise?.check).toBe('issue-content')
    expect(premise?.agent_recovery_prompt).toContain('task_issue_create')
  })

  it('refuses an Issue whose Boundary claims something already exists with no premise', () => {
    const body =
      '**Boundary** — the cancellation signal is already wired, currently inert.\n\n**Dependency rationale** — `Depends-on: —` `Conflicts-with: —`\n\n**Traps to avoid** — see `doctrine/process.md`.\n'
    const errors = validateIssueContent({
      body,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    const boundary = errors.find((e) => e.message.includes('the Boundary says'))
    expect(boundary).toBeDefined()
    expect(boundary?.agent_recovery_prompt).toContain('`## Premises`')
  })

  it('refuses a deferred premise with no declared `Depends-on`', () => {
    const body =
      '**Boundary** — a task.\n\n**Dependency rationale** — `Depends-on: —` `Conflicts-with: —`\n\n**Traps to avoid** — see `doctrine/process.md`.\n\n## Premises\n\nafter #841: `src/a.ts` contains `drainOutbox`\n'
    const errors = validateIssueContent({
      body,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    expect(errors.find((e) => e.message.includes('defers to #841'))).toBeDefined()
    // The deferred premise is NOT evaluated against the checkout at plan time.
    expect(errors.find((e) => e.message.includes('premise 1 binds'))).toBeUndefined()
  })

  it('refuses a Dependency rationale edge naming a lettered task id (issue-809, O1)', () => {
    const body = '**Dependency rationale** — `Depends-on: 2a`.\n\n**Traps to avoid** — none.'
    const errors = validateIssueContent({
      body,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    const edge = errors.find((e) => e.message.includes('`2a`') && /whole number/.test(e.message))
    expect(edge).toBeDefined()
    expect(edge?.check).toBe('issue-content')
    expect(edge?.agent_recovery_prompt).toContain('task_issue_create')
  })

  it('refuses a rationale naming no concrete doc/skill path', () => {
    const errors = validateIssueContent({
      body: noDocPathIssue,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    expect(errors.length).toBe(1)
    expect(errors[0]?.check).toBe('issue-content')
    expect(errors[0]?.message).toContain('docs read')
  })

  it('passes a fully-formed task Issue against all three checks', () => {
    const errors = validateIssueContent({
      body: validIssue,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    expect(errors).toEqual([])
  })

  it('refuses a Surface `out:` excluding a doc-owners-bound document its `in:` covers', () => {
    const body =
      '## Surface\n\nin: apps/cli/src/lib\nout: apps/cli/specs\n\n**Docs to keep coherent** — no-doc-surface.\n'
    const errors = validateIssueContent({
      body,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: 'apps/cli/src/lib/**  apps/cli/specs/surface.md\n',
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    expect(errors.length).toBe(1)
    expect(errors[0]?.check).toBe('issue-content')
    expect(errors[0]?.message).toContain('apps/cli/specs/surface.md')
  })

  it('refuses an Issue quoting a missing command in its Traps, through the whole gate', () => {
    const issue = {
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [{ name: 'vinaya', path: '.' }],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: null,
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: readCommandReference(),
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    }
    const named = (body: string) =>
      validateIssueContent({ ...issue, body }).filter((e) => e.message.includes('Commands/named'))
    const traps = `${validIssue}\n\n**Traps to avoid** — Run \`vinaya frobnicate --now\` before anything else.\n`
    const refused = named(traps)
    expect(refused.length).toBe(1)
    expect(refused[0]?.message).toContain('vinaya frobnicate')
    expect(refused[0]?.agent_recovery_prompt).toContain('task_issue_create')
    expect(named(validIssue)).toEqual([])
  })

  it('passes the same Surface once the bound document is moved inside `in:`', () => {
    const body =
      '## Surface\n\nin: apps/cli/src/lib, apps/cli/specs\nout: —\n\n**Docs to keep coherent** — no-doc-surface.\n'
    const errors = validateIssueContent({
      body,
      labels: ['vinaya/tranche:demo'],
      sharedPackages: [],
      projectPaths: [],
      retryCommand: cmd,
      issueNumber: null,
      briefSectionsSinceIssue: null,
      resolvesToFile: () => true,
      readFile: () => null,
      docOwnersContent: 'apps/cli/src/lib/**  apps/cli/specs/surface.md\n',
      subjectRef: '',
      collisionPeers: null,
      subjectFiles: [],
      collisionThreshold: DEFAULT_COLLISION_THRESHOLD,
      commandReference: DORMANT_COMMAND_REFERENCE,
      configReference: DORMANT_CONFIG_REFERENCE,
      pinnedFileImporters: [],
      existsInTree: () => false
    })
    expect(errors).toEqual([])
  })
})

// `readSharedPackages`'s
// `blastRadius.extraDomains` read must be scoped to the given repo root
// ONLY — never the cwd-walking, ancestor-resolving `loadConfig()`, which
// would fold a DIFFERENT repo's (or the adopter's machine-wide) config into
// this repo's blast-radius check. Same reason `doctor.ts`'s own
// `readConfig(repoRoot)` avoids it.
describe('readSharedPackages — config resolution is repo-root-scoped', () => {
  it("ignores an ANCESTOR directory's vinaya.config.json — never walks up", () => {
    const outer = mkdtempSync(join(tmpdir(), 'vinaya-outer-'))
    try {
      writeFileSync(
        join(outer, 'vinaya.config.json'),
        JSON.stringify({ blastRadius: { extraDomains: ['outer-only-domain'] } }),
        'utf8'
      )
      const inner = join(outer, 'repo')
      execFileSync('git', ['init', '--quiet', inner])
      // No vinaya.config.json inside `inner` — only the ancestor `outer` has one.
      const domains = readSharedPackages(inner)
      expect(domains).not.toContain('outer-only-domain')
    } finally {
      rmSync(outer, { recursive: true, force: true })
    }
  })

  it("still reads the repo-local vinaya.config.json's blastRadius.extraDomains", () => {
    const root = mkdtempSync(join(tmpdir(), 'vinaya-local-'))
    try {
      writeFileSync(
        join(root, 'vinaya.config.json'),
        JSON.stringify({ blastRadius: { extraDomains: ['migrations'] } }),
        'utf8'
      )
      const domains = readSharedPackages(root)
      expect(domains).toContain('migrations')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('same-bytes body plumbing', () => {
  it('reads an inline --body value without touching disk', () => {
    const r = locateBody(['--title', 't', '--body', 'hello'])
    expect(r?.body).toBe('hello')
    expect(r?.source.kind).toBe('inline')
  })

  it('reads a --body-file path once and records the slot', () => {
    const path = join(PR_FORGE_FIXTURES, 'pr-valid.md')
    const r = locateBody(['--body-file', path])
    expect(r?.body).toBe(validPr)
    expect(r?.source).toEqual({ kind: 'file', argIndex: 1, inlineForm: false })
  })

  it('throws ForgeArgError on --body-file with no path', () => {
    expect(() => locateBody(['--body-file'])).toThrow(ForgeArgError)
  })

  it('returns null when no body flag is present', () => {
    expect(locateBody(['--title', 't'])).toBeNull()
  })

  it('materializes the buffered body and rewrites the file slot to the same bytes', () => {
    const path = join(PR_FORGE_FIXTURES, 'pr-valid.md')
    const args = ['--body-file', path]
    const bodyResult = locateBody(args)
    const { finalArgs, cleanup } = resolveShippableArgs(args, bodyResult)
    try {
      const rewritten = finalArgs[1] as string
      expect(rewritten).not.toBe(path)
      expect(readFileSync(rewritten, 'utf8')).toBe(validPr)
    } finally {
      cleanup()
    }
  })

  it('leaves inline-body args untouched (no temp file)', () => {
    const args = ['--body', 'hello']
    const bodyResult = locateBody(args)
    const { finalArgs } = resolveShippableArgs(args, bodyResult)
    expect(finalArgs).toEqual(args)
  })
})

describe('arg extraction', () => {
  it('extracts a title from both flag forms', () => {
    expect(extractTitle(['--title', 'x'])).toBe('x')
    expect(extractTitle(['--title=y'])).toBe('y')
    expect(extractTitle(['--body', 'b'])).toBeNull()
  })

  it('collects comma-separated and repeated labels', () => {
    expect(extractLabels(['--label', 'a,b', '--label', 'c'])).toEqual(['a', 'b', 'c'])
    expect(extractLabels(['--label=vinaya/tranche:demo'])).toEqual(['vinaya/tranche:demo'])
  })
})

// The authoring-time gate must apply the SAME branch grammar the CI-time
// gate (`checks/bin/check-brief-shape.ts`) applies. Grading every branch as
// a task branch refuses a standalone `fix/*` PR for a `Closes #N` its branch
// cannot carry, while CI passes the identical body — the divergence
// `doctrine/enforcement.md` rules out.
describe('validateForgeWrite — branch grammar', () => {
  // A body carrying ≥2 brief-shape markers, so it is graded as a brief and the
  // non-brief-shaped bypass below cannot be what makes these cases pass.
  const briefShapedNoCloses = [
    '**For:** Claude',
    '**Project:** demo',
    '**Tier:** 0',
    '',
    '## Technical surface map',
    '- a.ts',
    '',
    '## Documentation-update list',
    '- None',
    '',
    '## Stop conditions',
    'STOP if x.',
    '',
    '## Test plan',
    'Test Plan: unit-tests-only',
    '',
    '> **Autonomy:** Do not stop to ask clarifying questions. Choose the most reasonable option and continue.',
    '',
    '```',
    'git worktree add .worktrees/x -b x origin/main',
    '```'
  ].join('\n')

  const closesOnly: BriefSection[] = [{ builtin: 'closesN' }]

  it('requires Closes #N on a task branch', () => {
    const errors = validateForgeWrite({
      ...base,
      body: briefShapedNoCloses,
      sections: closesOnly,
      branch: 'task/some-tranche/2'
    })
    expect(errors.length).toBe(1)
    expect(errors[0]?.message).toContain('Closes #')
  })

  it('does NOT require Closes #N on a non-task branch — the regression this fixes', () => {
    const errors = validateForgeWrite({
      ...base,
      body: briefShapedNoCloses,
      sections: closesOnly,
      branch: 'chore/vinaya-upgrade-0.4.5'
    })
    expect(errors).toEqual([])
  })

  it('stays fail-closed when the branch is unresolvable (empty or omitted)', () => {
    // Outside a repo — behaviour must be byte-identical to pre-change, so an
    // unknown branch never silently relaxes a gate.
    const empty = validateForgeWrite({ ...base, body: briefShapedNoCloses, sections: closesOnly, branch: '' })
    const omitted = validateForgeWrite({ ...base, body: briefShapedNoCloses, sections: closesOnly })
    expect(empty.length).toBe(1)
    expect(omitted.length).toBe(1)
  })

  it("treats the literal 'HEAD' as unresolvable, not as a non-task branch", () => {
    // `git rev-parse --abbrev-ref HEAD` prints the literal string `HEAD`,
    // exit 0, when HEAD is detached. Read as an ordinary non-task branch it
    // takes the relaxed path and skips EVERY section — the fail-open this
    // grammar exists to prevent. `pr create` resolves so the sentinel never
    // arrives; this pins the runner's own half, so a future call site that
    // reintroduces it cannot silently relax the gate.
    //
    // Lossless by construction: git refuses to create a branch named `HEAD`
    // (`git check-ref-format --branch HEAD` fails), so mapping it to
    // unresolvable can never swallow a real branch.
    const asHead = validateForgeWrite({
      ...base,
      body: briefShapedNoCloses,
      sections: closesOnly,
      branch: 'HEAD'
    })
    expect(asHead.length).toBe(1)

    // And the total bypass must not be reachable via the sentinel either.
    const bypassAttempt = validateForgeWrite({
      ...base,
      body: '## Summary\nBump a dependency.',
      sections: PR_SECTIONS,
      branch: 'HEAD'
    })
    expect(bypassAttempt.length).toBeGreaterThan(0)
  })

  it('bypasses every section for a non-task branch whose body is not brief-shaped', () => {
    // The ordinary one-line dependency-bump PR: no brief, must not be forced
    // to grow one. Mirrors check-brief-shape.ts's identical bypass.
    const errors = validateForgeWrite({
      ...base,
      body: '## Summary\nBump a dependency.',
      sections: PR_SECTIONS,
      branch: 'chore/bump-dep'
    })
    expect(errors).toEqual([])
  })

  it('still grades a brief-shaped body on a non-task branch (bypass is not a blanket skip)', () => {
    // `fix/brain-tranche-href`'s failure mode: a standalone fix brief IS a
    // brief, so its sections are still enforced — only Closes #N is dropped.
    const errors = validateForgeWrite({
      ...base,
      body: briefShapedNoCloses,
      sections: [{ builtin: 'tier' }, { builtin: 'project' }, { builtin: 'docUpdateList' }],
      branch: 'fix/some-standalone-fix'
    })
    expect(errors).toEqual([])

    const missingDocList = validateForgeWrite({
      ...base,
      body: briefShapedNoCloses.replace('## Documentation-update list\n- None\n', ''),
      sections: [{ builtin: 'docUpdateList' }],
      branch: 'fix/some-standalone-fix'
    })
    expect(missingDocList.length).toBe(1)
  })

  it('grammar-checks the title regardless of branch', () => {
    // The title gate binds on every branch — it sits outside the bypass.
    const errors = validateForgeWrite({
      ...base,
      body: '## Summary\nBump a dependency.',
      sections: [],
      title: 'not a valid title',
      branch: 'chore/bump-dep'
    })
    expect(errors.length).toBe(1)
    expect(errors[0]?.check).toBe('forge-title')
  })
})

// rings.ring1_forgeWriteInterception means what it says (issue-545, O2):
// `true`/absent RUNS forge-write interception, so this must resolve the
// configured briefSchema sections. `false` is the opt-OUT that skips
// brief-schema validation entirely.
describe('resolveSections — rings.ring1_forgeWriteInterception', () => {
  let tmpDir: string
  let originalCwd: string
  let resolveSections: typeof import('../tools/task-contract/forge/forge-write.js').resolveSections

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-forge-ring1-test-'))
    originalCwd = process.cwd()
    process.chdir(tmpDir)
    resolveSections = (await import('../tools/task-contract/forge/forge-write.js')).resolveSections
  })

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(tmpDir, { recursive: true, force: true })
  })

  function writeConfig(config: unknown): void {
    writeFileSync(join(tmpDir, 'vinaya.config.json'), JSON.stringify(config), 'utf8')
  }

  it('no rings key at all resolves the configured briefSchema sections, unaffected', () => {
    writeConfig({ briefSchema: { pr: { sections: [{ builtin: 'tier' }] } } })
    expect(resolveSections('pr', 'vinaya pr create')).toEqual([{ builtin: 'tier' }])
  })

  it('`true` is a no-op — resolves the same sections as absent', () => {
    writeConfig({
      rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: true },
      briefSchema: { pr: { sections: [{ builtin: 'tier' }] } }
    })
    expect(resolveSections('pr', 'vinaya pr create')).toEqual([{ builtin: 'tier' }])
  })

  it('`false` is the opt-out — resolves an empty section set regardless of briefSchema', () => {
    writeConfig({
      rings: { ring1_forgeWriteInterception: false, ring2_asyncAudits: true },
      briefSchema: { pr: { sections: [{ builtin: 'tier' }] } }
    })
    expect(resolveSections('pr', 'vinaya pr create')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// task 17, O1/O2 — the registry-runner call every forge-write path shares.
// Only the pass path is exercised here (a body/Issue this process can grade
// clean) — the refusal path calls `refuse()` (`process.exit(1)`), which
// `tests/commands/pr.test.ts`'s subprocess-based suite already covers
// end to end (`runs the registry PR_BODY checks (task 12, #387)`).
// ---------------------------------------------------------------------------

describe('runBodyChecks — the ONE registry-runner call every forge-write path shares (O1)', () => {
  it("resolves without refusing on a body the registered `validates: 'body'` checks all pass, PR not yet created", async () => {
    await expect(runBodyChecks(validPr, 'fix/some-branch', undefined, 'vinaya pr create')).resolves.toBeUndefined()
  })

  it('refuses a draft with a multi-paragraph Summary before a PR exists', async () => {
    const body = validPr.replace(
      'Ships the validated forge-write path for the Vinaya CLI.',
      'First paragraph.\n\nSecond paragraph.'
    )
    // The canonical report uses Decisions; Summary remains in this fixture
    // to exercise the draft shape named by the caller.
    const report = `${body}\n\n## Decisions\n\nFirst choice.\n\nSecond choice.\n`
    const errors = await collectBodyCheckErrors(report, 'fix/some-branch', undefined)
    expect(errors.some((error) => error.check === 'pr-report-density')).toBe(true)
  })

  it('still reasserts draft premise pins before a PR exists', async () => {
    const body = `${validPr}\n\nPremise:\n- harness/kernel/gates/checks/contract.ts contains: deliberately-missing-draft-pin\n`
    const errors = await collectBodyCheckErrors(body, 'fix/some-branch', undefined)
    expect(errors.some((error) => error.check === 'pr-premise-reassert')).toBe(true)
  })

  it('grades a task draft brief but leaves test-plan excluded before a PR exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-draft-gh-'))
    const originalPath = process.env.PATH
    const config = Buffer.from(JSON.stringify({ principals: ['fixture-principal'] })).toString('base64')
    const comments = [
      {
        body: `<!-- vinaya:brief:v1 -->\nBrief hash: fixture\n${validPr}`,
        user: { login: 'fixture-principal' },
        html_url: 'https://github.com/atta-labs/vinaya/issues/385#issuecomment-1',
        created_at: '2026-01-01T00:00:00Z'
      }
    ]
    writeFileSync(
      join(dir, 'gh'),
      `#!${process.execPath}
const args = process.argv.slice(2)
if (args.some((arg) => arg.includes('contents/vinaya.config.json'))) console.log(${JSON.stringify(config)})
else if (args.some((arg) => arg.includes('/comments'))) console.log(${JSON.stringify(JSON.stringify(comments))})
else if (args[0] === 'issue' && args.includes('body')) console.log(JSON.stringify({body: ''}))
else process.exit(1)
`,
      { mode: 0o755 }
    )
    process.env.PATH = `${dir}:${originalPath ?? ''}`
    try {
      // The fixture's unticked principal item must not invoke test-plan's
      // pull-request-head requirement during creation.
      const errors = await collectBodyCheckErrors(validPr, 'task/fixture/1', undefined)
      expect(errors.filter((error) => error.check === 'test-plan')).toEqual([])
      expect(errors.filter((error) => error.check === 'brief-shape')).toEqual([])
      const invalidBrief = validPr.replace('Closes #385', 'No linked issue')
      const invalidErrors = await collectBodyCheckErrors(invalidBrief, 'task/fixture/1', undefined)
      expect(invalidErrors.some((error) => error.check === 'brief-shape')).toBe(true)
    } finally {
      if (originalPath === undefined) delete process.env.PATH
      else process.env.PATH = originalPath
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('excludes adopter PR-bound body checks only until a PR number exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-adopter-body-'))
    const originalCwd = process.cwd()
    const check = join(dir, 'requires-pr.ts')
    writeFileSync(
      check,
      `#!${process.execPath}
console.error(JSON.stringify({schema: 1, check: 'fixture/pr-bound', severity: 'error', message: 'PR-bound check ran', agent_recovery_prompt: 'Fix the body.'}))
process.exit(1)
`,
      { mode: 0o755 }
    )
    writeFileSync(
      join(dir, 'vinaya.config.json'),
      JSON.stringify({
        checks: {
          'fixture/pr-bound': { run: check, scope: 'full', validates: 'body', requiresOpenPr: true }
        }
      })
    )
    process.chdir(dir)
    try {
      const before = await collectBodyCheckErrors('## Summary\n\nA draft.', 'fix/fixture', undefined)
      expect(before.filter((error) => error.check === 'fixture/pr-bound')).toEqual([])
      const after = await collectBodyCheckErrors('## Summary\n\nA draft.', 'fix/fixture', 123)
      expect(after.some((error) => error.check === 'fixture/pr-bound')).toBe(true)
    } finally {
      process.chdir(originalCwd)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  describe('rings.ring1_forgeWriteInterception: false', () => {
    let tmpDir: string
    let originalCwd: string

    beforeEach(() => {
      tmpDir = mkdtempSync(join(tmpdir(), 'vinaya-forge-body-checks-ring1-test-'))
      originalCwd = process.cwd()
      process.chdir(tmpDir)
      writeFileSync(
        join(tmpDir, 'vinaya.config.json'),
        JSON.stringify({ rings: { ring1_forgeWriteInterception: false, ring2_asyncAudits: true } }),
        'utf8'
      )
    })

    afterEach(() => {
      process.chdir(originalCwd)
      rmSync(tmpDir, { recursive: true, force: true })
    })

    it('resolves without refusing, even given a body no core check would pass', async () => {
      await expect(runBodyChecks('123', '', undefined, 'vinaya pr create')).resolves.toBeUndefined()
    })
  })
})

describe('runIssueChecks — the ONE registry-runner call every Issue write path shares (O2)', () => {
  // O1 (task 17, this task): returns the finding list instead of refusing
  // internally, so `collectTaskIssueErrors` can fold it into the same union
  // every other gate group contributes to. An empty array is the pass case.
  it("resolves an empty finding list for a subject every registered `validates: 'issue'` check passes", async () => {
    await expect(
      runIssueChecks({
        body: "## Objectives\n\nO1. Something happens.\n\n## Planner's rationale\n\nsome rationale\n",
        labels: ['vinaya/tranche:demo-v1'],
        title: 'Feat: a well-formed title',
        issueNumber: null,
        currentMilestoneTitle: null,
        resolvedMilestoneTitle: null,
        retryCommand: 'task_issue_create'
      })
    ).resolves.toEqual([])
  })
})

describe('forge-write.ts — the registry runner is the ONLY validator path for validates:-tagged checks (O1/O2 audit)', () => {
  const source = readFileSync(join(import.meta.dir, '..', 'tools', 'task-contract', 'forge', 'forge-write.ts'), 'utf8')

  it('calls `runChecks` in exactly two places — runBodyChecks and runIssueChecks — never a third, ad hoc invocation', () => {
    const matches = source.match(/\brunChecks\(/g) ?? []
    expect(matches.length).toBe(2)
  })

  it('every check `runBodyChecks`/`runIssueChecks` select is filtered by its registered `validates` field, not a hand-rolled name list', () => {
    expect(source).toContain("filter((s) => s.validates === 'body')")
    expect(source).toContain("filter((s) => s.validates === 'issue')")
  })
})

describe('the pinned-file collision gate honours a sibling named by its task number', () => {
  const FILES = ['src/one.ts', 'src/two.ts', 'src/three.ts']
  const LABELS = ['vinaya/tranche:demo']
  const TITLE = '[demo] 2 — Fix(checks): the second task'
  const RETRY = 'vinaya issue create --validate-only …'
  let cwd: string
  let originalCwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-collision-task-numbers-'))
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd })
    mkdirSync(join(cwd, 'src'), { recursive: true })
    for (const f of FILES) writeFileSync(join(cwd, f), '')
    execFileSync('git', ['add', '.'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd })
    originalCwd = process.cwd()
    process.chdir(cwd)
  }, 30000)

  afterEach(() => {
    process.chdir(originalCwd)
    rmSync(cwd, { recursive: true, force: true })
  })

  const bodyWith = (conflictsWith: string) =>
    [
      `**Boundary** — Pinned files: ${FILES.map((f) => `\`${f}\``).join(', ')}.`,
      '',
      `**Dependency rationale** — \`Depends-on: —\` \`Conflicts-with: ${conflictsWith}\``,
      ''
    ].join('\n')

  const sibling = (over: Partial<TaskFileFacts> = {}): TaskFileFacts => ({
    ref: '900',
    label: 'task Issue #900',
    files: FILES,
    conflictsWith: [],
    tranche: 'demo',
    taskId: '1',
    ...over
  })

  const fetchPeers =
    (peers: TaskFileFacts[]): NonNullable<TaskIssueValidationDeps['fetchPeers']> =>
    () => ({ ok: true, value: { peers, capHit: false } })

  const deps = (
    peers: TaskFileFacts[],
    readTitle: (ref: string) => string | null = () => TITLE
  ): TaskIssueValidationDeps => ({
    computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
    runIssueChecks: async () => [],
    readIssueMilestone: () => ({ ok: false }),
    fetchPeers: fetchPeers(peers),
    readTitle
  })

  const listTracked = () => [...FILES]

  const collisions = (errors: CheckError[]) => errors.filter((e) => e.message.includes('file collision'))

  it('on create, an edge naming the same-tranche sibling by task number exempts the pair; without the match it is refused', async () => {
    const run = (edge: string, peer: TaskFileFacts) =>
      collectTaskIssueErrors(bodyWith(edge), TITLE, LABELS, RETRY, null, undefined, deps([peer]))
    expect(collisions((await run('1', sibling())).errors)).toEqual([])
    expect(collisions((await run('1', sibling({ tranche: 'other' }))).errors)).toHaveLength(1)
    expect(collisions((await run('1', sibling({ tranche: undefined, taskId: undefined }))).errors)).toHaveLength(1)
    expect(collisions((await run('—', sibling())).errors)).toHaveLength(1)
  })

  it('on create, a sibling whose own edge names the subject by task number exempts the pair', async () => {
    const { errors } = await collectTaskIssueErrors(
      bodyWith('—'),
      TITLE,
      LABELS,
      RETRY,
      null,
      undefined,
      deps([sibling({ conflictsWith: ['2'] })])
    )
    expect(collisions(errors)).toEqual([])
  })

  it('on edit with no title given, the live title supplies the task number', async () => {
    const { errors } = await collectTaskIssueErrors(
      bodyWith('1'),
      null,
      LABELS,
      RETRY,
      901,
      { kind: 'edit', issueRef: '901' },
      deps([sibling()])
    )
    expect(collisions(errors)).toEqual([])
  })

  it('with no title given and none readable, the pair stays refused and the refusal says the title could not be read', async () => {
    const { errors } = await collectTaskIssueErrors(
      bodyWith('1'),
      null,
      LABELS,
      RETRY,
      901,
      { kind: 'edit', issueRef: '901' },
      deps([sibling()], () => null)
    )
    const found = collisions(errors)
    expect(found).toHaveLength(1)
    expect(found[0]?.message).toContain('title could not be read')
  })

  it('buildCollisionPeers names an Issue peer and a pull-request peer by tranche and task number, only from a task-shaped title', () => {
    const body = bodyWith('—')
    const issues = [
      { number: 900, body, labels: [{ name: 'vinaya/tranche:demo' }], title: '[demo] 1 — Fix(checks): first' },
      { number: 901, body, labels: [{ name: 'vinaya/tranche:demo' }], title: 'not task shaped' },
      { number: 902, body, labels: [{ name: 'vinaya/tranche:demo' }] },
      { number: 903, body, labels: [], title: '[demo] 3 — Fix(checks): untranched' }
    ]
    const pulls = [
      {
        number: 950,
        files: [{ path: FILES[0] as string }],
        closingIssuesReferences: [{ number: 900 }],
        headRefName: 'task/demo/1',
        body: '',
        author: null
      }
    ]
    const tracked = listTracked()
    const issueScope = buildCollisionPeers('issues-and-pull-requests', 999, issues, pulls, tracked, null)
    const byRef = (ref: string) => issueScope.find((p) => p.ref === ref)
    expect(byRef('900')).toMatchObject({ tranche: 'demo', taskId: '1' })
    for (const ref of ['901', '902', '903']) {
      expect(byRef(ref)?.tranche).toBeUndefined()
      expect(byRef(ref)?.taskId).toBeUndefined()
    }
    expect(byRef('900')?.label).toBe('task Issue #900')
    // At dispatch only pull requests are peers; they carry the closed Issue's names.
    const dispatchScope = buildCollisionPeers('pull-requests', 999, issues, pulls, tracked, null)
    expect(dispatchScope).toHaveLength(1)
    expect(dispatchScope[0]).toMatchObject({ ref: '900', tranche: 'demo', taskId: '1' })
  })

  it('an edge written with the Issue number keeps exempting the pair', async () => {
    const { errors } = await collectTaskIssueErrors(
      bodyWith('900'),
      TITLE,
      LABELS,
      RETRY,
      null,
      undefined,
      deps([sibling({ tranche: undefined, taskId: undefined })])
    )
    expect(collisions(errors)).toEqual([])
  })

  it('validateTaskIssueOutcome given a draft task list recording task 1 as a published Issue accepts task 2’s Conflicts-with 1', async () => {
    const draftTasks = [
      { id: '1', issue: 900 },
      { id: '2', issue: null }
    ]
    const untitled = sibling({ tranche: undefined, taskId: undefined })
    const accepted = await validateTaskIssueOutcome(
      bodyWith('1'),
      TITLE,
      LABELS,
      RETRY,
      null,
      undefined,
      draftTasks,
      fetchPeers([untitled])
    )
    expect(collisions(accepted.errors)).toEqual([])
    const refused = await validateTaskIssueOutcome(
      bodyWith('—'),
      TITLE,
      LABELS,
      RETRY,
      null,
      undefined,
      draftTasks,
      fetchPeers([untitled])
    )
    expect(collisions(refused.errors)).toHaveLength(1)
    const unrecorded = await validateTaskIssueOutcome(
      bodyWith('1'),
      TITLE,
      LABELS,
      RETRY,
      null,
      undefined,
      [{ id: '1', issue: null }],
      fetchPeers([untitled])
    )
    expect(collisions(unrecorded.errors)).toHaveLength(1)
  })
})

describe('a bare task-number edge on a Milestone that holds two tranches', () => {
  const LABELS = ['vinaya/tranche:demo']
  const TITLE = '[demo] 3 — Fix(checks): the third task'
  const RETRY = 'vinaya issue create --validate-only …'
  const SOURCE: MilestoneSource = { kind: 'create', ghArgs: ['--milestone', 'Shared goal'] }

  const bodyWith = (dependsOn: string, conflictsWith = '—') =>
    `**Dependency rationale** — \`Depends-on: ${dependsOn}\` \`Conflicts-with: ${conflictsWith}\`\n`

  const depsWith = (read: NonNullable<TaskIssueValidationDeps['readMilestoneTranches']>): TaskIssueValidationDeps => ({
    computeRenderedBriefErrors: async () => ({ errors: [], skipped: null }),
    runIssueChecks: async () => [],
    readIssueMilestone: () => ({ ok: false }),
    fetchPeers: () => ({ ok: true, value: { peers: [], capHit: false } }),
    readMilestoneTranches: read
  })

  const run = async (body: string, read: NonNullable<TaskIssueValidationDeps['readMilestoneTranches']>) => {
    const reads: string[] = []
    const { errors } = await collectTaskIssueErrors(
      body,
      TITLE,
      LABELS,
      RETRY,
      null,
      SOURCE,
      depsWith(async (title) => {
        reads.push(title)
        return read(title)
      })
    )
    return { bare: errors.filter((e) => e.message.includes('bare id')), reads }
  }

  it('is refused once the Milestone already holds another tranche, naming every bare edge in one message', async () => {
    const { bare, reads } = await run(bodyWith('1, 2, demo 3', '4'), async () => ({
      ok: true,
      tranches: ['demo', 'other']
    }))
    expect(reads).toEqual(['Shared goal'])
    expect(bare).toHaveLength(1)
    expect(bare[0]?.message).toContain('`1`, `2`, `4`')
    expect(bare[0]?.message).toContain('demo, other')
    expect(bare[0]?.message).not.toContain('`demo 3`')
  })

  it('is refused on the first Issue of a second tranche: the Issue’s own tranche counts with those already on the Milestone', async () => {
    const { bare } = await run(bodyWith('1'), async () => ({ ok: true, tranches: ['other'] }))
    expect(bare).toHaveLength(1)
    expect(bare[0]?.message).toContain('other, demo')
  })

  it('is accepted on a Milestone holding only the Issue’s own tranche, or none yet', async () => {
    expect((await run(bodyWith('1'), async () => ({ ok: true, tranches: ['demo'] }))).bare).toEqual([])
    expect((await run(bodyWith('1'), async () => ({ ok: true, tranches: [] }))).bare).toEqual([])
  })

  it('accepts `<own-slug> <n>` and `#<n>` edges on a two-tranche Milestone without reading the Milestone', async () => {
    const { bare, reads } = await run(bodyWith('demo 1, #2'), async () => ({ ok: true, tranches: ['demo', 'other'] }))
    expect(bare).toEqual([])
    expect(reads).toEqual([])
  })

  it('reports a Milestone that cannot be read, never as a pass', async () => {
    const { errors } = await collectTaskIssueErrors(
      bodyWith('1'),
      TITLE,
      LABELS,
      RETRY,
      null,
      SOURCE,
      depsWith(async () => ({ ok: false, reason: 'rate limited' }))
    )
    const unread = errors.filter((e) => e.message.includes('could not determine whether a bare edge id is ambiguous'))
    expect(unread).toHaveLength(1)
    expect(unread[0]?.message).toContain('rate limited')
    expect(unread[0]?.severity).toBe('error')
  })
})
