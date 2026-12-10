import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as library from './index'

// The ui-use-library skill maps each routine UI need to the library component that expresses it. Every component
// its table names must be one this package exports, so the table cannot drift from the library.
const SKILL = join(import.meta.dir, '../../../.agents/skills/ui-use-library/SKILL.md')
const TABLE_HEADING = '## Need → component'

/** The component names the table's Component column holds: every backticked name that starts with a capital. */
function tableComponents(markdown: string): string[] {
  const start = markdown.indexOf(TABLE_HEADING)
  if (start < 0) return []
  const rows = markdown
    .slice(start + TABLE_HEADING.length)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|'))
  // the header row and its separator come first
  const names = rows.slice(2).flatMap((row) => {
    const cell = row.split('|')[2] ?? ''
    return [...cell.matchAll(/`([A-Z][A-Za-z0-9]*)`/g)].map((match) => match[1] as string)
  })
  return [...new Set(names)]
}

/** The names the table holds that the package does not export. */
function unexported(names: string[], exports: Record<string, unknown>): string[] {
  return names.filter((name) => !(name in exports))
}

describe('the ui-use-library skill table', () => {
  const names = tableComponents(readFileSync(SKILL, 'utf8'))

  test('names the components for every routine need', () => {
    for (const name of ['ShowcaseHead', 'ShowcaseHeading', 'ChromeFrame', 'Badge', 'FadeSwap', 'Text', 'Heading'])
      expect(names).toContain(name)
  })

  test('names only components the package exports', () => {
    expect(unexported(names, library)).toEqual([])
  })

  test('a name the package does not export is caught', () => {
    const drifted = `${TABLE_HEADING}\n\n| Need | Component |\n| --- | --- |\n| Status | \`StatusPill\` |\n`
    expect(unexported(tableComponents(drifted), library)).toEqual(['StatusPill'])
  })
})
