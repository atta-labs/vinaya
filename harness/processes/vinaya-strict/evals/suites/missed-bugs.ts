/**
 * The missed-bug review set: changes a code reviewer reads, each either
 * carrying one proven defect or with no proven defect when the set was made,
 * as neutral review cases, with their answers, in one data file pinned by the
 * SHA-256 of its bytes. The data file sits directly in the review case folder,
 * so no task image and no Vinaya archive holds it. This module ships in the
 * archive a reviewer can read, so it names no case and states no answer.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalJson, type ReviewCase, validateNeutralCase } from '@harness/kernel/evals/neutral-case'
import type { ReviewCase as ReviewerCase } from '../../executing/evals/reviewer-quality-suite'
import { DerivedFileRefused, type ReadBytes } from './generic-suites'

export const MISSED_BUGS_PATH = join(import.meta.dir, '../../../../kernel/evals/suites/review/missed-bugs-cases.json')

/** The SHA-256 of the data file's bytes. */
export const MISSED_BUGS_DIGEST = '656b97743095788f9284c5e31ef82389d8a93ed26009480c6fc330b0fee2eca5'

/** The dataset folder the converter writes the set's tasks in. */
export const MISSED_BUGS_DATASET = 'missed-bugs'

/** The answer to a case that carries a proven defect. */
export interface BugAnswer {
  id: string
  file: string
  line: number
  also: string[]
  bug: string
  other: string
  fix: string
  difficulty: string
}

/** The answer to a case with no proven defect when the set was made, with any defect found in it since. */
export interface CleanAnswer {
  id: string
  tempting: string
  laterDefects: string[]
}

export type MissedBugAnswer = BugAnswer | CleanAnswer

export interface MissedBugs {
  cases: ReviewCase[]
  /** Each case's answer, by case id. */
  answers: ReadonlyMap<string, MissedBugAnswer>
}

/** Validates the file's cases and pairs them with its answers: one answer for each case, and no other. */
export function parseMissedBugs(input: unknown): MissedBugs {
  const file = input as { schemaVersion?: unknown; cases?: unknown; answers?: unknown } | null
  if (file?.schemaVersion !== 1 || !Array.isArray(file.cases) || !Array.isArray(file.answers))
    throw new DerivedFileRefused('the missed-bug set header is invalid')
  const answers = new Map<string, MissedBugAnswer>()
  for (const answer of file.answers as MissedBugAnswer[]) {
    if (answers.has(answer.id)) throw new DerivedFileRefused(`${answer.id} has two answers`)
    answers.set(answer.id, answer)
  }
  const ids = new Set<string>()
  const cases = file.cases.map((raw: unknown, i: number) => {
    const validated = validateNeutralCase(raw)
    if (!validated.ok || validated.value.kind !== 'review') {
      const digest = createHash('sha256').update(canonicalJson(raw)).digest('hex')
      throw new DerivedFileRefused(`missed-bug case ${i} (sha256:${digest}) is not a valid review case`)
    }
    const c = validated.value
    if (ids.has(c.id)) throw new DerivedFileRefused(`${c.id} is in the set twice`)
    ids.add(c.id)
    const answer = answers.get(c.id)
    if (answer === undefined) throw new DerivedFileRefused(`${c.id} has no answer`)
    const answered = 'file' in answer ? [answer.file] : []
    if (canonicalJson(c.plantedDefects.map((d) => d.file)) !== canonicalJson(answered))
      throw new DerivedFileRefused(`${c.id}: the answer does not match the case's planted defects`)
    return c
  })
  const stray = [...answers.keys()].find((id) => !ids.has(id))
  if (stray !== undefined) throw new DerivedFileRefused(`the answer ${stray} has no case`)
  return { cases, answers }
}

/** The set, read only from bytes that have the pinned digest. */
export function loadMissedBugs(read: ReadBytes = (path) => readFileSync(path)): MissedBugs {
  const bytes = read(MISSED_BUGS_PATH)
  if (createHash('sha256').update(bytes).digest('hex') !== MISSED_BUGS_DIGEST)
    throw new DerivedFileRefused(`${MISSED_BUGS_PATH} differs from its pinned digest`)
  return parseMissedBugs(JSON.parse(bytes.toString('utf8')))
}

export type MissedBugCounterpart = Pick<ReviewerCase, 'id' | 'role' | 'baseCommit' | 'patch' | 'objectives'>

/** The code reviewer's counterpart of a case: the change under review, sourced from git. */
export function missedBugCounterpart(c: ReviewCase): MissedBugCounterpart {
  const { base, head, patchDigest } = c.changeUnderReview
  return {
    id: c.id,
    role: 'code-reviewer',
    baseCommit: base,
    objectives: ['O1'],
    patch: { source: 'git', file: '.', digest: patchDigest, parentCommit: base, changedCommit: head }
  }
}
