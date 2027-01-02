/**
 * Every pause code the review loop writes, read out of the source files that write it, so a new code reaches the tests
 * without anyone adding it to a list. The tests that word a pause take their codes from here.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const PROCESS = join(import.meta.dir, '../../../processes/vinaya-strict')

/** The folders whose code decides and records a pause. */
const WRITING_FOLDERS = ['executing', 'bin', 'loops/dev-review', 'tools/dev-review-policy']

/** The places a code is written as text, the code in the first group. */
const WRITTEN_AS = [
  // a decided pause: its reason, then its code
  /\bpause\(\s*'[a-z_]+',\s*'([a-z_]+)'/g,
  /\bpaused\('([a-z_]+)'\)/g,
  /\breason_code: '([a-z_]+)'/g,
  /\bpausedEvent\(\s*[\w.]+,\s*[\w.]+,\s*'[a-z_]+',\s*'([a-z_]+)'/g
]

function sourcesOf(folder: string): string[] {
  return readdirSync(join(PROCESS, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => readFileSync(join(PROCESS, folder, file), 'utf8'))
}

/** The quoted words of the union type `name` declared in `source`. */
function unionOf(source: string, name: string): string[] {
  const declared = new RegExp(`export type ${name} =([^\\n]*(?:\\n\\s*\\|[^\\n]*)*)`).exec(source)?.[1]
  const words = [...(declared ?? '').matchAll(/'([a-z_]+)'/g)].map((match) => match[1] as string)
  if (words.length === 0) throw new Error(`no words read for the type ${name}`)
  return words
}

export function writtenPauseCodes(): string[] {
  const codes = new Set<string>()
  for (const source of WRITING_FOLDERS.flatMap(sourcesOf))
    for (const pattern of WRITTEN_AS) for (const match of source.matchAll(pattern)) codes.add(match[1] as string)
  const read = (file: string) => readFileSync(join(PROCESS, file), 'utf8')
  for (const reason of unionOf(read('tools/dev-review-policy/types.ts'), 'PauseReason')) codes.add(reason)
  // A Developer turn's pause code is built from the kind of its result.
  for (const kind of unionOf(read('loops/dev-review/driver/turn-result.ts'), 'TurnResultPauseKind'))
    codes.add(`developer_turn_${kind}`)
  return [...codes].sort()
}
