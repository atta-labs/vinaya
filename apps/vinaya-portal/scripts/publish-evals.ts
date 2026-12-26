#!/usr/bin/env bun
/**
 * Puts finished eval runs in the public file the Evals page reads, and takes them back.
 *
 *   bun scripts/publish-evals.ts add <folder or run.json> [--file <path>]
 *   bun scripts/publish-evals.ts remove <run id> --reason "<why>" [--file <path>]
 *
 * Without --file it changes `evals.json` on the `evals-data` branch, one commit per change, with the GitHub sign-in
 * `gh` already has. It never makes that branch. Everything is checked with the page's own rules before it is written.
 * Exit 0: the public file is as asked. Exit 1: something was refused or could not be written; the reason is printed.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EvalRun, Evals } from '../src/content/evals'
import { readEvals } from '../src/content/evals/load'
import { type LiveResults, parseLive, parseLiveRun, sameRun, withLive } from '../src/content/evals/parse'

const NAME = 'evals.json'
const ADDRESS = 'repos/atta-labs/vinaya/contents/evals.json'
const BRANCH = 'evals-data'
const ATTEMPTS = 3

/** Where the public file is. `write` refuses when the file changed since it was read. */
export interface Store {
  read(): { text: string; version: string }
  write(text: string, version: string, message: string): void
}

export function fileStore(path: string): Store {
  const read = () => (existsSync(path) ? readFileSync(path, 'utf8') : '')
  return {
    read: () => ({ text: read(), version: read() }),
    write(text, version) {
      if (read() !== version) throw new Error('the file changed meanwhile')
      writeFileSync(`${path}.part`, text)
      renameSync(`${path}.part`, path)
    }
  }
}

type Gh = (args: readonly string[], input?: string) => string

const runGh: Gh = (args, input) => execFileSync('gh', [...args], { encoding: 'utf8', input, timeout: 30_000 })

export function branchStore(gh: Gh = runGh): Store {
  return {
    read() {
      const { sha, content, encoding } = JSON.parse(gh(['api', `${ADDRESS}?ref=${BRANCH}`]))
      if (encoding !== 'base64') throw new Error('the public file is too large to read this way')
      return { text: Buffer.from(content, 'base64').toString('utf8'), version: sha }
    },
    write(text, version, message) {
      const body = { message, branch: BRANCH, sha: version, content: Buffer.from(text).toString('base64') }
      gh(['api', '-X', 'PUT', ADDRESS, '--input', '-'], JSON.stringify(body))
    }
  }
}

/** One run a line, so that each commit shows the run it adds or takes away. */
function textOf({ changedAt, runs, removed }: LiveResults): string {
  const lines = (items: readonly object[]) =>
    items.length === 0 ? '[]' : `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`
  return `{\n"changedAt": ${JSON.stringify(changedAt)},\n"runs": ${lines(runs)},\n"removed": ${lines(removed)}\n}\n`
}

/** A run as its file has it, with the mark the checker needs and drops. */
const marked = (run: EvalRun) => ({ ...run, counted: true })

export interface Outcome {
  done: string[]
  refused: string[]
}

type Change = (live: LiveResults) => { live: LiveResults; message: string; outcome: Outcome }

/** Reads, changes and writes the public file, again from the start when somebody else wrote in between. */
function change(store: Store, evals: Evals, now: Date, how: Change): Outcome {
  for (let attempt = 1; ; attempt++) {
    try {
      const { text, version } = store.read()
      const before: LiveResults = text
        ? parseLive(JSON.parse(text), NAME, evals.sets)
        : { changedAt: now.toISOString(), runs: [], removed: [] }
      const { live, message, outcome } = how(before)
      if (live === before) return outcome
      const next = textOf({ ...live, changedAt: now.toISOString(), runs: live.runs.map(marked) })
      // what is about to be public goes through the very check the site makes
      withLive(evals, parseLive(JSON.parse(next), NAME, evals.sets))
      store.write(next, version, message)
      return outcome
    } catch (error) {
      if (attempt === ATTEMPTS) throw error
    }
  }
}

/** Adds every run that is new. A wrong one is refused by itself, and the others still go. */
export function addRuns(
  store: Store,
  evals: Evals,
  files: readonly { name: string; text: string }[],
  now = new Date()
): Outcome {
  return change(store, evals, now, (live) => {
    const outcome: Outcome = { done: [], refused: [] }
    const fresh: EvalRun[] = []
    for (const { name, text } of files) {
      try {
        const run = parseLiveRun(JSON.parse(text), name, evals.sets)
        if (name !== `${run.id}.json`) throw new Error(`${name} holds the run ${run.id}`)
        const taken = live.removed.find(({ id }) => id === run.id)
        if (taken) {
          outcome.done.push(`${run.id}: stays off the page, taken back because: ${taken.reason}`)
          continue
        }
        const known = [...evals.runs, ...live.runs].find(({ id }) => id === run.id)
        if (known && !sameRun(known, run)) throw new Error(`${run.id} is already public with other figures`)
        if (known) outcome.done.push(`${run.id}: already public`)
        else fresh.push(run)
      } catch (error) {
        outcome.refused.push(`${name}: ${error instanceof Error ? error.message : error}`)
      }
    }
    if (fresh.length === 0) return { live, message: '', outcome }
    const ids = fresh.map(({ id }) => id)
    outcome.done.push(...ids.map((id) => `${id}: added`))
    return { live: { ...live, runs: [...live.runs, ...fresh] }, message: `Add ${ids.join(', ')}`, outcome }
  })
}

/** Takes a run off the page, whether it came from the public file or the repository. Its id cannot come back. */
export function removeRun(store: Store, evals: Evals, id: string, reason: string, now = new Date()): Outcome {
  return change(store, evals, now, (live) => {
    if (live.removed.some((item) => item.id === id))
      return { live, message: '', outcome: { done: [`${id}: already taken back`], refused: [] } }
    if (![...evals.runs, ...live.runs].some((run) => run.id === id))
      return { live, message: '', outcome: { done: [], refused: [`${id}: there is no such run`] } }
    return {
      live: {
        ...live,
        runs: live.runs.filter((run) => run.id !== id),
        removed: [...live.removed, { id, at: now.toISOString(), reason }]
      },
      message: `Take back ${id}: ${reason}`,
      outcome: { done: [`${id}: taken back`], refused: [] }
    }
  })
}

function filesAt(path: string) {
  const paths = statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((name) => name.endsWith('.json'))
        .toSorted()
        .map((name) => join(path, name))
    : [path]
  return paths.map((file) => ({ name: file.replace(/^.*\//, ''), text: readFileSync(file, 'utf8') }))
}

function main(args: readonly string[]): number {
  const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
  const [command, target] = args
  const reason = flag('--reason')
  const file = flag('--file')
  if (!target || !(command === 'add' || (command === 'remove' && reason)) || (args.includes('--file') && !file)) {
    console.error('usage: publish-evals.ts add <folder or run.json> | remove <run id> --reason "<why>" [--file <path>]')
    return 1
  }
  const evals = readEvals(join(import.meta.dir, '..', 'src', 'content', 'evals'))
  const store = file ? fileStore(file) : branchStore()
  const outcome =
    command === 'add' ? addRuns(store, evals, filesAt(target)) : removeRun(store, evals, target, reason as string)
  for (const line of outcome.done) console.log(line)
  for (const line of outcome.refused) console.error(`refused: ${line}`)
  return outcome.refused.length > 0 ? 1 : 0
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(`not published: ${error instanceof Error ? error.message : error}`)
    process.exitCode = 1
  }
}
