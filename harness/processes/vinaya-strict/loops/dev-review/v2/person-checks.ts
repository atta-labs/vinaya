/**
 * The checks for a person in the task Issue's Test plan, held against the Test plan of a pull request text. The
 * Developer copies each line, and the merge gate knows one that is due after merge only by its exact mark, so a
 * reworded line is caught while the Developer can still repair it. Pure.
 */

import { evaluateTestPlanGate } from '@harness/workflow/checks/test-plan-gate'
import { locateTestPlanSection } from '@harness/workflow/tools/task-contract/test-plan-section'

/** A person's line, read as loosely as the gate reads it: either list mark, with or without bold, ticked or not. */
const PERSON_LINE_RE = /^[-*]\s+\[[ xX]\]\s*\*{0,2}\[principal\]\*{0,2}/i

/**
 * One id list at the end of a line whose blank space is collapsed: in a code span, in parentheses or both. It takes
 * one list and is applied until none is left: a repeated group would backtrack without bound on runs of backticks.
 */
const TRAILING_ID_LIST_RE = /(?:(?<!`)`+ ?\(? ?O\d+(?: ?, ?O\d+)* ?\)? ?`+|\( ?`*O\d+(?:`* ?, ?`*O\d+)*`* ?\))$/i

function withoutTrailingIds(text: string): string {
  let rest = text
  for (let next = rest.replace(TRAILING_ID_LIST_RE, ''); next !== rest; next = rest.replace(TRAILING_ID_LIST_RE, ''))
    rest = next.trimEnd()
  return rest
}

const comparable = (text: string): string => text.replace(/`/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

type PersonCheck = {
  /** The line with an empty box, otherwise as written. */
  line: string
  /** The words of the whole line: equal when two wordings differ in no more than backticks, blank space and case. */
  whole: string
  /** The words without the objective ids at the end. */
  words: string
  dueAfterMerge: boolean
}

function personChecks(body: string): PersonCheck[] {
  const located = locateTestPlanSection(body)
  if (!located.found) return []
  return located.section.split('\n').flatMap((raw) => {
    const written = raw.trim()
    const tag = PERSON_LINE_RE.exec(written)
    if (tag === null) return []
    const text = written.slice(tag[0].length).replace(/\s+/g, ' ').trim()
    const words = comparable(withoutTrailingIds(text))
    if (words === '') return []
    const line = written.replace(/\[[xX]\]/, '[ ]')
    // The gate's own reading: it lets an unticked line through only when the line is due after merge.
    const dueAfterMerge = evaluateTestPlanGate(`## Test Plan\n\n${line}\n`, '').verdict === 'pass'
    return [{ line, whole: comparable(text), words, dueAfterMerge }]
  })
}

/**
 * The Issue's checks for a person that `body` does not carry, each as the Issue words it. Each check of the Issue
 * takes one whole line of `body`; a check the gate reads as due after merge takes only a line it reads the same way.
 * Lines `body` holds beyond those are its own.
 */
export function unmetPersonChecks(issueBody: string, body: string): string[] {
  const offered = personChecks(body)
  const asked = personChecks(issueBody)
  const unmet = new Set(asked)
  // The stricter checks choose first, and a line with the same ids before one that only matches without them.
  for (const due of [true, false]) {
    for (const reading of ['whole', 'words'] as const) {
      for (const check of unmet) {
        if (check.dueAfterMerge !== due) continue
        const at = offered.findIndex((line) => line[reading] === check[reading] && (line.dueAfterMerge || !due))
        if (at === -1) continue
        offered.splice(at, 1)
        unmet.delete(check)
      }
    }
  }
  return [...unmet].map((check) => check.line)
}
