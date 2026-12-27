// The words of a run's stops and of its returned rounds, kept on this machine for an investigation. The Log holds only
// a kind and a cause from a list, so the words that name the cause are kept here, cleaned and cut by the rule of the
// kept refusal messages, and nowhere else: no Log event, stored proposal or page carries them. One file for each task.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { keptRefusalMessage } from './developer/developer-turn-result'

/** The file of one task's kept words. Not the refusal ledger, whose lines count toward a limit that stops a run. */
export const runWordsPath = (runtimeDir: string, task: number): string => join(runtimeDir, 'run-words', `${task}.jsonl`)

/** What a writer is handed: one stop, or one return of a round to the Developer. */
export interface WordsToKeep {
  /** Names the line, so the same one is kept once. */
  id: string
  round: number
  type: 'stop' | 'return'
  /** The pause reason of a stop, or the send-back kind of a return. */
  kind: string
  /** The words as the run holds them; absent for a return that has none of its own. */
  text?: string
}

/** One kept line. */
export interface RunWords extends WordsToKeep {
  /** The run, by the id its Log records carry. */
  runId: string
  time: string
  /** Set when there were words and they could not be cleaned, so none were kept. */
  notKept?: true
}

const readLines = (path: string): RunWords[] => {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        const kept = JSON.parse(line) as Partial<RunWords> | null
        return typeof kept?.id === 'string' &&
          typeof kept.runId === 'string' &&
          typeof kept.kind === 'string' &&
          typeof kept.time === 'string' &&
          (kept.type === 'stop' || kept.type === 'return')
          ? [kept as RunWords]
          : []
      } catch {
        return []
      }
    })
}

/**
 * Appends one line, unless the file already holds its id. The text is cleaned first; when that fails the line is kept
 * without it and says so. Throws when the file cannot be read or written: the caller's run goes on.
 */
export function keepRunWords(
  path: string,
  words: WordsToKeep & { runId: string },
  options: { home?: string; clean?: typeof keptRefusalMessage; now?: () => Date } = {}
): void {
  if (readLines(path).some((kept) => kept.id === words.id)) return
  const { text, ...facts } = words
  const said = text !== undefined && text.trim() !== ''
  const clean = said ? (options.clean ?? keptRefusalMessage)(text, options.home ?? homedir()) : undefined
  const line: RunWords = {
    ...facts,
    time: (options.now?.() ?? new Date()).toISOString(),
    ...(clean === undefined ? (said ? { notKept: true as const } : {}) : { text: clean })
  }
  mkdirSync(dirname(path), { recursive: true })
  // A line an earlier write left half done is closed first, so it never swallows this one.
  const open = existsSync(path) && !/(^|\n)$/.test(readFileSync(path, 'utf8'))
  appendFileSync(path, `${open ? '\n' : ''}${JSON.stringify(line)}\n`, { encoding: 'utf8', mode: 0o600 })
}

/** Every line of every task's file in the runtime folder; none when nothing was ever kept. */
export function readRunWords(runtimeDir: string): RunWords[] {
  const folder = dirname(runWordsPath(runtimeDir, 0))
  if (!existsSync(folder)) return []
  return readdirSync(folder)
    .filter((name) => name.endsWith('.jsonl'))
    .sort()
    .flatMap((name) => readLines(join(folder, name)))
}
