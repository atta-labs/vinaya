import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { programCommandLine } from '../../programs.js'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { linkedIssueGh } from '@harness/workflow/tests/linked-issue-gh.js'

const CLI_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..', '..', 'apps', 'cli')
const REPO_ROOT = join(CLI_ROOT, '..', '..')
const INDEX = join(CLI_ROOT, 'src', 'index.ts')
const FORGE_FIXTURES = join(import.meta.dir, '..', '..', '..', 'fixtures', 'forge')
const PR_BIN_FIXTURES = join(REPO_ROOT, 'harness/processes/vinaya-strict/tools/pull-request/bin/fixtures')

const FULL_PR_CONFIG = {
  briefSchema: {
    pr: {
      sections: [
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
    }
  }
}

type CliResult = { status: number; stdout: string; stderr: string }

// The Issue a body's closing line names is read for its summary: every run here meets this stand-in `gh`.
const forge = linkedIssueGh()
afterAll(forge.cleanup)

function runCli(args: string[], opts: { cwd: string; input?: string; env?: Record<string, string> }): CliResult {
  try {
    // `GITHUB_ACTIONS`, left in place, makes the registry checks this
    // command runs resolve their gate observation's log destination through
    // the CI branch (`log-sink.ts`'s `resolveLogDestinationFrom`) and print
    // its own "not recording" line onto this process's stderr the first
    // time it fires per process — exactly the stream every assertion below
    // parses as pure `CheckError` JSON.
    const env: Record<string, string | undefined> = { ...process.env, ...(opts.env ?? forge.env) }
    delete env.GITHUB_ACTIONS
    const stdout = execFileSync('bun', programCommandLine(args) ?? [INDEX, ...args], {
      cwd: opts.cwd,
      encoding: 'utf8',
      input: opts.input,
      stdio: ['pipe', 'pipe', 'pipe'],
      env
    })
    return { status: 0, stdout, stderr: '' }
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string }
    return { status: err.status ?? 1, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') }
  }
}

describe('vinaya pr create --validate-only', () => {
  let cwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-pr-test-'))
  })
  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  function writeConfig(config: unknown): void {
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify(config), 'utf8')
  }

  it('refuses a malformed body (missing Tier) with a CheckError naming the corrective command', () => {
    writeConfig(FULL_PR_CONFIG)
    const r = runCli(
      [
        'pr',
        'create',
        '--validate-only',
        '--body-file',
        join(FORGE_FIXTURES, 'pr-no-tier.md'),
        '--title',
        '[vinaya-cli-v1] 5 — x'
      ],
      { cwd }
    )
    expect(r.status).toBe(1)
    // O1 — this fixture's missing `Tier:` is now refused ALONGSIDE every
    // other real defect the union finds in the same body (bare digits, the
    // fixture's own checkbox-shaped Test Plan) in one refusal, never alone —
    // find the Tier finding among every printed line rather than assuming
    // it is the only one.
    const lines = r.stderr.trim().split('\n').filter(Boolean)
    const findings = lines.map((l) => JSON.parse(l))
    const finding = findings.find((f) => f.check === 'brief-schema' && f.message.includes('Tier'))
    expect(finding).toBeDefined()
    expect(finding.schema).toBe(1)
    expect(finding.agent_recovery_prompt).toContain('vinaya-pr create')
    expect(finding.agent_recovery_prompt).not.toBe(finding.message)
  })

  it('passes a valid body and writes nothing', () => {
    writeConfig(FULL_PR_CONFIG)
    const r = runCli(
      [
        'pr',
        'create',
        '--validate-only',
        '--body-file',
        join(FORGE_FIXTURES, 'pr-valid.md'),
        '--title',
        '[vinaya-cli-v1] 5 — x'
      ],
      { cwd }
    )
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PASS')
  })

  it('is config-driven: a custom-section schema refuses a body lacking that section', () => {
    // Fixture config requires a "Rollback Plan" heading; pr-valid.md has none.
    const raw = execFileSync('cat', [join(FORGE_FIXTURES, 'vinaya.config.custom.json')], { encoding: 'utf8' })
    writeFileSync(join(cwd, 'vinaya.config.json'), raw, 'utf8')
    const r = runCli(
      ['pr', 'create', '--validate-only', '--body-file', join(FORGE_FIXTURES, 'pr-valid.md'), '--title', 'Feat: x'],
      { cwd }
    )
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Rollback Plan')
  })

  it('validates the same streamed bytes (#333) via --body-file /dev/stdin', () => {
    writeConfig(FULL_PR_CONFIG)
    const body = execFileSync('cat', [join(FORGE_FIXTURES, 'pr-valid.md')], { encoding: 'utf8' })
    const r = runCli(['pr', 'create', '--validate-only', '--body-file', '/dev/stdin', '--title', 'Feat: x'], {
      cwd,
      input: body
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PASS')
  })

  it('--json emits an enveloped outcome', () => {
    writeConfig(FULL_PR_CONFIG)
    const r = runCli(
      [
        'pr',
        'create',
        '--validate-only',
        '--json',
        '--body-file',
        join(FORGE_FIXTURES, 'pr-valid.md'),
        '--title',
        'Feat: x'
      ],
      { cwd }
    )
    expect(r.status).toBe(0)
    const parsed = JSON.parse(r.stdout)
    expect(parsed.schema).toBe(1)
    expect(parsed.data.validated).toBe(true)
    expect(parsed.data.written).toBe(false)
  })

  it('refuses when no body argument is given', () => {
    writeConfig(FULL_PR_CONFIG)
    const r = runCli(['pr', 'create', '--validate-only', '--title', 'Feat: x'], { cwd })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('body')
  })

  it('refuses a body carrying a bare digit — the check CI runs, run here first', () => {
    writeConfig(FULL_PR_CONFIG)
    const r = runCli(
      [
        'pr',
        'create',
        '--validate-only',
        '--body-file',
        join(FORGE_FIXTURES, 'pr-bare-digit.md'),
        '--title',
        '[vinaya-cli-v1] 5 — x'
      ],
      { cwd }
    )
    expect(r.status).toBe(1)
    // O1 — this fixture's bare digit is refused ALONGSIDE the fixture's own
    // checkbox-shaped Test Plan finding in one refusal, never alone — find
    // the bare-digit finding among every printed line rather than assuming
    // it is the only one.
    const lines = r.stderr.trim().split('\n').filter(Boolean)
    const findings = lines.map((l) => JSON.parse(l))
    expect(findings.some((f) => f.check === 'body-bare-digits')).toBe(true)
  })

  it('has no branch-name exemption — a bare-digit body refuses even on a branch literally named changeset-release/main', () => {
    // `branch` is read from the local checkout, fully caller-controlled — no
    // author is fetched or fetchable before the PR exists, so unlike the
    // CI-side check (which live-fetches the real PR author before exempting)
    // this command must never grant the Changesets-release exemption from
    // branch name alone. Regression test for exactly that shape of bug.
    writeConfig(FULL_PR_CONFIG)
    // A CI runner has no global git identity — never rely on it, set one
    // local to this commit instead.
    const identityEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'x',
      GIT_AUTHOR_EMAIL: 'x@x.com',
      GIT_COMMITTER_NAME: 'x',
      GIT_COMMITTER_EMAIL: 'x@x.com'
    }
    execFileSync('git', ['init', '-q'], { cwd })
    execFileSync('git', ['checkout', '-q', '-b', 'changeset-release/main'], { cwd })
    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'x'], { cwd, env: identityEnv })
    const r = runCli(
      [
        'pr',
        'create',
        '--validate-only',
        '--body-file',
        join(FORGE_FIXTURES, 'pr-bare-digit.md'),
        '--title',
        '[vinaya-cli-v1] 5 — x'
      ],
      { cwd }
    )
    expect(r.status).toBe(1)
    const finding = JSON.parse(r.stderr.trim().split('\n')[0] as string)
    expect(finding.check).toBe('body-bare-digits')
  })
})

describe('vinaya pr create --validate-only — rings.ring1_forgeWriteInterception', () => {
  let cwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-pr-ring1-test-'))
  })
  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  function writeConfig(config: unknown): void {
    writeFileSync(join(cwd, 'vinaya.config.json'), JSON.stringify(config), 'utf8')
  }

  it('`true` is a no-op — validation still refuses a malformed body, same as no rings key at all', () => {
    writeConfig({ ...FULL_PR_CONFIG, rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: true } })
    const r = runCli(
      ['pr', 'create', '--validate-only', '--body-file', join(FORGE_FIXTURES, 'pr-no-tier.md'), '--title', 'Feat: x'],
      { cwd }
    )
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('brief-schema')
  })

  it('`false` is the opt-out — skips brief-schema validation entirely, even on a malformed body', () => {
    writeConfig({ ...FULL_PR_CONFIG, rings: { ring1_forgeWriteInterception: false, ring2_asyncAudits: true } })
    // No bare digits anywhere — `body-bare-digits` is its own unconditional
    // gate (never governed by `rings.ring1_forgeWriteInterception`, which
    // scopes only the config-driven `briefSchema` sections), so a digit here
    // would refuse regardless of the opt-out and prove nothing about it.
    const noTierNoDigits = join(cwd, 'no-tier-no-digits.md')
    writeFileSync(noTierNoDigits, '## Summary\n\nno tier field here, and no digits anywhere in this body.\n', 'utf8')
    const r = runCli(['pr', 'create', '--validate-only', '--body-file', noTierNoDigits, '--title', 'Feat: x'], { cwd })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PASS')
  })
})

/**
 * `pr create` runs every registry check declaring `PR_BODY` over the body
 * before it ever reaches the forge (task 12, #387) — the same set CI's
 * `vinaya-checks.yml` runs against the live body, so a body that opens here
 * is a body that passes there too. Run from THIS repo's own root (not a
 * synthetic tmpdir): these are real registry-check subprocesses
 * (`brief-shape`, `pr-report-density`, `doc-coverage`), and a bare tmpdir
 * gives them no real workspace/doc-owners context to run against.
 */
describe('vinaya pr create --validate-only — runs the registry PR_BODY checks (task 12, #387)', () => {
  it('refuses the PR #394-as-opened body, naming pr-report-density among the findings', () => {
    // A folded block is refused before any check reads the body, so the body goes in without the one it had.
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-pr-394-'))
    const unfolded = join(dir, 'body.md')
    const opened = readFileSync(join(PR_BIN_FIXTURES, 'pr-body-394-as-opened.md'), 'utf8')
    writeFileSync(unfolded, opened.replace(/<details>[\s\S]*<\/details>/, ''), 'utf8')
    const r = runCli(['pr', 'create', '--validate-only', '--body-file', unfolded, '--title', 'Fix: x'], {
      cwd: REPO_ROOT
    })
    rmSync(dir, { recursive: true, force: true })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('"check":"pr-report-density"')
  })

  it('opens a clean, fully-conformant body — --validate-only reports PASS, writes nothing', () => {
    // This repository's own config, in a repository of its own on a non-task
    // branch: `pr create` grades the branch it opens from, and run from the
    // real checkout on a `task/<tranche>/<n>` branch the brief gate would ask
    // the forge for the fixture's `Closes #N` Issue's brief instead.
    const cwd = mkdtempSync(join(tmpdir(), 'vinaya-pr-clean-'))
    writeFileSync(join(cwd, 'vinaya.config.json'), readFileSync(join(REPO_ROOT, 'vinaya.config.json'), 'utf8'), 'utf8')
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'x',
      GIT_AUTHOR_EMAIL: 'x@x.com',
      GIT_COMMITTER_NAME: 'x',
      GIT_COMMITTER_EMAIL: 'x@x.com'
    }
    execFileSync('git', ['init', '-q', '-b', 'fix/clean-body'], { cwd })
    execFileSync('git', ['add', '.'], { cwd, env: gitEnv })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd, env: gitEnv })
    const r = runCli(
      ['pr', 'create', '--validate-only', '--body-file', join(FORGE_FIXTURES, 'pr-clean-body.md'), '--title', 'Fix: x'],
      { cwd }
    )
    rmSync(cwd, { recursive: true, force: true })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PASS')
  })
})

/**
 * O8 (`#595`): a `Premise:` `contains:` pin must name something already
 * true on the base branch — never something only THIS PR's own diff adds.
 * A real git repo (not a fixture body alone): the check reads `base.ts`'s
 * content via `git show main:base.ts`, so the base branch actually has to
 * carry (or lack) the pinned symbol.
 */
describe('vinaya pr create --validate-only — refuses a Premise about the PR’s own additions (O8)', () => {
  let cwd: string

  function initRepoWithBase(): void {
    const identityEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'x',
      GIT_AUTHOR_EMAIL: 'x@x.com',
      GIT_COMMITTER_NAME: 'x',
      GIT_COMMITTER_EMAIL: 'x@x.com'
    }
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd })
    writeFileSync(
      join(cwd, 'vinaya.config.json'),
      JSON.stringify({ rings: { ring1_forgeWriteInterception: false, ring2_asyncAudits: true } })
    )
    writeFileSync(join(cwd, 'base.ts'), 'export const BASE_SYMBOL = 1\n')
    execFileSync('git', ['add', '.'], { cwd })
    execFileSync('git', ['commit', '-q', '-m', 'base'], { cwd, env: identityEnv })
    execFileSync('git', ['checkout', '-q', '-b', 'task/x/1'], { cwd })
  }

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-pr-premise-own-additions-'))
  })
  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  it('refuses a body naming a symbol only the head adds', () => {
    initRepoWithBase()
    const bodyPath = join(cwd, 'pr-body.md')
    writeFileSync(
      bodyPath,
      ['**Premise:**', '- base.ts contains: HEAD_ONLY_SYMBOL', '', '## Summary', '', 'no bare digits here.'].join('\n')
    )
    const r = runCli(['pr', 'create', '--validate-only', '--body-file', bodyPath, '--title', 'Feat: x'], { cwd })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('pr-premise-own-additions')
    expect(r.stderr).toContain('HEAD_ONLY_SYMBOL')
    expect(r.stderr).toContain('main')
  })

  it('opens a body naming a symbol already on the base', () => {
    initRepoWithBase()
    const bodyPath = join(cwd, 'pr-body.md')
    writeFileSync(
      bodyPath,
      ['**Premise:**', '- base.ts contains: BASE_SYMBOL', '', '## Summary', '', 'no bare digits here.'].join('\n')
    )
    const r = runCli(['pr', 'create', '--validate-only', '--body-file', bodyPath, '--title', 'Feat: x'], { cwd })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('PASS')
  })

  it('opens a body whose backticked path and text are on the base, in the brief form', () => {
    initRepoWithBase()
    const bodyPath = join(cwd, 'pr-body.md')
    writeFileSync(
      bodyPath,
      ['**Premise:**', '- `base.ts` contains `BASE_SYMBOL`', '', '## Summary', '', 'no bare digits here.'].join('\n')
    )
    const r = runCli(['pr', 'create', '--validate-only', '--body-file', bodyPath, '--title', 'Feat: x'], { cwd })
    expect(r.status).toBe(0)
  })

  it('opens a body whose plain path and backticked text are on the base, in the colon form', () => {
    initRepoWithBase()
    const bodyPath = join(cwd, 'pr-body.md')
    writeFileSync(
      bodyPath,
      ['**Premise:**', '- base.ts contains: `BASE_SYMBOL`', '', '## Summary', '', 'no bare digits here.'].join('\n')
    )
    const r = runCli(['pr', 'create', '--validate-only', '--body-file', bodyPath, '--title', 'Feat: x'], { cwd })
    expect(r.status).toBe(0)
  })

  it('still refuses a backticked pin whose text the base lacks', () => {
    initRepoWithBase()
    const bodyPath = join(cwd, 'pr-body.md')
    writeFileSync(
      bodyPath,
      ['**Premise:**', '- `base.ts` contains `HEAD_ONLY_SYMBOL`', '', '## Summary', '', 'no bare digits here.'].join(
        '\n'
      )
    )
    const r = runCli(['pr', 'create', '--validate-only', '--body-file', bodyPath, '--title', 'Feat: x'], { cwd })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('pr-premise-own-additions')
    expect(r.stderr).toContain('HEAD_ONLY_SYMBOL')
  })
})

describe('vinaya pr create and edit — the bytes that reach the forge', () => {
  const OPENING = 'This change covers keep the list saved.\n\n# Details for the agents\n\n'
  const CLEAN = readFileSync(join(FORGE_FIXTURES, 'pr-clean-body.md'), 'utf8')
  let cwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-pr-bytes-'))
    writeFileSync(join(cwd, 'vinaya.config.json'), readFileSync(join(REPO_ROOT, 'vinaya.config.json'), 'utf8'), 'utf8')
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'x',
      GIT_AUTHOR_EMAIL: 'x@x.com',
      GIT_COMMITTER_NAME: 'x',
      GIT_COMMITTER_EMAIL: 'x@x.com'
    }
    execFileSync('git', ['init', '-q', '-b', 'fix/clean-body'], { cwd })
    execFileSync('git', ['add', '.'], { cwd, env: gitEnv })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd, env: gitEnv })
  })
  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  function write(verb: 'create' | 'edit', body: string, options: Parameters<typeof linkedIssueGh>[0] = {}) {
    const gh = linkedIssueGh(options)
    const file = join(cwd, 'body.md')
    writeFileSync(file, body, 'utf8')
    const head = verb === 'create' ? ['pr', 'create'] : ['pr', 'edit', '7']
    const result = runCli([...head, '--body-file', file, '--title', 'Fix: x'], { cwd, env: gh.env })
    const sent = gh.sent()
    gh.cleanup()
    return { ...result, sent }
  }

  for (const verb of ['create', 'edit'] as const) {
    it(`${verb} sends the task's summary, then the report`, () => {
      const r = write(verb, CLEAN)
      expect(r.status, r.stderr).toBe(0)
      expect(r.sent?.startsWith(OPENING), r.sent ?? 'nothing sent').toBe(true)
      expect(r.sent?.split('# Details for the agents')).toHaveLength(2)
    })

    it(`${verb} writes nothing when the linked Issue cannot be read`, () => {
      const r = write(verb, CLEAN, { unreadable: true })
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('the linked task could not be read')
      expect(r.sent).toBeNull()
    })

    it(`${verb} refuses a folded block that holds text, and keeps a code example of one`, () => {
      const folded = write(verb, `${CLEAN}\n<details>\nkept text\n</details>\n`)
      expect(folded.status).toBe(1)
      expect(folded.stderr).toContain('"check":"pr-body"')
      expect(folded.sent).toBeNull()

      const example = write(verb, `${CLEAN}\n\`\`\`\n<details>\n\`\`\`\n`)
      expect(example.status, example.stderr).toBe(0)
      expect(example.sent).toContain('```\n<details>\n```')
    })
  }

  it('an unlinked pull request keeps the plain summary its author wrote', () => {
    const unlinked = CLEAN.replace(/^.*Closes #\d+.*\n/m, '')
    expect(unlinked).not.toContain('Closes #')
    const r = write('edit', `The list is kept.\n\n# Details for the agents\n\n${unlinked}`)
    expect(r.status, r.stderr).toBe(0)
    expect(r.sent?.startsWith('The list is kept.\n\n# Details for the agents\n\n'), r.sent ?? '').toBe(true)
  })
})
