import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readEvals } from '../src/content/evals/load'
import { parseLive, withLive } from '../src/content/evals/parse'
import { addRuns, branchStore, fileStore, removeRun } from './publish-evals'

const folder = mkdtempSync(join(tmpdir(), 'publish-evals-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const all = readEvals(join(import.meta.dir, '..', 'src', 'content', 'evals'))
/** A published run that an automatic one could look like, and the page's data without it. */
const taken = all.runs.find((run) => run.commit !== null && run.commitNote === undefined)!
const evals = { ...all, runs: all.runs.filter((run) => run !== taken) }
const fileOf = (run: object, name = `${taken.id}.json`) => ({ name, text: JSON.stringify({ ...run, counted: true }) })

let count = 0
const newPath = () => join(folder, `${++count}.json`)
const shown = (path: string) => withLive(evals, parseLive(JSON.parse(readFileSync(path, 'utf8')), path, evals.sets))

describe('adding runs', () => {
  test('a new run reaches the page, and a second time changes nothing', () => {
    const path = newPath()
    expect(addRuns(fileStore(path), evals, [fileOf(taken)]).done).toEqual([`${taken.id}: added`])
    expect(shown(path).runs.find(({ id }) => id === taken.id)).toEqual(taken)
    const before = readFileSync(path, 'utf8')
    expect(addRuns(fileStore(path), evals, [fileOf(taken)]).done).toEqual([`${taken.id}: already public`])
    expect(readFileSync(path, 'utf8')).toBe(before)
  })

  test('a wrong run is refused by itself, and the good one still goes', () => {
    const path = newPath()
    const wrong = [
      fileOf({ ...taken, id: 'with-note', commitNote: 'free text' }, 'with-note.json'),
      fileOf({ ...taken, id: 'with-answer', answer: 'line 12' }, 'with-answer.json'),
      fileOf({ ...taken, id: 'odd-model', model: 'See https://example.com' }, 'odd-model.json'),
      { name: 'half.json', text: '{"id":' }
    ]
    const outcome = addRuns(fileStore(path), evals, [...wrong, fileOf(taken)])
    expect(outcome.refused).toHaveLength(wrong.length)
    expect(shown(path).runs).toHaveLength(evals.runs.length + 1)
  })

  test('the same run with other figures is refused', () => {
    const path = newPath()
    addRuns(fileStore(path), evals, [fileOf(taken)])
    const other = fileOf({ ...taken, outputTokens: (taken.outputTokens ?? 0) + 1 })
    expect(addRuns(fileStore(path), evals, [other]).refused[0]).toContain('already public with other figures')
  })

  test('a public run of a set that is not here stops the script, which would lose it otherwise', () => {
    const path = newPath()
    const newer = { ...taken, id: 'newer', set: 'a-new-set', counted: true }
    const text = JSON.stringify({ changedAt: '2027-01-01T00:00:00Z', runs: [newer], removed: [] })
    writeFileSync(path, text)
    expect(() => addRuns(fileStore(path), evals, [fileOf(taken)])).toThrow('a-new-set')
    expect(readFileSync(path, 'utf8')).toBe(text)
  })

  test('a broken public file is never written over', () => {
    const path = newPath()
    writeFileSync(path, '{"changedAt":')
    expect(() => addRuns(fileStore(path), evals, [fileOf(taken)])).toThrow()
    expect(readFileSync(path, 'utf8')).toBe('{"changedAt":')
  })
})

describe('taking a run back', () => {
  test('it leaves the page with its reason, and cannot come back', () => {
    const path = newPath()
    addRuns(fileStore(path), evals, [fileOf(taken)])
    removeRun(fileStore(path), evals, taken.id, 'The test was set up wrongly.')
    expect(shown(path).runs.some(({ id }) => id === taken.id)).toBe(false)
    expect(readFileSync(path, 'utf8')).toContain('The test was set up wrongly.')
    expect(addRuns(fileStore(path), evals, [fileOf(taken)]).done[0]).toContain('stays off the page')
    expect(shown(path).runs.some(({ id }) => id === taken.id)).toBe(false)
  })

  test('a run of the repository can be taken back too, an unknown one cannot', () => {
    const path = newPath()
    const old = evals.runs[0]!.id
    removeRun(fileStore(path), evals, old, 'Wrong.')
    expect(shown(path).runs.some(({ id }) => id === old)).toBe(false)
    expect(removeRun(fileStore(path), evals, 'nowhere', 'Wrong.').refused).toHaveLength(1)
  })
})

describe('the branch', () => {
  const empty = '{"changedAt":"2027-01-01T00:00:00Z","runs":[],"removed":[]}'

  /** GitHub's answers: the file with its version, and a refusal for a write made from an older version. */
  function forge(conflicts: number) {
    const state = { text: empty, sha: 'v0', message: '', branch: '', writes: 0 }
    const gh = (args: readonly string[], input?: string) => {
      if (!args.includes('PUT'))
        return JSON.stringify({
          sha: state.sha,
          encoding: 'base64',
          content: Buffer.from(state.text).toString('base64')
        })
      const body = JSON.parse(input ?? '')
      state.writes++
      if (state.writes <= conflicts || body.sha !== state.sha) throw new Error('HTTP 409')
      state.text = Buffer.from(body.content, 'base64').toString('utf8')
      state.sha = `v${state.writes}`
      state.message = body.message
      state.branch = body.branch
      return '{}'
    }
    return { state, gh }
  }

  test('one commit names the run, on the data branch only', () => {
    const { state, gh } = forge(0)
    addRuns(branchStore(gh), evals, [fileOf(taken)])
    expect(state).toMatchObject({ message: `Add ${taken.id}`, branch: 'evals-data', writes: 1 })
    expect(state.text).toContain(taken.id)
  })

  test('it tries again when somebody else wrote first, and gives up in the end', () => {
    const once = forge(1)
    addRuns(branchStore(once.gh), evals, [fileOf(taken)])
    expect(once.state.text).toContain(taken.id)
    const never = forge(Number.POSITIVE_INFINITY)
    expect(() => addRuns(branchStore(never.gh), evals, [fileOf(taken)])).toThrow('409')
    expect(never.state.text).toBe(empty)
  })
})
