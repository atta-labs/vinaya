import { createGitHubTracker } from '@harness/kernel/adapters/tracker/github-issues/github-tracker'
import * as realChildProcess from 'node:child_process'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { beforeEach, describe, expect, it, mock } from 'bun:test'
import {
  listMilestoneItems,
  readMilestoneItemCount
} from '@harness/kernel/adapters/code-host/github/milestone-pull-requests'

it('reads pull requests and Issues across Milestone attachment pages in forge order', async () => {
  const calls: string[][] = []
  const run = async (args: string[]) => {
    calls.push(args)
    if (args.includes('--paginate')) {
      return (
        '[{"number":17,"state":"closed","title":"Related [Issue]"}]\n' +
        '[{"number":19,"state":"open","title":"Related pull request","pull_request":{}}]'
      )
    }
    return '{"open_issues":1,"closed_issues":1}'
  }
  expect(await readMilestoneItemCount('o/r', '7', run)).toBe(2)
  expect(await listMilestoneItems('o/r', '7', run)).toEqual({
    status: 'ok',
    items: [
      { number: 17, kind: 'issue', state: 'closed', title: 'Related [Issue]' },
      { number: 19, kind: 'pull request', state: 'open', title: 'Related pull request' }
    ]
  })
  expect(calls).toEqual([
    ['api', 'repos/o/r/milestones/7'],
    ['api', '--paginate', 'repos/o/r/issues?milestone=7&state=all&per_page=100']
  ])
})

it('refuses malformed data in the pull request and Issue listing', async () => {
  for (const raw of ['', '[] trailing text', '[][', '{"items":[]}']) {
    expect(await listMilestoneItems('o/r', '7', async () => raw)).toEqual({ status: 'unreadable' })
  }
  expect(await listMilestoneItems('o/r', '7', async () => '[null]')).toEqual({ status: 'unnumbered' })
})

/**
 * The page walk itself, exercised end to end.
 *
 * Every other test of a paginated reader mocks `ghApiGetAllPagesAsync` and so
 * proves only what its caller does with a list it was handed. What that leaves
 * unguarded is the walk: the `page=` increment, the short-page stop, the
 * `per_page` the stop condition depends on, and the ceiling. All four fail
 * silently rather than loudly — a truncated list looks exactly like a small
 * one — which is the same shape of defect pagination was introduced to close.
 *
 * `gh` is replaced at the `node:child_process` seam (the package's single
 * forge-access path), so these assert the real request sequence this module
 * issues, not a stubbed return value.
 */

const forge = {
  /** Every full `gh` arg vector this module issued, in order. */
  requested: [] as string[][],
  /** Answers one page, given its args vector (so a test can inspect/react to `-q` too); overridden per test. */
  respond: (_page: number, _args: string[]): unknown => [] as unknown
}

// The real functions, captured before the mock replaces the module: only `gh` is answered here, so a process the
// suite starts for any other binary (the Log sink's repository lookup, for one) still runs for real.
const realExecFile = realChildProcess.execFile
const realExecFileSync = realChildProcess.execFileSync

mock.module('node:child_process', () => {
  const execFile = (() => {
    throw new Error('callback form not used by these tests')
  }) as unknown as ((...args: unknown[]) => void) & Record<symbol, unknown>

  execFile[promisify.custom] = async (bin: string, args: string[], ...rest: unknown[]) => {
    if (bin !== 'gh') return (promisify(realExecFile) as (...a: unknown[]) => Promise<unknown>)(bin, args, ...rest)
    forge.requested.push(args)
    const path = args[1] as string
    const page = Number(new URLSearchParams(path.split('?')[1] ?? '').get('page') ?? '1')
    const answer = forge.respond(page, args)
    return { stdout: typeof answer === 'string' ? answer : JSON.stringify(answer), stderr: '' }
  }

  return {
    ...realChildProcess,
    execFile,
    execFileSync: (bin: string, ...rest: unknown[]) => {
      if (bin !== 'gh') return (realExecFileSync as (...a: unknown[]) => unknown)(bin, ...rest)
      const args = rest[0] as string[]
      forge.requested.push(args)
      const page = Number(new URLSearchParams((args[1] ?? '').split('?')[1] ?? '').get('page') ?? '1')
      const answer = forge.respond(page, args)
      return typeof answer === 'string' ? answer : JSON.stringify(answer)
    }
  }
})

const freshGhPath = '../../../../../../kernel/adapters/code-host/github/gh?fresh-after-mock'
const freshGh = (await import(freshGhPath)) as typeof import('@harness/kernel/adapters/code-host/github/gh')
mock.module('@harness/kernel/adapters/code-host/github/gh', () => ({ ...freshGh }))
const { ghApiGetAllPages, ghApiGetAllPagesAsync } = freshGh

const items = (n: number, offset = 0): { id: number }[] => Array.from({ length: n }, (_, i) => ({ id: offset + i }))

/** The `page=` value of each request, in order. */
const requestedPages = (): number[] =>
  forge.requested.map((args) => Number(new URLSearchParams((args[1] as string).split('?')[1] ?? '').get('page')))

/** The `per_page` value of each request, in order. */
const requestedPerPage = (): (string | null)[] =>
  forge.requested.map((args) => new URLSearchParams((args[1] as string).split('?')[1] ?? '').get('per_page'))

beforeEach(() => {
  forge.requested.length = 0
  forge.respond = () => []
})

it('posts exactly the marked bytes on a pull request and returns its comment URL', async () => {
  const modulePath = '../../../../../../kernel/adapters/code-host/github/pull-request-comments?fresh-after-mock'
  const { postPullRequestComment } = (await import(
    modulePath
  )) as typeof import('@harness/kernel/adapters/code-host/github/pull-request-comments')
  forge.respond = (_page, args) => {
    expect(args.slice(0, 4)).toEqual(['pr', 'comment', '13', '--body-file'])
    expect(readFileSync(args[4]!, 'utf8')).toBe('<!-- marker -->\nfirst line\r\nsecond line\n\n')
    return 'https://github.com/o/r/pull/13#issuecomment-27\n'
  }
  expect(postPullRequestComment('13', '<!-- marker -->', 'first line\r\nsecond line\n')).toBe(
    'https://github.com/o/r/pull/13#issuecomment-27'
  )
  expect(forge.requested).toHaveLength(1)
})

describe('ghApiGetAllPagesAsync', () => {
  it('walks pages until a short one and concatenates them in order', async () => {
    forge.respond = (page) => (page <= 2 ? items(100, (page - 1) * 100) : items(7, 200))

    const all = await ghApiGetAllPagesAsync<{ id: number }>('repos/o/r/milestones?state=all&per_page=100')

    expect(all).toHaveLength(207)
    expect(all[0]).toEqual({ id: 0 })
    expect(all[206]).toEqual({ id: 206 })
    // Stops on the first short page — no fourth request to confirm the end.
    expect(requestedPages()).toEqual([1, 2, 3])
  })

  it('stops after one request when the first page is already short', async () => {
    forge.respond = () => items(6)

    expect(await ghApiGetAllPagesAsync('repos/o/r/milestones?state=all&per_page=100')).toHaveLength(6)
    expect(requestedPages()).toEqual([1])
  })

  it('forces per_page=100 even when the caller asked for fewer, and keeps every other parameter', async () => {
    // The regression this guards: the stop condition IS the page size, so a
    // caller-supplied `per_page=30` returns a "short" first page and truncates
    // the walk at 30 items — silently, which is the defect pagination exists
    // to prevent.
    forge.respond = (page) => (page === 1 ? items(100) : items(4, 100))

    const all = await ghApiGetAllPagesAsync('repos/o/r/milestones?state=all&per_page=30')

    expect(all).toHaveLength(104)
    expect(requestedPerPage()).toEqual(['100', '100'])
    expect(forge.requested[0]?.[1]).toContain('state=all')
  })

  it('supplies per_page when the caller omitted it — GitHub defaults to 30', async () => {
    forge.respond = () => items(30)

    const all = await ghApiGetAllPagesAsync('repos/o/r/milestones')

    // 30 < 100, so this is one short page and a complete answer — but only
    // because the request asked for 100. Unset, it would be page 1 of many.
    expect(all).toHaveLength(30)
    expect(requestedPerPage()).toEqual(['100'])
    expect(forge.requested[0]).toEqual(['api', 'repos/o/r/milestones?per_page=100&page=1'])
  })

  it('refuses to walk forever when every page comes back full', async () => {
    // An endpoint that ignores `page=` (or a collection larger than anything
    // modelled here) must surface as an error, never as an unbounded loop in a
    // process whose stdout contract is one JSON document.
    forge.respond = () => items(100)

    await expect(ghApiGetAllPagesAsync('repos/o/r/milestones?state=all')).rejects.toThrow(/did not terminate within/)
    expect(forge.requested).toHaveLength(100)
  })

  it('opts.jq appends a `-q <expression>` pair, after the path, on every page requested', async () => {
    forge.respond = (page) => (page === 1 ? items(100) : items(3, 100))

    await ghApiGetAllPagesAsync('repos/o/r/issues?state=all', { jq: '[.[] | {labels: .labels}]' })

    expect(forge.requested).toHaveLength(2)
    for (const args of forge.requested) {
      expect(args.slice(-2)).toEqual(['-q', '[.[] | {labels: .labels}]'])
    }
  })

  it('omits -q entirely when no jq option is given — every existing caller keeps its old arg vector', async () => {
    forge.respond = () => items(6)

    await ghApiGetAllPagesAsync('repos/o/r/milestones?state=all')

    expect(forge.requested[0]).not.toContain('-q')
  })
})

describe('ghApiGetAllPages', () => {
  const path = 'repos/o/r/milestones?state=all'

  it('makes one request when the first page is short', () => {
    forge.respond = () => items(99)

    expect(ghApiGetAllPages(path)).toHaveLength(99)
    expect(forge.requested).toEqual([['api', `${path}&per_page=100&page=1`]])
  })

  it('walks pages until a short one, in the order the code host gives them', () => {
    forge.respond = (page) => (page === 1 ? items(100) : items(20, 100))

    expect(ghApiGetAllPages<{ id: number }>(path)).toEqual(items(120))
    expect(requestedPages()).toEqual([1, 2])
  })

  it('fails the whole read when the second page cannot be read', () => {
    forge.respond = (page) => {
      if (page === 2) throw new Error('gh: Server Error (HTTP 500)')
      return items(100)
    }

    expect(() => ghApiGetAllPages(path)).toThrow('HTTP 500')
    expect(requestedPages()).toEqual([1, 2])
  })

  it('refuses to walk forever when every page comes back full', () => {
    forge.respond = () => items(100)

    expect(() => ghApiGetAllPages(path)).toThrow(/did not terminate within/)
    expect(forge.requested).toHaveLength(100)
  })
})

describe('tracker-backed tranche readers over GitHub pages', () => {
  const asTracker = () =>
    createGitHubTracker({
      repository: 'o/r',
      runner: async (args) => {
        forge.requested.push(args)
        const path = args[1] ?? ''
        const page = Number(new URLSearchParams(path.split('?')[1]).get('page') ?? '1')
        return JSON.stringify(forge.respond(page, args))
      }
    })
  const group = {
    number: 15,
    title: 'Shared',
    state: 'open',
    description: null,
    html_url: 'https://github.com/o/r/milestone/15'
  }

  it('collects tranche labels from all pages of a Milestone, including closed Issues', async () => {
    const body = 'x'.repeat(65_536)
    forge.respond = (page, [, path]) => {
      if (path === 'repos/o/r/milestones/15') return group
      if (path?.startsWith('repos/o/r/milestones?')) return [group]
      const offset = (page - 1) * 100
      return Array.from({ length: page === 3 ? 25 : 100 }, (_, i) => ({
        number: offset + i + 1,
        state: 'closed',
        body,
        milestone: group,
        html_url: `https://github.com/o/r/issues/${offset + i + 1}`,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        labels: [{ name: `vinaya/tranche:tranche-${page}` }]
      }))
    }

    const { tranchesAttachedToMilestone } = await import('@harness/workflow/tools/task-contract/forge/fetch-milestone')
    expect(await tranchesAttachedToMilestone('o', 'r', 15, asTracker())).toEqual([
      'tranche-1',
      'tranche-2',
      'tranche-3'
    ])
    // Asked for by the Milestone's own number, with no other read, and projected so no body is held.
    expect(forge.requested.map((args) => args.slice(0, 4))).toEqual(
      [1, 2, 3].map((page) => [
        'api',
        `repos/o/r/issues?state=all&milestone=15&per_page=100&page=${page}`,
        '--include',
        '--jq'
      ])
    )
  })

  it('fetches later Milestone and label pages and reads bulk counts without per-label requests', async () => {
    const slug = 'tail-v1'
    const label = { name: `vinaya/tranche:${slug}` }
    forge.respond = (page, args) => {
      const path = args[1] ?? ''
      if (path === 'graphql')
        return {
          data: {
            repository: {
              labels: {
                nodes: [{ ...label, open: { totalCount: 0 }, all: { totalCount: 1 } }],
                pageInfo: { hasNextPage: false, endCursor: null }
              }
            }
          }
        }
      if (path.startsWith('repos/o/r/labels?'))
        return page === 1 ? Array.from({ length: 100 }, (_, i) => ({ name: `label-${i}` })) : [label]
      if (path.startsWith('repos/o/r/milestones?'))
        return page === 1
          ? Array.from({ length: 100 }, (_, i) => ({ ...group, number: i + 1, title: `Release ${i}` }))
          : [{ ...group, number: 101, title: 'Later', description: `### Tranche intents\n- ${slug}: Goal.` }]
      throw new Error(`unexpected ${path}`)
    }
    const { indexTrancheMilestonesAsync } = await import('@harness/workflow/tools/task-contract/forge/fetch-milestone')
    const index = await indexTrancheMilestonesAsync('o', 'r', {}, asTracker())
    expect(index.archived).toEqual([{ slug, goal: 'Goal.' }])
    expect(forge.requested).toHaveLength(5)
    expect(forge.requested.find((args) => args[1] === 'graphql')).toContain('prefix=vinaya/tranche:')
  })
})
