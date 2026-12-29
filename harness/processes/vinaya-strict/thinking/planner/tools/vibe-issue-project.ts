import { stripCode } from '@harness/kernel/adapters/code-host/github/strip-code.js'
import { projectFieldFromBody } from '@harness/workflow/tools/task-contract/forge/list-tasks.js'

/** Replaces the live Project declaration, or removes it for comparison. Preserves examples and line endings. */
export function replaceVibeIssueProject(body: string, project: string | null): string | null {
  // stripCode blanks block code without changing line numbers and keeps backticks around project names.
  const prose = stripCode(body, { inlineSpans: 'keep' })
  const field = /^[^\S\r\n]*(?:\*\*)?Project(?:\(s\))?(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.+)$/im.exec(prose)
  if (field === null) return null
  const start = prose.slice(0, field.index).split('\n').length - 1
  const lines = field[0].split('\n')
  const parts = body.split(/(\r\n?|\n)/)
  // A multiline declaration cannot consume masked examples between the label and its value.
  if (!lines.every((line, index) => line === parts[(start + index) * 2])) return null
  parts.splice(start * 2, lines.length * 2 - 1, project === null ? '' : `**Project:** ${project}`)
  const updated = parts.join('')
  if (project === null) return updated
  const parsed = projectFieldFromBody(updated)
  return parsed.declared && !parsed.unreadable && parsed.unparsed.length === 0 && parsed.names.join(', ') === project
    ? updated
    : null
}
