/**
 * The one formatter of a pull request body: a plain summary the tool writes, then `# Details for the agents`, then the
 * report. The summary is the task Issue's `## Summary`, so no agent writes it and it cannot drift from what was
 * approved, or a sentence from a title when the Issue has none. Pure.
 */

import { maskCode } from '@harness/kernel/adapters/code-host/github/strip-code'
import { summaryOf, withoutSummary } from '@harness/workflow/tools/task-contract/issue-sections'
import {
  DETAILS_HEADING,
  hasAccordion,
  renderedText,
  splitPrBody,
  visibleText,
  withoutDetailsHeadings
} from '@harness/workflow/tools/task-contract/brief-validation'

const HAS_NUMBER = /\p{N}/u
const CLOSING_KEYWORD = /^(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?):?$/i
const ISSUE_REFERENCE = /#\d|^GH-\d|\/(?:issues|pull)\/\d/i
/** Where an Issue reference turns into its number. */
const REFERENCE_NUMBER = /(#|\bGH-|\/(?:issues|pull)\/)(?=\d)/gi
/** An invisible character put there, so a commit message made from the body, which knows no code, reads no reference. */
const WORD_JOINER = '\u2060'
/** What the body checks can read as a comment, anchor or tag: they decode `&lt;` back to `<` before they look. */
const MARKUP = /[<&]/
const OPENING_PUNCTUATION = /^[([{"']*/
const CLOSING_PUNCTUATION = /[)\]}"'.,;:!?]*$/
/** A bold report header label opening a summary line: written plain, so the summary is never read as report. */
const HEADER_LABEL = /^\*\*(For|Project(?:\(s\))?|Tier)(?::\*\*|\*\*:)/i
/** A line start Markdown reads as a heading, quote, table, list, rule, underline or link definition. */
const STRUCTURE = /^(?:#|>|\||[-+*](?:\s|$)|=+\s*$|-{2,}\s*$|(?:[-_*]\s*){3,}$|\[[^\]]*\]:)/

/**
 * One line of the Summary: a word that holds a number, `<` or `&` goes into a code span, so no comment, anchor or
 * tag of the Summary is read as one of the body's, and the code host links nothing. An Issue reference takes the
 * closing keyword in front of it into the span and is broken invisibly before its number.
 */
function shownLine(line: string): string {
  const out: string[] = []
  // The author's own backticks go first: a span opened here must never pair with one of theirs.
  // Backticks first: removing them can join tildes into a fence, which the second pass then takes out.
  for (const word of line.replace(/`/g, '').replace(/~{3,}/g, '').split(/\s+/)) {
    if (word === '') continue
    if (!HAS_NUMBER.test(word) && !MARKUP.test(word)) {
      out.push(word)
      continue
    }
    const open = OPENING_PUNCTUATION.exec(word)![0]
    const close = CLOSING_PUNCTUATION.exec(word.slice(open.length))![0]
    let code = word.slice(open.length, word.length - close.length)
    const previous = out.at(-1)
    if (open === '' && previous !== undefined && CLOSING_KEYWORD.test(previous) && ISSUE_REFERENCE.test(code))
      code = `${out.pop()} ${code}`
    out.push(`${open}\`${code.replace(REFERENCE_NUMBER, `$1${WORD_JOINER}`)}\`${close}`)
  }
  const shown = out.join(' ').replace(HEADER_LABEL, '$1:')
  return STRUCTURE.test(shown) ? `\\${shown}` : shown
}

/** The Summary's text as the body shows it, paragraph breaks kept. */
export function shownSummary(summary: string): string {
  return summary
    .split(/\r\n?|\n/)
    .map(shownLine)
    .join('\n')
    .trim()
}

/** The sentence for a task whose title holds no usable words. */
export const LINKED_FALLBACK = 'This pull request implements the change described in the linked task.'
const UNLINKED_FALLBACK = 'This pull request implements the change its report describes.'
const TITLE_WORD_LIMIT = 30
const TITLE_CHARACTER_LIMIT = 200

/** A bounded sentence from `title`, without its task and commit-type prefixes; `fallback` when no word is left. */
export function titleSentence(title: string, fallback: string = LINKED_FALLBACK): string {
  const words = title
    .replace(/^\s*\[[^\]]*\]\s*(?:\d+\s*)?(?:[—–:-]\s*)?/u, '')
    .replace(/^\s*[A-Za-z]+(?:\([^)]*\))?!?:\s*/, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, TITLE_WORD_LIMIT)
  let account = words.join(' ').slice(0, TITLE_CHARACTER_LIMIT)
  account = account.replace(/[\s.,;:!?—–-]+$/u, '')
  if (!/\p{L}/u.test(account)) return fallback
  if (/^\p{Lu}\p{Ll}*(?:\s|$)/u.test(account)) account = account[0]!.toLowerCase() + account.slice(1)
  return shownSummary(`This change covers ${account}.`) || fallback
}

/** The linked task as one tracker answer holds it. */
export type LinkedTask = { title: string; body: string }

/** The summary of a pull request linked to `task`: the Issue's own, else a sentence from its title. */
export function taskPreamble(task: LinkedTask): string {
  const summary = summaryOf(task.body)
  return (summary === null ? '' : shownSummary(summary)) || titleSentence(task.title)
}

/** The summary of a pull request linked to no task: the author's plain one, else a sentence from its title. */
export function unlinkedPreamble(body: string, title: string): string {
  const own = splitPrBody(body).preamble || summaryOf(body)
  return (own === null ? '' : shownSummary(own)) || titleSentence(title, UNLINKED_FALLBACK)
}

/**
 * `report` without a `## Summary` the driver of the earlier layout wrote: the one standing directly above
 * `## Decisions`. Any other section of that name is report prose and stays.
 */
export function withoutDriverSummary(report: string): string {
  const headings = [...visibleText(report).matchAll(/^##[ \t]+(.*?)[ \t]*\r?$/gm)]
  const at = headings.findIndex(
    (heading, i) => /^summary$/i.test(heading[1]!) && /^decisions$/i.test(headings[i + 1]?.[1] ?? '')
  )
  if (at === -1) return report
  const start = headings[at]!.index
  const end = headings[at + 1]!.index
  const section = report.slice(start, end)
  // A section of that name holding a rationale field is no summary, and `withoutSummary` leaves it.
  return withoutSummary(section) === section
    ? report
    : report.slice(0, start) + withoutSummary(section) + report.slice(end)
}

/** What only a report holds: text above the heading that holds it is kept, never replaced as a summary. */
const REPORT_CONTENT =
  /<!--|^[ \t]*##|^\*\*(?:For|Project(?:\(s\))?|Tier)(?::\*\*|\*\*:)|^[ \t]*(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?):?[ \t]+#\d/im

/** The report of `body`: everything a reviewer is given, in either layout. */
export function reportOf(body: string): string {
  const { preamble, report } = splitPrBody(body)
  const kept = preamble !== null && REPORT_CONTENT.test(maskCode(preamble)) ? `${preamble}\n\n${report}` : report
  return withoutDriverSummary(withoutDetailsHeadings(kept))
}

/** `body` with `preamble` as its one summary. Composing a composed body again changes nothing. */
export function composePrBody(body: string, preamble: string): string {
  const report = reportOf(body).replace(/^(?:[ \t]*\r?\n)+/, '')
  return `${preamble}\n\n${DETAILS_HEADING}\n\n${report}`
}

export type CompletedBody = { ok: true; body: string } | { ok: false; reason: string }

/**
 * `body` composed with `preamble`, or the refusal of a folded block: a new write renders none, and removing one here
 * would lose what it holds. An empty block holds nothing and is dropped.
 */
export function completeBody(body: string, preamble: string): CompletedBody {
  const composed = composePrBody(body, preamble)
  // Only a block the page renders is dropped: an example inside code or a comment stays as written.
  const rendered = renderedText(composed)
  const empty = [...composed.matchAll(/<details\b[^>]*>\s*<\/details\s*>[ \t]*\r?\n?/gi)].filter(
    (m) => rendered[m.index] === '<'
  )
  const cleaned = empty.reduceRight((rest, m) => rest.slice(0, m.index) + rest.slice(m.index + m[0].length), composed)
  if (hasAccordion(cleaned))
    return {
      ok: false,
      reason:
        'the pull-request body renders a folded `<details>` block, which a new body never holds. Move its content into the report as ordinary text, or delete the block, and send the body again. A literal example belongs in a code span or fence.'
    }
  return { ok: true, body: cleaned }
}

/** `body` with the summary of the linked task. */
export const completeTaskBody = (body: string, task: LinkedTask): CompletedBody =>
  completeBody(body, taskPreamble(task))

/** What a caller says when the linked task could not be read, with the cause and the way to retry. */
export const unreadableTaskReason = (error: unknown): string =>
  `the linked task could not be read (${error instanceof Error ? error.message : String(error)}), so no pull-request body was saved or sent. Try the same write again once the task can be read.`

/** One read of the linked task; throws on a failed read, a missing task or an answer without a title and a body. */
export async function readLinkedTask(read: () => unknown): Promise<LinkedTask> {
  const task = (await read()) as Partial<LinkedTask> | null | undefined
  if (typeof task?.title !== 'string' || task.title.trim() === '' || typeof task.body !== 'string')
    throw new Error('the answer holds no task with a title and a body')
  return { title: task.title, body: task.body }
}

const sameText = (a: string, b: string): boolean => a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n')

/**
 * `body` ready to be written by the tool outside a Developer call: completed from the linked task, and judged by
 * `validate` when completing it changed it. Throws with the refusal, so nothing is written.
 */
export async function completedForWrite(
  body: string,
  read: () => unknown,
  validate: (completed: string, task: LinkedTask) => Promise<string | null>
): Promise<string> {
  let task: LinkedTask
  try {
    task = await readLinkedTask(read)
  } catch (error) {
    throw new Error(unreadableTaskReason(error))
  }
  const completed = completeTaskBody(body, task)
  if (!completed.ok) throw new Error(completed.reason)
  if (sameText(completed.body, body)) return completed.body
  const refusal = await validate(completed.body, task)
  if (refusal !== null) throw new Error(refusal)
  return completed.body
}

/** Whether `body` is in the earlier layout, which a region-only write first brings to the current one. */
export const isEarlierLayout = (body: string): boolean => splitPrBody(body).preamble === null
