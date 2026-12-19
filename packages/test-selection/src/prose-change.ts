/**
 * Whether a change to a document alters only its prose: paragraph and list text outside fenced code. A line is
 * structural — and a change that adds, removes or changes one is not prose-only — when it is a heading (ATX or the
 * text above a setext underline), a table row, a fence line or a line inside a fence, a thematic break or setext
 * underline, a line of front matter, or a line that opens, closes or sits in an HTML comment. Doubt makes a line
 * structural: a prose line that holds a `|`, a `<!--` or a `-->` is structural too.
 *
 * The two sides are compared line by line; every line that appears on one side only is a changed line, and every
 * changed line must be prose in the file it belongs to.
 */

/** The most line pairs the comparison weighs before it gives up and calls the change not prose-only. */
const MAX_WORK = 4_000_000

export type ProseChange = { prose: true; changedLines: number } | { prose: false; reason: string }

const FENCE = /^\s*(`{3,}|~{3,})/
const ATX_HEADING = /^\s{0,3}#{1,6}(\s|$)/
const SETEXT_UNDERLINE = /^\s{0,3}(=+|-+)\s*$/
/** An indented code block (four spaces or a tab) or a blockquote, which may hold code or a fence: structural by doubt. */
const INDENTED_OR_QUOTED = /^(\t| {4,}|\s{0,3}>)/
const THEMATIC_BREAK = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/

/** For each line, whether it is prose; every other line is structural. */
function proseLines(lines: readonly string[]): boolean[] {
  const prose = lines.map(() => true)
  let fence: string | null = null
  let comment = false
  let frontMatter = lines[0]?.trim() === '---'
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string
    if (frontMatter) {
      prose[i] = false
      if (i > 0 && (line.trim() === '---' || line.trim() === '...')) frontMatter = false
      continue
    }
    if (fence !== null) {
      prose[i] = false
      const close = FENCE.exec(line)
      if (close && (close[1] as string)[0] === fence[0] && (close[1] as string).length >= fence.length) fence = null
      continue
    }
    const open = FENCE.exec(line)
    if (open) {
      prose[i] = false
      fence = open[1] as string
      continue
    }
    if (comment || line.includes('<!--') || line.includes('-->')) {
      prose[i] = false
      // A comment is open after this line when its last opener has no closer after it.
      const opened = line.lastIndexOf('<!--')
      const closed = line.lastIndexOf('-->')
      comment = opened > closed || (opened === -1 && closed === -1 && comment)
      continue
    }
    if (
      INDENTED_OR_QUOTED.test(line) ||
      ATX_HEADING.test(line) ||
      THEMATIC_BREAK.test(line) ||
      line.includes('|') ||
      (SETEXT_UNDERLINE.test(line) && i > 0 && (lines[i - 1] as string).trim() !== '') ||
      (i + 1 < lines.length &&
        line.trim() !== '' &&
        SETEXT_UNDERLINE.test(lines[i + 1] as string) &&
        !/^\s*[-*+]\s/.test(line))
    )
      prose[i] = false
  }
  return prose
}

/** The indexes of the lines on each side that the other side lacks, by a longest-common-subsequence over the lines between the shared head and tail. */
function changedLines(
  before: readonly string[],
  after: readonly string[]
): { before: number[]; after: number[] } | null {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let endBefore = before.length
  let endAfter = after.length
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--
    endAfter--
  }
  const n = endBefore - start
  const m = endAfter - start
  if (n * m > MAX_WORK) return null
  const width = m + 1
  const table = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i * width + j] =
        before[start + i] === after[start + j]
          ? (table[(i + 1) * width + j + 1] as number) + 1
          : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number)
  const removed: number[] = []
  const added: number[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (before[start + i] === after[start + j]) {
      i++
      j++
    } else if ((table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number)) removed.push(start + i++)
    else added.push(start + j++)
  }
  while (i < n) removed.push(start + i++)
  while (j < m) added.push(start + j++)
  return { before: removed, after: added }
}

/**
 * Classifies the change from `before` to `after`. Identical text is not a change. A prose-only change moves, adds,
 * removes or rewords paragraph and list lines and touches no structural line on either side.
 */
export function classifyProseChange(before: string, after: string): ProseChange {
  if (before === after) return { prose: false, reason: 'the text did not change' }
  if (before.includes('\r') || after.includes('\r')) return { prose: false, reason: 'the text holds carriage returns' }
  const a = before.split('\n')
  const b = after.split('\n')
  const changed = changedLines(a, b)
  if (!changed) return { prose: false, reason: 'the change is too large to compare line by line' }
  const proseBefore = proseLines(a)
  const proseAfter = proseLines(b)
  for (const index of changed.before)
    if (!proseBefore[index]) return { prose: false, reason: `line ${index + 1} before the change is not prose` }
  for (const index of changed.after)
    if (!proseAfter[index]) return { prose: false, reason: `line ${index + 1} after the change is not prose` }
  return { prose: true, changedLines: changed.before.length + changed.after.length }
}
