/**
 * The missed-bug review set and the converter's option that writes it, with no
 * Docker and no model. This file ships in the archive a reviewer can read, so
 * it takes every answer from the loaded set and states none.
 */
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { stripVinayaEnv } from '@harness/kernel/conformance/unit/process-fixture'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { checkTaskStatement } from '@harness/kernel/evals/banned-terms'
import { validateNeutralCase } from '@harness/kernel/evals/neutral-case'
import {
  type ConvertedSuite,
  convertHarborTasks,
  HarborTasksRefused,
  harborTasksCommand,
  isExcludedPath,
  missedBugWithheldPaths,
  PUBLISHED_EVALS_CONTENT,
  REPOSITORY_ROOT,
  suiteName,
  writeArchive
} from '../harbor-tasks'
import type { HarborCaseFile } from '../harbor-trial'
import { DERIVED_FILE_DIGESTS, DerivedFileRefused } from './generic-suites'
import { loadMissedBugs, MISSED_BUGS_PATH, type MissedBugAnswer, parseMissedBugs } from './missed-bugs'

const set = loadMissedBugs()
const bugs = set.cases.filter((c) => c.plantedDefects.length > 0)
const clean = set.cases.filter((c) => c.plantedDefects.length === 0)

const temporary: string[] = []
const tempDir = (prefix: string) => {
  const dir = fixtureDir(prefix)
  temporary.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true })
}, 60_000)

function git(args: readonly string[]) {
  return spawnSync('git', [...args], {
    cwd: REPOSITORY_ROOT,
    env: stripVinayaEnv(process.env),
    maxBuffer: 256 * 1024 * 1024,
    timeout: 60_000,
    killSignal: 'SIGKILL'
  })
}

/** Every file under `root`, by relative path. */
function walk(root: string, at = root): string[] {
  return readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
    const path = join(at, entry.name)
    return entry.isDirectory() ? walk(root, path) : [relative(root, path)]
  })
}

/** The data file's parsed content, fresh for each caller to change. */
const data = () => JSON.parse(readFileSync(MISSED_BUGS_PATH, 'utf8')) as { cases: unknown[]; answers: unknown[] }

/** The texts of an answer that would give a case away. */
function givenAway(answer: MissedBugAnswer): string[] {
  const texts = 'bug' in answer ? [answer.bug, answer.other, answer.fix] : [answer.tempting, ...answer.laterDefects]
  return texts.filter((text) => text !== '')
}

describe('the missed-bug set', () => {
  it('loads 19 bug cases and 8 clean ones, each a neutral case with no banned process term', () => {
    expect([bugs.length, clean.length]).toEqual([19, 8])
    expect(set.answers.size).toBe(27)
    for (const c of set.cases) {
      expect(validateNeutralCase(c).ok).toBe(true)
      expect(checkTaskStatement(c.taskStatement).ok).toBe(true)
      expect(c.adjudication.clean).toBe(c.plantedDefects.length === 0)
    }
  })

  it('says which three clean cases had a defect found later', () => {
    const later = clean.filter((c) => {
      const answer = set.answers.get(c.id) as MissedBugAnswer
      return 'laterDefects' in answer && answer.laterDefects.length > 0
    })
    expect(later.length).toBe(3)
  })

  it('refuses a file with a changed byte', () => {
    const changed = () => Buffer.concat([readFileSync(MISSED_BUGS_PATH), Buffer.from('\n')])
    expect(() => loadMissedBugs(changed)).toThrow(DerivedFileRefused)
  })

  it('refuses a case with no answer and an answer with no case', () => {
    const unanswered = data()
    unanswered.answers.pop()
    expect(() => parseMissedBugs(unanswered)).toThrow(/has no answer/)
    const stray = data()
    stray.cases.pop()
    expect(() => parseMissedBugs(stray)).toThrow(/has no case/)
  })

  it('has the recorded digest and changed files for every case whose head git holds', () => {
    const skipped: string[] = []
    for (const c of set.cases) {
      const { base, head, patchDigest } = c.changeUnderReview
      if (git(['cat-file', '-e', `${head}^{commit}`]).status !== 0) {
        skipped.push(c.id)
        continue
      }
      const patch = git(['diff', '--abbrev=8', base, head, '--', '.'])
      expect({ id: c.id, status: patch.status }).toEqual({ id: c.id, status: 0 })
      expect({ id: c.id, digest: createHash('sha256').update(patch.stdout).digest('hex') }).toEqual({
        id: c.id,
        digest: patchDigest
      })
      const names = git(['diff', '--name-only', base, head]).stdout.toString('utf8').split('\n').filter(Boolean)
      expect({ id: c.id, in: c.authorizedScope.in }).toEqual({ id: c.id, in: names })
    }
    if (skipped.length > 0) console.warn(`git does not hold the head of: ${skipped.join(', ')}`)
    // Only the head on a pull request's branch may be absent from a clone.
    expect(skipped.filter((id) => id !== 'pr-451')).toEqual([])
  })
})

describe('the converter with --missed-bugs', () => {
  let out: string
  let summary: ConvertedSuite[]

  beforeAll(async () => {
    out = tempDir('missed-bugs-tasks-')
    summary = await convertHarborTasks({ out, missedBugs: true, print: () => {}, warn: () => {} })
  }, 60_000)

  it("writes the 27 cases, and only them, under the code reviewer's suite name", () => {
    const ids = set.cases.map((c) => c.id)
    expect(summary).toEqual([
      { suite: suiteName('codeReviewer'), split: 'development', cases: 27, converted: ids, refused: [] }
    ])
    expect(readdirSync(out)).toEqual(['missed-bugs'])
    expect(readdirSync(join(out, 'missed-bugs')).sort()).toEqual([...ids].sort())
  })

  it('records the base, head and patch digest in each case file', () => {
    for (const c of set.cases) {
      const path = join(out, 'missed-bugs', c.id, 'environment/case.json')
      const file = JSON.parse(readFileSync(path, 'utf8')) as HarborCaseFile
      const { base, head, patchDigest } = c.changeUnderReview
      expect(file.suite).toBe(suiteName('codeReviewer'))
      expect(file.case).toEqual(c)
      expect(file.counterpart).toEqual({
        kind: 'review',
        id: c.id,
        role: 'code-reviewer',
        baseCommit: base,
        patch: { source: 'git', file: '.', digest: patchDigest, parentCommit: base, changedCommit: head }
      })
    }
  })

  it("puts nothing of a case's answer in any file of its folder", () => {
    for (const c of set.cases) {
      const folder = join(out, 'missed-bugs', c.id)
      const texts = givenAway(set.answers.get(c.id) as MissedBugAnswer)
      expect(texts.length).toBeGreaterThan(0)
      // As written and as escaped inside a JSON string.
      const forms = texts.flatMap((text) => [text, JSON.stringify(text).slice(1, -1)])
      for (const file of walk(folder)) {
        const bytes = readFileSync(join(folder, file))
        expect({ id: c.id, file, shown: forms.some((form) => bytes.includes(form)) }).toEqual({
          id: c.id,
          file,
          shown: false
        })
      }
    }
  })

  it('leaves every answer out of the Vinaya archive it writes', async () => {
    const directory = tempDir('missed-bugs-archive-')
    let withheld: readonly string[] = []
    const lines: string[] = []
    // A small stand-in, so the 27 folders do not each take a copy of the whole tree.
    await convertHarborTasks({
      out: join(directory, 'tasks'),
      missedBugs: true,
      archive: join(directory, 'stand-in.tar'),
      archiveWriter: (path, names = []) => {
        withheld = names
        writeFileSync(path, 'stand-in')
      },
      print: (line) => lines.push(line),
      warn: () => {}
    })
    expect(withheld).toEqual(missedBugWithheldPaths(set.answers.values()))
    expect(lines[0]).toBe('missed-bugs (development): 27 of 27 converted')

    const tar = join(directory, 'vinaya.tar')
    writeArchive(tar, withheld)
    const bytes = readFileSync(tar)
    const shown = [...set.answers.values()].filter((answer) => {
      const texts = givenAway(answer).flatMap((text) => [text, JSON.stringify(text).slice(1, -1)])
      if ('fix' in answer) texts.push(answer.fix.slice(0, 7))
      return texts.some((text) => bytes.includes(text))
    })
    expect(shown.map((answer) => answer.id)).toEqual([])
    const listing = spawnSync('tar', ['-tf', tar], { maxBuffer: 64 * 1024 * 1024, timeout: 60_000 })
    const paths = listing.stdout.toString('utf8').split('\n')
    expect(paths.filter((path) => path.startsWith(`${PUBLISHED_EVALS_CONTENT}/`))).toEqual([])
    expect(paths).toContain('package.json')
    expect(paths).toContain('harness/processes/vinaya-strict/evals/harbor-trial.ts')
  }, 120_000)

  it('keeps the data file out of every task image and Vinaya archive', () => {
    expect(isExcludedPath(relative(REPOSITORY_ROOT, MISSED_BUGS_PATH))).toBe(true)
  })

  it('is refused with a held-out approval, writing nothing', async () => {
    const empty = tempDir('missed-bugs-refused-')
    const approval = DERIVED_FILE_DIGESTS.review.heldOut
    await expect(convertHarborTasks({ out: empty, missedBugs: true, heldOutApprovals: [approval] })).rejects.toThrow(
      HarborTasksRefused
    )
    expect(await harborTasksCommand(['--out', empty, '--missed-bugs', '--held-out-approval', approval])).toBe(2)
    expect(readdirSync(empty)).toEqual([])
  })
})
