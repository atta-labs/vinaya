import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import type { EvalRun } from './index'
import { readEvals } from './load'
import { type GoodRead, readPublicFile, shownWith } from './public-file'

const ADDRESS = 'https://example.com/evals.json'
const all = readEvals(import.meta.dir)
/** Two published runs that an automatic one could look like, and the page's data without them. */
const [first, second] = all.runs.filter((run) => run.commitNote === undefined) as [EvalRun, EvalRun]
const evals = { ...all, runs: all.runs.filter((run) => run !== first && run !== second) }

const fileOf = (...runs: object[]) => ({
  changedAt: '2027-01-01T00:00:00Z',
  runs: runs.map((run) => ({ ...run, counted: true })),
  removed: []
})
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const quiet = () => undefined
let fetched: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>
let warned: ReturnType<typeof spyOn<Console, 'warn'>>
let failed: ReturnType<typeof spyOn<Console, 'error'>>
beforeEach(() => {
  fetched = spyOn(globalThis, 'fetch')
  warned = spyOn(console, 'warn').mockImplementation(quiet)
  failed = spyOn(console, 'error').mockImplementation(quiet)
})
afterEach(() => {
  for (const spy of [fetched, warned, failed]) spy.mockRestore()
})

const serve = (body: unknown, status?: number) => fetched.mockResolvedValueOnce(answer(body, status))
const read = () => readPublicFile(ADDRESS, evals)
const ids = (runs: readonly EvalRun[]) => runs.map(({ id }) => id)

describe('a run of something this site does not know yet', () => {
  const [caseId, tally] = Object.entries(first.cases)[0]!
  const unknown = {
    set: { ...first, id: 'of-a-new-set', set: 'a-new-set' },
    case: { ...first, id: 'of-a-new-case', cases: { [caseId]: tally, 'a-new-case': tally } }
  }

  for (const [what, run] of Object.entries(unknown))
    test(`an unknown ${what} hides that run only, and the log says so`, async () => {
      serve(fileOf(first, run, second))
      expect(ids((await read()).live.runs)).toEqual([first.id, second.id])
      expect(warned).toHaveBeenCalledTimes(1)
      expect(String(warned.mock.calls[0]?.[0])).toContain(what === 'set' ? 'a-new-set' : 'a-new-case')
    })

  test('any other fault still refuses the whole file', async () => {
    const faults = [
      fileOf(first, { ...second, answer: 'line 12' }),
      fileOf(first, { ...second, model: 'See https://example.com' }),
      fileOf(first, first),
      { ...fileOf(first), runs: [first] },
      { ...fileOf(first), more: true }
    ]
    for (const fault of faults) {
      serve(fault)
      await expect(read()).rejects.toThrow('Eval data')
    }
  })
})

describe('what the page shows', () => {
  test('the last good read stays when the file turns wrong or cannot be read', async () => {
    // as the site's cache does: a read that throws leaves the one before
    let kept: GoodRead | undefined
    const lastGood = async () => {
      try {
        kept = await read()
      } catch (error) {
        if (!kept) throw error
      }
      return kept
    }
    serve(fileOf(first))
    const good = await shownWith(evals, lastGood)
    expect(ids(good.runs)).toContain(first.id)
    expect(good.readAt).not.toBeNull()
    serve({ runs: 'broken' })
    expect(await shownWith(evals, lastGood)).toEqual(good)
    serve({}, 500)
    expect(await shownWith(evals, lastGood)).toEqual(good)
  })

  test('without any good read, the repository’s own runs show', async () => {
    serve({ runs: 'broken' })
    expect(await shownWith(evals, read)).toEqual({ ...evals, readAt: null })
    expect(failed).toHaveBeenCalledTimes(1)
  })

  test('a missing file is a warning that names the address without its query', async () => {
    serve({}, 404)
    const secret = () => readPublicFile('https://name:word@example.com/evals.json?token=secret#part', evals)
    expect((await shownWith(evals, secret)).readAt).toBeNull()
    const line = String(warned.mock.calls[0]?.[0])
    expect(line).toContain(ADDRESS)
    expect(line).not.toMatch(/secret|word|part/)
    expect(failed).not.toHaveBeenCalled()
  })
})
