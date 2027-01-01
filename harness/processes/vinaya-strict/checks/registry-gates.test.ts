import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'bun:test'
import { buildCheckEnv } from '@harness/kernel/gates/checks/runner'
import { coreCheckRegistry } from './registry'
import { programCommandLine } from '../tools/programs.js'
import { checkG7, reachesProducer } from './registry-checks'
import { parseEnforcementRegistry } from '../tools/registry-parse'
import { findCrossingFiles, globCandidateFiles } from '@harness/kernel/gates/checks/github-crossing-files.js'
import { blockingGateFiles, gatherLogProducerGraph, readG7Exemptions } from './log-producer-graph.js'
import { buildInitOps } from '../integration/artifacts.js'
import { COMMENT_MARKER_PREFIX } from '../tools/legacy-markers.js'
import { HOOK_DIRS, initHookPaths } from '@harness/kernel/gates/ring0-hooks/init-hook-paths.js'

// Task `vinaya-adopter-portability-v1` 2 (Issue #232): before this fix, an
// absent doctrine `enforcement.md` made `check-registry-gates.ts` exit 0 with
// ZERO findings — a vacuous pass, byte-indistinguishable from a real pass
// that inspected a real doctrine tree. Reproduced on a fresh
// `npm i @attalabs/vinaya@0.19.2 && vinaya init --yes` fixture (this task's
// PR body carries the exact transcript): `registry-gates: pass`, having
// examined zero files. This suite proves the fix: the check now announces
// its own dormancy as a visible warning finding instead of a silent exit.

const BIN_PATH = join(import.meta.dir, '../../../../harness/processes/vinaya-strict/checks/bin/check-registry-gates.ts')

function initFixture(name: string): string {
  const root = join(tmpdir(), `vinaya-${name}-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  mkdirSync(root, { recursive: true })
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root })
  writeFileSync(join(root, 'README.md'), '# fixture\n')
  execFileSync('git', ['add', 'README.md'], { cwd: root })
  execFileSync('git', ['commit', '-q', '-m', 'Chore: initial commit'], { cwd: root })
  return root
}

describe('registry-gates — task vinaya-adopter-portability-v1 2 (Issue #232)', () => {
  it('announces dormancy on stderr as a warning finding, exit 0, instead of a silent zero-finding pass', () => {
    const root = initFixture('registry-gates-dormant')
    try {
      const result = Bun.spawnSync(['bun', BIN_PATH], { cwd: root, env: { ...process.env } })
      expect(result.exitCode).toBe(0)
      const stderr = result.stderr.toString()
      expect(stderr).toContain('"check":"registry-gates.dormant"')
      expect(stderr).toContain('"severity":"warning"')
      expect(stderr).toContain('dormant')
      expect(stderr).toContain('which this repository does not hold')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 20_000)

  it("the dormancy finding is visible through `vinaya check --all`'s own renderer (findings print under their check regardless of exit code)", () => {
    const root = initFixture('registry-gates-dormant-all')
    try {
      // The pull-request variables a report run exports describe another
      // repository's branch, never this fixture's.
      const { PR_BODY: _body, PR_NUMBER: _number, BRANCH: _branch, ...ambient } = process.env
      const result = Bun.spawnSync(['bun', ...(programCommandLine(['check', '--all', '--diff-only']) as string[])], {
        cwd: root,
        env: ambient
      })
      expect(result.exitCode).toBe(0)
      const stdout = result.stdout.toString()
      expect(stdout).toContain('registry-gates: pass')
      expect(stdout).toContain('warning: registry-gates: dormant')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 45_000)

  it('no longer hardcodes the retired standalone-gate directory as a candidate-file location (repo-specific, not portable)', () => {
    const source = readFileSync(BIN_PATH, 'utf8')
    expect(source).not.toContain(`existsSync('packages/${COMMENT_MARKER_PREFIX.old}-core/bin')`)
  })

  it("this repository's own run still exercises the real corpus — no dormancy finding when harness/processes/vinaya-strict/doctrine/enforcement.md exists", () => {
    const repoRoot = join(import.meta.dir, '..', '..', '..', '..')
    const result = Bun.spawnSync(['bun', BIN_PATH], { cwd: repoRoot, env: { ...process.env } })
    const stderr = result.stderr.toString()
    expect(stderr).not.toContain('registry-gates.dormant')
  }, 20_000)
})

describe('registry-gates — brief-author retirement (plan-brief-v1 4, Issue #429)', () => {
  // Task 3 (Issue #428) tolerated `brief-developer.md`/`planner-brief.md`
  // naming `brief-author` as producer/consumer until task 4 deleted/renamed
  // them. Task 4 has landed: `roles/brief-author.md` is gone, and no
  // contract names `brief-author` as producer or consumer any more.
  it('no contract names brief-author as producer or consumer', () => {
    const contractsDir = join(
      import.meta.dir,
      '..',
      '..',
      '..',
      '..',
      'harness',
      'processes',
      'vinaya-strict',
      'doctrine',
      'contracts'
    )
    const offenders: string[] = []
    for (const file of readdirSync(contractsDir)) {
      if (!file.endsWith('.md')) continue
      const content = readFileSync(join(contractsDir, file), 'utf8')
      if (/^(?:producer|consumer):\s*brief-author\s*$/m.test(content)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })
})

describe('registry-gates G1 — hook scripts the doctrine names must be shipped', () => {
  it('fails on a doctrine hook path that is neither tracked nor emitted by init, and passes on an emitted one', () => {
    const root = initFixture('registry-gates-hook-refs')
    try {
      mkdirSync(join(root, 'harness', 'processes', 'vinaya-strict', 'doctrine'), { recursive: true })
      writeFileSync(
        join(root, 'harness', 'processes', 'vinaya-strict', 'doctrine', 'enforcement.md'),
        '# Enforcement\n'
      )
      writeFileSync(
        join(root, 'harness', 'processes', 'vinaya-strict', 'doctrine', 'glossary.md'),
        'Emitted: `.husky/pre-push`. Unshipped: `.claude/hooks/check-gone.sh` and `check-gone.sh`.\n'
      )
      const result = Bun.spawnSync(['bun', BIN_PATH], { cwd: root, env: { ...process.env } })
      const g1 = result.stderr
        .toString()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { check: string; message: string })
        .filter((f) => f.check === 'registry-gates.G1')
        .map((f) => f.message)
      expect(g1).toHaveLength(2)
      expect(g1.some((m) => m.includes('hook ".claude/hooks/check-gone.sh"'))).toBe(true)
      expect(g1.some((m) => m.includes('hook "check-gone.sh"'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 20_000)
})

describe('initHookPaths — parity with buildInitOps', () => {
  it('lists exactly the managed hook blocks buildInitOps emits under each hook directory', () => {
    const emitted = new Set<string>()
    for (const hookDir of HOOK_DIRS) {
      const ops = buildInitOps({ owner: '', repo: '', hookDir, selfHost: null, ciSetup: null, agents: new Set() })
      for (const op of ops) {
        if ('path' in op && op.path.startsWith(`${hookDir}/`)) emitted.add(op.path)
      }
    }
    expect(new Set(initHookPaths())).toEqual(emitted)
    expect(emitted.has('.git/hooks/pre-push')).toBe(true)
    expect(emitted.has('.vinaya/hooks/pre-commit')).toBe(true)
  })
})

describe('registry-gates G7 — anything that can block or write to the forge reaches a log producer', () => {
  const repoRoot = join(import.meta.dir, '..', '..', '..', '..')
  const ring0Rows = () =>
    parseEnforcementRegistry(
      readFileSync(join(repoRoot, 'harness', 'processes', 'vinaya-strict', 'doctrine', 'enforcement.md'), 'utf8')
    ).filter((r) => r.ring === 'ring0')

  it("today's tree passes: the counts are stated and every file reaches a producer or carries a reason", () => {
    const previous = process.cwd()
    process.chdir(repoRoot)
    try {
      const crossingFiles = findCrossingFiles(globCandidateFiles())
      const blockingFiles = blockingGateFiles(ring0Rows(), existsSync)
      const { producers, imports } = gatherLogProducerGraph(repoRoot)
      const reached = blockingFiles.filter((f) => reachesProducer(f, producers, imports))
      expect(crossingFiles).toHaveLength(0)
      expect(blockingFiles).toHaveLength(16)
      expect(reached).toHaveLength(4)
      expect(reached).toContain('harness/processes/vinaya-strict/thinking/planner/tools/open-issue.ts')
      // `verify-dispatch.ts` reaches a producer through the connection classifier its Issue read calls.
      expect(reached).toContain('harness/processes/vinaya-strict/checks/standalone/verify-dispatch.ts')
      // `task-run.ts` is a blocking gate that reaches a producer by importing the escalation resolver, which writes the
      // person's answer through the run's Log handle.
      expect(reached).toContain('harness/processes/vinaya-strict/loops/dev-review/run-control/task-run.ts')
      const exemptions = readG7Exemptions(repoRoot)
      expect(Object.keys(exemptions)).toHaveLength(12)
      const result = checkG7({
        enforcementMapPresent: true,
        crossingFiles,
        blockingFiles,
        producers,
        imports,
        exemptions,
        existsFn: existsSync
      })
      expect(result.findings).toEqual([])
      expect(result.status).toBe('pass')
    } finally {
      process.chdir(previous)
    }
  })

  it('gives every exemption a stated reason', () => {
    for (const [path, reason] of Object.entries(readG7Exemptions(repoRoot))) {
      expect(reason.trim().length, path).toBeGreaterThan(20)
    }
  })

  it("loads exactly today's twelve path-to-reason pairs from the committed data file", () => {
    const checkBin =
      'a check bin: it runs only as a child of `vinaya check`, whose runner writes each check run through the run Log handle, so no import of the Log is needed'
    const script =
      'a standalone script outside the CLI package: the import resolution cannot follow it and no CLI source imports it; invoked directly, it records nothing of its own'
    expect(readG7Exemptions(repoRoot)).toEqual({
      'harness/processes/vinaya-strict/checks/bin/check-review-gate.ts': checkBin,
      'harness/processes/vinaya-strict/checks/bin/check-doc-coverage.ts': checkBin,
      'harness/processes/vinaya-strict/checks/bin/check-exec-bits.ts': checkBin,
      'harness/processes/vinaya-strict/checks/bin/check-main-branch-refusal.ts': checkBin,
      'harness/processes/vinaya-strict/checks/bin/check-token-collection-wired.ts': checkBin,
      'harness/kernel/gates/checks/resolver.ts':
        'the pure step that decides which checks `vinaya check` runs; the runner it feeds writes each run through the run Log handle and the invocation records its own command at exit',
      'harness/processes/vinaya-strict/tools/pull-request/bin/open-pr.ts': script,
      'harness/processes/vinaya-strict/checks/standalone/verify-task.ts': script,
      'harness/processes/vinaya-strict/checks/standalone/check-branch-topology.ts': script,
      'harness/processes/vinaya-strict/checks/standalone/check-push-target.ts': script,
      'harness/processes/vinaya-strict/checks/standalone/check-first-push-dispatch.ts': script,
      'harness/processes/vinaya-strict/tools/task-contract/brief-validation.ts':
        'a pure library outside the CLI package: it makes no call of its own, and the import resolution does not follow a workspace package'
    })
  })

  it('judges a planted root with the exemption list that root carries', () => {
    const root = initFixture('registry-gates-g7-exemption-file')
    const blocked = 'harness/processes/vinaya-strict/checks/bin/check-demo.ts'
    const evaluate = () => {
      const { producers, imports } = gatherLogProducerGraph(root)
      return checkG7({
        enforcementMapPresent: true,
        crossingFiles: [],
        blockingFiles: [blocked],
        producers,
        imports,
        exemptions: readG7Exemptions(root),
        existsFn: (p) => existsSync(join(root, p))
      })
    }
    try {
      mkdirSync(join(root, 'harness/processes/vinaya-strict/checks/bin'), { recursive: true })
      writeFileSync(join(root, blocked), 'export const demo = 1\n')
      const without = evaluate()
      expect(without.status).toBe('fail')
      expect(without.findings.map((f) => f.path)).toEqual([blocked])
      mkdirSync(join(root, '.vinaya'), { recursive: true })
      writeFileSync(
        join(root, '.vinaya', 'g7-exemptions.json'),
        JSON.stringify({ [blocked]: 'a demo check bin that reaches no producer on purpose, for this test' })
      )
      const withFile = evaluate()
      expect(withFile.findings).toEqual([])
      expect(withFile.status).toBe('pass')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('loads no exemptions from a root with no data file', () => {
    const root = initFixture('registry-gates-g7-no-exemption-file')
    try {
      expect(readG7Exemptions(root)).toEqual({})
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    ['invalid JSON', '{ not json'],
    ['a top-level array', '["a", "b"]'],
    ['a non-string value', '{"apps/x.ts": 3}']
  ])('refuses a data file holding %s, naming the file', (_label, text) => {
    const root = initFixture('registry-gates-g7-bad-exemption-file')
    try {
      mkdirSync(join(root, '.vinaya'), { recursive: true })
      writeFileSync(join(root, '.vinaya', 'g7-exemptions.json'), text)
      expect(() => readG7Exemptions(root)).toThrow('.vinaya/g7-exemptions.json')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports the rule as dormant in a repository with no enforcement map, with no G7 finding', () => {
    const root = initFixture('registry-gates-g7-dormant')
    try {
      const result = Bun.spawnSync(['bun', BIN_PATH], { cwd: root, env: { ...process.env } })
      expect(result.exitCode).toBe(0)
      const stderr = result.stderr.toString()
      expect(stderr).toContain('"check":"registry-gates.dormant"')
      expect(stderr).not.toContain('registry-gates.G7')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 20_000)

  it("the check emits no G7 finding on this repository's own tree", () => {
    const result = Bun.spawnSync(['bun', BIN_PATH], { cwd: repoRoot, env: { ...process.env } })
    expect(result.stderr.toString()).not.toContain('registry-gates.G7')
  }, 20_000)

  it("follows a check program through the kernel to a kernel file that writes through the run's Log handle", () => {
    const root = initFixture('registry-gates-g7-kernel')
    const checkBin = 'harness/processes/vinaya-strict/checks/bin/check-demo.ts'
    try {
      mkdirSync(join(root, 'harness/processes/vinaya-strict/checks/bin'), { recursive: true })
      mkdirSync(join(root, 'harness/kernel/log'), { recursive: true })
      writeFileSync(
        join(root, 'harness/kernel/log/run-recorder.ts'),
        'export function runRecorder(): { handle: () => undefined } {\n  return { handle: () => undefined }\n}\n'
      )
      writeFileSync(
        join(root, 'harness/kernel/control.ts'),
        "import { runRecorder } from './log/run-recorder.js'\nexport const runControl = (): unknown => runRecorder().handle()\n"
      )
      writeFileSync(
        join(root, checkBin),
        "import { runControl } from '../../../../../harness/kernel/control.js'\nrunControl()\n"
      )
      const { producers, imports } = gatherLogProducerGraph(root)
      expect(producers.has('harness/kernel/control.ts')).toBe(true)
      expect(reachesProducer(checkBin, producers, imports)).toBe(true)
      const result = checkG7({
        enforcementMapPresent: true,
        crossingFiles: [],
        blockingFiles: [checkBin],
        producers,
        imports,
        exemptions: {},
        existsFn: (p) => existsSync(join(root, p))
      })
      expect(result.findings).toEqual([])
      expect(result.status).toBe('pass')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('counts a file that writes through the run Log handle as a producer, so a gate reaching only the handle passes', () => {
    const root = initFixture('registry-gates-g7-run-handle')
    const checkBin = 'harness/processes/vinaya-strict/checks/bin/check-demo.ts'
    const forgeWriter = 'harness/processes/vinaya-strict/forge-demo.ts'
    try {
      mkdirSync(join(root, 'harness/processes/vinaya-strict/checks/bin'), { recursive: true })
      mkdirSync(join(root, 'harness/kernel/log'), { recursive: true })
      // No earlier-format writer is imported anywhere below: only the run's Log handle.
      writeFileSync(
        join(root, 'harness/kernel/log/run-recorder.ts'),
        'export function runRecorder(): { handle: () => undefined } {\n  return { handle: () => undefined }\n}\n'
      )
      writeFileSync(
        join(root, forgeWriter),
        "import { runRecorder } from '../../kernel/log/run-recorder.js'\nexport const write = (): unknown => runRecorder().handle()\n"
      )
      writeFileSync(join(root, checkBin), "import { write } from '../../forge-demo.js'\nwrite()\n")
      const { producers, imports } = gatherLogProducerGraph(root)
      expect(producers.has(forgeWriter)).toBe(true)
      expect(producers.has('harness/kernel/log/run-recorder.ts')).toBe(true)
      expect(reachesProducer(checkBin, producers, imports)).toBe(true)
      const result = checkG7({
        enforcementMapPresent: true,
        crossingFiles: [],
        blockingFiles: [checkBin],
        producers,
        imports,
        exemptions: {},
        existsFn: (p) => existsSync(join(root, p))
      })
      expect(result.findings).toEqual([])
      expect(result.status).toBe('pass')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("a file that only names the run's Log handle without taking it from the recorder is no producer", () => {
    const root = initFixture('registry-gates-g7-run-handle-absent')
    const checkBin = 'harness/processes/vinaya-strict/checks/bin/check-demo.ts'
    try {
      mkdirSync(join(root, 'harness/processes/vinaya-strict/checks/bin'), { recursive: true })
      writeFileSync(join(root, checkBin), 'const runRecorder = () => undefined\nrunRecorder()\n')
      const { producers, imports } = gatherLogProducerGraph(root)
      expect(producers.has(checkBin)).toBe(false)
      expect(reachesProducer(checkBin, producers, imports)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('leaves kernel tests and non-TypeScript files out of the graph', () => {
    const root = initFixture('registry-gates-g7-kernel-tests')
    try {
      mkdirSync(join(root, 'harness/kernel/log'), { recursive: true })
      mkdirSync(join(root, 'harness/kernel/tests'), { recursive: true })
      writeFileSync(join(root, 'harness/kernel/log/run-recorder.ts'), 'export function runRecorder(): void {}\n')
      for (const [path, specifier] of [
        ['tests/helper.ts', '../log/run-recorder.js'],
        ['control.test.ts', './log/run-recorder.js'],
        ['control.js', './log/run-recorder.js']
      ] as const) {
        writeFileSync(join(root, 'harness/kernel', path), `import { runRecorder } from '${specifier}'\nrunRecorder()\n`)
      }
      const { producers, imports } = gatherLogProducerGraph(root)
      expect([...producers]).toEqual(['harness/kernel/log/run-recorder.ts'])
      expect([...imports.keys()]).toEqual(['harness/kernel/log/run-recorder.ts'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("counts a file that imports an earlier-format sink's log as no producer", () => {
    const root = initFixture('registry-gates-g7-no-sink')
    const checkBin = 'harness/processes/vinaya-strict/checks/bin/check-demo.ts'
    try {
      mkdirSync(join(root, 'harness/processes/vinaya-strict/checks/bin'), { recursive: true })
      mkdirSync(join(root, 'harness/kernel/log'), { recursive: true })
      writeFileSync(join(root, 'harness/kernel/log/log-sink.ts'), 'export function log(): void {}\n')
      writeFileSync(join(root, checkBin), "import { log } from '../../../../kernel/log/log-sink.js'\nlog()\n")
      const { producers, imports } = gatherLogProducerGraph(root)
      expect([...producers]).toEqual([])
      expect(imports.get(checkBin)).toEqual(['harness/kernel/log/log-sink.ts'])
      expect(reachesProducer(checkBin, producers, imports)).toBe(false)
      const result = checkG7({
        enforcementMapPresent: true,
        crossingFiles: [],
        blockingFiles: [checkBin],
        producers,
        imports,
        exemptions: {},
        existsFn: (p) => existsSync(join(root, p))
      })
      expect(result.status).toBe('fail')
      expect(result.findings.map((f) => f.path)).toEqual([checkBin])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("follows a check program's import through a process folder to the run's Log handle, and leaves that folder's tests out", () => {
    const root = join(tmpdir(), `vinaya-g7-process-folder-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    const checkBin = 'harness/processes/vinaya-strict/checks/bin/check-demo.ts'
    const processModule = join(root, 'harness', 'processes', 'demo', 'run-control.ts')
    const write = (path: string, text: string) => {
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, text)
    }
    const evaluate = () => {
      const { producers, imports } = gatherLogProducerGraph(root)
      const result = checkG7({
        enforcementMapPresent: true,
        crossingFiles: [],
        blockingFiles: [checkBin],
        producers,
        imports,
        exemptions: {},
        existsFn: (p) => existsSync(join(root, p))
      })
      return { producers, result }
    }
    try {
      write(
        join(root, 'harness', 'kernel', 'log', 'run-recorder.ts'),
        'export function runRecorder(): { handle: () => undefined } {\n  return { handle: () => undefined }\n}\n'
      )
      write(
        join(root, checkBin),
        "import { runControl } from '../../../../../harness/processes/demo/run-control.js'\nrunControl()\n"
      )
      write(
        processModule,
        "import { runRecorder } from '../../kernel/log/run-recorder.js'\nexport function runControl(): void {\n  runRecorder().handle()\n}\n"
      )
      write(
        join(root, 'harness', 'processes', 'demo', 'tests', 'helper.ts'),
        "import { runRecorder } from '../../../kernel/log/run-recorder.js'\nexport const helper = runRecorder\n"
      )

      const withModule = evaluate()
      expect(withModule.producers.has('harness/processes/demo/run-control.ts')).toBe(true)
      expect(withModule.producers.has('harness/processes/demo/tests/helper.ts')).toBe(false)
      expect(withModule.result.findings).toEqual([])
      expect(withModule.result.status).toBe('pass')

      rmSync(processModule)
      const withoutModule = evaluate()
      expect(withoutModule.result.status).toBe('fail')
      expect(withoutModule.result.findings.map((f) => f.path)).toEqual([checkBin])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('registry-gates G4 reads each cited number through the tracker', () => {
  const row = JSON.stringify({
    number: 501,
    state: 'closed',
    title: 't',
    body: '',
    labels: [],
    pull_request: {},
    html_url: 'https://github.com/acme/widget/pull/501',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z'
  })

  /** Runs the check over a rule page citing `cited`; `gh` answers number 501 as a pull request and rejects the rest. */
  function runCheck(cited: string, env: Record<string, string>): { g4: string[]; requests: string[] } {
    const root = initFixture('registry-gates-references')
    try {
      const doctrine = join(root, 'harness/processes/vinaya-strict/doctrine')
      mkdirSync(doctrine, { recursive: true })
      writeFileSync(join(doctrine, 'enforcement.md'), `# Rules\n\nCites ${cited}.\n`)
      const bin = join(root, 'stand-ins')
      mkdirSync(bin)
      const log = join(root, 'requests.log')
      writeFileSync(log, '')
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/sh
[ "$1" = auth ] && exit 0
echo "$2" >> '${log}'
case "$2" in repos/acme/widget/issues/501) printf '%s' '${row}'; exit 0 ;; esac
echo 'gh: Bad credentials (HTTP 401)' >&2
exit 1
`,
        { mode: 0o755 }
      )
      // What the check runner hands the check: only the baseline and the variables its entry declares.
      const result = Bun.spawnSync(['bun', BIN_PATH], {
        cwd: root,
        env: buildCheckEnv(coreCheckRegistry().find((spec) => spec.name === 'registry-gates')?.env, {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          VINAYA_REPO: 'acme/widget',
          GITHUB_ACTIONS: 'false',
          VINAYA_FORGE_SNAPSHOT_DIR: '',
          ...env
        })
      })
      const g4 = result.stderr
        .toString()
        .split('\n')
        .filter((line) => line.includes('"check":"registry-gates.G4"'))
        .map((line) => JSON.parse(line).message as string)
      return { g4, requests: readFileSync(log, 'utf8').split('\n').filter(Boolean) }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  const unresolved = (n: number) =>
    `G4: #${n} is cited in enforcement.md but does not resolve to a real Issue or PR in the forge`

  it('resolves a pull request with one request, and reports a rejected read', () => {
    const { g4, requests } = runCheck('#501 and #502', {})
    expect(g4).toEqual([unresolved(502)])
    expect(requests).toEqual(['repos/acme/widget/issues/501', 'repos/acme/widget/issues/502'])
  }, 30_000)

  it('answers from the saved copy for the numbers it holds, asking nothing for them', () => {
    const saved = initFixture('registry-gates-saved')
    try {
      const save = (name: string, value: unknown) => writeFileSync(join(saved, name), JSON.stringify(value))
      save('pull.json', { number: 503, body: '' })
      save('pull-comments.json', { number: 503, comments: [] })
      save('issue.json', { number: 504, notFound: true })
      const { g4, requests } = runCheck('#503 and #504', {
        GITHUB_ACTIONS: 'true',
        VINAYA_FORGE_SNAPSHOT_DIR: saved
      })
      expect(g4).toEqual([unresolved(504)])
      expect(requests).toEqual([])
    } finally {
      rmSync(saved, { recursive: true, force: true })
    }
  }, 30_000)
})
