import { parseTokensLines } from '../../tools/pr-report/tokens/parse-token-report'
import type { MeteringCapability } from '@harness/kernel/adapters/agents/claude-code/claude-code-transcript'
import { spawnSyncBudgeted } from '@harness/kernel/conformance/unit/process-fixture.js'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary'
import type { ArchiveDeps } from './archive.js'
import { ARCHIVIST_WORKFLOW_PATH, buildInitOps } from '../../integration/artifacts.js'
import { PrincipalsUnresolvedError } from '../../integration/config/compose.js'
import { milestoneCloseDecision } from '../archivist/milestone-close-hold.js'
import { trancheLabel } from '../../tools/task-contract/forge/labels'
import { createMemoryTracker, type MemoryTrackerOptions } from '@harness/kernel/adapters/tracker/memory-tracker'
import type { Task, Tracker } from '@harness/kernel/adapters/tracker/tracker'
import {
  appendRetrospectiveSection,
  archiveTracker,
  fetchMilestoneIssueStates,
  fetchTrancheIssuesByLabel,
  hasRetrospectiveSection,
  isArchivedMilestone,
  renderArchiveTokensLine,
  renderRetrospectiveSection,
  resolveTaskMilestone,
  retrospectiveForTranche,
  runArchive,
  runArchiveTranche,
  runArchiveTranches,
  trancheArchivalStatus
} from './archive.js'

const INCAPABLE: MeteringCapability = {
  capable: false,
  reason: 'no-transcript-resolved',
  detail: 'test default — no transcript pointer set up'
}

it('the generated archive step resolves the default branch Log address on a CI host', () => {
  const anchor = 'https://default.example'
  const workflow = buildInitOps({
    owner: 'acme',
    repo: 'widget',
    hookDir: '.vinaya/hooks',
    selfHost: null,
    ciSetup: null,
    agents: new Set()
  }).find((op) => op.kind === 'create-file' && op.path === ARCHIVIST_WORKFLOW_PATH)
  if (workflow?.kind !== 'create-file') throw new Error('missing generated archivist workflow')
  const { jobs } = parse(workflow.content) as {
    jobs: { 'post-merge': { steps: { name?: string; env?: Record<string, string> }[] } }
  }
  const stepEnv = jobs['post-merge'].steps.find((step) => step.name === 'Run vinaya-archive')?.env
  if (!stepEnv) throw new Error('missing archive step environment')
  const secrets: Record<string, string> = { GITHUB_TOKEN: 'forge-token', VINAYA_LOG_TOKEN: 'log-token' }
  const env = Object.fromEntries(
    Object.entries(stepEnv).map(([key, value]) => {
      const secret = /^\$\{\{ secrets\.(\w+) \}\}$/.exec(value)?.[1]
      return [key, secret === undefined ? value : (secrets[secret] ?? '')]
    })
  )

  const dir = mkdtempSync(join(tmpdir(), 'vinaya-archive-log-'))
  try {
    const config = {
      logs: {
        otlp: {
          url: anchor,
          // biome-ignore lint/suspicious/noTemplateCurlyInString: a settings reference resolved by the address rule
          headers: { authorization: 'Bearer ${VINAYA_LOG_TOKEN}' }
        }
      }
    }
    const encoded = Buffer.from(JSON.stringify(config)).toString('base64')
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
[ "$GH_TOKEN" = forge-token ] && [ "$*" = 'api repos/acme/widget/contents/vinaya.config.json --jq .content' ] || exit 1
echo '${encoded}'
`,
      { mode: 0o755 }
    )
    const logSink = join(import.meta.dir, '../../../../kernel/log/log-sink.ts')
    const compose = join(import.meta.dir, '../../integration/config/compose.ts')
    const provider = join(import.meta.dir, '../../../../kernel/config/loader/config-provider.ts')
    const resolveAddress = (stepEnv: NodeJS.ProcessEnv) => {
      const result = spawnSyncBudgeted(
        process.execPath,
        [
          '--eval',
          `import { resolveProcessOtlpAddress } from ${JSON.stringify(logSink)}
           import ${JSON.stringify(compose)}
           import { loadSettings } from ${JSON.stringify(provider)}
           console.log(JSON.stringify(await resolveProcessOtlpAddress({ readSettings: loadSettings, env: () => process.env })))`
        ],
        {
          cwd: dir,
          encoding: 'utf8',
          env: {
            HOME: dir,
            PATH: `${dir}:/usr/bin:/bin`,
            GITHUB_ACTIONS: 'true',
            GITHUB_REPOSITORY: 'acme/widget',
            ...stepEnv
          }
        }
      )
      expect(result.status, result.stderr).toBe(0)
      expect(result.stderr).toBe('')
      return JSON.parse(result.stdout)
    }

    expect(resolveAddress(env)).toEqual({
      kind: 'address',
      url: anchor,
      headers: { authorization: 'Bearer log-token' }
    })
    delete env.VINAYA_UNATTENDED
    expect(resolveAddress(env)).toEqual({ kind: 'none', reason: 'default branch settings unavailable' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Runs `fn` with `process.stdout.write` captured, returning what it printed and its exit code. */
async function runCaptured(fn: () => Promise<number>): Promise<{ exit: number; stdout: string }> {
  const original = process.stdout.write.bind(process.stdout)
  let stdout = ''
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof process.stdout.write
  try {
    return { exit: await fn(), stdout }
  } finally {
    process.stdout.write = original
  }
}

function archiveDeps(overrides: Partial<ArchiveDeps> = {}): ArchiveDeps {
  return {
    detectRepo: async () => ({ repoRoot: '/tmp/does-not-matter', owner: 'acme', repo: 'widget' }),
    meteringCapability: () => INCAPABLE,
    // The real GitHub tracker, over whatever `gh` a test places first on the path.
    tracker: archiveTracker,
    // A declared tranche nothing has been cut for yet — the default a test
    // that declares no lifecycles at all should see.
    trancheLifecycle: async () => 'planned',
    principalAllowlist: () => ['principal'],
    // No Log readable — the forge's archivist case.
    collectLog: async () => ({ readable: false, summaries: [] }),
    resolveLogAddress: async () => ({ kind: 'address', url: 'https://collector.example' }),
    // Recording off — the case of a repository with no Log configured.
    recorder: () => ({ handle: () => undefined, drain: async () => {} }),
    wait: async () => {},
    ...overrides
  }
}

describe('vinaya archive — pre-flight', () => {
  it('refuses when not a git repository', async () => {
    const exit = await runArchive([], archiveDeps({ detectRepo: async () => null }))
    expect(exit).toBe(1)
  })

  it('refuses when no GitHub owner/repo can be resolved from `origin`', async () => {
    const exit = await runArchive(
      [],
      archiveDeps({ detectRepo: async () => ({ repoRoot: '/tmp/does-not-matter', owner: '', repo: '' }) })
    )
    expect(exit).toBe(1)
  })
})

// vinaya-token-determinism-v1 task 6 (#273) — the Archivist's own `Tokens: …`
// row in the provenance comment it already posts.
describe('renderArchiveTokensLine', () => {
  it('capable, real figures — a parseable `Tokens: …` line', () => {
    const capability: MeteringCapability = {
      capable: true,
      transcriptPath: '/tmp/real.jsonl',
      summary: {
        components: { inputTokens: 100, outputTokens: 50, cacheCreationInputTokens: 10, cacheReadInputTokens: 5 },
        model: 'claude-sonnet-5',
        messageCount: 3
      }
    }
    const result = renderArchiveTokensLine(capability, '6: archive', 'Archivist')
    expect(result.dangling).toBeNull()
    expect(result.line).toBe('Tokens: 6: archive — Archivist — claude-sonnet-5 — 115/50/—')
    expect(parseTokensLines(result.line as string)).toHaveLength(1)
  })

  it('incapable host — posts the sanctioned all-`—` line, never degrades', () => {
    const result = renderArchiveTokensLine(INCAPABLE, '6: archive', 'Archivist')
    expect(result.dangling).toBeNull()
    expect(result.line).toBe('Tokens: 6: archive — Archivist — — — —')
  })

  it('capable but zero totals — omits the line and flags it DANGLING, never a refusal', () => {
    const capability: MeteringCapability = {
      capable: true,
      transcriptPath: '/tmp/empty-usage.jsonl',
      summary: {
        components: { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 },
        model: 'claude-sonnet-5',
        messageCount: 2
      }
    }
    const result = renderArchiveTokensLine(capability, '6: archive', 'Archivist')
    expect(result.line).toBeNull()
    expect(result.dangling).toMatch(/summarized to zero/)
  })
})

// Fakes `gh` as a tiny script placed ahead of the real one on `$PATH` —
// `detect.test.ts`'s own top comment records why `mock.module('node:child_process', ...)`
// is rejected repo-wide (a bun-process-wide binding race across every command
// module that imports `execFileSync`): this is the sanctioned alternative,
// deterministic per test and unable to leak into another test file's real
// subprocess calls.
type BriefComment = { body: string; url: string; author: { login: string } }

function withFakeGh<T>(
  prView: unknown,
  fn: (calls: () => string[], postedBody: () => string | null) => Promise<T>,
  // The answer to `gh issue view --json comments`: a comments payload, or
  // `'fail'` for a read that exits non-zero.
  issueComments: unknown[] | 'fail' = [],
  // The pull requests the merge commit belongs to, and the labels of the Issue a pull request closes.
  forge: { associated?: unknown[]; labels?: string[] } = {}
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-archive-fakegh-'))
  const logPath = join(dir, 'calls.log')
  const prViewPath = join(dir, 'pr-view.json')
  const postedPath = join(dir, 'posted.txt')
  writeFileSync(prViewPath, JSON.stringify(prView))
  writeFileSync(logPath, '')
  const commentsPath = join(dir, 'issue-comments.json')
  const restComments = (issueComments === 'fail' ? [] : (issueComments as BriefComment[])).map((c) => ({
    body: c.body,
    html_url: c.url,
    user: c.author,
    created_at: '2026-01-01T00:00:00Z'
  }))
  writeFileSync(commentsPath, JSON.stringify(restComments))
  const commentsAnswer = issueComments === 'fail' ? 'exit 1' : `cat "${commentsPath}"`
  const associatedPath = join(dir, 'associated.json')
  writeFileSync(associatedPath, JSON.stringify(forge.associated ?? [{ number: 42 }]))
  const labels = JSON.stringify((forge.labels ?? []).map((name) => ({ name })))
  const row = (state: string) =>
    `{"number":'"$n"',"html_url":"https://github.com/acme/widget/issues/'"$n"'","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z","title":"t","body":"","state":"${state}","user":{"login":"principal"},"labels":${labels}}`
  const script = `#!/usr/bin/env bash
echo "$*" >> "${logPath}"
case "$*" in
  "api -X PATCH repos/acme/widget/issues/"*)
    n="\${4##*/}"
    touch "${dir}/closed-$n"
    echo '${row('closed')}'
    ;;
  "api repos/acme/widget/issues/"*"/comments?"*) ${commentsAnswer} ;;
  "api repos/acme/widget/issues/"*)
    n="\${2##*/}"
    if [ -f "${dir}/closed-$n" ]; then echo '${row('closed')}'; else echo '${row('open')}'; fi
    ;;
  "api "*)
    cat "${associatedPath}"
    ;;
  "pr view"*)
    cat "${prViewPath}"
    ;;
  "pr comment"*)
    cat > "${postedPath}"
    ;;
  "pr list"*) echo '[]' ;;
  *)
    exit 1
    ;;
esac
`
  const ghPath = join(dir, 'gh')
  writeFileSync(ghPath, script)
  chmodSync(ghPath, 0o755)
  const originalPath = process.env.PATH
  process.env.PATH = `${dir}:${originalPath}`
  return fn(
    () =>
      readFileSync(logPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
    () => {
      try {
        return readFileSync(postedPath, 'utf8')
      } catch {
        return null
      }
    }
  ).finally(() => {
    process.env.PATH = originalPath
    rmSync(dir, { recursive: true, force: true })
  })
}

/** Whether a logged `gh` call closes a task. */
const isClose = (call: string) => call.startsWith('api -X PATCH repos/acme/widget/issues/')

const PR_WITH_PROVENANCE = {
  number: 42,
  headRefName: 'task/fake-tranche/6',
  body: 'Closes #99\n\n**Tier:** 1',
  mergedAt: '2026-01-01T00:00:00Z',
  comments: [{ body: '### Vinaya provenance — task 6 (tranche fake-tranche)\n- Issue:        #99  (closed by merge)' }]
}

const PR_WITHOUT_PROVENANCE = { ...PR_WITH_PROVENANCE, comments: [] as { body: string }[] }

describe('vinaya archive — provenance posting (fake `gh` on PATH)', () => {
  it('idempotent re-run: posts nothing new, and the new token logic never even runs', async () => {
    let meteringCalled = false
    await withFakeGh(PR_WITH_PROVENANCE, async (calls) => {
      const exit = await runArchive(
        ['--merge-sha=deadbeef'],
        archiveDeps({
          meteringCapability: () => {
            meteringCalled = true
            return INCAPABLE
          }
        })
      )
      expect(exit).toBe(0)
      expect(calls().some((c) => c.startsWith('pr comment'))).toBe(false)
      expect(calls().some(isClose)).toBe(false)
    })
    expect(meteringCalled).toBe(false)
  })

  it('first-time post, incapable host: the posted comment carries the sanctioned all-`—` Tokens line', async () => {
    await withFakeGh(PR_WITHOUT_PROVENANCE, async (_calls, postedBody) => {
      const exit = await runArchive(['--merge-sha=deadbeef'], archiveDeps())
      expect(exit).toBe(0)
      expect(postedBody()).toContain('Tokens: 6: archive — Archivist — — — —')
    })
  })

  it('capable-but-empty: still posts provenance and still closes the Issue — only the Tokens line degrades to DANGLING', async () => {
    // Refusing the whole post here would leave the merged PR with no
    // provenance comment and the Issue still open — collateral damage to a
    // duty this feature has nothing to do with, over one missing token row.
    // That trade-off is a Principal-only call, so the archive never forces it.
    const emptyCapability: MeteringCapability = {
      capable: true,
      transcriptPath: '/tmp/fake.jsonl',
      summary: {
        components: { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 },
        model: 'claude-sonnet-5',
        messageCount: 1
      }
    }
    await withFakeGh(PR_WITHOUT_PROVENANCE, async (calls, postedBody) => {
      const exit = await runArchive(
        ['--merge-sha=deadbeef'],
        archiveDeps({ meteringCapability: () => emptyCapability })
      )
      expect(exit).toBe(0)
      const body = postedBody()
      expect(body).not.toBeNull()
      expect(body).not.toContain('Tokens: 6: archive')
      expect(body).toContain('DANGLING (tokens): Archivist Tokens: line omitted')
      expect(calls().some((c) => c.startsWith('pr comment'))).toBe(true)
      expect(calls().some(isClose)).toBe(true)
    })
  })
})

// rings.ring2_asyncAudits means what it says (issue-545, O2): `true`/absent
// RUNS the async audits, so the Archivist's real work runs. `false` is the
// opt-OUT that skips it.
describe('vinaya archive — rings.ring2_asyncAudits', () => {
  let cwd: string
  let originalCwd: string

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'vinaya-archive-ring2-test-'))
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

  it('`false` skips real work entirely — never even calls detectRepo', async () => {
    writeConfig({ rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: false } })
    let detectRepoCalled = false
    const exit = await runArchive(
      [],
      archiveDeps({
        detectRepo: async () => {
          detectRepoCalled = true
          return { repoRoot: cwd, owner: 'acme', repo: 'widget' }
        }
      })
    )
    expect(exit).toBe(0)
    expect(detectRepoCalled).toBe(false)
  })

  it('`true` is a no-op — real work still runs (fails pre-flight the same as before the flag existed)', async () => {
    writeConfig({ rings: { ring1_forgeWriteInterception: true, ring2_asyncAudits: true } })
    const exit = await runArchive([], archiveDeps({ detectRepo: async () => null }))
    expect(exit).toBe(1)
  })
})

describe('vinaya archive tranche — pre-flight', () => {
  it('refuses with no slug argument', async () => {
    const exit = await runArchiveTranche([], archiveDeps())
    expect(exit).toBe(2)
  })

  it('refuses when not a git repository', async () => {
    const exit = await runArchiveTranche(['some-tranche'], archiveDeps({ detectRepo: async () => null }))
    expect(exit).toBe(1)
  })

  it('refuses when no GitHub owner/repo can be resolved from `origin`', async () => {
    const exit = await runArchiveTranche(
      ['some-tranche'],
      archiveDeps({ detectRepo: async () => ({ repoRoot: '/tmp/does-not-matter', owner: '', repo: '' }) })
    )
    expect(exit).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// vinaya-milestone-model-v1 task 1 — `trancheArchivalStatus` is the pure
// derivation `runArchiveTranche` now runs on: "is this tranche done" from its
// OWN `vinaya/tranche:<slug>`-labeled Issues, never from a Milestone's
// `?milestone=<number>` Issue listing (which would have returned every
// sibling tranche's Issues too, once one Milestone can hold several).
// ---------------------------------------------------------------------------

function issueRef(
  state: 'OPEN' | 'CLOSED',
  number = 1,
  title = 'a task',
  milestone: { number: number; title: string } | null = null
): { number: number; title: string; state: 'OPEN' | 'CLOSED'; milestone: { number: number; title: string } | null } {
  return { number, title, state, milestone }
}

describe('trancheArchivalStatus', () => {
  it('no-tranche — zero Issues carry the label', () => {
    expect(trancheArchivalStatus([])).toEqual({ kind: 'no-tranche' })
  })

  it('open — at least one Issue is still open, and every open one is named', () => {
    const open1 = issueRef('OPEN', 10, 'first open task')
    const open2 = issueRef('OPEN', 11, 'second open task')
    const closed = issueRef('CLOSED', 12, 'a closed task')

    expect(trancheArchivalStatus([closed, open1, open2])).toEqual({
      kind: 'open',
      openIssues: [open1, open2]
    })
  })

  it('complete — every Issue is closed', () => {
    expect(trancheArchivalStatus([issueRef('CLOSED'), issueRef('CLOSED', 2)])).toEqual({ kind: 'complete' })
  })

  it('never reads a sibling tranche — only the Issues it is handed, regardless of any shared Milestone', () => {
    // The whole point of moving off `?milestone=<number>`: this function has
    // no Milestone concept at all, so it structurally cannot see another
    // tranche's Issues the way the old query did.
    const onlyThisTranchesIssues = [issueRef('CLOSED', 1), issueRef('CLOSED', 2)]
    expect(trancheArchivalStatus(onlyThisTranchesIssues)).toEqual({ kind: 'complete' })
  })
})

/**
 * Fakes `gh api repos/<repo>/issues?...` as a paginated REST endpoint —
 * one JSON file per page under `dir`, keyed by the `page=<n>` value in the
 * invoked URL, mirroring `withFakeGh`'s PATH-injection technique above but
 * shaped for a multi-page walk rather than a single canned response.
 */
function withPaginatedFakeGh<T>(pages: unknown[][], fn: (calls: () => string[]) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-archive-paginated-fakegh-'))
  const logPath = join(dir, 'calls.log')
  writeFileSync(logPath, '')
  pages.forEach((page, i) => {
    writeFileSync(join(dir, `page-${i + 1}.json`), JSON.stringify(page))
  })
  const script = `#!/usr/bin/env bash
echo "$*" >> "${logPath}"
url="$2"
# Split on '&'/'?' so the exact "page=" segment is matched — a plain
# substring grep for "page=" also matches "per_page=", GitHub's own
# page-SIZE parameter this same query string always carries.
page=$(echo "$url" | tr '&?' '\\n\\n' | grep '^page=' | cut -d= -f2)
file="${dir}/page-$page.json"
if [ -f "$file" ]; then
  cat "$file"
else
  echo '[]'
fi
`
  const ghPath = join(dir, 'gh')
  writeFileSync(ghPath, script)
  chmodSync(ghPath, 0o755)
  const originalPath = process.env.PATH
  process.env.PATH = `${dir}:${originalPath}`
  return Promise.resolve(
    fn(() =>
      readFileSync(logPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    )
  ).finally(() => {
    process.env.PATH = originalPath
    rmSync(dir, { recursive: true, force: true })
  })
}

const PAGED_LABEL = 'vinaya/tranche:paged'

function restIssue(number: number, state: 'open' | 'closed', pullRequest = false) {
  return {
    number,
    html_url: `https://github.com/acme/widget/issues/${number}`,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    title: `task ${number}`,
    state,
    labels: [{ name: PAGED_LABEL }],
    milestone: null as { number: number; title: string } | null,
    ...(pullRequest ? { pull_request: {} } : {})
  }
}

const fetchPaged = () => fetchTrancheIssuesByLabel(archiveTracker('acme/widget'), PAGED_LABEL)

describe('fetchTrancheIssuesByLabel — pagination (task 4)', () => {
  it('walks every page of a Milestone with 250 Issues, never truncating at the first 100-item page', async () => {
    // 250 Issues split across three REST pages (100, 100, 50) — the exact
    // shape a single `per_page=100` call used to drop everything past.
    const page1 = Array.from({ length: 100 }, (_, i) => restIssue(i + 1, 'closed'))
    const page2 = Array.from({ length: 100 }, (_, i) => restIssue(i + 101, 'closed'))
    // The 250th Issue is open — proves the tail past two full pages is
    // actually read, not merely counted.
    const page3 = [...Array.from({ length: 49 }, (_, i) => restIssue(i + 201, 'closed')), restIssue(250, 'open')]
    const issues = await withPaginatedFakeGh([page1, page2, page3], fetchPaged)
    expect(issues).toHaveLength(250)
    expect(issues.filter((i) => i.state === 'OPEN')).toHaveLength(1)
    expect(issues.find((i) => i.number === 250)?.state).toBe('OPEN')
  })

  it('excludes pull requests carrying the same label — the REST endpoint returns both', async () => {
    const page1 = [restIssue(1, 'closed'), restIssue(2, 'open', true)]
    const issues = await withPaginatedFakeGh([page1], fetchPaged)
    expect(issues).toEqual([{ number: 1, title: 'task 1', state: 'CLOSED', milestone: null }])
  })

  it('stops at the first short page rather than requesting a page beyond the last one', async () => {
    const page1 = [restIssue(1, 'closed'), restIssue(2, 'closed')]
    const issues = await withPaginatedFakeGh([page1], async (calls) => {
      const result = await fetchPaged()
      expect(calls().filter((c) => /[&?]page=2/.test(c))).toHaveLength(0)
      return result
    })
    expect(issues).toHaveLength(2)
  })

  it("maps each REST issue's own milestone into the returned ref, or null when unattached", async () => {
    const page1 = [{ ...restIssue(1, 'open'), milestone: { number: 9, title: 'Beta' } }, restIssue(2, 'closed')]
    const issues = await withPaginatedFakeGh([page1], fetchPaged)
    expect(issues.find((i) => i.number === 1)?.milestone).toEqual({ number: 9, title: 'Beta' })
    expect(issues.find((i) => i.number === 2)?.milestone).toBeNull()
  })
})

describe('fetchMilestoneIssueStates — pagination (O4)', () => {
  const held = (number: number, state: 'open' | 'closed') => ({
    ...restIssue(number, state),
    milestone: { number: 15, title: 'Held' }
  })
  const states = () => fetchMilestoneIssueStates(archiveTracker('acme/widget'), 15)

  it('walks every page of a Milestone with 250 Issues, never truncating at the first 100', async () => {
    const pages = [
      Array.from({ length: 100 }, (_, i) => held(i + 1, 'closed')),
      Array.from({ length: 100 }, (_, i) => held(i + 101, 'closed')),
      [...Array.from({ length: 49 }, (_, i) => held(i + 201, 'closed')), held(250, 'open')]
    ]
    const result = await withPaginatedFakeGh(pages, states)
    expect(result).toHaveLength(250)
    expect(result.filter((i) => i.state === 'OPEN')).toHaveLength(1)
    expect(result.at(-1)?.state).toBe('OPEN')
  })

  it('stops at the first short page', async () => {
    const result = await withPaginatedFakeGh([[held(1, 'closed'), held(2, 'closed')]], async (calls) => {
      const read = await states()
      expect(calls()).toHaveLength(1)
      return read
    })
    expect(result).toHaveLength(2)
  })
})

// The retrospective `archive tranche` appends to the Milestone description
// once a tranche is complete.
const SUMMARY_RUN = (issue: number, rounds: number): RunSummary =>
  ({
    runId: { known: true, value: `run-${issue}` },
    traceId: `trace-${issue}`,
    workRef: { known: true, value: String(issue) },
    workGroup: { known: true, value: 'my-tranche' },
    startedAt: { known: true, value: '2026-12-01T00:00:00.000Z' },
    endedAt: { known: true, value: '2026-12-01T01:00:00.000Z' },
    rounds: { known: true, value: rounds },
    checks: { known: false, reason: 'none' },
    notPassed: []
  }) as unknown as RunSummary

describe('renderRetrospectiveSection', () => {
  it('keeps the Tasks and Merged PRs lines and takes rounds from run summaries, not round markers', () => {
    const taskPrs = [
      { number: 10, issue: 100 },
      { number: 11, issue: 101 }
    ]
    const retro = retrospectiveForTranche('my-tranche', taskPrs, {
      readable: true,
      summaries: [SUMMARY_RUN(100, 2)]
    })
    const section = renderRetrospectiveSection('my-tranche', taskPrs, retro)
    expect(section).toContain('### Retrospective: my-tranche')
    expect(section).toContain('- Tasks: 2')
    expect(section).toContain('- Rounds per task: #10 (2), #11 (unknown)')
    expect(section).toContain('- Merged PRs: #10, #11')
    expect(section).toContain('- Coverage: 1 of 2 tasks have a run summary')
  })

  it('renders "none" for a tranche with no merged task PRs', () => {
    const section = renderRetrospectiveSection('empty-tranche', [])
    expect(section).toContain('- Tasks: 0')
    expect(section).toContain('- Rounds per task: none')
    expect(section).toContain('- Merged PRs: none')
  })

  it('reads every Log figure unknown, with the reason, when no Log was readable', () => {
    const taskPrs = [{ number: 10, issue: 100 }]
    const section = renderRetrospectiveSection(
      'my-tranche',
      taskPrs,
      retrospectiveForTranche('my-tranche', taskPrs, { readable: false, summaries: [] })
    )
    expect(section).toContain('- Rounds per task: #10 (unknown) — unknown: no Log was readable')
    expect(section).toContain('- Pauses by why and cause: unknown (no Log was readable)')
    expect(section).toContain('- Resumes by ruling kind: unknown (no Log was readable)')
    expect(section).toContain('- Refusal rate per check (refused over judged): unknown (no Log was readable)')
    expect(section).toContain('- Checks not passed: unknown (no Log was readable)')
    expect(section).toContain('- Time from first run start to last run end: unknown (no Log was readable)')
    expect(section).toContain('- Coverage: 0 of 1 tasks have a run summary')
    expect(section).not.toContain('(1)')
  })
})

describe('runArchiveTranche --print', () => {
  it('prints the section counted from the Log and writes nothing to the forge', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-archive-print-fakegh-'))
    const issues = [{ ...restIssue(100, 'closed'), labels: [{ name: trancheLabel('my-tranche') }] }]
    const prs = [{ number: 10, body: 'Closes #100\n\nbody' }]
    writeFileSync(join(dir, 'issues.json'), JSON.stringify(issues))
    writeFileSync(join(dir, 'prs.json'), JSON.stringify(prs))
    const ghPath = join(dir, 'gh')
    writeFileSync(
      ghPath,
      `#!/usr/bin/env bash
case "$*" in
  "api "*"/issues?"*"labels="*) cat "${join(dir, 'issues.json')}" ;;
  "pr list"*) cat "${join(dir, 'prs.json')}" ;;
  *) echo "$*" >> "${join(dir, 'other.log')}"; exit 1 ;;
esac
`
    )
    chmodSync(ghPath, 0o755)
    const originalPath = process.env.PATH
    process.env.PATH = `${dir}:${originalPath}`
    try {
      const out = await runCaptured(() =>
        runArchiveTranche(
          ['my-tranche', '--print'],
          archiveDeps({ collectLog: async () => ({ readable: true, summaries: [SUMMARY_RUN(100, 3)] }) })
        )
      )
      expect(out.exit).toBe(0)
      expect(out.stdout).toContain('- Rounds per task: #10 (3)')
      expect(out.stdout).toContain('- Merged PRs: #10')
      expect(() => readFileSync(join(dir, 'other.log'), 'utf8')).toThrow()
    } finally {
      process.env.PATH = originalPath
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('appendRetrospectiveSection', () => {
  it('appends to a non-empty description, separated by a blank line', () => {
    const result = appendRetrospectiveSection(
      '## Goal\n\nShip the thing.',
      'my-tranche',
      '### Retrospective: my-tranche\n\n- Tasks: 1'
    )
    expect(result).toBe('## Goal\n\nShip the thing.\n\n### Retrospective: my-tranche\n\n- Tasks: 1\n')
  })

  it('appends cleanly to an empty description', () => {
    const result = appendRetrospectiveSection('', 'my-tranche', '### Retrospective: my-tranche\n\n- Tasks: 1')
    expect(result).toBe('### Retrospective: my-tranche\n\n- Tasks: 1\n')
  })

  it('replaces an EXISTING retrospective for the same slug in place — a re-run never duplicates it', () => {
    const description = [
      '## Goal',
      '',
      'Ship the thing.',
      '',
      '### Retrospective: my-tranche',
      '',
      '- Tasks: 1',
      '',
      '### Another section',
      '',
      'Untouched.'
    ].join('\n')
    const result = appendRetrospectiveSection(description, 'my-tranche', '### Retrospective: my-tranche\n\n- Tasks: 2')
    expect(result).toContain('- Tasks: 2')
    expect(result).not.toContain('- Tasks: 1')
    expect(result).toContain('### Another section\n\nUntouched.')
    expect(result.match(/### Retrospective: my-tranche/g)?.length).toBe(1)
  })

  it("never touches a DIFFERENT slug's retrospective section sharing the same Milestone", () => {
    const description = '### Retrospective: sibling-tranche\n\n- Tasks: 5'
    const result = appendRetrospectiveSection(description, 'my-tranche', '### Retrospective: my-tranche\n\n- Tasks: 1')
    expect(result).toContain('### Retrospective: sibling-tranche')
    expect(result).toContain('- Tasks: 5')
    expect(result).toContain('### Retrospective: my-tranche')
    expect(result).toContain('- Tasks: 1')
  })
})

describe('resolveTaskMilestone', () => {
  it('returns the Milestone the first attached Issue carries', () => {
    const m = { number: 15, title: 'Q3 shared milestone' }
    expect(resolveTaskMilestone([issueRef('CLOSED', 1, 'a', m), issueRef('CLOSED', 2, 'b', null)])).toEqual(m)
  })

  it('skips an unattached Issue to find one that does carry a Milestone', () => {
    const m = { number: 15, title: 'Q3 shared milestone' }
    expect(resolveTaskMilestone([issueRef('CLOSED', 1, 'a', null), issueRef('CLOSED', 2, 'b', m)])).toEqual(m)
  })

  it('null when no Issue in the tranche carries a Milestone at all', () => {
    expect(resolveTaskMilestone([issueRef('CLOSED', 1), issueRef('CLOSED', 2)])).toBeNull()
  })
})

// The Milestone `archive tranche` writes into is resolved
// from the tranche's own task Issues, never a Milestone titled exactly the
// slug, and it stays open when the Milestone holds other open work.
function withFakeGhForTranche<T>(
  opts: {
    issues: Array<{
      number: number
      title: string
      state: 'OPEN' | 'CLOSED'
      milestone: { number: number; title: string } | null
    }>
    milestone: { number: number; title: string; description: string | null }
    milestoneIssueStates: Array<'OPEN' | 'CLOSED'>
  },
  fn: (patchedBody: () => Record<string, unknown> | null) => Promise<T>
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-archive-tranche-fakegh-'))
  const dataPath = join(dir, 'data.json')
  const patchedPath = join(dir, 'patched.json')
  writeFileSync(dataPath, JSON.stringify(opts))
  writeFileSync(join(dir, 'host.mjs'), TRANCHE_HOST_SCRIPT)
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${dir}/host.mjs" "${dir}" "$@"\n`, {
    mode: 0o755
  })
  const originalPath = process.env.PATH
  process.env.PATH = `${dir}:${originalPath}`
  return fn(() => {
    try {
      return JSON.parse(readFileSync(patchedPath, 'utf8'))
    } catch {
      return null
    }
  }).finally(() => {
    process.env.PATH = originalPath
    rmSync(dir, { recursive: true, force: true })
  })
}

/** What a fake host reads from a request, and the rows it answers a tracker with. */
const HOST_COMMON = `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
const [dir, ...argv] = process.argv.slice(2)
const args = argv.join(' ')
const write = argv[1] === '-X' ? argv[2] : null
const url = write ? argv[3] : argv[1] === '--paginate' ? argv[2] : (argv[1] ?? '')
const query = new URLSearchParams(url.split('?')[1] ?? '')
const one = url.match(/\\/(milestones|issues)\\/(\\d+)$/)
const fields = {}
for (let i = 4; write && i < argv.length; i += 2) {
  const at = argv[i + 1].indexOf('=')
  const value = argv[i + 1].slice(at + 1)
  fields[argv[i + 1].slice(0, at)] = argv[i] === '-F' ? JSON.parse(value) : value
}
const say = (value) => { process.stdout.write(JSON.stringify(value)); process.exit(0) }
const at = '2026-01-01T00:00:00Z'
const taskRow = (number, state, milestone, labels) => ({
  number,
  html_url: 'https://github.com/acme/widget/issues/' + number,
  created_at: at,
  updated_at: at,
  title: 'task ' + number,
  state,
  labels: labels.map((name) => ({ name })),
  milestone
})
const groupRow = (m) => ({ ...m, html_url: 'https://github.com/acme/widget/milestone/' + m.number })
`

const TRANCHE_HOST_SCRIPT = `${HOST_COMMON}
const data = JSON.parse(readFileSync(dir + '/data.json', 'utf8'))
if (write === 'PATCH' && one && one[1] === 'milestones') {
  writeFileSync(dir + '/patched.json', JSON.stringify(fields))
  say(groupRow({ ...data.milestone, state: 'open', ...fields }))
}
if (args.startsWith('pr list')) say([])
if (one && one[1] === 'milestones') say(groupRow({ state: 'open', ...data.milestone }))
if (query.has('milestone')) {
  const held = { number: data.milestone.number, title: data.milestone.title }
  const end = Number(query.get('page')) * 100
  say(data.milestoneIssueStates.map((state, i) => taskRow(1000 + i, state.toLowerCase(), held, [])).slice(end - 100, end))
}
if (query.has('labels')) {
  say(data.issues.map((i) => taskRow(i.number, i.state.toLowerCase(), i.milestone, [query.get('labels')])))
}
process.exit(1)
`

describe('runArchiveTranche — Milestone resolved from the tasks, not a same-titled Milestone (O7)', () => {
  it('closes the Milestone when every Issue it holds is closed', async () => {
    await withFakeGhForTranche(
      {
        issues: [
          { number: 1, title: 'task one', state: 'CLOSED', milestone: { number: 15, title: 'Shared Milestone' } },
          { number: 2, title: 'task two', state: 'CLOSED', milestone: { number: 15, title: 'Shared Milestone' } }
        ],
        milestone: { number: 15, title: 'Shared Milestone', description: null },
        milestoneIssueStates: ['CLOSED', 'CLOSED']
      },
      async (patchedBody) => {
        const exit = await runArchiveTranche(['my-tranche', '--yes'], archiveDeps())
        expect(exit).toBe(0)
        const patched = patchedBody()
        expect(patched?.state).toBe('closed')
        expect(String(patched?.description)).toContain('### Retrospective: my-tranche')
      }
    )
  })

  it('leaves the Milestone open, but still records the retrospective, when another task in it is still open', async () => {
    await withFakeGhForTranche(
      {
        issues: [
          { number: 1, title: 'task one', state: 'CLOSED', milestone: { number: 15, title: 'Shared Milestone' } }
        ],
        milestone: { number: 15, title: 'Shared Milestone', description: null },
        milestoneIssueStates: ['CLOSED', 'OPEN']
      },
      async (patchedBody) => {
        const exit = await runArchiveTranche(['my-tranche', '--yes'], archiveDeps())
        expect(exit).toBe(0)
        const patched = patchedBody()
        expect(patched?.state).toBeUndefined()
        expect(String(patched?.description)).toContain('### Retrospective: my-tranche')
      }
    )
  })

  it('closes the Milestone with a hundred other Issues attached, all closed — the field-selecting fetch never chokes on a large Milestone', async () => {
    await withFakeGhForTranche(
      {
        issues: [
          { number: 1, title: 'task one', state: 'CLOSED', milestone: { number: 15, title: 'Shared Milestone' } }
        ],
        milestone: { number: 15, title: 'Shared Milestone', description: null },
        milestoneIssueStates: Array.from({ length: 100 }, () => 'CLOSED')
      },
      async (patchedBody) => {
        const exit = await runArchiveTranche(['my-tranche', '--yes'], archiveDeps())
        expect(exit).toBe(0)
        const patched = patchedBody()
        expect(patched?.state).toBe('closed')
      }
    )
  })

  it('leaves the Milestone open with a hundred other Issues attached, one still open', async () => {
    await withFakeGhForTranche(
      {
        issues: [
          { number: 1, title: 'task one', state: 'CLOSED', milestone: { number: 15, title: 'Shared Milestone' } }
        ],
        milestone: { number: 15, title: 'Shared Milestone', description: null },
        milestoneIssueStates: [...Array.from({ length: 99 }, () => 'CLOSED' as const), 'OPEN']
      },
      async (patchedBody) => {
        const exit = await runArchiveTranche(['my-tranche', '--yes'], archiveDeps())
        expect(exit).toBe(0)
        const patched = patchedBody()
        expect(patched?.state).toBeUndefined()
      }
    )
  })
})

/** Captures everything written to stdout during `fn` — the close decision's own reasons are printed there, not returned. */
async function captureStdout(fn: () => Promise<void>): Promise<string> {
  const original = process.stdout.write.bind(process.stdout)
  let buf = ''
  process.stdout.write = ((chunk: string) => {
    buf += chunk
    return true
  }) as typeof process.stdout.write
  try {
    await fn()
  } finally {
    process.stdout.write = original
  }
  return buf
}

/** A `### Tranche intents` section declaring `slugs`, in the grammar a Milestone body really carries. */
function intentsBody(slugs: string[]): string {
  return [
    '## Goal',
    '',
    'Ship the product.',
    '',
    '### Tranche intents',
    '',
    ...slugs.map((s) => `- ${s}: do a thing`)
  ].join('\n')
}

describe('milestoneCloseDecision', () => {
  it('closes when nothing is open and the Milestone declares nothing', () => {
    expect(milestoneCloseDecision({ otherWorkOpen: false, declaresIntents: false, declared: [] })).toEqual({
      close: true
    })
  })

  it('closes when every tranche the Milestone declares is complete', () => {
    expect(
      milestoneCloseDecision({
        otherWorkOpen: false,
        declaresIntents: true,
        declared: [
          { slug: 'one-v1', lifecycle: 'complete' },
          { slug: 'two-v1', lifecycle: 'complete' }
        ]
      })
    ).toEqual({ close: true })
  })

  it('holds the Milestone open for a declared tranche with no Issues yet, and names it', () => {
    const verdict = milestoneCloseDecision({
      otherWorkOpen: false,
      declaresIntents: true,
      declared: [
        { slug: 'one-v1', lifecycle: 'complete' },
        { slug: 'two-v1', lifecycle: 'planned' }
      ]
    })
    expect(verdict.close).toBe(false)
    expect(verdict.close === false && verdict.reasons.join(' ')).toContain('two-v1 (planned)')
    expect(verdict.close === false && verdict.reasons.join(' ')).not.toContain('one-v1')
  })

  it('holds the Milestone open for a declared tranche still active', () => {
    const verdict = milestoneCloseDecision({
      otherWorkOpen: false,
      declaresIntents: true,
      declared: [{ slug: 'one-v1', lifecycle: 'active' }]
    })
    expect(verdict.close).toBe(false)
    expect(verdict.close === false && verdict.reasons.join(' ')).toContain('one-v1 (active)')
  })

  it('never reads an empty declared list as complete — a section declaring nothing readable holds', () => {
    const verdict = milestoneCloseDecision({ otherWorkOpen: false, declaresIntents: true, declared: [] })
    expect(verdict.close).toBe(false)
    expect(verdict.close === false && verdict.reasons.join(' ')).toContain('no readable tranche line')
  })

  it('reports both holds at once — open attached work AND an unfinished declared tranche', () => {
    const verdict = milestoneCloseDecision({
      otherWorkOpen: true,
      declaresIntents: true,
      declared: [{ slug: 'one-v1', lifecycle: 'planned' }]
    })
    expect(verdict.close).toBe(false)
    expect(verdict.close === false && verdict.reasons).toEqual([
      'other tasks remain',
      'unfinished tranches it declares: one-v1 (planned)'
    ])
  })
})

describe('runArchiveTranche — a Milestone stays open while a tranche it declares is unfinished', () => {
  it('records the retrospective and leaves the Milestone open when five declared tranches have no Issues yet, naming all five', async () => {
    const empty = ['first-v1', 'second-v1', 'third-v1', 'fourth-v1', 'fifth-v1']
    await withFakeGhForTranche(
      {
        // The tranche being archived is attached to the Milestone but is NOT
        // one of the tranches it declares; one declared tranche is complete,
        // and the other five have no Issues at all.
        issues: [
          {
            number: 1,
            title: 'task one',
            state: 'CLOSED',
            milestone: { number: 34, title: 'The shared product goal' }
          }
        ],
        milestone: {
          number: 34,
          title: 'The shared product goal',
          description: intentsBody(['done-v1', ...empty])
        },
        milestoneIssueStates: ['CLOSED', 'CLOSED']
      },
      async (patchedBody) => {
        let exit = -1
        const out = await captureStdout(async () => {
          exit = await runArchiveTranche(
            ['attached-but-undeclared-v1', '--yes'],
            archiveDeps({
              trancheLifecycle: async (_owner, _repo, slug) => (slug === 'done-v1' ? 'complete' : 'planned')
            })
          )
        })
        expect(exit).toBe(0)
        const patched = patchedBody()
        expect(patched?.state).toBeUndefined()
        expect(String(patched?.description)).toContain('### Retrospective: attached-but-undeclared-v1')
        for (const slug of empty) expect(out).toContain(`${slug} (planned)`)
        expect(out).not.toContain('done-v1 (')
      }
    )
  })

  it('closes the Milestone once every tranche it declares is complete', async () => {
    await withFakeGhForTranche(
      {
        issues: [
          { number: 1, title: 'task one', state: 'CLOSED', milestone: { number: 34, title: 'The shared product goal' } }
        ],
        milestone: {
          number: 34,
          title: 'The shared product goal',
          description: intentsBody(['done-v1', 'also-done-v1'])
        },
        milestoneIssueStates: ['CLOSED']
      },
      async (patchedBody) => {
        const exit = await runArchiveTranche(
          ['attached-but-undeclared-v1', '--yes'],
          archiveDeps({ trancheLifecycle: async () => 'complete' })
        )
        expect(exit).toBe(0)
        expect(patchedBody()?.state).toBe('closed')
      }
    )
  })

  it('closes a Milestone whose description carries no `### Tranche intents` section at all — the older rule, untouched', async () => {
    await withFakeGhForTranche(
      {
        issues: [
          { number: 1, title: 'task one', state: 'CLOSED', milestone: { number: 34, title: 'The shared product goal' } }
        ],
        milestone: { number: 34, title: 'The shared product goal', description: '## Goal\n\nShip the product.' },
        milestoneIssueStates: ['CLOSED']
      },
      async (patchedBody) => {
        const exit = await runArchiveTranche(['my-tranche', '--yes'], archiveDeps())
        expect(exit).toBe(0)
        expect(patchedBody()?.state).toBe('closed')
      }
    )
  })

  it('never re-derives the tranche being archived from the forge — it is complete by construction', async () => {
    await withFakeGhForTranche(
      {
        issues: [
          { number: 1, title: 'task one', state: 'CLOSED', milestone: { number: 34, title: 'The shared product goal' } }
        ],
        milestone: {
          number: 34,
          title: 'The shared product goal',
          description: intentsBody(['self-v1'])
        },
        milestoneIssueStates: ['CLOSED']
      },
      async (patchedBody) => {
        // The injected read would report `self-v1` — the tranche being
        // archived — as `planned`, holding its own Milestone open forever if
        // the archived tranche were re-derived rather than taken as complete.
        const exit = await runArchiveTranche(
          ['self-v1', '--yes'],
          archiveDeps({ trancheLifecycle: async () => 'planned' })
        )
        expect(exit).toBe(0)
        expect(patchedBody()?.state).toBe('closed')
      }
    )
  })
})

// ---------------------------------------------------------------------------
// A tranche whose Issues carry no Milestone is archived into a Milestone
// titled with its slug; a finished tranche already archived is left alone; and
// `archive tranches` archives every finished, unarchived tranche.
// ---------------------------------------------------------------------------

type FakeIssue = {
  number: number
  title: string
  state: 'open' | 'closed'
  milestone: { number: number; title: string } | null
}
type FakeMilestone = { number: number; title: string; state: 'open' | 'closed'; description: string | null }

const ARCHIVED_DESCRIPTION = '### Retrospective: done-v1\n\n- Tasks: 1\n- Rounds per task: #7 (1)\n- Merged PRs: #7\n'

/**
 * A fake `gh` for the whole-repository reads and writes this command makes:
 * labels, per-label Issues, the Milestone list, one Milestone by number, and
 * the writes (create, attach, patch), every write appended to `writes.log` as
 * `<argv>\n<stdin>\n` so a test reads exactly what would have reached GitHub.
 */
function withFakeGhForRepo<T>(
  opts: {
    labels: string[]
    issuesBySlug: Record<string, FakeIssue[]>
    milestones: FakeMilestone[]
    createdMilestoneNumber?: number
  },
  fn: (writes: () => string[]) => Promise<T>
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-archive-repo-fakegh-'))
  writeFileSync(join(dir, 'data.json'), JSON.stringify(opts))
  writeFileSync(join(dir, 'writes.log'), '')
  writeFileSync(join(dir, 'host.mjs'), REPO_HOST_SCRIPT)
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${dir}/host.mjs" "${dir}" "$@"\n`, {
    mode: 0o755
  })
  const originalPath = process.env.PATH
  process.env.PATH = `${dir}:${originalPath}`
  return fn(() => {
    const raw = readFileSync(join(dir, 'writes.log'), 'utf8')
    return raw.split('\n').filter((line) => line.length > 0)
  }).finally(() => {
    process.env.PATH = originalPath
    rmSync(dir, { recursive: true, force: true })
  })
}

/** Each write is logged as `-X <method> <path>` and then, on its own line, the fields it sent. */
const REPO_HOST_SCRIPT = `${HOST_COMMON}
const data = JSON.parse(readFileSync(dir + '/data.json', 'utf8'))
const issues = Object.entries(data.issuesBySlug).flatMap(([slug, list]) => list.map((i) => ({ ...i, slug })))
const row = (i) => taskRow(i.number, i.state, i.milestone, ['vinaya/tranche:' + i.slug])
const milestone = (n) => data.milestones.find((m) => m.number === n)
if (write) appendFileSync(dir + '/writes.log', '-X ' + write + ' ' + url + '\\n' + JSON.stringify(fields) + '\\n')
if (write === 'POST') {
  say(groupRow({ number: data.createdMilestoneNumber ?? 99, title: fields.title, description: null, state: 'open' }))
}
if (write === 'PATCH' && one[1] === 'milestones') {
  say(groupRow({ title: 'created', description: null, state: 'open', ...milestone(Number(one[2])), ...fields }))
}
if (write === 'PATCH') say(row(issues.find((i) => i.number === Number(one[2]))))
if (args.startsWith('pr list')) say([])
if (url.includes('/labels?')) say(data.labels.map((name) => ({ name })))
if (url.includes('/milestones?')) say(data.milestones.map(groupRow))
if (one && one[1] === 'milestones') say(groupRow(milestone(Number(one[2]))))
if (one) say(row(issues.find((i) => i.number === Number(one[2]))))
if (query.has('milestone')) say([])
if (query.has('labels')) say(issues.filter((i) => 'vinaya/tranche:' + i.slug === query.get('labels')).map(row))
process.stderr.write('fake gh: unhandled: ' + args)
process.exit(1)
`

const bare = (number: number, state: 'open' | 'closed' = 'closed'): FakeIssue => ({
  number,
  title: `task ${number}`,
  state,
  milestone: null
})

describe('hasRetrospectiveSection / isArchivedMilestone', () => {
  it('finds the tranche’s own heading and no other', () => {
    expect(hasRetrospectiveSection(ARCHIVED_DESCRIPTION, 'done-v1')).toBe(true)
    expect(hasRetrospectiveSection(ARCHIVED_DESCRIPTION, 'done')).toBe(false)
    expect(hasRetrospectiveSection('', 'done-v1')).toBe(false)
  })

  it('archived means closed AND carrying the retrospective — an open one is still to be finished', () => {
    expect(isArchivedMilestone({ state: 'closed', description: ARCHIVED_DESCRIPTION }, 'done-v1')).toBe(true)
    expect(isArchivedMilestone({ state: 'open', description: ARCHIVED_DESCRIPTION }, 'done-v1')).toBe(false)
    expect(isArchivedMilestone({ state: 'closed', description: null }, 'done-v1')).toBe(false)
  })
})

describe('runArchiveTranche — a tranche whose Issues carry no Milestone', () => {
  it('creates a Milestone titled with the slug, attaches every closed task Issue, records the retrospective and closes it', async () => {
    await withFakeGhForRepo(
      { labels: [], issuesBySlug: { 'done-v1': [bare(11), bare(12)] }, milestones: [], createdMilestoneNumber: 42 },
      async (writes) => {
        const out = await runCaptured(() => runArchiveTranche(['done-v1', '--yes'], archiveDeps()))
        expect(out.exit).toBe(0)
        const log = writes()
        expect(log[0]).toContain('-X POST')
        expect(log[0]).toContain('/milestones')
        expect(JSON.parse(log[1] as string)).toEqual({ title: 'done-v1' })
        expect(log.filter((l) => l.includes('-X PATCH') && l.includes('/issues/'))).toHaveLength(2)
        expect(log.some((l) => l.includes('/issues/11'))).toBe(true)
        expect(log.some((l) => l.includes('/issues/12'))).toBe(true)
        expect(log.filter((l) => l.startsWith('{"milestone":42}'))).toHaveLength(2)
        const patch = log.find((l) => l.startsWith('{"description"')) as string
        expect(JSON.parse(patch).state).toBe('closed')
        expect(JSON.parse(patch).description).toContain('### Retrospective: done-v1')
        expect(out.stdout).toContain('Milestone #42')
        expect(out.stdout).not.toContain('no Milestone attached')
      }
    )
  })

  it('reuses an existing open Milestone already titled with the slug rather than creating a second', async () => {
    await withFakeGhForRepo(
      {
        labels: [],
        issuesBySlug: { 'done-v1': [bare(11)] },
        milestones: [{ number: 7, title: 'done-v1', state: 'open', description: null }]
      },
      async (writes) => {
        const out = await runCaptured(() => runArchiveTranche(['done-v1', '--yes'], archiveDeps()))
        expect(out.exit).toBe(0)
        expect(writes().some((l) => l.includes('-X POST'))).toBe(false)
        expect(writes().some((l) => l.includes('/milestones/7'))).toBe(true)
      }
    )
  })

  it('never creates a Milestone or moves an Issue when any of the tranche’s Issues already carries one', async () => {
    await withFakeGhForRepo(
      {
        labels: [],
        issuesBySlug: {
          'done-v1': [bare(11), { ...bare(12), milestone: { number: 15, title: 'Shared Milestone' } }]
        },
        milestones: [{ number: 15, title: 'Shared Milestone', state: 'open', description: null }]
      },
      async (writes) => {
        const out = await runCaptured(() => runArchiveTranche(['done-v1', '--yes'], archiveDeps()))
        expect(out.exit).toBe(0)
        expect(writes().some((l) => l.includes('-X POST'))).toBe(false)
        expect(writes().some((l) => l.includes('/issues/'))).toBe(false)
        expect(writes().some((l) => l.includes('/milestones/15'))).toBe(true)
      }
    )
  })

  it('a second run on the archived tranche changes nothing and says it is already archived', async () => {
    await withFakeGhForRepo(
      {
        labels: [],
        issuesBySlug: { 'done-v1': [bare(11)] },
        milestones: [{ number: 42, title: 'done-v1', state: 'closed', description: ARCHIVED_DESCRIPTION }]
      },
      async (writes) => {
        const out = await runCaptured(() => runArchiveTranche(['done-v1', '--yes'], archiveDeps()))
        expect(out.exit).toBe(0)
        expect(out.stdout).toContain('already archived')
        expect(writes()).toEqual([])
      }
    )
  })

  it('a second run on a tranche archived into its shared Milestone changes nothing and says so', async () => {
    await withFakeGhForRepo(
      {
        labels: [],
        issuesBySlug: { 'done-v1': [{ ...bare(11), milestone: { number: 15, title: 'Shared Milestone' } }] },
        milestones: [{ number: 15, title: 'Shared Milestone', state: 'closed', description: ARCHIVED_DESCRIPTION }]
      },
      async (writes) => {
        const out = await runCaptured(() => runArchiveTranche(['done-v1', '--yes'], archiveDeps()))
        expect(out.exit).toBe(0)
        expect(out.stdout).toContain('already archived')
        expect(writes()).toEqual([])
      }
    )
  })

  it('still refuses while a task Issue is open, creating nothing', async () => {
    await withFakeGhForRepo(
      { labels: [], issuesBySlug: { 'done-v1': [bare(11), bare(12, 'open')] }, milestones: [] },
      async (writes) => {
        const out = await runCaptured(() => runArchiveTranche(['done-v1', '--yes'], archiveDeps()))
        expect(out.exit).toBe(1)
        expect(writes()).toEqual([])
      }
    )
  })
})

describe('runArchiveTranches', () => {
  it('archives each finished, unarchived tranche and skips open and already-archived ones', async () => {
    await withFakeGhForRepo(
      {
        labels: ['vinaya/tranche:fresh-v1', 'vinaya/tranche:open-v1', 'vinaya/tranche:done-v1', 'vinaya/waiver:docs'],
        issuesBySlug: {
          'fresh-v1': [bare(21)],
          'open-v1': [bare(31), bare(32, 'open')],
          'done-v1': [bare(11)]
        },
        milestones: [{ number: 42, title: 'done-v1', state: 'closed', description: ARCHIVED_DESCRIPTION }],
        createdMilestoneNumber: 50
      },
      async (writes) => {
        const out = await runCaptured(() => runArchiveTranches(['--yes'], archiveDeps()))
        expect(out.exit).toBe(0)
        const log = writes()
        expect(log.filter((l) => l.includes('-X POST'))).toHaveLength(1)
        expect(JSON.parse(log.find((l) => l.startsWith('{"title"')) as string)).toEqual({ title: 'fresh-v1' })
        expect(log.some((l) => l.includes('/issues/21'))).toBe(true)
        expect(log.some((l) => l.includes('/issues/31') || l.includes('/issues/32') || l.includes('/issues/11'))).toBe(
          false
        )
      }
    )
  })

  it('run again once everything is archived, changes nothing and says so', async () => {
    await withFakeGhForRepo(
      {
        labels: ['vinaya/tranche:done-v1'],
        issuesBySlug: { 'done-v1': [bare(11)] },
        milestones: [{ number: 42, title: 'done-v1', state: 'closed', description: ARCHIVED_DESCRIPTION }]
      },
      async (writes) => {
        const out = await runCaptured(() => runArchiveTranches(['--yes'], archiveDeps()))
        expect(out.exit).toBe(0)
        expect(out.stdout).toContain('already archived')
        expect(writes()).toEqual([])
      }
    )
  })

  it('refuses when not a git repository', async () => {
    expect(await runArchiveTranches(['--yes'], archiveDeps({ detectRepo: async () => null }))).toBe(1)
  })
})

const BRIEF_URL_V1 = 'https://github.com/acme/widget/issues/99#issuecomment-1'
const BRIEF_URL_V2 = 'https://github.com/acme/widget/issues/99#issuecomment-2'
const briefComment = (version: number, url: string, login: string): BriefComment => ({
  body: `<!-- vinaya:brief:v${version} -->\n# Brief`,
  url,
  author: { login }
})

describe('vinaya archive — frozen brief link (fake `gh` on PATH)', () => {
  it('links the newest-version brief comment a configured Principal authored', async () => {
    const comments = [briefComment(2, BRIEF_URL_V2, 'principal'), briefComment(1, BRIEF_URL_V1, 'principal')]
    await withFakeGh(
      PR_WITHOUT_PROVENANCE,
      async (_calls, postedBody) => {
        expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps())).toBe(0)
        expect(postedBody()).toContain(`Brief:        ${BRIEF_URL_V2}`)
      },
      comments
    )
  })

  it('ignores a brief comment a non-Principal authored: Brief line is DANGLING, still posts and closes', async () => {
    await withFakeGh(
      PR_WITHOUT_PROVENANCE,
      async (calls, postedBody) => {
        expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps())).toBe(0)
        expect(postedBody()).toContain('Brief:        DANGLING')
        expect(postedBody()).not.toContain(BRIEF_URL_V1)
        expect(calls().some(isClose)).toBe(true)
      },
      [briefComment(1, BRIEF_URL_V1, 'stranger')]
    )
  })

  it('a failed comment read still posts and closes, Brief line DANGLING', async () => {
    await withFakeGh(
      PR_WITHOUT_PROVENANCE,
      async (calls, postedBody) => {
        expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps())).toBe(0)
        expect(postedBody()).toContain('Brief:        DANGLING')
        expect(calls().some((c) => c.startsWith('pr comment'))).toBe(true)
        expect(calls().some(isClose)).toBe(true)
      },
      'fail'
    )
  })

  it('names the repository on the comment read', async () => {
    await withFakeGh(PR_WITHOUT_PROVENANCE, async (calls) => {
      await runArchive(['--merge-sha=deadbeef'], archiveDeps())
      expect(calls()).toContain('api repos/acme/widget/issues/99/comments?per_page=100&page=1 --include')
    })
  })
})

describe('vinaya archive — unresolved Principal list (fake `gh` on PATH)', () => {
  for (const kind of ['not-configured', 'read-failed'] as const) {
    it(`${kind}: exits non-zero, posts nothing, closes nothing, and a re-run once it resolves completes`, async () => {
      const message = `principals ${kind} — fix it`
      await withFakeGh(PR_WITHOUT_PROVENANCE, async (calls, postedBody) => {
        const refuse = archiveDeps({
          principalAllowlist: () => {
            throw new PrincipalsUnresolvedError(kind, message)
          }
        })
        const errors: string[] = []
        const originalError = console.error
        console.error = (...a: unknown[]) => void errors.push(a.join(' '))
        let exit: number
        try {
          exit = await runArchive(['--merge-sha=deadbeef'], refuse)
        } finally {
          console.error = originalError
        }
        expect(exit).toBe(1)
        expect(errors.join('\n')).toContain(message)
        expect(calls().some((c) => c.startsWith('pr comment'))).toBe(false)
        expect(calls().some(isClose)).toBe(false)
        expect(postedBody()).toBeNull()

        expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps())).toBe(0)
        expect(calls().some((c) => c.startsWith('pr comment'))).toBe(true)
        expect(calls().some(isClose)).toBe(true)
      })
    })
  }
})

/** A run recorder that keeps what was written on it: each handle opened, each merged record, and each drain. */
function recordingRecorder(options: { handleThrows?: boolean; drainRejects?: boolean } = {}): {
  recorder: ArchiveDeps['recorder']
  handles: unknown[][]
  merged: unknown[]
  drains: () => number
} {
  const handles: unknown[][] = []
  const merged: unknown[] = []
  let drains = 0
  const recorder: ArchiveDeps['recorder'] = () => ({
    handle: ((...args: unknown[]) => {
      if (options.handleThrows) throw new Error('recorder broke')
      handles.push(args)
      return { change: { merged: (detail: unknown) => void merged.push(detail) } }
    }) as unknown as ReturnType<ArchiveDeps['recorder']>['handle'],
    drain: async () => {
      drains += 1
      if (options.drainRejects) throw new Error('the Log server did not answer')
    }
  })
  return { recorder, handles, merged, drains: () => drains }
}

const MERGED_AT = '2026-02-03T04:05:06Z'
const VIBE_PR = {
  number: 42,
  headRefName: 'task/issue-77',
  body: 'Closes #77\n\n**Tier:** 1',
  mergedAt: MERGED_AT as string | null,
  mergedBy: { login: 'merger' },
  comments: [] as { body: string }[]
}

describe('vinaya archive — the merge is recorded in the Log (fake `gh` on PATH)', () => {
  it('a merged pull request on a vibe task branch writes one change merged record for its Issue, and drains', async () => {
    const rec = recordingRecorder()
    await withFakeGh(VIBE_PR, async (calls) => {
      const { exit, stdout } = await runCaptured(() =>
        runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))
      )
      expect(exit).toBe(0)
      expect(stdout).toContain('[vinaya-archive] merge of PR #42 recorded for Issue #77.\n')
      expect(calls()).toContain('pr view 42 -R acme/widget --json number,headRefName,body,mergedAt,mergedBy,comments')
      expect(calls().filter((c) => c.startsWith('pr view'))).toHaveLength(1)
    })
    expect(rec.handles).toEqual([['vinaya-archive merge acme/widget#42', 'acme/widget', '77']])
    expect(rec.merged).toEqual([{ when: Date.parse(MERGED_AT), by: 'merger' }])
    expect(rec.drains()).toBe(1)
  })

  it('a vibe task branch whose body names no Issue takes the Issue its branch names', async () => {
    const rec = recordingRecorder()
    await withFakeGh({ ...VIBE_PR, body: 'no closing line' }, async () => {
      expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))).toBe(0)
    })
    expect(rec.handles.map((h) => h[2])).toEqual(['77'])
    expect(rec.merged).toHaveLength(1)
  })

  it('a second run of the job on the same merge writes on the same trace', async () => {
    const rec = recordingRecorder()
    await withFakeGh(VIBE_PR, async () => {
      await runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))
      await runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))
    })
    expect(rec.handles).toHaveLength(2)
    expect(rec.handles[0]?.[0]).toBe(rec.handles[1]?.[0])
  })

  it('a tranche task merge writes one record for the Issue its body closes, even with provenance already present', async () => {
    const rec = recordingRecorder()
    await withFakeGh({ ...PR_WITH_PROVENANCE, mergedBy: { login: 'merger' } }, async (calls) => {
      expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))).toBe(0)
      expect(calls().some((c) => c.startsWith('pr comment'))).toBe(false)
    })
    expect(rec.handles.map((h) => h[2])).toEqual(['99'])
    expect(rec.merged).toEqual([{ when: Date.parse(PR_WITH_PROVENANCE.mergedAt), by: 'merger' }])
    expect(rec.drains()).toBe(1)
  })

  it('a pull request on no task branch whose closed Issue carries a tranche label writes a record for that Issue', async () => {
    const rec = recordingRecorder()
    await withFakeGh(
      { ...VIBE_PR, headRefName: 'feature/thing', body: 'Closes #55' },
      async () => {
        expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))).toBe(0)
      },
      [],
      { labels: [trancheLabel('some-tranche')] }
    )
    expect(rec.handles.map((h) => h[2])).toEqual(['55'])
  })

  it('a commit with no pull request writes nothing', async () => {
    const rec = recordingRecorder()
    await withFakeGh(
      VIBE_PR,
      async () => {
        expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))).toBe(0)
      },
      [],
      { associated: [] }
    )
    expect(rec.handles).toEqual([])
    expect(rec.drains()).toBe(0)
  })

  it('a pull request on no task branch closing an Issue with no Vinaya label writes nothing', async () => {
    const rec = recordingRecorder()
    await withFakeGh(
      { ...VIBE_PR, headRefName: 'feature/thing', body: 'Closes #55' },
      async () => {
        expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))).toBe(0)
      },
      [],
      { labels: ['bug'] }
    )
    expect(rec.handles).toEqual([])
    expect(rec.drains()).toBe(0)
  })

  it('a tranche task branch whose pull request body names no Issue writes nothing, never the pull request number', async () => {
    const rec = recordingRecorder()
    await withFakeGh({ ...PR_WITHOUT_PROVENANCE, body: 'no closing line' }, async () => {
      expect(await runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))).toBe(0)
    })
    expect(rec.handles).toEqual([])
    expect(rec.merged).toEqual([])
  })

  it('a pull request that was not merged writes nothing', async () => {
    const rec = recordingRecorder()
    await withFakeGh({ ...VIBE_PR, mergedAt: null }, async () => {
      await runArchive(['--merge-sha=deadbeef'], archiveDeps({ recorder: rec.recorder }))
    })
    expect(rec.handles).toEqual([])
  })

  for (const reason of [
    'default branch has no logs.otlp address',
    'CI is missing an OpenTelemetry header credential',
    'default branch settings unavailable'
  ]) {
    it(`reports ${reason} once and continues the provenance close-out`, async () => {
      const rec = recordingRecorder()
      const deps = archiveDeps({ recorder: rec.recorder, resolveLogAddress: async () => ({ kind: 'none', reason }) })
      await withFakeGh(PR_WITHOUT_PROVENANCE, async (calls, postedBody) => {
        const { exit, stdout } = await runCaptured(() => runArchive(['--merge-sha=deadbeef'], deps))
        expect(exit).toBe(0)
        expect(stdout.split('\n').filter((line) => line.includes('merge of PR'))).toEqual([
          `[vinaya-archive] merge of PR #42 not recorded in the Log — ${reason}`
        ])
        expect(postedBody()).toContain('Tokens: 6: archive')
        expect(calls().some(isClose)).toBe(true)
      })
      expect(rec.handles).toEqual([])
      expect(rec.drains()).toBe(0)
    })
  }

  for (const [name, options, reason] of [
    ['an address decision that throws', {}, 'address decision broke'],
    ['a recorder that throws', { handleThrows: true }, 'recorder broke'],
    ['a drain that rejects', { drainRejects: true }, 'the Log server did not answer']
  ] as const) {
    it(`${name} leaves the exit code and the provenance steps as before`, async () => {
      const rec = recordingRecorder(options)
      const deps = archiveDeps({ recorder: rec.recorder })
      if (name === 'an address decision that throws') {
        deps.resolveLogAddress = async () => {
          throw new Error(reason)
        }
      }
      await withFakeGh({ ...PR_WITHOUT_PROVENANCE, mergedBy: { login: 'merger' } }, async (calls, postedBody) => {
        const { exit, stdout } = await runCaptured(() => runArchive(['--merge-sha=deadbeef'], deps))
        expect(exit).toBe(0)
        expect(stdout).toContain(`not recorded in the Log — ${reason}`)
        expect(postedBody()).toContain('Tokens: 6: archive')
        expect(calls().some(isClose)).toBe(true)
        expect(stdout).toContain('[vinaya-archive] PASS.')
      })
    })
  }
})

// ---------------------------------------------------------------------------
// Two archive runs that meet, and what an earlier run left half done. The
// stand-in code host keeps its state between calls: it accepts two Milestones
// with one title, refuses to close one while another open one holds its title,
// and refuses a rename only to a title another open one already holds.
// ---------------------------------------------------------------------------

type HostMilestone = FakeMilestone
type HostIssue = { number: number; milestone: number | null; tranche: boolean }
type HostState = {
  milestones: HostMilestone[]
  issues: HostIssue[]
  nextNumber: number
  /** How many further reads answer as the host did before the other run wrote. */
  stale: { milestoneLists: number; issueReads: number }
  /** A Milestone already accepted whose creation answer the next POST carries. */
  pending: number | null
  /** The next POST also creates the other run's Milestone, after its own. */
  twin: boolean
  /** Per Issue, what its next attaches meet: an error after the write, or instead of it. */
  faults: Record<string, ('written' | 'lost')[]>
  log: string[]
}

const HOST_SCRIPT = `
import { readFileSync, writeFileSync } from 'node:fs'
const [path, ...argv] = process.argv.slice(2)
const state = JSON.parse(readFileSync(path, 'utf8'))
const args = argv.join(' ')
const save = () => writeFileSync(path, JSON.stringify(state))
const answer = (value) => { save(); process.stdout.write(JSON.stringify(value)); process.exit(0) }
const refuse = (why) => { state.log.push('refused ' + args); save(); console.error(why); process.exit(1) }
const byNumber = (n) => state.milestones.find((m) => m.number === n)
const taken = (title, n) => state.milestones.some((m) => m.number !== n && m.state === 'open' && m.title === title)
const at = '2026-01-01T00:00:00Z'
const issueJson = (i, stale) => ({
  number: i.number,
  html_url: 'https://github.com/acme/widget/issues/' + i.number,
  created_at: at,
  updated_at: at,
  title: 'task ' + i.number,
  state: 'closed',
  labels: i.tranche ? [{ name: 'vinaya/tranche:done-v1' }] : [],
  milestone: stale || i.milestone === null ? null : { number: i.milestone, title: byNumber(i.milestone).title }
})
const groupJson = (m) => ({ ...m, html_url: 'https://github.com/acme/widget/milestone/' + m.number })
const create = () => {
  const m = { number: state.nextNumber++, title: 'done-v1', state: 'open', description: null }
  state.milestones.push(m)
  return m
}
const write = argv[1] === '-X' ? argv[2] : null
const url = write ? argv[3] : argv[1] === '--paginate' ? argv[2] : (argv[1] ?? '')
const body = write ? {} : null
for (let i = 4; write && i < argv.length; i += 2) {
  const cut = argv[i + 1].indexOf('=')
  const value = argv[i + 1].slice(cut + 1)
  body[argv[i + 1].slice(0, cut)] = argv[i] === '-F' ? JSON.parse(value) : value
}
if (write) state.log.push(write + ' ' + url.replace('repos/acme/widget/', '') + ' ' + JSON.stringify(body))
const one = url.match(/\\/(milestones|issues)\\/(\\d+)$/)
const query = new URLSearchParams(url.split('?')[1] ?? '')

if (args.startsWith('pr list')) answer([])
if (url.includes('/labels?')) answer([{ name: 'vinaya/tranche:done-v1' }])
if (write === 'POST') {
  if (state.pending !== null) {
    const m = byNumber(state.pending)
    state.pending = null
    answer(groupJson(m))
  }
  const m = create()
  if (state.twin) create()
  answer(groupJson(m))
}
if (write === 'PATCH' && one[1] === 'milestones') {
  const m = byNumber(Number(one[2]))
  const title = body.title ?? m.title
  if (title !== m.title && taken(title, m.number)) refuse('title has already been taken')
  if (body.state === 'closed' && taken(title, m.number)) refuse('title has already been taken')
  Object.assign(m, body)
  answer(groupJson(m))
}
if (write === 'PATCH' && one[1] === 'issues') {
  const issue = state.issues.find((i) => i.number === Number(one[2]))
  const fault = state.faults[issue.number]?.shift()
  if (fault !== 'lost') issue.milestone = body.milestone
  if (fault) refuse('the host answered with an error')
  answer(issueJson(issue))
}
if (write) refuse('unhandled write')
if (one && one[1] === 'milestones') answer(groupJson(byNumber(Number(one[2]))))
if (one) answer(issueJson(state.issues.find((i) => i.number === Number(one[2]))))
if (url.includes('/milestones?')) {
  if (state.stale.milestoneLists > 0) { state.stale.milestoneLists--; answer([]) }
  answer(state.milestones.map(groupJson))
}
if (query.has('milestone')) {
  answer(state.issues.filter((i) => i.milestone === Number(query.get('milestone'))).map((i) => issueJson(i)))
}
if (query.has('labels')) {
  const stale = state.stale.issueReads > 0
  if (stale) state.stale.issueReads--
  answer(state.issues.filter((i) => i.tranche).map((i) => issueJson(i, stale)))
}
refuse('unhandled')
`

type Host = { read: () => HostState; change: (fn: (state: HostState) => void) => void }

async function withHost<T>(initial: Partial<HostState>, fn: (host: Host) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-archive-host-'))
  const statePath = join(dir, 'state.json')
  const state: HostState = {
    milestones: [],
    issues: [taskIssue(11), taskIssue(12)],
    nextNumber: 1,
    stale: { milestoneLists: 0, issueReads: 0 },
    pending: null,
    twin: false,
    faults: {},
    log: [],
    ...initial
  }
  writeFileSync(statePath, JSON.stringify(state))
  writeFileSync(join(dir, 'host.mjs'), HOST_SCRIPT)
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${dir}/host.mjs" "${statePath}" "$@"\n`)
  chmodSync(join(dir, 'gh'), 0o755)
  const originalPath = process.env.PATH
  process.env.PATH = `${dir}:${originalPath}`
  const read = () => JSON.parse(readFileSync(statePath, 'utf8')) as HostState
  try {
    return await fn({
      read,
      change: (apply) => {
        const next = read()
        apply(next)
        writeFileSync(statePath, JSON.stringify(next))
      }
    })
  } finally {
    process.env.PATH = originalPath
    rmSync(dir, { recursive: true, force: true })
  }
}

function taskIssue(number: number, milestone: number | null = null, tranche = true): HostIssue {
  return { number, milestone, tranche }
}

function hostMilestone(number: number, extra: Partial<HostMilestone> = {}): HostMilestone {
  return { number, title: 'done-v1', state: 'open', description: null, ...extra }
}

const run = (overrides: Partial<ArchiveDeps> = {}) =>
  runCaptured(() => runArchiveTranche(['done-v1', '--yes'], archiveDeps(overrides)))

/** One closed, retrospective-carrying Milestone titled with the slug holds both tasks; the others are retired. */
function expectArchivedIn(state: HostState, number: number, retired: number[] = []): void {
  const target = state.milestones.find((m) => m.number === number) as HostMilestone
  expect(isArchivedMilestone(target, 'done-v1')).toBe(true)
  expect(target.title).toBe('done-v1')
  expect(state.issues.filter((i) => i.tranche).map((i) => i.milestone)).toEqual([number, number])
  for (const n of retired) {
    expect(state.milestones.find((m) => m.number === n)).toMatchObject({
      title: `done-v1 duplicate ${n}`,
      state: 'closed'
    })
  }
  expect(state.log.some((line) => line.startsWith('DELETE'))).toBe(false)
}

describe('archive — two runs that meet', () => {
  it('a run whose list shows a lower number after its creation attaches to that one and retires its own', async () => {
    await withHost(
      { milestones: [hostMilestone(1)], nextNumber: 2, stale: { milestoneLists: 1, issueReads: 0 } },
      async (host) => {
        expect((await run()).exit).toBe(0)
        const state = host.read()
        expectArchivedIn(state, 1, [2])
        expect(state.log.some((line) => line.includes('{"milestone":2}'))).toBe(false)
      }
    )
  })

  it('a run whose own number is the lowest keeps it', async () => {
    await withHost({ twin: true }, async (host) => {
      expect((await run()).exit).toBe(0)
      expectArchivedIn(host.read(), 1, [2])
    })
  })

  it('a second whole run inside the first ends in one closed Milestone, both green', async () => {
    await withHost({}, async (host) => {
      let second = -1
      const first = await run({
        collectLog: async () => {
          host.change((s) => {
            s.stale = { milestoneLists: 1, issueReads: 1 }
          })
          second = (await run()).exit
          return { readable: false, summaries: [] }
        }
      })
      expect([first.exit, second]).toEqual([0, 0])
      expectArchivedIn(host.read(), 1, [2])
    })
  })

  it('a close refused while the other run still holds the title is asked again after that run renamed its own', async () => {
    await withHost({}, async (host) => {
      let second = -1
      let waits = 0
      const first = await run({
        collectLog: async () => {
          // The other run's creation arrives after this run read the list; its answer is delivered below.
          host.change((s) => {
            s.milestones.push(hostMilestone(2))
            s.nextNumber = 3
            s.pending = 2
          })
          return { readable: false, summaries: [] }
        },
        wait: async () => {
          waits += 1
          host.change((s) => {
            s.stale = { milestoneLists: 1, issueReads: 1 }
          })
          second = (await run()).exit
        }
      })
      expect([first.exit, second, waits]).toEqual([0, 0, 1])
      const state = host.read()
      expect(state.log.filter((line) => line.startsWith('refused'))).toHaveLength(1)
      expectArchivedIn(state, 1, [2])
    })
  })

  it('a run that created a Milestone after the other one archived the tranche retires its own', async () => {
    await withHost({}, async (host) => {
      expect((await run()).exit).toBe(0)
      host.change((s) => {
        s.stale = { milestoneLists: 1, issueReads: 1 }
      })
      const late = await run()
      expect(late.exit).toBe(0)
      expect(late.stdout).toContain('already archived')
      expectArchivedIn(host.read(), 1, [2])
    })
  })
})

describe('archive — several open Milestones left by an earlier run', () => {
  const layouts = [
    { name: 'one empty', issues: [taskIssue(11, 2), taskIssue(12, 2)], target: 2, other: 1 },
    { name: 'the tasks split over both', issues: [taskIssue(11, 2), taskIssue(12, 1)], target: 2, other: 1 },
    { name: 'no task attached', issues: [taskIssue(11), taskIssue(12)], target: 1, other: 2 }
  ]
  for (const { name, issues, target, other } of layouts) {
    it(`${name}: archived in one, the other renamed and closed`, async () => {
      await withHost({ milestones: [hostMilestone(1), hostMilestone(2)], issues, nextNumber: 3 }, async (host) => {
        expect((await run()).exit).toBe(0)
        expectArchivedIn(host.read(), target, [other])
      })
    })

    it(`${name}: the catch-up over all tranches does the same`, async () => {
      await withHost({ milestones: [hostMilestone(1), hostMilestone(2)], issues, nextNumber: 3 }, async (host) => {
        const out = await runCaptured(() => runArchiveTranches(['--yes'], archiveDeps()))
        expect(out.exit).toBe(0)
        expectArchivedIn(host.read(), target, [other])
      })
    })
  }

  it('retires one whose only description is the retrospective the program itself writes', async () => {
    const own = renderRetrospectiveSection('done-v1', [{ number: 7, issue: 11 }])
    await withHost(
      {
        milestones: [hostMilestone(1), hostMilestone(2, { description: `${own}\n` })],
        issues: [taskIssue(11, 1), taskIssue(12, 1)],
        nextNumber: 3
      },
      async (host) => {
        expect((await run()).exit).toBe(0)
        expectArchivedIn(host.read(), 1, [2])
      }
    )
  })
})

describe('archive — a duplicate kept for a person', () => {
  const written = renderRetrospectiveSection('done-v1', [])
  const cases = [
    { name: 'holds an Issue of something else', extra: [taskIssue(50, 2, false)], description: null },
    { name: 'has a description', extra: [], description: 'Our plan for the quarter.' },
    { name: 'has a note under the retrospective', extra: [], description: `${written}\n\nKeep this.` }
  ]
  for (const { name, extra, description } of cases) {
    it(`one that ${name} stays unchanged and the run ends red with the way out`, async () => {
      const kept = hostMilestone(2, { description })
      await withHost(
        {
          milestones: [hostMilestone(1), kept],
          issues: [taskIssue(11, 1), taskIssue(12, 1), ...extra],
          nextNumber: 3
        },
        async (host) => {
          const errors: string[] = []
          const originalError = console.error
          console.error = (...a: unknown[]) => void errors.push(a.join(' '))
          let out: { exit: number; stdout: string }
          try {
            out = await run()
          } finally {
            console.error = originalError
          }
          expect(out.exit).toBe(1)
          expect(out.stdout).toContain('Milestone #2 is also titled')
          const error = errors.join('\n')
          expect(error).toContain('Milestone #1')
          expect(error).toContain('Rename Milestone #2, then run `vinaya-archive tranche done-v1 --yes` again')
          const state = host.read()
          expect(state.milestones[1]).toEqual(kept)
          expect(state.milestones[0]?.state).toBe('open')
          expect(hasRetrospectiveSection(state.milestones[0]?.description ?? '', 'done-v1')).toBe(true)
          for (const issue of extra) expect(state.issues).toContainEqual(issue)
        }
      )
    })
  }
})

describe('archive — an attach the host answers with an error', () => {
  const attaches = (state: HostState) => state.log.filter((line) => line.startsWith('PATCH issues/11 ')).length

  it('one that was written goes on without a second write', async () => {
    await withHost({ faults: { '11': ['written'] } }, async (host) => {
      expect((await run()).exit).toBe(0)
      expect(attaches(host.read())).toBe(1)
      expectArchivedIn(host.read(), 1)
    })
  })

  it('one that was not written is sent once more', async () => {
    await withHost({ faults: { '11': ['lost'] } }, async (host) => {
      expect((await run()).exit).toBe(0)
      expect(attaches(host.read())).toBe(2)
      expectArchivedIn(host.read(), 1)
    })
  })

  it('two failures end the run red', async () => {
    await withHost({ faults: { '11': ['lost', 'lost'] } }, async (host) => {
      const out = await runCaptured(() => runArchiveTranches(['--yes'], archiveDeps()))
      expect(out.exit).toBe(1)
      const state = host.read()
      expect(attaches(state)).toBe(2)
      expect(state.milestones[0]?.state).toBe('open')
    })
  })
})

describe('archive — a tranche left half attached', () => {
  it('attaches the rest to the Milestone titled with the slug before closing it', async () => {
    await withHost({ milestones: [hostMilestone(3)], issues: [taskIssue(11, 3), taskIssue(12)] }, async (host) => {
      expect((await run()).exit).toBe(0)
      const state = host.read()
      expectArchivedIn(state, 3)
      const attach = state.log.findIndex((line) => line.startsWith('PATCH issues/12 '))
      expect(attach).toBeGreaterThanOrEqual(0)
      expect(attach).toBeLessThan(state.log.findIndex((line) => line.includes('"state":"closed"')))
    })
  })

  it('never moves an Issue from a Milestone with another title, nor renames that one', async () => {
    const shared = hostMilestone(9, { title: 'Shared Milestone' })
    await withHost(
      { milestones: [shared, hostMilestone(3)], issues: [taskIssue(11, 9), taskIssue(12, 3), taskIssue(13)] },
      async (host) => {
        expect((await run()).exit).toBe(0)
        const state = host.read()
        expect(state.issues.map((i) => i.milestone)).toEqual([9, 3, 3])
        expect(state.milestones.find((m) => m.number === 9)).toEqual(shared)
      }
    )
  })
})

// ---------------------------------------------------------------------------
// The reported Issues a merged task's `**Repairs:**` line names. The stand-in
// code host serves Issues and timeline pages from files; closing an Issue
// rewrites its file, so a second run reads what the first one did.
// ---------------------------------------------------------------------------

type StandInIssue = {
  number: number
  state: 'open' | 'closed'
  state_reason: string | null
  body: string
  user: { login: string }
  labels: { name: string }[]
  repository_url: string
  pull_request?: unknown
  html_url: string
  title: string
  created_at: string
  updated_at: string
}

function forgeIssue(number: number, over: Partial<StandInIssue> = {}): StandInIssue {
  return {
    number,
    state: 'open',
    state_reason: null,
    body: 'Something is broken.',
    user: { login: 'principal' },
    labels: [],
    repository_url: 'https://api.github.com/repos/acme/widget',
    html_url: `https://github.com/acme/widget/issues/${number}`,
    title: `Issue ${number}`,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over
  }
}

const taskBody = (repairs: string) =>
  `**Tier:** 1\n**Repairs:** ${repairs}\n\n## Objectives\n\nO1. It works.\n\n## Origin\n\nSee #16.\n`

const repairTask = (number: number, over: Partial<StandInIssue> = {}, repairs = '#12') =>
  forgeIssue(number, { body: taskBody(repairs), ...over })

const done = { state: 'closed', state_reason: 'completed' } as const

type ReportsHost = {
  issues: StandInIssue[]
  /** Each report's timeline, one array of mentioning Issues per page. */
  timeline?: Record<number, unknown[][]>
  provenance?: boolean
  merged?: number
  fail?: ('timeline' | 'close')[]
}

const mention = (issue: StandInIssue) => ({ event: 'cross-referenced', source: { type: 'issue', issue } })

async function runReports(host: ReportsHost): Promise<{
  exit: number
  stdout: string
  stderr: string
  closed: string[]
  calls: string[]
  /** A second run of the job on the same merge, on what the first one left. */
  again: () => Promise<{ exit: number; closed: string[] }>
}> {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-archive-reports-'))
  const merged = host.merged ?? 99
  const log = join(dir, 'calls.log')
  const prPath = join(dir, 'pr.json')
  const writePr = (provenance: boolean) =>
    writeFileSync(
      prPath,
      JSON.stringify({
        ...(provenance ? PR_WITH_PROVENANCE : PR_WITHOUT_PROVENANCE),
        body: `Closes #${merged}\n\n**Tier:** 1`
      })
    )
  writeFileSync(log, '')
  writePr(host.provenance ?? false)
  for (const issue of host.issues) {
    writeFileSync(join(dir, `issue-${issue.number}.json`), JSON.stringify(issue))
    writeFileSync(join(dir, `closed-${issue.number}.json`), JSON.stringify({ ...issue, ...done }))
  }
  for (const [report, pages] of Object.entries(host.timeline ?? {})) {
    pages.forEach((page, i) => {
      writeFileSync(join(dir, `timeline-${report}-${i + 1}.json`), JSON.stringify(page))
    })
  }
  for (const what of host.fail ?? []) writeFileSync(join(dir, `fail-${what}`), '')
  writeFileSync(
    join(dir, 'gh'),
    `#!/usr/bin/env bash
echo "$*" >> "${log}"
case "$*" in
  "api repos/acme/widget/commits/"*) echo '[{"number":42}]' ;;
  "api repos/acme/widget/issues/"*"/timeline?"*)
    [ -f "${dir}/fail-timeline" ] && exit 1
    n="\${2#*issues/}"
    cat "${dir}/timeline-\${n%%/*}-\${2##*page=}.json" 2>/dev/null || echo '[]'
    ;;
  "api repos/acme/widget/issues/"*"/comments?"*) echo '[]' ;;
  "api repos/acme/widget/issues/"*) cat "${dir}/issue-\${2##*/}.json" ;;
  "api -X PATCH repos/acme/widget/issues/"*)
    case "$*" in *state_reason=completed) [ -f "${dir}/fail-close" ] && exit 1 ;; esac
    cp "${dir}/closed-\${4##*/}.json" "${dir}/issue-\${4##*/}.json"
    cat "${dir}/issue-\${4##*/}.json"
    ;;
  "pr view"*) cat "${prPath}" ;;
  "pr comment"*) cat > /dev/null ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 }
  )
  const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  const closedReports = () =>
    calls()
      .filter((c) => isClose(c) && c.endsWith('state_reason=completed'))
      .map((c) => c.split(' ')[3]?.split('/').pop() as string)

  const run = async () => {
    const originalPath = process.env.PATH
    const originalError = console.error
    let stderr = ''
    process.env.PATH = `${dir}:${originalPath}`
    console.error = (...a: unknown[]) => {
      stderr += `${a.join(' ')}\n`
    }
    try {
      return { ...(await runCaptured(() => runArchive(['--merge-sha=deadbeef'], archiveDeps()))), stderr }
    } finally {
      process.env.PATH = originalPath
      console.error = originalError
    }
  }

  const first = await run()
  return {
    ...first,
    closed: closedReports(),
    calls: calls(),
    again: async () => {
      writePr(true)
      for (const what of host.fail ?? []) rmSync(join(dir, `fail-${what}`), { force: true })
      writeFileSync(log, '')
      const { exit } = await run()
      return { exit, closed: closedReports() }
    }
  }
}

describe('vinaya archive — a reported Issue closes after its last repair', () => {
  it('the only repair closes the report, though its own task Issue still reads open', async () => {
    const task = repairTask(99)
    const out = await runReports({ issues: [task, forgeIssue(12)], timeline: { 12: [[mention(task)]] } })
    expect(out.exit).toBe(0)
    expect(out.closed).toEqual(['12'])
    expect(out.calls).toContain('api -X PATCH repos/acme/widget/issues/12 -f state=closed -f state_reason=completed')
  })

  it('the first of two leaves it open and names the other; the second closes it', async () => {
    const first = repairTask(99)
    const second = repairTask(101)
    const before = await runReports({
      issues: [first, second, forgeIssue(12)],
      timeline: { 12: [[mention(first), mention(second)]] }
    })
    expect(before.exit).toBe(0)
    expect(before.closed).toEqual([])
    expect(before.stdout).toContain('reported Issue #12 left open — task Issue #101 is open.')

    const firstDone = repairTask(99, done)
    const after = await runReports({
      merged: 101,
      issues: [firstDone, second, forgeIssue(12)],
      timeline: { 12: [[mention(firstDone), mention(second)]] }
    })
    expect(after.closed).toEqual(['12'])
  })

  it('a sibling closed as not planned keeps it open and is named', async () => {
    const sibling = repairTask(101, { state: 'closed', state_reason: 'not_planned' })
    const out = await runReports({ issues: [repairTask(99), forgeIssue(12)], timeline: { 12: [[mention(sibling)]] } })
    expect(out.exit).toBe(0)
    expect(out.closed).toEqual([])
    expect(out.stdout).toContain('left open — task Issue #101 was closed as not planned.')
  })

  it('finds a sibling on the second page of the timeline', async () => {
    const page1 = Array.from({ length: 100 }, () => ({ event: 'labeled' }))
    const out = await runReports({
      issues: [repairTask(99), forgeIssue(12)],
      timeline: { 12: [page1, [mention(repairTask(101))]] }
    })
    expect(out.closed).toEqual([])
    expect(out.stdout).toContain('task Issue #101 is open')
  })

  it('an open Issue of a stranger with the same line neither closes nor holds a report', async () => {
    const stranger = repairTask(101, { user: { login: 'stranger' } }, '#12, #13')
    const out = await runReports({
      issues: [repairTask(99), forgeIssue(12), forgeIssue(13)],
      timeline: { 12: [[mention(stranger)]], 13: [[mention(stranger)]] }
    })
    expect(out.closed).toEqual(['12'])
  })

  it('a merged task Issue written by a stranger closes none', async () => {
    const out = await runReports({ issues: [repairTask(99, { user: { login: 'stranger' } }), forgeIssue(12)] })
    expect(out.exit).toBe(0)
    expect(out.closed).toEqual([])
  })

  it('leaves alone a pull request, task Issues, a mention under Origin and another repository', async () => {
    const elsewhere = repairTask(101, { repository_url: 'https://api.github.com/repos/acme/other' })
    const out = await runReports({
      issues: [
        repairTask(99, {}, '#12, #13, #14, #15'),
        forgeIssue(12),
        forgeIssue(13, { pull_request: {} }),
        forgeIssue(14, { labels: [{ name: trancheLabel('other') }] }),
        repairTask(15, {}, '#17'),
        forgeIssue(16),
        forgeIssue(17)
      ],
      timeline: { 12: [[mention(elsewhere)]] }
    })
    expect(out.exit).toBe(0)
    expect(out.closed).toEqual(['12'])
  })

  it('a run that finds the merge already recorded still closes an open report', async () => {
    const out = await runReports({ provenance: true, issues: [repairTask(99), forgeIssue(12)] })
    expect(out.exit).toBe(0)
    expect(out.calls.some((c) => c.startsWith('pr comment'))).toBe(false)
    expect(out.closed).toEqual(['12'])
    expect(await out.again()).toEqual({ exit: 0, closed: [] })
  })

  it('writes nothing to a closed report', async () => {
    const out = await runReports({ issues: [repairTask(99), forgeIssue(12, done)] })
    expect(out.exit).toBe(0)
    expect(out.closed).toEqual([])
    expect(out.stdout).toContain('reported Issue #12 is already closed')
  })

  for (const what of ['timeline', 'close'] as const) {
    it(`a failed ${what} ends with exit code 1 after the task's Issue was closed, and a second run repairs it`, async () => {
      const out = await runReports({ fail: [what], issues: [repairTask(99), forgeIssue(12)] })
      expect(out.exit).toBe(1)
      expect(out.stderr).toContain('reported Issue #12 was not looked after')
      expect(out.calls).toContain('api -X PATCH repos/acme/widget/issues/99 -f state=closed')
      expect(await out.again()).toEqual({ exit: 0, closed: ['12'] })
    })
  }
})

// ---------------------------------------------------------------------------
// The same commands over the in-memory tracker. `gh` answers only what is asked
// of the code host: commits, pull requests and a Milestone's whole content.
// ---------------------------------------------------------------------------

/** A tracker whose references read as GitHub's numbers do. */
function numbered(options: MemoryTrackerOptions = {}): Tracker {
  return createMemoryTracker({ user: 'principal', reference: (_kind, sequence) => String(sequence), ...options })
}

/** The same tracker, answering that a stranger wrote the tasks of `refs`. */
function writtenByStranger(tracker: Tracker, refs: string[]): Tracker {
  const claim = (task: Task): Task => (refs.includes(task.ref) ? { ...task, author: 'stranger' } : task)
  return {
    ...tracker,
    getTask: async (ref) => {
      const task = await tracker.getTask(ref)
      return task && claim(task)
    },
    listMentions: async (ref) => (await tracker.listMentions(ref)).map(claim)
  }
}

/** A merge whose commit belongs to a pull request closing the task `1`, and what reached standard error. */
async function mergeOver(tracker: Tracker): Promise<{ exit: number; stdout: string; stderr: string }> {
  let stderr = ''
  const originalError = console.error
  console.error = (...a: unknown[]) => {
    stderr += `${a.join(' ')}\n`
  }
  try {
    return await withFakeGh({ ...PR_WITHOUT_PROVENANCE, body: 'Closes #1\n\n**Tier:** 1' }, async () => ({
      ...(await runCaptured(() => runArchive(['--merge-sha=deadbeef'], archiveDeps({ tracker: () => tracker })))),
      stderr
    }))
  } finally {
    console.error = originalError
  }
}

/** Task `1` repairs reports `2` and `3`; task `4` repairs `3` too and is still open. */
async function repairsFixture(options: MemoryTrackerOptions = {}): Promise<Tracker> {
  const tracker = numbered(options)
  await tracker.createTask({ title: 'Merged', body: taskBody('#2, #3') })
  await tracker.createTask({ title: 'First report', body: 'Broken.' })
  await tracker.createTask({ title: 'Second report', body: 'Broken too.' })
  await tracker.createTask({ title: 'Sibling', body: taskBody('#3') })
  return tracker
}

const statesOf = async (tracker: Tracker) =>
  (await createdTasks(tracker)).map((task) => `${task.ref} ${task.state} ${task.closeReason ?? '-'}`)

/** Every task of a fixture, by reference: read one by one, so a fault on a list does not hide them. */
async function createdTasks(tracker: Tracker): Promise<Task[]> {
  const tasks: Task[] = []
  for (let ref = 1; ; ref++) {
    const task = await tracker.getTask(String(ref))
    if (task === null) return tasks
    tasks.push(task)
  }
}

describe('vinaya archive — over the in-memory tracker', () => {
  it('closes the merged task with no reason, and each report whose repairing tasks are all done', async () => {
    const tracker = await repairsFixture()
    const out = await mergeOver(tracker)
    expect(out.exit).toBe(0)
    expect(out.stdout).toContain('[vinaya-archive] Issue #1 confirmed CLOSED.')
    expect(out.stdout).toContain('reported Issue #3 left open — task Issue #4 is open.')
    expect(await statesOf(tracker)).toEqual(['1 closed -', '2 closed completed', '3 open -', '4 open -'])
  })

  it('a repairing task a stranger wrote holds no report open', async () => {
    const tracker = await repairsFixture()
    expect((await mergeOver(writtenByStranger(tracker, ['4']))).exit).toBe(0)
    expect(await statesOf(tracker)).toEqual(['1 closed -', '2 closed completed', '3 closed completed', '4 open -'])
  })

  it('ignores the repair line of a merged task a stranger wrote', async () => {
    const tracker = await repairsFixture()
    const out = await mergeOver(writtenByStranger(tracker, ['1']))
    expect(out.exit).toBe(0)
    expect(out.stdout).toContain('its `**Repairs:**` line is ignored')
    expect(await statesOf(tracker)).toEqual(['1 closed -', '2 open -', '3 open -', '4 open -'])
  })

  it('leaves a task that is already closed with the reason it has', async () => {
    const tracker = await repairsFixture()
    await tracker.updateTask('1', { state: 'closed', closeReason: 'not_planned' })
    expect((await mergeOver(tracker)).exit).toBe(0)
    expect((await tracker.getTask('1'))?.closeReason).toBe('not_planned')
  })

  it('names the reason a sibling was closed with when it is neither of the two', async () => {
    const tracker = await repairsFixture()
    const listMentions = tracker.listMentions
    tracker.listMentions = async (ref) =>
      (await listMentions(ref)).map((task) =>
        task.ref === '4' ? { ...task, state: 'closed' as const, otherCloseReason: 'duplicate' } : task
      )
    const out = await mergeOver(tracker)
    expect(out.stdout).toContain('task Issue #4 was closed as duplicate.')
  })
})

/** Two open Milestones titled `done-v1`, numbered `1` and `2`, with one closed task on each. */
async function twinsFixture(options: MemoryTrackerOptions = {}): Promise<Tracker> {
  const twin = { title: 'done-v1', state: 'open' as const }
  const tracker = numbered({ groups: [twin, twin], ...options })
  for (const title of ['One', 'Two']) {
    await tracker.createTask({ title, labels: [trancheLabel('done-v1')], group: 'done-v1' })
  }
  await tracker.updateTask('2', { groupRef: '2' })
  for (const ref of ['1', '2']) await tracker.updateTask(ref, { state: 'closed' })
  return tracker
}

/** A `gh` that answers each Milestone's whole content, no merged pull request, and nothing else. */
async function withContents<T>(contents: Record<string, object[]> | 'fail', fn: () => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-archive-contents-'))
  const cases = Object.entries(contents === 'fail' ? {} : contents)
    .map(([number, items]) => `  "api --paginate "*"milestone=${number}&"*) echo '${JSON.stringify(items)}' ;;`)
    .join('\n')
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh\ncase "$*" in\n  "pr list"*) echo '[]' ;;\n${cases}\n  *) exit 1 ;;\nesac\n`,
    {
      mode: 0o755
    }
  )
  const originalPath = process.env.PATH
  process.env.PATH = `${dir}:${originalPath}`
  try {
    return await fn()
  } finally {
    process.env.PATH = originalPath
    rmSync(dir, { recursive: true, force: true })
  }
}

const archiveOver = (tracker: Tracker) =>
  runCaptured(() => runArchiveTranche(['done-v1', '--yes'], archiveDeps({ tracker: () => tracker })))

const placesOf = async (tracker: Tracker) => ({
  tasks: (await createdTasks(tracker)).map((task) => task.groupRef),
  groups: [await tracker.getGroup('1'), await tracker.getGroup('2')]
})

describe('archive tranche — over the in-memory tracker', () => {
  it('gathers the tasks of two groups with one title into one, and retires and closes the other', async () => {
    const tracker = await twinsFixture()
    const out = await withContents({ '2': [{ number: 2 }] }, () => archiveOver(tracker))
    expect(out.exit).toBe(0)
    const { tasks, groups } = await placesOf(tracker)
    expect(tasks).toEqual(['1', '1'])
    expect(groups[0]).toMatchObject({ title: 'done-v1', state: 'closed' })
    expect(groups[1]).toMatchObject({ title: 'done-v1 duplicate 2', state: 'closed' })
  })

  it('leaves a group that holds a pull request as it is', async () => {
    const tracker = await twinsFixture()
    const kept = await tracker.getGroup('2')
    const out = await withContents({ '2': [{ number: 2 }, { number: 77, pull_request: true }] }, () =>
      archiveOver(tracker)
    )
    expect(out.exit).toBe(0)
    expect(out.stdout).toContain('Milestone #2 is also titled')
    const { tasks, groups } = await placesOf(tracker)
    expect(tasks).toEqual(['1', '2'])
    expect(groups[1]).toEqual(kept)
  })
})

describe('archive — a rejected read closes and moves nothing on its account', () => {
  it('the task read before a merge closes it', async () => {
    const tracker = await repairsFixture({ faults: { getTask: 'down' } })
    const update = tracker.updateTask
    let writes = 0
    tracker.updateTask = (ref, change) => {
      writes++
      return update(ref, change)
    }
    await expect(mergeOver(tracker)).rejects.toThrow('getTask: down')
    expect(writes).toBe(0)
  })

  it('the mentions of a report leave it open and end the job red', async () => {
    const tracker = await repairsFixture({ faults: { listMentions: 'down' } })
    const out = await mergeOver(tracker)
    expect(out.exit).toBe(1)
    expect(out.stderr).toContain('reported Issue #2 was not looked after: listMentions: down')
    expect(await statesOf(tracker)).toEqual(['1 closed -', '2 open -', '3 open -', '4 open -'])
  })

  for (const operation of ['listTasks', 'listGroups'] as const) {
    it(`${operation}: closing a set of tasks ends in failure`, async () => {
      const tracker = await twinsFixture({ faults: { [operation]: 'down' } })
      const before = await placesOf(tracker)
      await expect(withContents({ '2': [{ number: 2 }] }, () => archiveOver(tracker))).rejects.toThrow(
        `${operation}: down`
      )
      expect(await placesOf(tracker)).toEqual(before)
    })
  }

  it('the read of the Milestone the tasks share', async () => {
    const tracker = numbered({ groups: [{ title: 'Shared', state: 'open' }], faults: { getGroup: 'down' } })
    await tracker.createTask({ title: 'One', labels: [trancheLabel('done-v1')], group: 'Shared' })
    await tracker.updateTask('1', { state: 'closed' })
    await expect(withContents({}, () => archiveOver(tracker))).rejects.toThrow('getGroup: down')
    expect((await tracker.listGroups())[0]).toMatchObject({ state: 'open', description: null })
  })

  it('the list of labels over every tranche', async () => {
    const tracker = await twinsFixture({ faults: { listLabels: 'down' } })
    const before = await placesOf(tracker)
    await expect(runArchiveTranches(['--yes'], archiveDeps({ tracker: () => tracker }))).rejects.toThrow(
      'listLabels: down'
    )
    expect(await placesOf(tracker)).toEqual(before)
  })

  it('the content of a duplicate Milestone', async () => {
    const tracker = await twinsFixture()
    const before = await placesOf(tracker)
    await expect(withContents('fail', () => archiveOver(tracker))).rejects.toThrow()
    expect(await placesOf(tracker)).toEqual(before)
  })
})
