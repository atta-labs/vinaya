import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as realChildProcess from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { createTrancheTrackerMock, trackerTask } from '../../tools/test-support/mock-gh'
import { FROZEN_BRIEF_MARKER } from '../../tools/legacy-markers'
import { LEGACY_TRANCHES_DIR } from '../../tools/legacy-paths'

/**
 * Regression coverage:
 * `currentFindingCounts()` previously fed `verify-docs`/`verify-coherence`
 * through `sh()`/`shJson()`, which swallow ANY non-zero exit to `''`/`null`.
 * Both tools exit non-zero exactly when findings exist, so the baseline
 * silently reported 0 in the one case it was supposed to catch. This mocks
 * `node:child_process`'s `spawnSync` (the array-form, no-shell primitive
 * `captureStreams` uses) to exercise
 * every observable outcome without needing the real tools to be in a
 * specific state.
 */

const spawnSyncMock = mock()
// `checkBareEdgeQualification` shells out via `execFileSync`, not
// `spawnSync` — stubbed here alongside it so those tests never touch a real
// `gh` invocation. Unmocked by default (each test below sets its own
// `mockImplementation`); a call this suite's own currentFindingCounts/
// resolvePremiseBriefText tests never make.
const execFileSyncMock = mock()
const execFileAsyncMock = mock()
const tracker = createTrancheTrackerMock()

const actualChildProcess = { ...realChildProcess }
const actual = actualChildProcess
mock.module('node:child_process', () => {
  const execFile = (() => {
    throw new Error('callback form not used by these tests')
  }) as unknown as typeof actual.execFile
  ;(execFile as unknown as Record<symbol, unknown>)[promisify.custom] = async (...args: unknown[]) =>
    execFileAsyncMock(...args)
  return {
    ...actual,
    spawnSync: (...args: unknown[]) => spawnSyncMock(...args),
    execFileSync: (...args: Parameters<typeof actual.execFileSync>) =>
      args[0] === 'git' && Array.isArray(args[1]) && args[1].includes('--show-toplevel')
        ? actual.execFileSync(...args)
        : execFileSyncMock(...args),
    execFile
  }
})

const trackerPath = '../../tools/task-contract/forge/task-tracker'
const realTracker = { ...(await import(trackerPath)) }
mock.module(trackerPath, () => ({ ...realTracker, repositoryTracker: async () => tracker }))

const {
  checkBareEdgeQualification,
  currentFindingCounts,
  fetchBacklogIssuePrsBatch,
  resolveDependsOn,
  resolvePremiseBriefText,
  resolveTargetRepository,
  resolveTargetRoot
} = await import('./verify-dispatch')
const { checkDispatchReadiness } = await import('../../tools/dispatch-gate')
const { resetResolveRepoCache } = await import('@harness/kernel/adapters/code-host/github/resolve-repo')

const tempDirs: string[] = []

beforeEach(() => {
  spawnSyncMock.mockReset()
  execFileSyncMock.mockReset()
  execFileAsyncMock.mockReset()
  tracker.listTasks.mockReset()
  resetResolveRepoCache()
})

afterEach(() => {
  delete process.env.VINAYA_REPO
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function successResult(stdout: string, status = 0): { stdout: string; stderr: string; status: number } {
  return { stdout, stderr: '', status }
}

function failureResult(stdout: string, status = 1): { stdout: string; stderr: string; status: number } {
  return { stdout, stderr: '', status }
}

function spawnFailureResult(): { error: Error; stdout: null; stderr: null; status: null } {
  // No `.stdout` at all — simulates a spawn failure (e.g. ENOENT), never a
  // captured non-zero exit. Must not be confused with "0 findings."
  return { error: new Error('spawn bun ENOENT'), stdout: null, stderr: null, status: null }
}

function temporaryRepository(origin = 'git@github.com:acme/other-repo.git'): string {
  const dir = mkdtempSync(join(tmpdir(), 'verify-dispatch-'))
  tempDirs.push(dir)
  actualChildProcess.execFileSync('git', ['init', '--quiet', dir])
  actualChildProcess.execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', origin])
  return dir
}

describe('target repository resolution', () => {
  it('resolves another checkout root and its origin repository', async () => {
    const target = temporaryRepository()

    expect(resolveTargetRoot(target, actualChildProcess.execFileSync)).toBe(realpathSync(target))
    expect(await resolveTargetRepository(target, actualChildProcess.execFileSync)).toEqual({
      owner: 'acme',
      repo: 'other-repo'
    })
  })

  it("keeps the script repository's root and origin when invoked inside it", async () => {
    const expectedRoot = actualChildProcess
      .execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' })
      .trim()

    expect(resolveTargetRoot(process.cwd(), actualChildProcess.execFileSync)).toBe(expectedRoot)
    expect(await resolveTargetRepository(expectedRoot, actualChildProcess.execFileSync)).toEqual({
      owner: 'atta-labs',
      repo: 'vinaya'
    })
  })

  it('preserves VINAYA_REPO as the highest-priority override', async () => {
    const target = temporaryRepository()
    process.env.VINAYA_REPO = 'override/project'

    expect(
      await resolveTargetRepository(target, (() => {
        throw new Error('origin lookup must not run when VINAYA_REPO is valid')
      }) as typeof actualChildProcess.execFileSync)
    ).toEqual({ owner: 'override', repo: 'project' })
  })

  it('runs a baseline sibling tool against the target checkout', () => {
    const target = temporaryRepository()
    mkdirSync(join(target, '.vinaya'))
    writeFileSync(join(target, '.vinaya/doc-owners'), 'src/** docs/target-only-missing.md\n')

    spawnSyncMock.mockImplementation((cmd: string, args: string[], options: { cwd?: string }) => {
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return actualChildProcess.spawnSync(cmd, args, options)
      }
      return successResult('')
    })

    expect(currentFindingCounts(target)).toEqual([
      { tool: 'verify-docs-full', findingCount: 0, unavailable: false },
      expect.objectContaining({ tool: 'verify-coherence', findingCount: 1 })
    ])
  })
})

describe('currentFindingCounts', () => {
  it('(a) reports 0 when both tools exit 0 with no findings', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts')))
        return successResult('verify-docs passed (full mode).\n')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return successResult(JSON.stringify({ summary: { passed: 5, failed: 0, info: 0 } }))
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    expect(currentFindingCounts()).toEqual([
      { tool: 'verify-docs-full', findingCount: 0, unavailable: false },
      { tool: 'verify-coherence', findingCount: 0, unavailable: false }
    ])
  })

  it('(b) counts real findings from a non-zero exit — the bug this task fixes', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) {
        return failureResult(
          [
            '',
            'verify-docs FAILED (full mode) — 3 issue(s):',
            '',
            '  ✗ finding one',
            '  ✗ finding two',
            '  ✗ finding three',
            ''
          ].join('\n')
        )
      }
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return failureResult(JSON.stringify({ summary: { passed: 2, failed: 4, info: 0 } }))
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    expect(currentFindingCounts()).toEqual([
      { tool: 'verify-docs-full', findingCount: 3, unavailable: false },
      { tool: 'verify-coherence', findingCount: 4, unavailable: false }
    ])
  })

  /**
   * `captureStreams` used to concatenate stdout and
   * stderr before parsing, on the stated premise that neither tool writes to
   * stderr on its clean `--json` path. `verify-coherence` does: it probes
   * the retired tranche-file directory off the base ref, the forge-native cutover deleted
   * those directories, and `git` prints a `fatal:` line per probe while the
   * tool itself exits 0 with correct results. One such line made `JSON.parse`
   * throw and the baseline reported UNAVAILABLE on EVERY dispatch check.
   */
  it('(#173) a healthy verify-coherence that also writes to stderr is NOT unavailable', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return {
          stdout: JSON.stringify({ summary: { passed: 10, failed: 0, info: 6 } }),
          stderr: [
            `fatal: Not a valid object name origin/main:${LEGACY_TRANCHES_DIR}`,
            `fatal: path '${LEGACY_TRANCHES_DIR}/x.md' does not exist in 'origin/main'`,
            ''
          ].join('\n'),
          status: 0
        }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    // The noise is both non-fatal AND surfaced — dropping it on the floor is
    // the defect a review found in the first cut of this fix.
    expect(currentFindingCounts()).toEqual([
      { tool: 'verify-docs-full', findingCount: 0, unavailable: false },
      {
        tool: 'verify-coherence',
        findingCount: 0,
        unavailable: false,
        diagnostic: `fatal: Not a valid object name origin/main:${LEGACY_TRANCHES_DIR}`
      }
    ])
  })

  it('(#173) stderr noise does not hide a REAL finding count either', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return {
          stdout: JSON.stringify({ summary: { passed: 2, failed: 4, info: 0 } }),
          stderr: `fatal: Not a valid object name origin/main:${LEGACY_TRANCHES_DIR}\n`,
          status: 1
        }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    expect(currentFindingCounts()).toEqual([
      { tool: 'verify-docs-full', findingCount: 0, unavailable: false },
      {
        tool: 'verify-coherence',
        findingCount: 4,
        unavailable: false,
        diagnostic: `fatal: Not a valid object name origin/main:${LEGACY_TRANCHES_DIR}`
      }
    ])
  })

  // Non-discriminating by construction — it passes under the old concatenating
  // code too, and is not among the mutation-proof failures. Kept deliberately
  // as a REGRESSION GUARD: splitting the streams removed the accidental
  // fail-closed that any stderr byte used to provide, and this pins that the
  // deliberate one replaced it.
  it('(#173) a genuinely unparseable stdout is still UNAVAILABLE — the signal is not lost', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return { stdout: 'Segmentation fault', stderr: 'fatal: something else\n', status: 139 }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const coherence = currentFindingCounts().find((f) => f.tool === 'verify-coherence')
    expect(coherence).toEqual({
      tool: 'verify-coherence',
      findingCount: 0,
      unavailable: true,
      diagnostic: 'fatal: something else'
    })
  })

  /**
   * These ARE discriminating, and they are the ones the split made necessary.
   * Concatenated stderr used to make every stdout unparseable, so valid JSON of
   * the WRONG shape never reached the property access. Once stdout is parsed
   * alone, `{}` or a scalar parses fine and `summary.failed` throws a
   * TypeError — a crash where a clean UNAVAILABLE belongs.
   */
  it.each([
    ['a JSON scalar', '0'],
    ['a JSON string', '"done"'],
    ['an array', '[]'],
    ['an object with no summary', '{}'],
    ['a summary with no failed', '{"summary":{"passed":3}}'],
    ['a non-numeric failed', '{"summary":{"failed":"three"}}'],
    ['null', 'null']
  ])('(#173) %s on stdout is UNAVAILABLE, not a crash and not a 0 count', (_label, payload) => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return { stdout: payload, stderr: '', status: 0 }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const coherence = currentFindingCounts().find((f) => f.tool === 'verify-coherence')
    expect(coherence).toEqual({ tool: 'verify-coherence', findingCount: 0, unavailable: true })
  })

  it('(c) reports UNAVAILABLE, never 0, when a tool cannot run at all (spawn failure)', () => {
    spawnSyncMock.mockImplementation(() => spawnFailureResult())

    expect(currentFindingCounts()).toEqual([
      { tool: 'verify-docs-full', findingCount: 0, unavailable: true },
      { tool: 'verify-coherence', findingCount: 0, unavailable: true }
    ])
  })

  it('(c) reports UNAVAILABLE for verify-coherence when --json output is a crash, not a report', () => {
    spawnSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) {
        return successResult('verify-docs passed (full mode).\n')
      }
      return failureResult('TypeError: Cannot read properties of undefined\n    at runCoherenceChecks (...)')
    })

    const result = currentFindingCounts()

    expect(result.find((r) => r.tool === 'verify-coherence')).toEqual({
      tool: 'verify-coherence',
      findingCount: 0,
      unavailable: true
    })
  })

  it('(c) reports UNAVAILABLE for verify-docs when a non-zero exit produces no ✗ lines (crash, not a real 0)', () => {
    spawnSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return successResult(JSON.stringify({ summary: { passed: 1, failed: 0, info: 0 } }))
      }
      return failureResult('Segmentation fault\n')
    })

    const result = currentFindingCounts()

    expect(result.find((r) => r.tool === 'verify-docs-full')).toEqual({
      tool: 'verify-docs-full',
      findingCount: 0,
      unavailable: true
    })
  })
})

describe('(d) sh()/shJson() other call sites are untouched', () => {
  const src = readFileSync(join(import.meta.dirname, 'verify-dispatch.ts'), 'utf8')

  it("sh()'s throw-and-swallow-to-'' contract is unchanged, array-form signature", () => {
    const shBody = src.match(/function sh\(cmd: string, args: string\[]\): string \{[\s\S]*?\n\}\n/)
    expect(shBody).not.toBeNull()
    expect(shBody?.[0]).toContain("stdio: ['ignore', 'pipe', 'ignore']")
    expect(shBody?.[0]).toContain("return ''")
    // Array-form execFileSync — no shell, no injection surface.
    expect(shBody?.[0]).toContain('execFileSync(cmd, args,')
  })

  it('every other sh()/shJson() call site (git, gh) still uses the original helpers, not the new one', () => {
    for (const needle of [
      "sh('git', ['ls-remote', '--heads', 'origin', branch])",
      "sh('git', ['fetch', 'origin', branch, '--quiet'])",
      "'--json',\n      'number,headRefName,state,mergedAt',"
    ]) {
      expect(src).toContain(needle)
    }
    // The task Issue's read goes through the shared three-outcome read, which
    // keeps `gh`'s standard error, for the repository it was given.
    expect(src).toContain('readTaskIssue(num, `${repo.owner}/${repo.repo}`, { retry })')
    // No cache of results is kept here: a failed read must not be remembered.
    expect(src).not.toContain('issueCache')
    // The capture helper is scoped to currentFindingCounts's two tool
    // invocations only — defined once, called exactly twice.
    const occurrences = src.split('captureStreams(').length - 1
    expect(occurrences).toBe(3)
    // The two streams must stay apart. A concatenation here is what made
    // one `fatal:` line from a healthy `verify-coherence` read as UNAVAILABLE.
    expect(src).not.toContain("(result.stdout ?? '') + (result.stderr ?? '')")
    // The coherence payload is PARSED, so the PARSE must read stdout alone.
    // Asserted on the call, not on a type argument, so refactoring the parser
    // does not silently retire the guard.
    expect(src).toContain('coherenceFailedCount(coherence.stdout)')
    // Deliberately NOT `not.toContain('coherence.stderr')`. That was the first
    // shape of this guard and it was too blunt: the property is "stderr never
    // reaches the parse", not "stderr is never read". Stated as the former, it
    // forbade the diagnostic that a review asked for — a `verify-coherence` stderr
    // line an operator needs to see — and so pinned a real gap in place.
    // The parse is guarded by the assertion above; these forbid the two ways
    // stderr could get back INTO it.
    expect(src).not.toContain('coherenceFailedCount(coherence.stderr)')
    expect(src).not.toContain('coherence.stdout}${coherence.stderr')
    // verify-docs is line-COUNTED, and writes its `✗` findings to stderr
    // (`console.error`), so scanning both streams there is required — a
    // stdout-only read would report zero findings forever.
    expect(src).toContain('docs.stdout')
    expect(src).toContain('docs.stderr')
  })
})

/**
 * The prior-tranche archival
 * resolution's `gh issue list` called with no explicit repo target, which silently returns
 * `[]` from a linked worktree checkout (the only environment this script runs
 * in during real dispatch) even when real open Issues exist. Reproduced live
 * 2026-07-04: `[]` vs 4 real Issues, same worktree, same instant. Every other
 * `gh` call in the file (`ghIssueView`, `fetchTrancheBranchPrs`) had the
 * identical gap. This is a structural, source-scanning test (not a live `gh`
 * mock) because live `gh` is unmockable cheaply — same style as the `(d)`
 * suite above and the `sh()`/`shJson()` call-site assertions.
 *
 * With the array-form `execFileSync` calls, the
 * repo target is now the array element right after `'-R'`, not a template
 * segment inside a single command string.
 */
describe('(e) every gh invocation carries an explicit repo target (Part 1, task 23, #360)', () => {
  const src = readFileSync(join(import.meta.dirname, 'verify-dispatch.ts'), 'utf8')

  it("every 'gh' call passed to sh()/shJson() carries an explicit repo target (-R, or owner/repo variables for gh api graphql)", () => {
    const callPattern = /\('gh',\s*\[([\s\S]*?)\]\)/g
    const ghCommands: string[] = []
    let match: RegExpExecArray | null
    // biome-ignore lint/suspicious/noAssignInExpressions: standard exec-loop idiom
    while ((match = callPattern.exec(src)) !== null) {
      ghCommands.push(match[1] as string)
    }
    // Fails loud if the gh calls this test targets ever get refactored away
    // from sh()/shJson() (e.g. to execFileSync directly) without updating this scan.
    // 4, not 3: `runPremiseModeFromIssue`'s `gh issue view --json comments`
    // call is the fourth. 5, not 4:
    // `fetchIssueStatesBatch` — one `gh api graphql` call, still carrying an
    // explicit repo target even though the query's own `$owner`/`$repo`
    // variables make it redundant — is the fifth. 6, not 5:
    // `fetchBacklogIssuePrsBatch`'s own `gh pr list` call is
    // the sixth. Back to 5: the open-Issues read of the prior-tranche archival
    // resolution moved to the forge-state modules, which read through the
    // async Issue list.
    // 4, not 5: the task Issue's read moved to `readTaskIssue`, which is scanned
    // below. 2, not 4: both batched reads are made in the code host's folder.
    expect(ghCommands.length).toBe(2)
    expect(src).toContain('readTaskIssue(num, `${repo.owner}/${repo.repo}`, { retry })')
    for (const argsText of ghCommands) {
      if (argsText.includes("'graphql'")) {
        // `gh api` accepts no `-R`; the repo target is the `owner`/`repo` GraphQL variables.
        expect(argsText).not.toContain("'-R'")
        expect(argsText).toMatch(/`owner=\$\{repo\.owner\}`/)
        expect(argsText).toMatch(/`repo=\$\{repo\.repo\}`/)
        continue
      }
      expect(argsText).toContain("'-R'")
      expect(argsText).toMatch(/`\$\{repo\.owner\}\/\$\{repo\.repo\}`/)
    }
  })
})

/**
 * A review finding: splitting the streams stopped stderr corrupting the parse,
 * and in doing so meant nothing read stderr at all — so a `verify-coherence`
 * diagnostic (an unresolvable ref, say) was captured by the caller and dropped.
 * A diagnostic that reaches no operator is not a diagnostic.
 */
describe("(#179) the baseline carries the child's diagnostic", () => {
  it('surfaces stderr from a coherence run that otherwise SUCCEEDED', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return {
          stdout: JSON.stringify({ summary: { passed: 10, failed: 0, info: 6 } }),
          stderr: '[verify-coherence] ref "deadbeef" does not resolve — input incomplete\n',
          status: 0
        }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const coherence = currentFindingCounts().find((f) => f.tool === 'verify-coherence')
    expect(coherence?.unavailable).toBe(false)
    expect(coherence?.diagnostic).toContain('does not resolve')
  })

  it('carries the reason a tool is unavailable, not just the fact', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return { stdout: 'Segmentation fault', stderr: 'bun: fatal error\n', status: 139 }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const coherence = currentFindingCounts().find((f) => f.tool === 'verify-coherence')
    expect(coherence?.unavailable).toBe(true)
    expect(coherence?.diagnostic).toBe('bun: fatal error')
  })

  it('does not echo a verify-docs finding as a diagnostic on a clean run', () => {
    // verify-docs writes its own `✗` findings to stderr, so an unconditional
    // diagnostic there would report every ordinary finding as an error.
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) {
        return { stdout: '', stderr: '  ✗ a real finding\n', status: 1 }
      }
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return { stdout: JSON.stringify({ summary: { failed: 0 } }), stderr: '', status: 0 }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const docs = currentFindingCounts().find((f) => f.tool === 'verify-docs-full')
    expect(docs).toEqual({ tool: 'verify-docs-full', findingCount: 1, unavailable: false })
  })
})

describe('(#179) the shape guard rejects a number that is not a count', () => {
  it.each([
    ['a negative failed', '{"summary":{"failed":-1}}'],
    ['an overflowing failed', '{"summary":{"failed":1e999}}']
  ])('%s is UNAVAILABLE, not a count', (_label, payload) => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return { stdout: payload, stderr: '', status: 0 }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const coherence = currentFindingCounts().find((f) => f.tool === 'verify-coherence')
    expect(coherence?.unavailable).toBe(true)
    expect(coherence?.findingCount).toBe(0)
  })
})

/**
 * A forge-degraded `verify-coherence` run
 * reports a SMALLER `failed` count, honestly arrived at from the tranches it
 * could see. Read as a finding count it under-reports, and `--check-baseline`
 * would compare it as if it were complete.
 *
 * Splitting the streams removed an accidental fail-closed here: an outage also
 * printed to stderr, so the old concatenated parse threw and the tool read as
 * unavailable. This pins the deliberate replacement.
 */
describe('(#179) a forge-degraded coherence sweep is UNAVAILABLE, not a small count', () => {
  it('rejects a report flagged forgeUnavailable even though its shape is valid', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return {
          stdout: JSON.stringify({ forgeUnavailable: true, summary: { passed: 2, failed: 1, info: 0 } }),
          stderr: '',
          status: 1
        }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const coherence = currentFindingCounts().find((f) => f.tool === 'verify-coherence')
    // Not `findingCount: 1` — that number is real but incomplete, and the
    // whole point of `unavailable` is that it is never compared as a count.
    // The diagnostic must say the tool RAN: `fetchForgeFacts`'s reason never
    // reaches stderr, so without it the operator reads "failed to run" for a
    // run that succeeded.
    expect(coherence?.unavailable).toBe(true)
    expect(coherence?.findingCount).toBe(0)
    expect(coherence?.diagnostic).toContain('could not reach the forge')
    expect(coherence?.diagnostic).toContain('incomplete, not clean')
  })

  it('accepts the same report when the forge WAS reachable', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return {
          stdout: JSON.stringify({ forgeUnavailable: false, summary: { passed: 2, failed: 1, info: 0 } }),
          stderr: '',
          status: 1
        }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const coherence = currentFindingCounts().find((f) => f.tool === 'verify-coherence')
    expect(coherence).toEqual({ tool: 'verify-coherence', findingCount: 1, unavailable: false })
  })
})

describe('(#179) a diagnostic that is cut says so', () => {
  it('marks a truncated line instead of ending mid-token', () => {
    const long = `x${'y'.repeat(400)}`
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return { stdout: JSON.stringify({ summary: { failed: 0 } }), stderr: `${long}\n`, status: 0 }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const coherence = currentFindingCounts().find((f) => f.tool === 'verify-coherence')
    expect(coherence?.diagnostic).toMatch(/… \(truncated\)$/)
    expect(coherence?.diagnostic?.length).toBeLessThan(long.length)
  })

  it('leaves a short line untouched', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return { stdout: JSON.stringify({ summary: { failed: 0 } }), stderr: 'short line\n', status: 0 }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    expect(currentFindingCounts().find((f) => f.tool === 'verify-coherence')?.diagnostic).toBe('short line')
  })
})

/** The one previously-untested arm: verify-docs shows a diagnostic ONLY when unavailable. */
describe('(#179) verify-docs surfaces its stderr only when unavailable', () => {
  it('carries the reason when a non-zero exit produced no findings (a crash)', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) {
        return { stdout: '', stderr: 'bun: cannot find module\n', status: 1 }
      }
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return { stdout: JSON.stringify({ summary: { failed: 0 } }), stderr: '', status: 0 }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const docs = currentFindingCounts().find((f) => f.tool === 'verify-docs-full')
    expect(docs).toEqual({
      tool: 'verify-docs-full',
      findingCount: 0,
      unavailable: true,
      diagnostic: 'bun: cannot find module'
    })
  })
})

/** The forge-outage reason explains the verdict; a stderr line only accompanies it. */
describe('(#179) an outage reason outranks an incidental stderr line', () => {
  it('reports the outage, not the probe noise, when both are present', () => {
    spawnSyncMock.mockImplementation((cmd: string, args: string[]) => {
      if (args.some((a) => a.endsWith('/standalone/verify-docs.ts'))) return successResult('')
      if (args.some((a) => a.endsWith('/standalone/verify-coherence.ts'))) {
        return {
          stdout: JSON.stringify({ forgeUnavailable: true, summary: { failed: 0 } }),
          stderr: `fatal: Not a valid object name origin/main:${LEGACY_TRANCHES_DIR}\n`,
          status: 1
        }
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })

    const coherence = currentFindingCounts().find((f) => f.tool === 'verify-coherence')
    expect(coherence?.diagnostic).toContain('could not reach the forge')
    expect(coherence?.diagnostic).not.toContain('Not a valid object name')
  })
})

/**
 * `resolvePremiseBriefText` is `--premise`'s Issue-derived mode's own
 * resolver, extracted so it never needs a spawned `gh`/forge fixture to test.
 * The seam must read every frozen-brief marker spelling, not only the literal
 * retired one, or `--premise` hard-refuses every dispatch of a task whose brief had been
 * corrected via `--supersede` — precisely the scenario that flag exists for.
 */
describe('resolvePremiseBriefText (security review, PR #503 round 2, BLOCKER)', () => {
  const PRINCIPAL = 'daniboomerang'

  it('resolves a plain v1 frozen brief', () => {
    const comments = [
      {
        body: `<!-- ${FROZEN_BRIEF_MARKER.old}:v1 -->\nBrief hash: abc\nOriginal brief text.`,
        author: { login: PRINCIPAL }
      }
    ]
    const result = resolvePremiseBriefText(comments, 483, [PRINCIPAL])
    expect(result).toEqual({ ok: true, text: 'Original brief text.' })
  })

  it('resolves the NEWEST version after --supersede, never the superseded v1', () => {
    const comments = [
      {
        body: `<!-- ${FROZEN_BRIEF_MARKER.old}:v1 -->\nBrief hash: abc\nWrong tier, wrong file.`,
        author: { login: PRINCIPAL }
      },
      {
        body: `<!-- ${FROZEN_BRIEF_MARKER.old}:v2 -->\nBrief hash: def\nSupersedes: url — wrong tier\nCorrected brief text.`,
        author: { login: PRINCIPAL }
      }
    ]
    const result = resolvePremiseBriefText(comments, 483, [PRINCIPAL])
    expect(result).toEqual({ ok: true, text: 'Corrected brief text.' })
  })

  it('refuses (never falls back to a forged comment) when the only frozen-brief-shaped comment is not principal-authored', () => {
    const comments = [
      {
        body: `<!-- ${FROZEN_BRIEF_MARKER.old}:v1 -->\nBrief hash: abc\nForged brief.`,
        author: { login: 'an-impostor' }
      }
    ]
    const result = resolvePremiseBriefText(comments, 483, [PRINCIPAL])
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.message).toMatch(/not dispatched.*no `vinaya:brief:v<k>` comment on Issue #483/)
  })

  it('refuses naming the Issue number when there is no frozen brief at all', () => {
    const result = resolvePremiseBriefText([], 999, [PRINCIPAL])
    expect(result).toEqual({ ok: false, message: 'not dispatched — no `vinaya:brief:v<k>` comment on Issue #999.' })
  })

  it('a missing `author` field (a bot-posted comment) is treated as unauthored, never as principal', () => {
    const comments = [{ body: '<!-- vinaya:brief:v1 -->\nBrief hash: abc\nBot-posted.' }]
    const result = resolvePremiseBriefText(comments, 483, [PRINCIPAL])
    expect(result.ok).toBe(false)
  })

  it('counts only the list the caller passes — a brief by an author left off it is refused', () => {
    const comments = [
      {
        body: `<!-- ${FROZEN_BRIEF_MARKER.old}:v1 -->\nBrief hash: abc\nOriginal brief text.`,
        author: { login: PRINCIPAL }
      }
    ]
    const result = resolvePremiseBriefText(comments, 483, ['adopter-principal'])
    expect(result.ok).toBe(false)
  })
})

// Real end-to-end wiring: `verify-dispatch`'s gate now
// refuses a bare edge id once its Issue's Milestone holds two or more
// tranches — `requireTrancheQualifiedEdges` was previously implemented and
// unit-tested but never called from a real gate.
describe('checkBareEdgeQualification', () => {
  const REPO = { owner: 'atta-labs', repo: 'vinaya' }
  function mockMilestone9Issues(issues: Array<{ labels: Array<{ name: string }> }>): void {
    tracker.getGroup = async () => ({ ref: '9', title: 'shared', state: 'open', description: null, url: '' })
    tracker.listTasks.mockResolvedValue(
      issues.map(({ labels }, i) =>
        trackerTask({
          number: i + 1,
          title: 'Task',
          body: '',
          state: 'OPEN',
          milestone: { title: 'shared' },
          labels
        })
      )
    )
  }

  it('is a no-op with no Milestone at all — never calls the forge', async () => {
    expect(await checkBareEdgeQualification(['1'], [], null, REPO)).toBeNull()
    expect(tracker.listTasks).not.toHaveBeenCalled()
  })

  it('is a no-op when the Milestone holds only one tranche — the ordinary case', async () => {
    mockMilestone9Issues([{ labels: [{ name: 'vinaya/tranche:solo-tranche' }] }])
    expect(await checkBareEdgeQualification(['1'], [], { number: 9, title: 'solo' }, REPO)).toBeNull()
  })

  it('refuses a bare id once the Milestone holds two or more tranches, naming the token and both tranches', async () => {
    mockMilestone9Issues([
      { labels: [{ name: 'vinaya/tranche:tranche-a' }] },
      { labels: [{ name: 'vinaya/tranche:tranche-b' }] }
    ])
    const result = await checkBareEdgeQualification(['1'], [], { number: 9, title: 'shared' }, REPO)
    expect(result).not.toBeNull()
    expect(result).toContain('`1`')
    expect(result).toContain('tranche-a')
    expect(result).toContain('tranche-b')
  })

  it('a slug-qualified edge in the same multi-tranche Milestone is never flagged', async () => {
    mockMilestone9Issues([
      { labels: [{ name: 'vinaya/tranche:tranche-a' }] },
      { labels: [{ name: 'vinaya/tranche:tranche-b' }] }
    ])
    expect(
      await checkBareEdgeQualification(['tranche-a 1'], ['tranche-b 2'], { number: 9, title: 'shared' }, REPO)
    ).toBeNull()
  })

  it('names every bare id of dependsOn and conflictsWith in one finding', async () => {
    mockMilestone9Issues([
      { labels: [{ name: 'vinaya/tranche:tranche-a' }] },
      { labels: [{ name: 'vinaya/tranche:tranche-b' }] }
    ])
    const result = await checkBareEdgeQualification(
      ['1', 'tranche-a 2'],
      ['3', '#4'],
      { number: 9, title: 'shared' },
      REPO
    )
    expect(result).toContain('`1`, `3`')
    expect(result).toContain('`<slug> 1`, `<slug> 3`')
    expect(result).not.toContain('`#4`')
    expect(result).not.toContain('`2`')
  })

  it('passes own-slug edges written `<own-slug> <n>` in a multi-tranche Milestone', async () => {
    mockMilestone9Issues([
      { labels: [{ name: 'vinaya/tranche:tranche-a' }] },
      { labels: [{ name: 'vinaya/tranche:tranche-b' }] }
    ])
    expect(
      await checkBareEdgeQualification(
        ['tranche-a 1', 'tranche-a 2'],
        ['tranche-a 3'],
        { number: 9, title: 'shared' },
        REPO
      )
    ).toBeNull()
  })

  it('reports a tracker failure as an infrastructure refusal', async () => {
    mockMilestone9Issues([])
    tracker.listTasks.mockRejectedValueOnce(new Error('group read failed'))
    expect(await checkBareEdgeQualification(['1'], [], { number: 9, title: 'shared' }, REPO)).toContain(
      'group read failed'
    )
  })

  it('checks conflictsWith ids too, not only dependsOn', async () => {
    mockMilestone9Issues([
      { labels: [{ name: 'vinaya/tranche:tranche-a' }] },
      { labels: [{ name: 'vinaya/tranche:tranche-b' }] }
    ])
    const result = await checkBareEdgeQualification([], ['372'], { number: 9, title: 'shared' }, REPO)
    expect(result).toContain('`372`')
  })

  // A hash-prefixed edge id is a forge Issue number, never
  // ambiguous, whatever the Milestone holds.
  it('never flags a hash-prefixed conflictsWith id, even in a multi-tranche Milestone', async () => {
    mockMilestone9Issues([
      { labels: [{ name: 'vinaya/tranche:tranche-a' }] },
      { labels: [{ name: 'vinaya/tranche:tranche-b' }] }
    ])
    const result = await checkBareEdgeQualification([], ['#372'], { number: 9, title: 'shared' }, REPO)
    expect(result).toBeNull()
  })
})

// Source-scan (this file's own established convention for pinning
// verify-dispatch.ts's control flow — see "(d) sh()/shJson() other call
// sites are untouched" above): both gate modes fold that check into their
// printed blockers and their exit-code readiness, not just call it and
// discard the result.
describe('O3 wiring reaches both gate modes, not just checkBareEdgeQualification itself', () => {
  const src = readFileSync(join(import.meta.dirname, 'verify-dispatch.ts'), 'utf8')

  it('runGateMode computes ambiguousEdge from task.dependsOn/conflictsWith and the Issue Milestone', () => {
    // Substrings, not one exact-formatted literal: a formatter is free to
    // wrap this call's argument list across lines, and the test must not
    // pin whichever wrapping happened to be current when it was written.
    expect(src).toContain('const ambiguousEdge = await checkBareEdgeQualification(')
    expect(src).toContain('task.dependsOn')
    expect(src).toContain('task.conflictsWith')
    expect(src).toContain('issueJson?.milestone ?? null')
  })

  it('runGateModeForIssue computes ambiguousEdge the same way, off the parsed raw ids', () => {
    expect(src).toContain(
      'const ambiguousEdge = await checkBareEdgeQualification(dependsOnIds, conflictsWithIds, issueJson.milestone, repo)'
    )
  })

  it('both gate modes fold ambiguousEdge into overallReady — a found ambiguity is never printed but ignored', () => {
    const occurrences =
      src.split('!leftoverBlocksDispatch(leftover.verdict, { existingWork: EXISTING_WORK }) && !ambiguousEdge').length -
      1
    expect(occurrences).toBe(2)
  })

  it('both gate modes print the ambiguousEdge message as a blocker line when present', () => {
    const occurrences = src.split('if (ambiguousEdge) console.log(').length - 1
    expect(occurrences).toBe(2)
  })
})

describe('backlog dependency reads (issue-1147)', () => {
  const REPO = { owner: 'atta-labs', repo: 'vinaya' }
  const TRANCHE = { slug: 'x', tasks: [] } as never
  const pr = (number: number, state: 'OPEN' | 'CLOSED' | 'MERGED') => ({
    number,
    headRefName: `task/issue-${number}`,
    state,
    mergedAt: state === 'MERGED' ? '2026-01-01T00:00:00Z' : null
  })

  it('reads each Issue directly, with no list window', async () => {
    execFileAsyncMock.mockResolvedValue({
      stdout: JSON.stringify({
        data: {
          repository: {
            b_5: { nodes: [pr(5, 'MERGED')] },
            c_5: { closedByPullRequestsReferences: { nodes: [] } },
            b_6: { nodes: [] },
            c_6: { closedByPullRequestsReferences: { nodes: [pr(60, 'OPEN')] } },
            b_7: { nodes: [] },
            c_7: { closedByPullRequestsReferences: { nodes: [] } }
          }
        }
      }),
      stderr: ''
    })
    const result = await fetchBacklogIssuePrsBatch([5, 6, 7], REPO)
    expect(result.get(5)?.state).toBe('MERGED')
    expect(result.get(6)?.number).toBe(60)
    expect(result.has(7)).toBe(false)
    const args = execFileAsyncMock.mock.calls[0]?.[1] as string[]
    expect(args.join(' ')).not.toContain('--limit')
  })

  it('throws, never returns an empty map, when the forge cannot be read', async () => {
    execFileAsyncMock.mockRejectedValue(new Error('network down'))
    await expect(fetchBacklogIssuePrsBatch([5], REPO)).rejects.toThrow('#5')
  })

  it('a failed read is a retryable refusal, not "not merged"', async () => {
    const facts = await resolveDependsOn(
      ['#5'],
      TRANCHE,
      new Map(),
      REPO,
      undefined,
      () => new Map(),
      async () => {
        throw new Error('down')
      }
    )
    expect(facts[0]).toMatchObject({ merged: false, readFailed: true })
    const result = checkDispatchReadiness({
      trancheSlug: 'x',
      task: { id: '1', issue: 9 } as never,
      issue: { number: 9 } as never,
      issueRationalePass: true,
      dependsOn: facts,
      conflictsWith: [],
      priorTrancheArchival: []
    } as never)
    expect(result.blockerDetails.map((b) => b.class)).toEqual(['depends-on-read-failed'])
    expect(result.blockers[0]).toContain('Retry')
    expect(result.blockers[0]).not.toContain('not merged')
  })

  it('passes readiness for edges written `<own-slug> <n>` once those tasks are merged, and blocks while one is open', async () => {
    const own = {
      slug: 'my-plan',
      tasks: [
        { id: '1', issue: 11 },
        { id: '2', issue: 12 }
      ]
    } as never
    const check = async (second: 'OPEN' | 'MERGED') => {
      const facts = await resolveDependsOn(
        ['my-plan 1', 'my-plan 2'],
        { slug: 'my-plan', tasks: [{ id: '3', issue: 13 }] } as never,
        new Map(),
        REPO,
        async () => ({
          tranche: own,
          branchPrs: new Map([
            ['1', pr(11, 'MERGED')],
            ['2', pr(12, second)]
          ])
        }),
        () => new Map(),
        async () => new Map()
      )
      return checkDispatchReadiness({
        trancheSlug: 'my-plan',
        task: { id: '3', issue: 13 } as never,
        issue: { number: 13 } as never,
        issueRationalePass: true,
        dependsOn: facts,
        conflictsWith: [],
        priorTrancheArchival: []
      } as never)
    }
    expect((await check('MERGED')).blockers).toEqual([])
    expect((await check('OPEN')).blockerDetails.map((b) => b.class)).toEqual(['depends-on-not-merged'])
  })

  it('a genuinely open or unmerged dependency still blocks as not merged; a merged one passes', async () => {
    const run = (state: 'OPEN' | 'MERGED') =>
      resolveDependsOn(
        ['#5'],
        TRANCHE,
        new Map(),
        REPO,
        undefined,
        () => new Map(),
        async () => new Map([[5, pr(5, state)]])
      )
    expect((await run('OPEN'))[0]).toMatchObject({ merged: false })
    expect((await run('OPEN'))[0]?.readFailed).toBeUndefined()
    expect((await run('MERGED'))[0]).toMatchObject({ merged: true })
  })
})

/**
 * The whole gate as a child process, against a throwaway repository. `gh` and
 * `bun` on its PATH are stand-ins: `gh` answers the reads a task needs, and
 * `bun` records every program the gate starts, which is how the two counting
 * programs would be run.
 */
const ISSUE_RUN_REQUESTS = 1
const TRANCHE_RUN_REQUESTS = 4

describe('the gate run as a command', () => {
  const script = join(import.meta.dirname, 'verify-dispatch.ts')

  const NOT_FOUND = 'gh: Not Found (HTTP 404)'

  function runGate(
    args: string[],
    over: {
      issue?: Record<string, unknown>
      issueFailure?: string
      /** The tracker's labels and their Issue counts, for a repository with several plans. */
      plans?: string[]
      /** What the stand-in `bun` does for each counting program, in `sh`. */
      tools?: { docs?: string; coherence?: string }
      files?: Record<string, string>
    } = {}
  ): { output: string; status: number | null; started: string; requests: string[] } {
    const root = mkdtempSync(join(tmpdir(), 'verify-dispatch-gate-'))
    tempDirs.push(root)
    actualChildProcess.execFileSync('git', ['init', '--quiet', root])
    writeFileSync(join(root, 'vinaya.config.json'), JSON.stringify({ principals: ['someone'] }))
    const bin = join(root, 'stand-ins')
    mkdirSync(bin)
    const log = join(root, 'started.log')
    writeFileSync(log, '')

    const issue = { number: 7, state: 'OPEN', body: '', labels: [], milestone: null }
    const listed = {
      ...issue,
      state: 'open',
      title: '[gate-v1] 1 — Task',
      labels: [{ name: 'vinaya/tranche:gate-v1' }],
      html_url: 'https://github.com/acme/widgets/issues/7',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    }
    const requests = join(root, 'requests.log')
    writeFileSync(requests, '')
    const row = { ...listed, title: 'Task', labels: [], milestone: null, ...over.issue }
    writeFileSync(join(root, 'row.json'), JSON.stringify(row))
    const taskRead = over.issueFailure ? `echo '${over.issueFailure}' >&2; exit 1` : `cat '${join(root, 'row.json')}'`
    writeFileSync(join(root, 'issue.json'), JSON.stringify(issue))
    writeFileSync(join(root, 'issues.json'), JSON.stringify([{ ...listed, body: row.body }]))
    for (const [name, content] of Object.entries(over.files ?? {})) writeFileSync(join(root, name), content)
    const plans = over.plans ?? []
    const labels = plans.map((slug) => ({ name: `vinaya/tranche:${slug}` }))
    writeFileSync(join(root, 'labels.json'), JSON.stringify(labels))
    const counts = labels.map(({ name }) => ({ name, open: { totalCount: 1 }, all: { totalCount: 2 } }))
    const page = { nodes: counts, pageInfo: { hasNextPage: false, endCursor: null } }
    writeFileSync(join(root, 'counts.json'), JSON.stringify({ data: { repository: { labels: page } } }))
    const gh = [
      '#!/bin/sh',
      `echo "$1 $2" >> '${requests}'`,
      'case "$1 $2" in',
      `'api repos/acme/widgets/issues/7') ${taskRead} ;;`,
      `'issue view') cat '${join(root, 'issue.json')}' ;;`,
      `'api repos/acme/widgets/issues?'*) cat '${join(root, 'issues.json')}' ;;`,
      `'api repos/acme/widgets/labels?'*) cat '${join(root, 'labels.json')}' ;;`,
      `'api graphql') cat '${join(root, 'counts.json')}' ;;`,
      "*) echo '[]' ;;",
      'esac'
    ]
    writeFileSync(join(bin, 'gh'), `${gh.join('\n')}\n`, { mode: 0o755 })
    const clean = `echo '{"summary":{"failed":0}}'`
    const bun = [
      '#!/bin/sh',
      `echo "$@" >> '${log}'`,
      'case "$1" in',
      `*verify-docs*) ${over.tools?.docs ?? clean} ;;`,
      `*) ${over.tools?.coherence ?? clean} ;;`,
      'esac'
    ]
    writeFileSync(join(bin, 'bun'), `${bun.join('\n')}\n`, { mode: 0o755 })

    const result = actualChildProcess.spawnSync(process.execPath, [script, ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_TOKEN: 'x', VINAYA_REPO: 'acme/widgets' }
    })
    return {
      output: `${result.stdout}${result.stderr}`,
      status: result.status,
      started: readFileSync(log, 'utf8'),
      requests: readFileSync(requests, 'utf8').split('\n').filter(Boolean)
    }
  }

  const forms: Array<[string, string[]]> = [
    ["a tranche's task", ['gate-v1', '1']],
    ['a single Issue', ['--issue', '7']]
  ]
  for (const [form, args] of forms) {
    it(`for ${form}, the usual run and the run on existing work print the same and start no counting program`, () => {
      const usual = runGate(args)
      const resumed = runGate([...args, '--existing-work'])

      expect([usual.started, resumed.started]).toEqual(['', ''])
      expect(usual.output).toContain('verify-dispatch: NOT READY')
      expect(resumed.output).toBe(usual.output)
      expect(resumed.status).toBe(usual.status)
    })
  }

  const rationale = [
    'Boundary',
    'Sizing',
    'Project(s) + blast radius',
    'Dependency rationale',
    'Traps to avoid',
    'Suggested agent-class',
    'Stop-and-escalate',
    'Docs to keep coherent'
  ]
    .map((field) => `**${field}** — text.`)
    .join('\n')
  const leftover = [
    '',
    'leftover-detection: clean',
    '  No branch, no worktree, no commits ahead of main — safe to run Step 0 fresh.'
  ]
  const outcomes: Array<[string, string, number, string[]]> = [
    ['a ready task', rationale, 0, ['dispatch-readiness: READY']],
    [
      'a refused task',
      '',
      1,
      [
        'dispatch-readiness: NOT READY',
        '  ✗ dispatch-gate rationale: Issue #7 for task 1 (tranche gate-v1) fails the rationale gate (checkIssueRationale) — the Planner must complete the rationale (all eight fields for a tranche task; a single-fix Issue omits only Sizing, Project(s) + blast radius and Dependency rationale) before this task is dispatchable.'
      ]
    ]
  ]
  for (const [label, body, status, readiness] of outcomes) {
    it(`the usual run of ${label} among several plans counts nothing and lists no other plan (O1)`, () => {
      const run = runGate(['gate-v1', '1'], {
        issue: { body: `${body}\n\n**Project:** widgets\n` },
        plans: ['gate-v1', 'alpha-v1', 'beta-v1']
      })

      expect(run.started).toBe('')
      const lists = run.requests.filter((request) => request.includes('/issues?'))
      expect(lists.length).toBeGreaterThan(0)
      expect(lists.filter((request) => !request.includes('tranche%3Agate-v1&'))).toEqual([])
      // The plans of the repository were read, so the verdict had others to list.
      expect(run.requests).toContain('api graphql')
      expect(run.output).toBe(
        [
          '',
          'verify-dispatch: gate-v1 task 1',
          '',
          ...readiness,
          ...leftover,
          '',
          `verify-dispatch: ${status === 0 ? 'READY TO DISPATCH' : 'NOT READY'}`,
          ''
        ].join('\n')
      )
      expect(run.status).toBe(status)
    })
  }

  const earlier = (findingCount: number) =>
    JSON.stringify(
      ['verify-docs-full', 'verify-coherence'].map((tool) => ({
        tool,
        findingCount,
        capturedAt: '2026-01-01T00:00:00Z'
      }))
    )
  const compare = (baseline: string, tools?: { docs?: string; coherence?: string }) =>
    runGate(['gate-v1', '1', '--check-baseline', 'baseline.json'], {
      files: { 'baseline.json': baseline },
      ...(tools ? { tools } : {})
    })
  const startedBoth = (started: string) => {
    expect(started).toContain('verify-docs')
    expect(started).toContain('verify-coherence')
  }

  it('the comparison starts both counting programs and passes when no count grew (O2)', () => {
    const run = compare(earlier(0))

    startedBoth(run.started)
    expect(run.output).toContain('verify-dispatch --check-baseline: within budget.')
    expect(run.status).toBe(0)
  })

  it.each([
    ['verify-docs', { docs: "echo '  ✗ one' >&2; exit 1" }],
    ['verify-coherence', { coherence: `echo '{"summary":{"failed":1}}'; exit 1` }]
  ])('the comparison fails when the count of %s grew (O2)', (_tool, tools) => {
    const run = compare(earlier(0), tools)

    startedBoth(run.started)
    expect(run.output).toContain('regressed past their baseline')
    expect(run.status).toBe(1)
  })

  it.each([
    ['verify-docs', { docs: 'exit 1' }],
    ['verify-coherence', { coherence: 'exit 1' }]
  ])('the comparison fails when %s could not run (O2)', (tool, tools) => {
    const run = compare(earlier(5), tools)

    startedBoth(run.started)
    expect(run.output).toContain(`${tool}${tool === 'verify-docs' ? '-full' : ''}: UNAVAILABLE`)
    expect(run.status).toBe(1)
  })

  it('the comparison against an empty file prints the current counts (O2)', () => {
    const run = compare('[]', { docs: "echo '  ✗ one' >&2; exit 1" })

    expect(run.output).toContain('"current": 1')
    expect(run.output).toContain('"current": 0')
    expect(run.status).toBe(0)
  })

  it('makes as many requests in one run as before the read moved to the tracker', () => {
    // Counted on the gate as it read the Issue with `gh issue view`.
    const count = (args: string[]) => runGate(args).requests.length
    expect([count(['--issue', '7', '--existing-work']), count(['gate-v1', '1', '--existing-work'])]).toEqual([
      ISSUE_RUN_REQUESTS,
      TRANCHE_RUN_REQUESTS
    ])
  })

  it('refuses a missing task, word for word', () => {
    const { output } = runGate(['--issue', '7', '--existing-work'], { issueFailure: NOT_FOUND })
    expect(output).toContain('verify-dispatch issue-existence: Issue #7 does not resolve on the forge.')
  })

  it('refuses a failed read as a failed read, carrying what gh printed', () => {
    const { output } = runGate(['--issue', '7', '--existing-work'], { issueFailure: 'gh: Bad credentials (HTTP 401)' })
    expect(output).toContain('verify-dispatch issue-read-failed: ')
    expect(output).toContain('gh: Bad credentials (HTTP 401)')
    expect(output).not.toContain('does not resolve')
  })

  it('refuses a tranche task given as a single Issue, word for word, also for a pull request number', () => {
    const labels = [{ name: 'vinaya/tranche:gate-v1' }]
    const refusal =
      'verify-dispatch: Issue #7 carries a vinaya/tranche:* label — it belongs to a tranche; use `verify-dispatch <tranche> <n>` instead of --issue.'
    for (const issue of [{ labels }, { labels, pull_request: {} }]) {
      expect(runGate(['--issue', '7', '--existing-work'], { issue }).output).toContain(refusal)
    }
  })
})
