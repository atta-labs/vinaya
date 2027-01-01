/**
 * The layout of a pull request body: a plain summary, then one visible `# Details for the agents` heading, then the
 * report. A body written before that layout has no such heading and is all report. Pure: every reader that depends
 * on where the report's header block starts asks here.
 */

import { maskCode, maskDetailsBlocks } from '@harness/kernel/adapters/code-host/github/strip-code'

export const DETAILS_HEADING = '# Details for the agents'

const TITLE_LINE = /^ {0,3}#[ \t]+Details for the agents(?:[ \t]+#+)?[ \t]*\r?$/gm
const LEVEL_TWO = /^##[ \t]/m
const COMMENT = /<!--[\s\S]*?(?:-->|$(?![\s\S]))/g

const blank = (text: string): string => text.replace(/[^\n]/g, ' ')

/** `body` with code, HTML comments and folded blocks blanked, every position kept: what a reader of it sees. */
export function visibleText(body: string): string {
  return maskDetailsBlocks(maskCode(body).replace(COMMENT, blank))
}

/** Where each visible canonical heading line of `body` starts and ends. */
function headingLines(body: string): { start: number; end: number }[] {
  return [...visibleText(body).matchAll(TITLE_LINE)].map((m) => ({ start: m.index, end: m.index + m[0].length }))
}

export type BodyLayout = {
  /** The summary above the heading, trimmed; `null` for a body with no heading. */
  preamble: string | null
  /** Everything below the heading; the whole body for one with no heading. */
  report: string
  /** Where `report` starts in the body. */
  reportStart: number
}

/** `body` split at its heading: the first visible one that no level-two section precedes. */
export function splitPrBody(body: string): BodyLayout {
  const title = headingLines(body)[0]
  if (title === undefined || LEVEL_TWO.test(visibleText(body).slice(0, title.start)))
    return { preamble: null, report: body, reportStart: 0 }
  const after = body.slice(title.end)
  const report = after.replace(/^(?:[ \t]*\r?\n)+/, '')
  return { preamble: body.slice(0, title.start).trim(), report, reportStart: body.length - report.length }
}

/** `report` with every visible canonical heading line taken out, so a composed body holds exactly one. */
export function withoutDetailsHeadings(report: string): string {
  return headingLines(report).reduceRight(
    (rest, line) => rest.slice(0, line.start) + rest.slice(line.end).replace(/^\r?\n(?:[ \t]*\r?\n)?/, ''),
    report
  )
}

/** The report's header block: what stands before its first level-two heading. */
export function reportHeader(body: string): string {
  const { report } = splitPrBody(body)
  const at = report.search(/^##\s/m)
  return at === -1 ? report : report.slice(0, at)
}

/** Whether `body` renders a folded block. */
export function hasAccordion(body: string): boolean {
  return /<details\b/i.test(maskCode(body).replace(COMMENT, blank))
}
