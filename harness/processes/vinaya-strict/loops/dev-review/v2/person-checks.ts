/**
 * The checks for a person in the task Issue's Test plan, held against the Test plan of a pull request text. The
 * Developer copies each line, and the merge gate knows one that is due after merge only by its exact mark, so a
 * reworded line is caught while the Developer can still repair it. Pure.
 */

import { evaluateTestPlanGate } from '@harness/workflow/checks/test-plan-gate'
import { locateTestPlanSection } from '@harness/workflow/tools/task-contract/test-plan-section'

/** A person's line, read as loosely as the gate reads it: either list mark, with or without bold, ticked or not. */
const PERSON_LINE_RE = /^[-*]\s+\[[ xX]\]\s*\*{0,2}\[principal\]\*{0,2}/i

/** One or more id lists at the end of a line, in a code span, in parentheses or both. */
const TRAILING_OBJECTIVE_IDS_RE =
  /(?:\s*(?:`+\s*\(?\s*O\d+(?:\s*,\s*O\d+)*\s*\)?\s*`+|\(\s*O\d+(?:\s*,\s*O\d+)*\s*\)))+\s*$/i

type PersonCheck = {
  /** The line with an empty box, otherwise as written. */
  line: string
  /** What two wordings of one check share. */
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
    const words = written
      .slice(tag[0].length)
      .replace(TRAILING_OBJECTIVE_IDS_RE, '')
      .replace(/`/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
    if (words === '') return []
    const line = written.replace(/\[[xX]\]/, '[ ]')
    // The gate's own reading: it lets an unticked line through only when the line is due after merge.
    const dueAfterMerge = evaluateTestPlanGate(`## Test Plan\n\n${line}\n`, '').verdict === 'pass'
    return [{ line, words, dueAfterMerge }]
  })
}

/**
 * The Issue's checks for a person that `body` does not carry, each as the Issue words it. Each check of the Issue
 * takes one whole line of `body`; a check the gate reads as due after merge takes only a line it reads the same way.
 * Lines `body` holds beyond those are its own.
 */
export function unmetPersonChecks(issueBody: string, body: string): string[] {
  const offered = personChecks(body)
  const unmet = new Set<PersonCheck>()
  const asked = personChecks(issueBody)
  // The stricter checks choose first, so a looser one never takes the only line that fits them.
  for (const check of [...asked].sort((a, b) => Number(b.dueAfterMerge) - Number(a.dueAfterMerge))) {
    const at = offered.findIndex((line) => line.words === check.words && (line.dueAfterMerge || !check.dueAfterMerge))
    if (at === -1) unmet.add(check)
    else offered.splice(at, 1)
  }
  return asked.filter((check) => unmet.has(check)).map((check) => check.line)
}
