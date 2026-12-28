import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../src/contract/catalogue.js'
import { type FollowOptions, followPullRequest, type Gh, syncForge } from '../src/forge/sync.js'
import { createFolderSource } from '../src/reader/folder-source.js'
import type { OtelRecord } from '../src/reader/records.js'
import { createReader } from '../src/reader/source.js'
import { sessionMarkOf } from '../src/hooks/core.js'
import { connect } from '../src/writer/connect.js'

const REPO = 'acme/widgets'
const RUN = 'claude-code-0123456789abcdef0123456789abcdef'
const HEAD = 'a'.repeat(40)
const HEAD2 = 'b'.repeat(40)
const MERGE = 'c'.repeat(40)

type Pr = {
  number: number
  url: string
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  headRefOid: string
  baseRefName: string
  createdAt: string
  mergedAt: string | null
  closedAt: string | null
  mergedBy: { login: string } | null
  mergeCommit: { oid: string } | null
  mergeable: string
  isCrossRepository: boolean
  /** The head branch's name; `feature/x` when not given. */
  headRef?: string
}

function pr(over: Partial<Pr> = {}): Pr {
  return {
    number: 7,
    url: `https://github.com/${REPO}/pull/7`,
    state: 'OPEN',
    headRefOid: HEAD,
    baseRefName: 'main',
    createdAt: new Date(Date.now() + 1000).toISOString(),
    mergedAt: null,
    closedAt: null,
    mergedBy: null,
    mergeCommit: null,
    mergeable: 'MERGEABLE',
    isCrossRepository: false,
    ...over
  }
}

/** The pull request as `gh pr view --json` names its head branch. */
const withBranch = (p: Pr) => ({ ...p, headRefName: p.headRef ?? 'feature/x' })

/** A forge whose answers each test step sets; every call is kept. */
function forge() {
  const world = {
    pulls: [] as Pr[],
    checks: {} as Record<string, { name: string; status: string; conclusion: string | null; started_at?: string }[]>,
    statuses: {} as Record<string, { context: string; state: string }[]>,
    commits: [] as { sha: string; commit: { message: string; committer: { date: string } } }[],
    revertPulls: [] as { number: number; mergedAt: string | null }[],
    /** The commits each pull request holds; by default the one the run recorded. */
    prCommits: {} as Record<number, string[]>,
    /** The pull requests GitHub associates with each commit, whatever their head branch is called. */
    commitPulls: {} as Record<string, number[]>,
    down: false,
    calls: [] as string[]
  }
  const gh: Gh = (args) => {
    world.calls.push(args.join(' '))
    if (world.down) return undefined
    if (args[0] === 'pr' && args[1] === 'list' && args.includes('--head')) {
      const branch = args[args.indexOf('--head') + 1]
      return JSON.stringify(world.pulls.filter((p) => (p.headRef ?? 'feature/x') === branch).map(withBranch))
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      const found = world.pulls.find((p) => String(p.number) === args[2])
      return found === undefined ? undefined : JSON.stringify(withBranch(found))
    }
    if (args[0] === 'pr' && args[1] === 'list' && args.includes('--search')) return JSON.stringify(world.revertPulls)
    if (args[0] === 'api' && /\/commits\/[0-9a-f]+\/pulls\?/.test(args[1] ?? '')) {
      const sha = args[1]?.split('/commits/')[1]?.split('/')[0] ?? ''
      return JSON.stringify(
        (world.commitPulls[sha] ?? [])
          .flatMap((number) => world.pulls.filter((p) => p.number === number))
          .map((p) => ({
            number: p.number,
            created_at: p.createdAt,
            merged_at: p.mergedAt,
            closed_at: p.closedAt,
            head: { ref: p.headRef, repo: { full_name: p.isCrossRepository ? 'mallory/widgets' : REPO } }
          }))
      )
    }
    if (args[0] === 'api' && /\/pulls\/\d+\/commits/.test(args[1] ?? '')) {
      const number = Number(args[1]?.match(/\/pulls\/(\d+)\//)?.[1])
      return JSON.stringify((world.prCommits[number] ?? [HEAD]).map((sha) => ({ sha })))
    }
    if (args[0] === 'api' && args[1]?.includes('/check-runs')) {
      const sha = args[1].split('/commits/')[1]?.split('/')[0] ?? ''
      const page = Number(args[1].match(/[?&]page=(\d+)/)?.[1] ?? 1)
      const all = world.checks[sha] ?? []
      return JSON.stringify({ total_count: all.length, check_runs: all.slice((page - 1) * 100, page * 100) })
    }
    if (args[0] === 'api' && args[1]?.includes('/status?')) {
      const sha = args[1].split('/commits/')[1]?.split('/')[0] ?? ''
      return JSON.stringify({ state: 'pending', statuses: world.statuses[sha] ?? [] })
    }
    if (args[0] === 'api' && args[1]?.includes('/commits?')) {
      const page = Number(args[1].match(/[?&]page=(\d+)/)?.[1] ?? 1)
      const since = decodeURIComponent(args[1].match(/[?&]since=([^&]+)/)?.[1] ?? '')
      const after = world.commits.filter((c) => since === '' || c.commit.committer.date >= since)
      return JSON.stringify(after.slice((page - 1) * 100, page * 100))
    }
    return undefined
  }
  return { world, gh }
}

async function repo(branches: string[] = ['feature/x']) {
  const temp = mkdtempSync(join(tmpdir(), 'vinaya-forge-'))
  const repoRoot = join(temp, 'repo')
  const runtimeDir = join(temp, 'runtime')
  mkdirSync(repoRoot)
  writeFileSync(join(repoRoot, 'log.config.json'), JSON.stringify({ runtimeDir }))
  const log = connect({ repoRoot, repository: REPO, runId: RUN })
  log.run.started({ process: 'claude-code' })
  for (const branch of branches) log.change.saved({ branch, commit: HEAD })
  await log.shutdown()
  const logs = join(runtimeDir, 'logs')
  const folder = join(logs, readdirSync(logs)[0] ?? '')
  const read = async (): Promise<OtelRecord[]> =>
    (await createReader(createFolderSource({ folder, runId: RUN })).readAll()).records.filter(
      (r) => r.name !== E.runStarted
    )
  const sync = (gh: Gh, now?: () => number, runId?: string) =>
    syncForge({
      folder,
      repoRoot,
      repository: REPO,
      gh,
      ...(now === undefined ? {} : { now }),
      ...(runId === undefined ? {} : { runId })
    })
  return { folder, read, sync, clean: () => rmSync(temp, { recursive: true, force: true }) }
}

const names = (records: readonly OtelRecord[]) => records.filter((r) => r.name !== E.changeSaved).map((r) => r.name)

test('a run is linked to the pull request of the branch it recorded, and each fact is written once', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    world.pulls = [pr()]
    world.checks[HEAD] = [{ name: 'test', status: 'in_progress', conclusion: null }]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened'])
    const opened = (await r.read()).find((x) => x.name === E.changeOpened)
    expect(opened?.attributes[A.change]).toBe('7')
    expect(opened?.attributes[A.changeLink]).toBe(`https://github.com/${REPO}/pull/7`)
    expect(opened?.attributes[A.workRef]).toBe(`${REPO}#7`)

    world.checks[HEAD] = [
      { name: 'test', status: 'completed', conclusion: 'failure' },
      { name: 'lint', status: 'completed', conclusion: 'success' }
    ]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['checks.ci red'])
    expect((await r.sync(gh))[0]?.wrote).toEqual([])
    const records = await r.read()
    const notPassed = records.find((x) => x.name === E.checkNotPassed)
    expect(notPassed?.attributes[A.checkName]).toBe('test')
    const ran = records.find((x) => x.kind === 'span' && x.attributes[A.checksRan] !== undefined)
    expect(ran?.attributes[A.checksRan]).toBe(2)
    expect(ran?.attributes[A.failedNames]).toEqual(['test'])
    expect(records.every((x) => x.name === E.changeSaved || x.attributes[A.workRef] === `${REPO}#7`)).toBe(true)
  } finally {
    r.clean()
  }
})

test('a new head commit gets its own CI result; a conflict and its recovery are each written once', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    world.pulls = [pr({ mergeable: 'CONFLICTING' })]
    world.checks[HEAD] = [{ name: 'test', status: 'completed', conclusion: 'failure' }]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened', 'checks.ci red', 'change.conflicted'])
    expect((await r.sync(gh))[0]?.wrote).toEqual([])
    world.pulls = [pr({ headRefOid: HEAD2, mergeable: 'MERGEABLE' })]
    world.checks[HEAD2] = [{ name: 'test', status: 'completed', conclusion: 'success' }]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['checks.ci green', 'change.recovered'])
    expect((await r.sync(gh))[0]?.wrote).toEqual([])
  } finally {
    r.clean()
  }
})

test('a merge is the run approved; a later revert commit of the merge is an escape, written once', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    const mergedAt = new Date(Date.now() + 5000).toISOString()
    world.pulls = [
      pr({ state: 'MERGED', mergedAt, closedAt: mergedAt, mergedBy: { login: 'dana' }, mergeCommit: { oid: MERGE } })
    ]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened', 'change.merged', 'run.stop_rule_met approved'])
    world.commits = [
      {
        sha: 'd'.repeat(40),
        commit: { message: `Revert "x"\n\nThis reverts commit ${MERGE}.`, committer: { date: mergedAt } }
      }
    ]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.reverted'])
    expect(await r.sync(gh)).toEqual([])
    const records = await r.read()
    expect(names(records).sort()).toEqual([E.changeMerged, E.changeOpened, E.changeReverted, E.stopRuleMet].sort())
    const merged = records.find((x) => x.name === E.changeMerged)
    expect(merged?.attributes[A.actor]).toBe('dana')
    expect(merged?.time).toBe(String(Date.parse(mergedAt) * 1_000_000))
    expect(records.find((x) => x.name === E.stopRuleMet)?.attributes[A.rule]).toBe('approved')
  } finally {
    r.clean()
  }
})

test('a revert pull request that names the merged one is an escape too', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    const mergedAt = new Date(Date.now() + 5000).toISOString()
    world.pulls = [pr({ state: 'MERGED', mergedAt, mergeCommit: { oid: MERGE } })]
    await r.sync(gh)
    world.revertPulls = [{ number: 9, mergedAt }]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.reverted'])
    expect((await r.read()).find((x) => x.name === E.changeReverted)?.attributes[A.reason]).toBe(
      'reverted by pull request 9'
    )
  } finally {
    r.clean()
  }
})

test('a closed pull request is written as closed with no approval, and is not read again', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    const closedAt = new Date(Date.now() + 5000).toISOString()
    world.pulls = [pr({ state: 'CLOSED', closedAt })]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened', 'change.closed'])
    world.calls.length = 0
    expect(await r.sync(gh)).toEqual([])
    expect(world.calls).toEqual([])
  } finally {
    r.clean()
  }
})

test('a pull request that ended before the run began is not the run’s; a run with no branch is not read', async () => {
  const { world, gh } = forge()
  const r = await repo()
  const none = await repo([])
  try {
    const before = new Date(Date.now() - 86_400_000).toISOString()
    world.pulls = [pr({ state: 'MERGED', createdAt: before, mergedAt: before, mergeCommit: { oid: MERGE } })]
    expect(await r.sync(gh)).toEqual([])
    world.calls.length = 0
    expect(await none.sync(gh)).toEqual([])
    expect(world.calls).toEqual([])
  } finally {
    r.clean()
    none.clean()
  }
})

test('a forge that cannot be read writes nothing and the next sync writes it', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    world.pulls = [pr()]
    world.down = true
    expect(await r.sync(gh)).toEqual([])
    world.down = false
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened'])
  } finally {
    r.clean()
  }
})

test('a merge older than the revert window is no longer read', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    const mergedAt = new Date(Date.now() + 5000).toISOString()
    world.pulls = [pr({ state: 'MERGED', mergedAt, mergeCommit: { oid: MERGE } })]
    await r.sync(gh)
    world.calls.length = 0
    expect(await r.sync(gh, () => Date.parse(mergedAt) + 31 * 86_400_000)).toEqual([])
    expect(world.calls).toEqual([])
  } finally {
    r.clean()
  }
})

test('two syncs of one run at once, in two processes, write its pull request once', async () => {
  const r = await repo()
  const sync = fileURLToPath(new URL('../src/forge/sync.ts', import.meta.url))
  const script = join(r.folder, '..', 'sync-once.ts')
  const opened = JSON.stringify(pr())
  writeFileSync(
    script,
    [
      `import { syncForge } from ${JSON.stringify(sync)}`,
      `const pull = ${opened}`,
      'const gh = (args: string[]) => {',
      '  // A slow forge: both processes are reading it at the same time.',
      '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)',
      "  if (args[1] === 'list') return JSON.stringify([pull])",
      "  if (args[1] === 'view') return JSON.stringify(pull)",
      `  if (args[1]?.includes('/pulls/')) return JSON.stringify([{ sha: '${HEAD}' }])`,
      "  return JSON.stringify(args[1]?.includes('/status?') ? { statuses: [] } : { check_runs: [] })",
      '}',
      `const out = await syncForge({ folder: process.argv[2], repoRoot: process.argv[3], repository: '${REPO}', gh })`,
      'console.log(JSON.stringify(out))'
    ].join('\n')
  )
  try {
    const run = () =>
      Bun.spawn([process.execPath, script, r.folder, join(r.folder, '..', '..', '..', 'repo')], { stdout: 'pipe' })
    const children = [run(), run()]
    const outs = await Promise.all(children.map((child) => new Response(child.stdout).text()))
    expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0])
    expect(outs.flatMap((out) => JSON.parse(out).flatMap((x: { wrote: string[] }) => x.wrote))).toEqual([
      'change.opened'
    ])
    expect((await r.read()).filter((x) => x.name === E.changeOpened)).toHaveLength(1)
    expect(readdirSync(join(r.folder, '.forge-sync')).filter((name) => name.endsWith('.lock'))).toEqual([])
  } finally {
    r.clean()
  }
}, 60_000)

test('a check that failed and passed on its next run is green, whatever order the forge lists them', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    world.pulls = [pr()]
    const gate = (conclusion: string, at: string) => ({
      name: 'review gate',
      status: 'completed',
      conclusion,
      started_at: at
    })
    world.checks[HEAD] = [gate('success', '2026-01-01T02:49:00Z'), gate('failure', '2026-01-01T02:45:00Z')]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened', 'checks.ci green'])
    // A newer run that fails turns it red again.
    world.checks[HEAD] = [...(world.checks[HEAD] ?? []), gate('failure', '2026-01-01T03:00:00Z')]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['checks.ci red'])
  } finally {
    r.clean()
  }
})

test('CI read from commit statuses too, every check-run page, and a re-run on the same head', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    world.pulls = [pr()]
    // CI that reports only through commit statuses.
    world.statuses[HEAD] = [{ context: 'ci/build', state: 'pending' }]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened'])
    world.statuses[HEAD] = [{ context: 'ci/build', state: 'failure' }]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['checks.ci red'])
    expect((await r.read()).find((x) => x.name === E.checkNotPassed)?.attributes[A.checkName]).toBe('ci/build')
    expect((await r.sync(gh))[0]?.wrote).toEqual([])
    // The failing status is re-run green on the same head.
    world.statuses[HEAD] = [{ context: 'ci/build', state: 'success' }]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['checks.ci green'])
    expect((await r.sync(gh))[0]?.wrote).toEqual([])

    // A head with more than one page of check runs is judged on all of them: the failure is on page 2.
    world.pulls = [pr({ headRefOid: HEAD2 })]
    world.checks[HEAD2] = [
      ...Array.from({ length: 100 }, (_, i) => ({ name: `ok-${i}`, status: 'completed', conclusion: 'success' })),
      { name: 'late', status: 'completed', conclusion: 'failure' }
    ]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['checks.ci red'])
    const ran = (await r.read()).filter((x) => x.kind === 'span' && x.attributes[A.checksRan] !== undefined).at(-1)
    expect(ran?.attributes[A.checksRan]).toBe(101)
    expect(ran?.attributes[A.failedNames]).toEqual(['late'])
  } finally {
    r.clean()
  }
})

test('a run id shaped like a path is never synced, and no file is made outside the state folder', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    world.pulls = [pr()]
    // A dead-looking lock where a traversing id would point: a sync of that id would take it over and remove it.
    const outside = join(r.folder, 'escape.lock')
    writeFileSync(outside, 'not the sync’s')
    const old = new Date(Date.now() - 10 * 60_000)
    utimesSync(outside, old, old)
    for (const bad of ['../escape', '..', 'a/b', '.hidden', 'x..y'])
      expect(await r.sync(gh, undefined, bad)).toEqual([])
    expect(existsSync(outside)).toBe(true)
    expect(world.calls).toEqual([])
    expect((await r.sync(gh, undefined, RUN))[0]?.wrote).toEqual(['change.opened'])
  } finally {
    r.clean()
  }
})

test('a lock left by a sync that died is taken over; a fresh lock is waited for', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    world.pulls = [pr()]
    const state = join(r.folder, '.forge-sync')
    mkdirSync(state, { recursive: true })
    const lock = join(state, `${RUN}.lock`)
    writeFileSync(lock, 'dead')
    const old = new Date(Date.now() - 10 * 60_000)
    utimesSync(lock, old, old)
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened'])
    expect(readdirSync(state).filter((name) => name.includes('.lock'))).toEqual([])
  } finally {
    r.clean()
  }
})

test('a repository name not shaped owner/repo is never put into a forge read', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    world.pulls = [pr()]
    for (const repository of ['acme/../../user', 'acme/x?y=1', 'acme/x#y', 'acme', 'a/b/c', '-x/y', 'acme/..'])
      expect(await syncForge({ folder: r.folder, repoRoot: r.folder, repository, gh })).toEqual([])
    expect(world.calls).toEqual([])
  } finally {
    r.clean()
  }
})

test('a sync marks its lock alive at each forge read, so a slow sync is never taken for a dead one', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    world.pulls = [pr()]
    const lock = join(r.folder, '.forge-sync', `${RUN}.lock`)
    const ages: number[] = []
    let first = true
    const slow: Gh = (args) => {
      if (first) {
        // The sync has run for ten minutes since it took the lock.
        const old = new Date(Date.now() - 10 * 60_000)
        utimesSync(lock, old, old)
        first = false
      } else ages.push(Date.now() - statSync(lock).mtimeMs)
      return gh(args)
    }
    expect((await r.sync(slow))[0]?.wrote).toEqual(['change.opened'])
    expect(ages.length).toBeGreaterThan(0)
    expect(Math.max(...ages)).toBeLessThan(60_000)
  } finally {
    r.clean()
  }
})

test('a revert behind more than a page of later commits is found, and later syncs read only newer commits', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    const base = Date.now() + 5000
    const mergedAt = new Date(base).toISOString()
    world.pulls = [pr({ state: 'MERGED', mergedAt, mergeCommit: { oid: MERGE } })]
    const at = (i: number) => new Date(base + i * 1000).toISOString()
    const commit = (i: number, message = `work ${i}`) => ({
      sha: i.toString(16).padStart(40, '0'),
      commit: { message, committer: { date: at(i) } }
    })
    // Newest first, as GitHub lists them: 150 commits landed after the merge.
    world.commits = Array.from({ length: 150 }, (_, k) => commit(150 - k))
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened', 'change.merged', 'run.stop_rule_met approved'])
    // The next sync starts from the newest commit it read.
    world.calls.length = 0
    expect(await r.sync(gh)).toEqual([{ runId: RUN, pr: 7, wrote: [] }])
    expect(world.calls.filter((c) => c.includes('/commits?'))).toEqual([
      expect.stringContaining(`since=${encodeURIComponent(at(150))}`)
    ])
    // A revert lands, then 120 more commits on top of it.
    world.commits = [
      ...Array.from({ length: 120 }, (_, k) => commit(400 - k)),
      commit(200, `Revert "x"\n\nThis reverts commit ${MERGE}.`),
      ...world.commits
    ]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.reverted'])
  } finally {
    r.clean()
  }
})

test('a pull request is the run’s only when opened from this repository and holding a commit the run recorded', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    // A fork's branch of the same name, and a later pull request reusing the name, hold none of the run's commits.
    world.pulls = [pr({ number: 8, isCrossRepository: true }), pr({ number: 9 })]
    world.prCommits[9] = ['e'.repeat(40)]
    expect(await r.sync(gh)).toEqual([])
    expect((await r.read()).some((x) => x.name === E.changeOpened)).toBe(false)
    world.pulls.push(pr({ number: 7, createdAt: new Date(Date.now() + 500).toISOString() }))
    expect((await r.sync(gh))[0]).toEqual({ runId: RUN, pr: 7, wrote: ['change.opened'] })
  } finally {
    r.clean()
  }
})

test('a run is linked by a recorded commit to a pull request whose head branch has another name, and gets its facts', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    const opened = new Date(Date.now() + 500).toISOString()
    // The run recorded feature/x; the same commit was pushed as renamed/x and opened there. A fork's pull request
    // holding the commit too is never the run's, though it is the newest.
    world.pulls = [
      pr({ number: 12, headRef: 'renamed/x', createdAt: opened }),
      pr({
        number: 13,
        headRef: 'renamed/x',
        isCrossRepository: true,
        createdAt: new Date(Date.now() + 900).toISOString()
      })
    ]
    world.commitPulls[HEAD] = [13, 12]
    world.checks[HEAD] = [{ name: 'test', status: 'completed', conclusion: 'success' }]
    expect((await r.sync(gh))[0]).toEqual({ runId: RUN, pr: 12, wrote: ['change.opened', 'checks.ci green'] })
    expect(world.calls.some((c) => c.startsWith('pr view 13'))).toBe(false)
    const records = await r.read()
    expect(records.find((x) => x.name === E.changeOpened)?.attributes[A.change]).toBe('12')
    const ci = records.find((x) => x.kind === 'span' && x.attributes[A.checksRan] !== undefined)
    expect(ci?.attributes[A.workRef]).toBe(`${REPO}#12`)

    // Once linked, it is read by its number: the merge is written once, as for a pull request found by its branch.
    world.pulls[0] = {
      ...pr({ number: 12, headRef: 'renamed/x', createdAt: opened }),
      state: 'MERGED',
      mergedAt: opened
    }
    world.pulls[0].mergedBy = { login: 'ana' }
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.merged', 'run.stop_rule_met approved'])
    expect((await r.sync(gh))[0]?.wrote).toEqual([])
    expect((await r.read()).filter((x) => x.name === E.changeOpened)).toHaveLength(1)
  } finally {
    r.clean()
  }
})

test('a pull request found by commit that ended before the run, or holds none of its commits, is not linked', async () => {
  const { world, gh } = forge()
  const r = await repo()
  try {
    const before = new Date(Date.now() - 86_400_000).toISOString()
    world.pulls = [
      pr({ number: 20, headRef: 'old', state: 'CLOSED', createdAt: before, closedAt: before }),
      pr({ number: 21, headRef: 'other' })
    ]
    world.commitPulls[HEAD] = [20, 21]
    world.prCommits[21] = ['e'.repeat(40)]
    expect(await r.sync(gh)).toEqual([])
    expect(world.calls.some((c) => c.startsWith('pr view 20'))).toBe(false)
    expect(world.calls.some((c) => c.startsWith('pr view 21'))).toBe(true)
  } finally {
    r.clean()
  }
})

test('a session run vinaya-log mark marked carries its workflow on the records the sync writes; an unmarked run none', async () => {
  const { world, gh } = forge()
  const marked = await repo()
  const unmarked = await repo()
  try {
    // The mark the hooks keep in the session's state, as `vinaya-log mark` writes it.
    mkdirSync(join(marked.folder, '.hook-state'), { recursive: true })
    writeFileSync(
      join(marked.folder, '.hook-state', `${RUN}.json`),
      JSON.stringify({ run: null, agents: {}, mark: { workRef: 'acme/widgets#12', workflow: 'vibe' } })
    )
    world.pulls = [pr()]
    world.checks[HEAD] = [{ name: 'test', status: 'completed', conclusion: 'success' }]
    expect((await marked.sync(gh))[0]?.wrote).toEqual(['change.opened', 'checks.ci green'])
    world.pulls[0] = { ...pr(), state: 'MERGED', mergedAt: new Date().toISOString() }
    expect((await marked.sync(gh))[0]?.wrote).toEqual(['change.merged', 'run.stop_rule_met approved'])
    const written = (await marked.read()).filter((x) => x.name !== E.changeSaved)
    expect(written.length).toBeGreaterThan(3)
    expect(written.every((x) => x.attributes[A.workflowName] === 'vibe')).toBe(true)
    // The mark names the Issue; the pull request stays the change.
    expect(written.every((x) => x.attributes[A.workRef] === `${REPO}#12`)).toBe(true)
    expect(written.find((x) => x.name === E.changeOpened)?.attributes[A.change]).toBe('7')

    await unmarked.sync(gh)
    expect((await unmarked.read()).some((x) => x.attributes[A.workflowName] !== undefined)).toBe(false)
  } finally {
    marked.clean()
    unmarked.clean()
  }
})

test('commits found in no pull request are not asked again for a while; after a failed read they are', async () => {
  const { world, gh } = forge()
  const r = await repo(['feature/none'])
  try {
    let at = Date.now()
    const asks = () => world.calls.filter((c) => /\/commits\/[0-9a-f]+\/pulls\?/.test(c)).length
    world.down = true
    await r.sync(gh, () => at)
    world.down = false
    world.calls.length = 0
    // The forge could not be read: the next sync asks.
    expect(await r.sync(gh, () => at)).toEqual([])
    expect(asks()).toBe(1)
    world.calls.length = 0
    at += 60_000
    expect(await r.sync(gh, () => at)).toEqual([])
    expect(asks()).toBe(0)
    at += 10 * 60_000
    world.pulls = [pr({ number: 30, headRef: 'renamed/none' })]
    world.commitPulls[HEAD] = [30]
    expect((await r.sync(gh, () => at))[0]).toEqual({ runId: RUN, pr: 30, wrote: ['change.opened'] })
    expect(asks()).toBe(1)
  } finally {
    r.clean()
  }
})

async function markedRepo(mark: { workRef: string; workflow: string } | undefined) {
  const r = await repo(['task/issue-34'])
  if (mark !== undefined) {
    mkdirSync(join(r.folder, '.hook-state'), { recursive: true })
    writeFileSync(join(r.folder, '.hook-state', `${RUN}.json`), JSON.stringify({ run: null, agents: {}, mark }))
  }
  return r
}

test('a task branch links the run to its Issue; the pull request stays the change', async () => {
  const { world, gh } = forge()
  const r = await markedRepo(undefined)
  try {
    world.pulls = [pr({ headRef: 'task/issue-34' })]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened'])
    const opened = (await r.read()).find((x) => x.name === E.changeOpened)
    expect(opened?.attributes[A.workRef]).toBe(`${REPO}#34`)
    expect(opened?.attributes[A.change]).toBe('7')
    expect(opened?.attributes[A.changeLink]).toBe(`https://github.com/${REPO}/pull/7`)
  } finally {
    r.clean()
  }
})

test('a vibe mark and the task branch name one Issue; a mark that contradicts the branch writes nothing', async () => {
  const { world, gh } = forge()
  const agree = await markedRepo({ workRef: `${REPO}#34`, workflow: 'vibe' })
  const contradict = await markedRepo({ workRef: `${REPO}#35`, workflow: 'vibe' })
  const foreign = await markedRepo({ workRef: 'mallory/widgets#34', workflow: 'vibe' })
  try {
    world.pulls = [pr({ headRef: 'task/issue-34' })]
    await agree.sync(gh)
    expect((await agree.read()).find((x) => x.name === E.changeOpened)?.attributes[A.workRef]).toBe(`${REPO}#34`)
    expect(await contradict.sync(gh)).toEqual([])
    expect(await foreign.sync(gh)).toEqual([])
    expect((await contradict.read()).some((x) => x.name === E.changeOpened)).toBe(false)
  } finally {
    agree.clean()
    contradict.clean()
    foreign.clean()
  }
})

test('a pull request from outside this repository, a malformed branch or another workflow keeps the pull request as work', async () => {
  const { world, gh } = forge()
  const other = await markedRepo({ workRef: 'plan-3', workflow: 'superpowers' })
  const malformed = await repo(['task/issue-34x'])
  const outside = await markedRepo(undefined)
  try {
    world.pulls = [pr({ headRef: 'task/issue-34' })]
    await other.sync(gh)
    expect((await other.read()).find((x) => x.name === E.changeOpened)?.attributes[A.workRef]).toBe(`${REPO}#7`)
    world.pulls = [pr({ headRef: 'task/issue-34x' })]
    await malformed.sync(gh)
    expect((await malformed.read()).find((x) => x.name === E.changeOpened)?.attributes[A.workRef]).toBe(`${REPO}#7`)
    world.pulls = [pr({ headRef: 'task/issue-34', url: 'https://github.com/mallory/widgets/pull/7' })]
    await outside.sync(gh)
    expect((await outside.read()).find((x) => x.name === E.changeOpened)?.attributes[A.workRef]).toBe(`${REPO}#7`)
  } finally {
    other.clean()
    malformed.clean()
    outside.clean()
  }
})

test('a vibe mark ends with its Issue’s pull request, after the merge is written under it; an open one keeps it', async () => {
  const { world, gh } = forge()
  const r = await markedRepo({ workRef: `${REPO}#34`, workflow: 'vibe' })
  try {
    const mark = { workRef: `${REPO}#34`, workflow: 'vibe' }
    world.pulls = [pr({ headRef: 'task/issue-34' })]
    await r.sync(gh)
    expect(sessionMarkOf(r.folder, RUN)).toEqual(mark)

    const mergedAt = new Date(Date.now() + 5000).toISOString()
    world.pulls = [pr({ headRef: 'task/issue-34', state: 'MERGED', mergedAt, mergeCommit: { oid: MERGE } })]
    // A forge that cannot be read ends nothing, nor does one that lists the merge while the linked read fails.
    world.down = true
    await r.sync(gh)
    expect(sessionMarkOf(r.folder, RUN)).toEqual(mark)
    world.down = false
    await r.sync((args) => (args[1] === 'view' ? undefined : gh(args)))
    expect(sessionMarkOf(r.folder, RUN)).toEqual(mark)

    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.merged', 'run.stop_rule_met approved'])
    expect(sessionMarkOf(r.folder, RUN)).toBeUndefined()
    const merged = (await r.read()).find((x) => x.name === E.changeMerged)
    expect(merged?.attributes[A.workRef]).toBe(`${REPO}#34`)
    expect(merged?.attributes[A.workflowName]).toBe('vibe')
  } finally {
    r.clean()
  }
})

test('a session that went on to a second Issue loses that mark by the second Issue’s pull request, not the first’s', async () => {
  const { world, gh } = forge()
  const r = await markedRepo({ workRef: `${REPO}#34`, workflow: 'vibe' })
  try {
    const mergedAt = new Date(Date.now() + 5000).toISOString()
    world.pulls = [pr({ headRef: 'task/issue-34', state: 'MERGED', mergedAt, mergeCommit: { oid: MERGE } })]
    await r.sync(gh)
    expect(sessionMarkOf(r.folder, RUN)).toBeUndefined()

    const second = { workRef: `${REPO}#35`, workflow: 'vibe' }
    writeFileSync(join(r.folder, '.hook-state', `${RUN}.json`), JSON.stringify({ run: null, agents: {}, mark: second }))
    world.pulls.push(pr({ number: 8, headRef: 'task/issue-35' }))
    await r.sync(gh)
    expect(sessionMarkOf(r.folder, RUN)).toEqual(second)
    // An outsider's closed pull request of the same branch name says nothing about the Issue's work.
    world.pulls[1] = pr({ number: 8, headRef: 'task/issue-35', state: 'CLOSED', isCrossRepository: true })
    await r.sync(gh)
    expect(sessionMarkOf(r.folder, RUN)).toEqual(second)
    // Nor does a closed one while another of the Issue's is open.
    world.pulls[1] = pr({ number: 8, headRef: 'task/issue-35', state: 'CLOSED' })
    world.pulls.push(pr({ number: 9, headRef: 'task/issue-35' }))
    await r.sync(gh)
    expect(sessionMarkOf(r.folder, RUN)).toEqual(second)
    world.pulls.pop()
    await r.sync(gh)
    expect(sessionMarkOf(r.folder, RUN)).toBeUndefined()
  } finally {
    r.clean()
  }
})

test('a mark of another workflow, or of another repository’s Issue, is never ended', async () => {
  const { world, gh } = forge()
  const other = { workRef: `${REPO}#34`, workflow: 'my-flow' }
  const foreign = { workRef: 'mallory/widgets#34', workflow: 'vibe' }
  const a = await markedRepo(other)
  const b = await markedRepo(foreign)
  try {
    world.pulls = [
      pr({ headRef: 'task/issue-34', state: 'CLOSED', closedAt: new Date(Date.now() + 5000).toISOString() })
    ]
    await a.sync(gh)
    await b.sync(gh)
    expect(sessionMarkOf(a.folder, RUN)).toEqual(other)
    expect(sessionMarkOf(b.folder, RUN)).toEqual(foreign)
  } finally {
    a.clean()
    b.clean()
  }
})

const REVIEW_RUN = '6f1c2a9e-3b4d-4c8a-9a51-0d2e7f8b9c10'
const ISSUE_REF = `${REPO}#34`
const onTask = (over: Partial<Pr> = {}) => pr({ headRef: 'task/issue-34', ...over })
const later = () => new Date(Date.now() + 5000).toISOString()

/** A repository as `repo` makes it, with a review that follows pull requests into the same Log folder. */
async function reviewed(branches: string[] = []) {
  const r = await repo(branches)
  const repoRoot = join(r.folder, '..', '..', '..', 'repo')
  const follow = (gh: Gh, over: Partial<FollowOptions> = {}) =>
    followPullRequest({
      repoRoot,
      repository: REPO,
      runId: REVIEW_RUN,
      pr: 7,
      workRef: ISSUE_REF,
      workflow: 'vibe',
      folder: r.folder,
      gh,
      ...over
    })
  const records = async (runId = REVIEW_RUN) =>
    (await createReader(createFolderSource({ folder: r.folder, runId })).readAll()).records.filter(
      (x) => x.name !== E.runStarted && x.name !== E.changeSaved
    )
  /** Removes every run's record files, as their keep window does. */
  const forget = () => {
    for (const name of readdirSync(r.folder)) if (name.endsWith('.jsonl')) rmSync(join(r.folder, name))
  }
  const followedFiles = () => readdirSync(join(r.folder, '.forge-sync', 'followed'))
  return { ...r, repoRoot, follow, records, forget, followedFiles }
}

test('a followed pull request has one opened record under its Issue, with the workflow vibe', async () => {
  const { world, gh } = forge()
  const r = await reviewed()
  try {
    world.pulls = [onTask()]
    expect(await r.follow(gh)).toEqual({ runId: REVIEW_RUN, pr: 7, wrote: ['change.opened'] })
    const written = await r.records()
    expect(written.map((x) => x.name)).toEqual([E.changeOpened])
    expect(written[0]?.attributes[A.workRef]).toBe(ISSUE_REF)
    expect(written[0]?.attributes[A.workflowName]).toBe('vibe')
    expect(written[0]?.attributes[A.change]).toBe('7')
    expect(r.followedFiles()).toEqual(['7.json'])
  } finally {
    r.clean()
  }
})

for (const ending of ['MERGED', 'CLOSED'] as const) {
  test(`a followed pull request that is ${ending.toLowerCase()} after the run's records are gone is written once`, async () => {
    const { world, gh } = forge()
    const r = await reviewed()
    try {
      world.pulls = [onTask()]
      await r.follow(gh)
      r.forget()
      const at = later()
      world.pulls = [
        onTask(
          ending === 'MERGED'
            ? { state: ending, mergedAt: at, closedAt: at, mergeCommit: { oid: MERGE } }
            : { state: ending, closedAt: at }
        )
      ]
      const expected = ending === 'MERGED' ? ['change.merged', 'run.stop_rule_met approved'] : ['change.closed']
      expect((await r.sync(gh))[0]).toEqual({ runId: REVIEW_RUN, pr: 7, wrote: expected })
      await r.sync(gh)
      const written = await r.records()
      const ends = written.filter((x) => x.name === (ending === 'MERGED' ? E.changeMerged : E.changeClosed))
      expect(ends).toHaveLength(1)
      // The forge's own time, not the time of the sync.
      expect(ends[0]?.time).toBe(String(Date.parse(at) * 1_000_000))
      expect(written.every((x) => x.attributes[A.workRef] === ISSUE_REF)).toBe(true)
      expect(written.every((x) => x.attributes[A.workflowName] === 'vibe')).toBe(true)
    } finally {
      r.clean()
    }
  })
}

test('a followed pull request with nothing new gets nothing from a second sync', async () => {
  const { world, gh } = forge()
  const r = await reviewed()
  try {
    world.pulls = [onTask()]
    world.checks[HEAD] = [{ name: 'test', status: 'completed', conclusion: 'success' }]
    await r.follow(gh)
    expect(await r.sync(gh)).toEqual([{ runId: REVIEW_RUN, pr: 7, wrote: [] }])
    expect(await r.sync(gh)).toEqual([{ runId: REVIEW_RUN, pr: 7, wrote: [] }])
    expect((await r.records()).filter((x) => x.name === E.changeOpened)).toHaveLength(1)
  } finally {
    r.clean()
  }
})

test('a second review of a followed pull request writes nothing and asks nothing', async () => {
  const { world, gh } = forge()
  const r = await reviewed()
  try {
    world.pulls = [onTask()]
    await r.follow(gh)
    world.calls.length = 0
    expect(await r.follow(gh, { runId: 'another-review' })).toBeUndefined()
    expect(world.calls).toEqual([])
    expect((await r.records()).map((x) => x.name)).toEqual([E.changeOpened])
    expect(await r.records('another-review')).toEqual([])
  } finally {
    r.clean()
  }
})

test('a closed followed pull request that is open again is followed again by its next review', async () => {
  const { world, gh } = forge()
  const r = await reviewed()
  try {
    world.pulls = [onTask({ state: 'CLOSED', closedAt: later() })]
    await r.follow(gh)
    world.calls.length = 0
    expect(await r.sync(gh)).toEqual([])
    expect(world.calls).toEqual([])
    expect(await r.follow(gh)).toBeUndefined()
    world.pulls = [onTask()]
    expect(await r.follow(gh)).toEqual({ runId: REVIEW_RUN, pr: 7, wrote: [] })
    world.pulls = [onTask({ state: 'MERGED', mergedAt: later() })]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.merged', 'run.stop_rule_met approved'])
    expect((await r.records()).filter((x) => x.name === E.changeOpened)).toHaveLength(1)
  } finally {
    r.clean()
  }
})

test("a session's own sync that finds a followed pull request writes nothing", async () => {
  const { world, gh } = forge()
  const r = await reviewed(['task/issue-34'])
  try {
    world.pulls = [onTask()]
    // The review follows it before the session's sync has run.
    await r.follow(gh)
    expect(await r.sync(gh, undefined, RUN)).toEqual([])
    expect((await r.read()).some((x) => x.name === E.changeOpened)).toBe(false)
  } finally {
    r.clean()
  }
})

test("a followed pull request a session's sync wrote first is not written again; its merge goes to that run", async () => {
  const { world, gh } = forge()
  const r = await reviewed(['task/issue-34'])
  try {
    world.pulls = [onTask()]
    world.checks[HEAD] = [{ name: 'test', status: 'completed', conclusion: 'success' }]
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened', 'checks.ci green'])
    expect(await r.follow(gh)).toEqual({ runId: RUN, pr: 7, wrote: [] })
    world.pulls = [onTask({ state: 'MERGED', mergedAt: later() })]
    expect(await r.sync(gh)).toEqual([{ runId: RUN, pr: 7, wrote: ['change.merged', 'run.stop_rule_met approved'] }])
    await r.sync(gh)
    const written = await r.read()
    for (const name of [E.changeOpened, E.changeMerged, E.stopRuleMet])
      expect(written.filter((x) => x.name === name)).toHaveLength(1)
    expect(written.filter((x) => x.kind === 'span' && x.attributes[A.checksRan] !== undefined)).toHaveLength(1)
    expect(await r.records()).toEqual([])
  } finally {
    r.clean()
  }
})

test('a full sync writes the revert of a merged followed pull request once', async () => {
  const { world, gh } = forge()
  const r = await reviewed()
  try {
    const at = later()
    world.pulls = [onTask({ state: 'MERGED', mergedAt: at, mergeCommit: { oid: MERGE } })]
    await r.follow(gh)
    world.commits = [
      { sha: 'd'.repeat(40), commit: { message: `This reverts commit ${MERGE}.`, committer: { date: at } } }
    ]
    // The sync a turn's end starts looks for no revert.
    expect(await r.sync(gh, undefined, RUN)).toEqual([])
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.reverted'])
    expect(await r.sync(gh)).toEqual([])
    expect((await r.records()).filter((x) => x.name === E.changeReverted)).toHaveLength(1)
  } finally {
    r.clean()
  }
})

test('two syncs of a followed pull request at once, in two processes, write each fact once', async () => {
  const { world, gh } = forge()
  const r = await reviewed()
  const sync = fileURLToPath(new URL('../src/forge/sync.ts', import.meta.url))
  const script = join(r.folder, '..', 'sync-followed.ts')
  try {
    world.pulls = [onTask()]
    await r.follow(gh)
    const merged = JSON.stringify(withBranch(onTask({ state: 'MERGED', mergedAt: later() })))
    writeFileSync(
      script,
      [
        `import { syncForge } from ${JSON.stringify(sync)}`,
        `const pull = ${merged}`,
        'const gh = (args: string[]) => {',
        '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)',
        "  if (args[1] === 'view') return JSON.stringify(pull)",
        "  if (args[1] === 'list') return '[]'",
        "  return JSON.stringify(args[1]?.includes('/status?') ? { statuses: [] } : { check_runs: [] })",
        '}',
        `const out = await syncForge({ folder: process.argv[2], repoRoot: process.argv[3], repository: '${REPO}', gh })`,
        'console.log(JSON.stringify(out))'
      ].join('\n')
    )
    const run = () => Bun.spawn([process.execPath, script, r.folder, r.repoRoot], { stdout: 'pipe' })
    const children = [run(), run()]
    const outs = await Promise.all(children.map((child) => new Response(child.stdout).text()))
    expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0])
    expect(outs.flatMap((out) => JSON.parse(out).flatMap((x: { wrote: string[] }) => x.wrote))).toEqual([
      'change.merged',
      'run.stop_rule_met approved'
    ])
    expect((await r.records()).filter((x) => x.name === E.changeMerged)).toHaveLength(1)
    expect(r.followedFiles()).toEqual(['7.json'])
  } finally {
    r.clean()
  }
}, 60_000)

test('an unreadable forge writes nothing of a followed pull request and the next sync writes it', async () => {
  const { world, gh } = forge()
  const r = await reviewed()
  try {
    world.pulls = [onTask()]
    world.down = true
    expect(await r.follow(gh)).toBeUndefined()
    expect(await r.records()).toEqual([])
    world.down = false
    expect((await r.sync(gh))[0]?.wrote).toEqual(['change.opened'])
  } finally {
    r.clean()
  }
})

test('a followed pull request whose head branch names another Issue, or none, is not followed', async () => {
  const { world, gh } = forge()
  const r = await reviewed()
  try {
    for (const headRef of ['task/issue-35', 'feature/x']) {
      world.pulls = [onTask({ headRef })]
      expect(await r.follow(gh)).toBeUndefined()
      expect(r.followedFiles()).toEqual([])
      expect(await r.records()).toEqual([])
    }
  } finally {
    r.clean()
  }
})

test('a followed pull request is refused a malformed number and a run id shaped like a path', async () => {
  const { world, gh } = forge()
  const r = await reviewed()
  try {
    world.pulls = [onTask()]
    for (const bad of [0, -7, 7.5, Number.NaN]) expect(await r.follow(gh, { pr: bad })).toBeUndefined()
    for (const runId of ['../escape', '..', 'a/b', '.hidden', 'x..y'])
      expect(await r.follow(gh, { runId })).toBeUndefined()
    expect(world.calls).toEqual([])
    expect(existsSync(join(r.folder, '.forge-sync'))).toBe(false)
  } finally {
    r.clean()
  }
})
