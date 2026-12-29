import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createFolderSource, createReader, type OtelRecord, type ReadGap, type Reader } from '@attalabs/vinaya-log-sdk'
import {
  causeOf,
  type CoverageLimit,
  createPictureService as createSharedPictureService,
  createServerFeed,
  type FetchLike,
  type PictureService,
  type PictureServiceOptions as SharedPictureServiceOptions,
  type RecordBatch,
  type RecordFeed,
  type SourceFactory
} from '@vinaya/mission-control-reading'

/**
 * The Brain's own sources for the shared picture service (`@vinaya/mission-control-reading`): the records route of a
 * repository's Log server, or its Log folder on this machine. The service, its rules and the server source live in the
 * shared package; reading a folder is the Brain's alone.
 */

export * from '@vinaya/mission-control-reading'

/** Runs a folder opening reads: the most recently written ones. */
export const DEFAULT_RECENT_RUNS = 50

export type FolderFeedOptions = {
  /** The repository's Log folder holding each run's local copy. */
  repoDir: string
  recentRuns?: number
  home?: string
}

/** A run's local-copy file name, as the Log SDK writes it; the harness's follow tool lists runs by the same pattern. */
const RUN_FILE = /^([A-Za-z0-9][A-Za-z0-9._-]*)~[A-Za-z0-9._-]+~\d{12}\.(?:logs|traces)\.jsonl$/

/** Interleave runs by recorded time without undoing each run's own reading order. */
function mergeRuns(batches: OtelRecord[][]): OtelRecord[] {
  const positions = batches.map(() => 0)
  const output: OtelRecord[] = []
  for (;;) {
    let next: OtelRecord | undefined
    let from = 0
    for (const [i, batch] of batches.entries()) {
      const candidate = batch[positions[i] ?? 0]
      if (candidate && (!next || BigInt(candidate.time) < BigInt(next.time))) {
        next = candidate
        from = i
      }
    }
    if (!next) return output
    output.push(next)
    positions[from] = (positions[from] ?? 0) + 1
  }
}

/**
 * Follows every run in a repository's Log folder: each run is read by the Log SDK's folder source and its own reader,
 * from its start, and the runs are interleaved by recorded time. Opening reads the most recently written runs; every
 * later listing adds the runs that started since. A folder that does not exist yet reads as one with no run; a folder
 * that cannot be listed, or is gone after it was, is a failure naming why; its path is never part of the message.
 */
export function createFolderFeed(options: FolderFeedOptions): RecordFeed {
  const recentRuns = Math.max(1, options.recentRuns ?? DEFAULT_RECENT_RUNS)
  const readers = new Map<string, Reader>()
  /** Runs left out at opening: never read, so a later listing does not add them as new. */
  const skipped = new Set<string>()
  /** The folder has been listed once: from then on its absence is a failure, not a Log with no run yet. */
  let listed = false

  async function listRuns(): Promise<Map<string, string[]>> {
    let names: string[]
    try {
      names = await readdir(options.repoDir)
      listed = true
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      // The first run makes the folder: until it has been there, its absence is a Log with nothing in it.
      if (code === 'ENOENT' && !listed) return new Map()
      throw new Error(
        code === 'ENOENT'
          ? "the repository's Log folder no longer exists, though it was read before."
          : `the repository's Log folder cannot be read (${code ?? causeOf(err)}).`
      )
    }
    const runs = new Map<string, string[]>()
    for (const name of names) {
      const runId = RUN_FILE.exec(name)?.[1]
      if (!runId || runId.includes('..')) continue
      runs.set(runId, [...(runs.get(runId) ?? []), name])
    }
    return runs
  }

  function readerFor(runId: string): Reader {
    const home = options.home === undefined ? {} : { home: options.home }
    // A Log SDK writer numbers its records from 1; a converted earlier writer from 0 reads as early, not missing.
    const reader = createReader(createFolderSource({ folder: options.repoDir, runId, ...home }), {
      ...home,
      patience: 1,
      firstSequence: 1
    })
    readers.set(runId, reader)
    return reader
  }

  async function readAll(): Promise<RecordBatch> {
    const batches: OtelRecord[][] = []
    const gaps: ReadGap[] = []
    for (const reader of readers.values()) {
      const update = await reader.pull()
      if (update.records.length > 0) batches.push(update.records)
      gaps.push(...update.gaps)
    }
    return { records: mergeRuns(batches), gaps }
  }

  return {
    kind: 'folder',
    async open() {
      const runs = await listRuns()
      const written = await Promise.all(
        [...runs].map(async ([runId, files]) => {
          const times = await Promise.all(
            files.map((file) =>
              stat(join(options.repoDir, file)).then(
                (s) => s.mtimeMs,
                () => 0
              )
            )
          )
          return { runId, at: Math.max(0, ...times) }
        })
      )
      written.sort((a, b) => b.at - a.at || a.runId.localeCompare(b.runId))
      readers.clear()
      skipped.clear()
      for (const [index, run] of written.entries()) {
        if (index < recentRuns) readerFor(run.runId)
        else skipped.add(run.runId)
      }
      const batch = await readAll()
      const limits: CoverageLimit[] =
        skipped.size > 0
          ? [
              {
                kind: 'opening-limited',
                detail: `opened on the ${recentRuns} most recently written runs of ${written.length}; the ${skipped.size} older runs are not shown.`
              }
            ]
          : []
      return { ...batch, startPosition: null, limits }
    },
    async pull() {
      const runs = await listRuns()
      for (const runId of [...runs.keys()].sort()) {
        if (!readers.has(runId) && !skipped.has(runId)) readerFor(runId)
      }
      return readAll()
    }
  }
}

export type RealSourceDeps = {
  env?: Record<string, string | undefined>
  fetchImpl?: FetchLike
  stretch?: number
  recentRuns?: number
  home?: string
}

/** The real source of one repository's spec: the records route for a server, the run copies for a folder. */
export function createRealSourceFactory(deps: RealSourceDeps = {}): SourceFactory {
  const home = deps.home ?? homedir()
  return (spec) =>
    spec.kind === 'server'
      ? createServerFeed({
          url: spec.url,
          readHeaders: spec.readHeaders,
          env: deps.env ?? process.env,
          fetchImpl: deps.fetchImpl ?? ((url, init) => fetch(url, init)),
          ...(deps.stretch === undefined ? {} : { stretch: deps.stretch }),
          home
        })
      : createFolderFeed({
          repoDir: spec.repoDir,
          ...(deps.recentRuns === undefined ? {} : { recentRuns: deps.recentRuns }),
          home
        })
}

export const createRealSource: SourceFactory = (spec, repository) => createRealSourceFactory()(spec, repository)

export type PictureServiceOptions = Omit<SharedPictureServiceOptions, 'createSource'> & {
  /** Opens one repository's source; absent, the real one its configuration names. */
  createSource?: SourceFactory
}

/** The shared picture service, on the real sources unless a caller passes its own. */
export function createPictureService(options: PictureServiceOptions): PictureService {
  return createSharedPictureService({ ...options, createSource: options.createSource ?? createRealSource })
}
