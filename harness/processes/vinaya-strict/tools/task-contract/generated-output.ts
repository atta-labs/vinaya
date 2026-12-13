import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CORPUS_REL, refreshLoopBaseline } from '../../integration/conformance/unit/refresh-loop-baseline'

/**
 * Controller-generated output. A review-loop run's controller may commit the
 * output of a built-in deterministic generator as its own commit, and the
 * Surface checks accept that commit's paths only by rerunning the generator.
 *
 * Three facts decide authority, and a commit trailer is none of them:
 *  1. the exact paths and the generator identity come from the default
 *     branch's `vinaya.config.json` (`generatedOutputs`), never the branch's;
 *  2. the generator is built into this module, named by identity, with no
 *     command, glob or alias the configuration can supply;
 *  3. the commit's paths and bytes equal what the generator produces over the
 *     commit's parent tree, proven by running it.
 * The trailer only marks which commits to examine.
 */

/** The fixed trailer key the controller writes on its generated commit. */
export const GENERATED_OUTPUT_TRAILER = 'Vinaya-Generated-Output'

/** The commit header of the controller's generated commit. */
export const GENERATED_OUTPUT_HEADER = 'Chore(engine): Regenerate controller-generated outputs'

export type GeneratorId = 'loop-scenario-baseline'

/** The generator identities this controller knows, each with the one set of paths it may write. */
export const BUILT_IN_GENERATORS: Readonly<Record<GeneratorId, { outputs: readonly string[] }>> = {
  'loop-scenario-baseline': { outputs: [CORPUS_REL] }
}

export type GeneratedOutputsConfig = Partial<Record<GeneratorId, readonly string[]>>

export function isGeneratorId(value: string): value is GeneratorId {
  return Object.hasOwn(BUILT_IN_GENERATORS, value)
}

/** True for one exact repository-relative file path: no glob, `..`, `.`, empty segment, absolute or backslash form. */
export function isExactGeneratedOutputPath(path: string): boolean {
  if (path.length === 0 || path.startsWith('/') || path.endsWith('/')) return false
  if (/[\\*?[\]{}!\0\r\n]/.test(path)) return false
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

export type ParsedGeneratedOutputs = { ok: true; value: GeneratedOutputsConfig } | { ok: false; errors: string[] }

/** Parses the raw `generatedOutputs` value; an absent value is an empty, valid list. */
export function parseGeneratedOutputs(raw: unknown): ParsedGeneratedOutputs {
  if (raw === undefined) return { ok: true, value: {} }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { ok: false, errors: ['generatedOutputs must be an object keyed by generator identity'] }
  const value: GeneratedOutputsConfig = {}
  const errors: string[] = []
  for (const [id, paths] of Object.entries(raw)) {
    if (!isGeneratorId(id)) {
      errors.push(`unknown generator identity \`${id}\``)
      continue
    }
    if (!Array.isArray(paths) || paths.length === 0 || !paths.every((p) => typeof p === 'string')) {
      errors.push(`\`${id}\` must list at least one path`)
      continue
    }
    const bad = paths.filter((p: string) => !isExactGeneratedOutputPath(p))
    const foreign = paths.filter(
      (p: string) => isExactGeneratedOutputPath(p) && !BUILT_IN_GENERATORS[id].outputs.includes(p)
    )
    if (bad.length > 0) errors.push(`\`${id}\` lists a non-exact path: ${bad.join(', ')}`)
    else if (foreign.length > 0) errors.push(`\`${id}\` lists a path the generator never writes: ${foreign.join(', ')}`)
    else value[id] = [...new Set(paths as string[])].sort()
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value }
}

/** The trusted configuration's list from the default branch's `vinaya.config.json` text; `null` when it cannot be established. */
export function trustedGeneratedOutputs(configText: string | null): ParsedGeneratedOutputs | null {
  if (configText === null) return null
  try {
    const parsed = JSON.parse(configText) as { generatedOutputs?: unknown }
    return parseGeneratedOutputs(parsed.generatedOutputs)
  } catch {
    return null
  }
}

// ── git access, injectable so tests drive a fake history ────────────────────

export type TreeEntry = { mode: string; oid: string }
export type HistoryCommit = { sha: string; parents: string[]; message: string }

export interface GeneratedOutputHistory {
  /** Commits reachable from `head` and not from `base`, oldest first. */
  listCommits(base: string, head: string): HistoryCommit[] | null
  /** The paths the commit changes against its parent, renames split into a delete and an add. */
  changedPaths(sha: string, parent: string): string[] | null
  entry(rev: string, path: string): TreeEntry | null
  bytes(rev: string, path: string): Buffer | null
}

export function createGitHistory(cwd: string): GeneratedOutputHistory {
  const run = (args: string[]): Buffer | null => {
    try {
      return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 })
    } catch {
      return null
    }
  }
  return {
    listCommits(base, head) {
      const list = run(['rev-list', '--reverse', '--topo-order', `${base}..${head}`])
      if (list === null) return null
      const commits: HistoryCommit[] = []
      for (const sha of list.toString('utf8').split('\n').filter(Boolean)) {
        const raw = run(['cat-file', 'commit', sha])
        if (raw === null) return null
        const text = raw.toString('utf8')
        const split = text.indexOf('\n\n')
        const headers = (split < 0 ? text : text.slice(0, split)).split('\n')
        commits.push({
          sha,
          parents: headers.filter((l) => l.startsWith('parent ')).map((l) => l.slice(7)),
          message: split < 0 ? '' : text.slice(split + 2)
        })
      }
      return commits
    },
    changedPaths(sha, parent) {
      const out = run(['diff-tree', '-r', '--no-renames', '--name-only', '-z', parent, sha])
      return out === null ? null : out.toString('utf8').split('\0').filter(Boolean)
    },
    entry(rev, path) {
      const out = run(['ls-tree', '-z', rev, '--', path])
      if (out === null) return null
      const m = /^(\d+) \w+ ([0-9a-f]+)\t/.exec(out.toString('utf8'))
      return m ? { mode: m[1] as string, oid: m[2] as string } : null
    },
    bytes(rev, path) {
      return run(['cat-file', 'blob', `${rev}:${path}`])
    }
  }
}

// ── the generators ─────────────────────────────────────────────────────────

export type GeneratorRunResult = { ok: true; outputs: Map<string, Buffer> } | { ok: false; reason: string }

export type GeneratorImpl = (readAt: (path: string) => Buffer | null, scratch: string) => Map<string, Buffer>

/**
 * Runs one built-in generator once, in a scratch directory, over the files
 * `readAt` reads from the pinned tree. Nothing under the worktree is touched
 * and nothing is read from it: the scratch directory is removed afterwards.
 */
export function runBuiltInGenerator(
  id: GeneratorId,
  readAt: (path: string) => Buffer | null,
  scratchParent: string = tmpdir(),
  /** Replaces the built-in body; tests inject a failing or nondeterministic generator. */
  impl?: GeneratorImpl
): GeneratorRunResult {
  const scratch = mkdtempSync(join(scratchParent, 'vinaya-generated-output-'))
  try {
    if (impl) return { ok: true, outputs: impl(readAt, scratch) }
    if (id === 'loop-scenario-baseline') {
      const corpus = readAt(CORPUS_REL)
      if (corpus === null) return { ok: false, reason: `\`${CORPUS_REL}\` is not in the pinned tree` }
      const text = corpus.toString('utf8')
      for (const m of text.matchAll(/"path":\s*"([^"]+)"/g)) {
        const path = m[1] as string
        if (!isExactGeneratedOutputPath(path)) continue
        const file = readAt(path)
        if (file === null) continue
        mkdirSync(dirname(join(scratch, path)), { recursive: true })
        writeFileSync(join(scratch, path), file)
      }
      return { ok: true, outputs: new Map([[CORPUS_REL, Buffer.from(refreshLoopBaseline(text, scratch))]]) }
    }
    return { ok: false, reason: `unknown generator \`${String(id)}\`` }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** Two isolated runs over the same pinned inputs: the same paths and bytes, or a named stop. */
export function proveDeterministicOutput(
  id: GeneratorId,
  readAt: (path: string) => Buffer | null,
  scratchParent?: string,
  impl?: GeneratorImpl
): GeneratorRunResult {
  const first = runBuiltInGenerator(id, readAt, scratchParent, impl)
  if (!first.ok) return first
  const second = runBuiltInGenerator(id, readAt, scratchParent, impl)
  if (!second.ok) return second
  const same =
    first.outputs.size === second.outputs.size &&
    [...first.outputs].every(([path, bytes]) => second.outputs.get(path)?.equals(bytes) === true)
  if (!same) return { ok: false, reason: `generator \`${id}\` produced different paths or bytes in two runs` }
  const allowed = BUILT_IN_GENERATORS[id].outputs
  const stray = [...first.outputs.keys()].filter((path) => !allowed.includes(path))
  if (stray.length > 0)
    return { ok: false, reason: `generator \`${id}\` wrote outside its outputs: ${stray.join(', ')}` }
  return first
}

// ── verification ───────────────────────────────────────────────────────────

/** What the controller recorded when it made a generated commit. */
export type GeneratedOutputEvidence = { sha: string; parent: string; generator: GeneratorId; paths: string[] }

export type GeneratedOutputRefusal = { sha: string; reason: string }

export type VerifiedGeneratedOutputs = {
  /** Paths whose entire difference from `base` is one verified generated commit. */
  exempt: Set<string>
  refusals: GeneratedOutputRefusal[]
}

/** The generator a commit message names in its last paragraph's trailer, else `null`. */
export function generatedCommitTrailer(message: string): string | null {
  const paragraphs = message.replace(/\s+$/, '').split(/\n\s*\n/)
  const last = paragraphs[paragraphs.length - 1] ?? ''
  const found = last
    .split('\n')
    .map((line) => new RegExp(`^${GENERATED_OUTPUT_TRAILER}: (\\S+)$`).exec(line)?.[1])
    .filter((v): v is string => v !== undefined)
  return found.length === 1 ? (found[0] as string) : null
}

export function generatedCommitMessage(id: GeneratorId): string {
  return `${GENERATED_OUTPUT_HEADER}\n\n${GENERATED_OUTPUT_TRAILER}: ${id}\n`
}

export type VerifyGeneratedOutputsInput = {
  /** The merge base of the branch and the default branch. */
  base: string
  head: string
  /** The default branch's list, or `null` when it could not be established: no exemption then. */
  config: GeneratedOutputsConfig | null
  history: GeneratedOutputHistory
  /** Override the rerun (tests); the default reads the parent tree through `history`. */
  rerun?: (id: GeneratorId, parent: string) => GeneratorRunResult
  /** When set, every generated commit must also appear here, with its exact parent. */
  evidence?: readonly GeneratedOutputEvidence[]
  scratchParent?: string
}

/**
 * The paths a verified generated commit accounts for entirely. A commit that
 * carries the trailer but fails any proof earns nothing, and neither does a
 * path someone else also changed before or after it.
 */
export function verifyGeneratedOutputs(input: VerifyGeneratedOutputsInput): VerifiedGeneratedOutputs {
  const result: VerifiedGeneratedOutputs = { exempt: new Set(), refusals: [] }
  const { history } = input
  const refuse = (sha: string, reason: string) => result.refusals.push({ sha, reason })
  if (input.config === null || Object.keys(input.config).length === 0) return result
  const commits = history.listCommits(input.base, input.head)
  if (commits === null) {
    refuse(input.head, `the commits between ${input.base} and ${input.head} could not be read`)
    return result
  }
  for (const commit of commits) {
    const named = generatedCommitTrailer(commit.message)
    if (named === null) continue
    if (!isGeneratorId(named)) {
      refuse(commit.sha, `the trailer names an unknown generator \`${named}\``)
      continue
    }
    const id: GeneratorId = named
    const allowed = input.config[id]
    if (!allowed) {
      refuse(commit.sha, `the default branch's configuration does not list generator \`${id}\``)
      continue
    }
    if (commit.parents.length !== 1) {
      refuse(commit.sha, 'a generated commit has exactly one parent')
      continue
    }
    const parent = commit.parents[0] as string
    if (input.evidence !== undefined) {
      const match = input.evidence.find((e) => e.sha === commit.sha)
      if (!match || match.parent !== parent || match.generator !== id) {
        refuse(commit.sha, 'the controller recorded no generated output for this commit and parent')
        continue
      }
    }
    const changed = history.changedPaths(commit.sha, parent)
    if (changed === null || changed.length === 0) {
      refuse(commit.sha, changed === null ? "the commit's paths could not be read" : 'the commit changes no path')
      continue
    }
    const unknown = changed.filter((path) => !allowed.includes(path))
    if (unknown.length > 0) {
      refuse(commit.sha, `the commit also changes paths no registered output lists: ${unknown.join(', ')}`)
      continue
    }
    const notRegular = changed.find((path) => history.entry(commit.sha, path)?.mode !== '100644')
    if (notRegular !== undefined) {
      refuse(commit.sha, `\`${notRegular}\` is not a regular file in the commit`)
      continue
    }
    const run =
      input.rerun?.(id, parent) ??
      proveDeterministicOutput(id, (path) => history.bytes(parent, path), input.scratchParent)
    if (!run.ok) {
      refuse(commit.sha, `the generator rerun failed: ${run.reason}`)
      continue
    }
    const differing = [...run.outputs]
      .filter(([path, bytes]) => history.bytes(parent, path)?.equals(bytes) !== true)
      .map(([path]) => path)
      .sort()
    if (differing.join('\0') !== [...changed].sort().join('\0')) {
      refuse(commit.sha, "the commit's paths differ from the generator's output over its parent")
      continue
    }
    const wrong = changed.find(
      (path) => history.bytes(commit.sha, path)?.equals(run.outputs.get(path) as Buffer) !== true
    )
    if (wrong !== undefined) {
      refuse(commit.sha, `\`${wrong}\` differs in bytes from the generator's output`)
      continue
    }
    for (const path of changed) {
      const atBase = history.entry(input.base, path)
      const atParent = history.entry(parent, path)
      const atCommit = history.entry(commit.sha, path)
      const atHead = history.entry(input.head, path)
      const untouchedBefore = (atBase?.oid ?? null) === (atParent?.oid ?? null)
      const untouchedAfter =
        atHead !== null && atCommit !== null && atHead.oid === atCommit.oid && atHead.mode === '100644'
      if (!untouchedBefore) refuse(commit.sha, `\`${path}\` was changed before the generated commit`)
      else if (!untouchedAfter) refuse(commit.sha, `\`${path}\` was changed after the generated commit`)
      else result.exempt.add(path)
    }
  }
  return result
}

// ── the controller's transaction ───────────────────────────────────────────

export type GeneratedCommitOutcome =
  | { ok: true; committed: GeneratedOutputEvidence | null }
  | { ok: false; reason: string }

export type ProduceGeneratedCommitInput = {
  worktree: string
  /** The pinned task commit the generators run over. */
  commit: string
  config: GeneratedOutputsConfig
  history?: GeneratedOutputHistory
  scratchParent?: string
  /** Replaces the built-in generator body; tests inject a failing or nondeterministic one. */
  impl?: GeneratorImpl
  /** Runs `git` in the worktree; injected so tests fake it. */
  git?: (args: string[]) => string
  writeFile?: (path: string, bytes: Buffer) => void
  /** Reads a worktree file; injected so tests fake it. */
  readFile?: (path: string) => Buffer | null
  recordEvidence: (evidence: GeneratedOutputEvidence) => void
}

/**
 * Runs each registered generator twice in scratch, and commits changed
 * output as one separate commit with the fixed trailer. Idempotent: output
 * that already equals the tree makes no commit, so a rerun after a crash
 * never duplicates a committed effect; a half-written output is committed
 * again from the same proof, and a refused commit restores the paths with no
 * stash. Work the Developer left uncommitted at an output path is never
 * overwritten.
 */
export function produceGeneratedCommit(input: ProduceGeneratedCommitInput): GeneratedCommitOutcome {
  const history = input.history ?? createGitHistory(input.worktree)
  const git =
    input.git ??
    ((args: string[]) =>
      execFileSync('git', args, { cwd: input.worktree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  const write =
    input.writeFile ??
    ((path: string, bytes: Buffer) => {
      mkdirSync(dirname(join(input.worktree, path)), { recursive: true })
      writeFileSync(join(input.worktree, path), bytes)
    })
  let committed: GeneratedOutputEvidence | null = null
  let pinned = input.commit
  for (const [rawId, paths] of Object.entries(input.config)) {
    if (!isGeneratorId(rawId) || !paths) continue
    const id: GeneratorId = rawId
    const parent = pinned
    const proof = proveDeterministicOutput(id, (path) => history.bytes(parent, path), input.scratchParent, input.impl)
    if (!proof.ok) return { ok: false, reason: proof.reason }
    const outside = [...proof.outputs.keys()].filter((path) => !paths.includes(path))
    if (outside.length > 0)
      return {
        ok: false,
        reason: `generator \`${id}\` writes ${outside.join(', ')}, which the default branch's configuration does not list`
      }
    const changed = [...proof.outputs].filter(([path, bytes]) => history.bytes(parent, path)?.equals(bytes) !== true)
    if (changed.length === 0) continue
    const changedPaths = changed.map(([path]) => path).sort()
    let dirty: string
    try {
      dirty = git(['status', '--porcelain', '--', ...changedPaths])
    } catch (err) {
      return {
        ok: false,
        reason: `the worktree status could not be read: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    // A path a crash left already holding the generated bytes is committed
    // from the same proof; any other uncommitted content is the Developer's.
    const foreign = dirty
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => line.slice(3).trim())
      .filter((path) => {
        const mine = proof.outputs.get(path)
        const onDisk = (
          input.readFile ??
          ((p: string) => {
            try {
              return readFileSync(join(input.worktree, p))
            } catch {
              return null
            }
          })
        )(path)
        return mine === undefined || onDisk === null || !onDisk.equals(mine)
      })
    if (foreign.length > 0)
      return {
        ok: false,
        reason: `uncommitted changes at output path(s) ${foreign.join(', ')} are preserved; commit or discard them`
      }
    try {
      for (const [path, bytes] of changed) write(path, bytes)
      git(['add', '--', ...changedPaths])
      git(['commit', '--only', '-m', generatedCommitMessage(id), '--', ...changedPaths])
    } catch (err) {
      try {
        git(['reset', '-q', 'HEAD', '--', ...changedPaths])
        git(['checkout', 'HEAD', '--', ...changedPaths])
      } catch {
        // The paths stay as written; the next call sees them as dirty and refuses, preserving them.
      }
      return {
        ok: false,
        reason: `the generated commit was refused: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    const sha = git(['rev-parse', 'HEAD']).trim()
    committed = { sha, parent, generator: id, paths: changedPaths }
    pinned = sha
    input.recordEvidence(committed)
  }
  return { ok: true, committed }
}

/** True when the first of `refs` that holds a `vinaya.config.json` lists `path` as an output of a built-in generator. */
export function trustedlyGenerated(cwd: string, refs: readonly string[], path: string): boolean {
  const history = createGitHistory(cwd)
  for (const ref of refs) {
    const text = history.bytes(ref, 'vinaya.config.json')
    if (text === null) continue
    const parsed = trustedGeneratedOutputs(text.toString('utf8'))
    return parsed !== null && parsed.ok && Object.values(parsed.value).some((paths) => paths?.includes(path))
  }
  return false
}

/**
 * The verified generated paths of the branch checked out in `cwd`, measured
 * from its merge base with `baseRef` and judged by `baseRef`'s own
 * configuration. Any unreadable fact yields no exemption.
 */
export function verifyBranchGeneratedOutputs(input: {
  cwd: string
  baseRef: string
  head?: string
  evidence?: readonly GeneratedOutputEvidence[]
  scratchParent?: string
}): VerifiedGeneratedOutputs {
  const none: VerifiedGeneratedOutputs = { exempt: new Set(), refusals: [] }
  const history = createGitHistory(input.cwd)
  const text = history.bytes(input.baseRef, 'vinaya.config.json')
  const parsed = trustedGeneratedOutputs(text === null ? null : text.toString('utf8'))
  if (parsed === null || !parsed.ok) return none
  const head = input.head ?? 'HEAD'
  let mergeBase: string
  try {
    mergeBase = execFileSync('git', ['merge-base', input.baseRef, head], {
      cwd: input.cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return none
  }
  return verifyGeneratedOutputs({
    base: mergeBase,
    head,
    config: parsed.value,
    history,
    ...(input.evidence ? { evidence: input.evidence } : {}),
    ...(input.scratchParent ? { scratchParent: input.scratchParent } : {})
  })
}
