import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repoSegment } from '@attalabs/vinaya-log-sdk'
import { statisticsStoreDir } from '@harness/kernel/telemetry/statistics/store.ts'
import type { StatisticsPlace, StudioRepository } from '../repositories.ts'
import { DEMO_REPOSITORY, startDemoPlay, writeDemoHistory } from './demo-log.ts'

/**
 * The demo Log, the one made-up thing behind Studio's demo pages. At launch the server writes it with the Log SDK's own
 * writer into a folder of its own, and keeps a few tasks running in it; the demo repository's Log source is that folder,
 * read by the same picture service, live socket, terminal route and Statistics service a real repository's Log goes
 * through.
 */
export type DemoLog = {
  /** The demo repository, its Log source the demo folder. */
  repository: StudioRepository
  /** Where Statistics collects the demo runs from and keeps their summaries. */
  place: StatisticsPlace
  /** Stops the running tasks and removes the folder. */
  stop(): void
}

/** The demo repository's `owner/repo`, split as a launch repository names it. */
function remoteOf(repository: string): { owner: string; repo: string } {
  const [owner = 'vinaya-demo', repo = 'demo'] = repository.split('/')
  return { owner, repo }
}

/** Writes the demo Log's finished runs and starts its running tasks, under a new folder of its own. */
export async function startDemoLog(clock: () => number, base: string = tmpdir()): Promise<DemoLog> {
  const runtimeDir = mkdtempSync(join(base, 'vinaya-studio-demo-'))
  await writeDemoHistory({ runtimeDir, now: clock() })
  const play = startDemoPlay({ runtimeDir, clock })
  const folderRoot = join(runtimeDir, 'logs')
  const repoDir = join(folderRoot, repoSegment(DEMO_REPOSITORY))
  return {
    repository: {
      root: runtimeDir,
      remote: remoteOf(DEMO_REPOSITORY),
      source: { ok: true, spec: { kind: 'folder', folderRoot, repoDir } }
    },
    place: { folder: repoDir, storeDir: statisticsStoreDir(runtimeDir) },
    stop() {
      play.stop()
      rmSync(runtimeDir, { recursive: true, force: true })
    }
  }
}
