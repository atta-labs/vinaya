/**
 * The task Issue's plain `## Summary` as the pull request body carries it: the driver copies it, so no agent
 * writes it and it cannot drift from what was approved. Pure.
 */

import { maskCode } from '@harness/kernel/adapters/code-host/github/strip-code'
import { withoutSummary } from '@harness/workflow/tools/task-contract/issue-sections'

const HAS_NUMBER = /\p{N}/u
const CLOSING_KEYWORD = /^(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?):?$/i
const ISSUE_REFERENCE = /#\d|^GH-\d|\/(?:issues|pull)\/\d/i
const OPENING_PUNCTUATION = /^[([{"']*/
const CLOSING_PUNCTUATION = /[)\]}"'.,;:!?]*$/

/**
 * One line of the Summary: a word that holds a number goes into a code span, with the closing keyword in front of an
 * Issue reference, so the code host links and closes nothing. Elsewhere `<` is escaped, so no comment, anchor or
 * tag of the Summary is read as one of the body's.
 */
function shownLine(line: string): string {
  const out: string[] = []
  // The author's own backticks go first: a span opened here must never pair with one of theirs.
  for (const word of line.replace(/`|~{3,}/g, '').split(/\s+/)) {
    if (word === '') continue
    if (!HAS_NUMBER.test(word)) {
      out.push(word.replaceAll('<', '&lt;'))
      continue
    }
    const open = OPENING_PUNCTUATION.exec(word)![0]
    const close = CLOSING_PUNCTUATION.exec(word.slice(open.length))![0]
    let code = word.slice(open.length, word.length - close.length)
    const previous = out.at(-1)
    if (open === '' && previous !== undefined && CLOSING_KEYWORD.test(previous) && ISSUE_REFERENCE.test(code))
      code = `${out.pop()} ${code}`
    out.push(`${open}\`${code}\`${close}`)
  }
  // A line that opens with `#` would be a heading.
  return out.join(' ').replace(/^#/, '\\#')
}

/** The Summary's text as the body shows it, paragraph breaks kept. */
export function shownSummary(summary: string): string {
  return summary
    .split(/\r\n?|\n/)
    .map(shownLine)
    .join('\n')
    .trim()
}

/**
 * `body` with `summary` as its one `## Summary` section, above the Decisions, else above the first level-two heading,
 * else at the end. A `## Summary` the body already holds is replaced.
 */
export function withSummarySection(body: string, summary: string): string {
  const rest = withoutSummary(body)
  const masked = maskCode(rest)
  const at = (/^## Decisions\b/m.exec(masked) ?? /^##[ \t]/m.exec(masked))?.index ?? rest.length
  const before = rest.slice(0, at).replace(/\s+$/, '')
  const after = rest.slice(at)
  const section = `## Summary\n\n${summary}\n`
  return `${before === '' ? '' : `${before}\n\n`}${section}${after === '' ? '' : `\n${after}`}`
}
