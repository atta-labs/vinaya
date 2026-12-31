import { CONFIGURATION_ROUTE } from '../lib/configuration/answer.ts'
import { createConfigurationRoute } from './configuration/route.ts'
import { registerFindings } from './findings/register.ts'
import { createBrainHost, createTerminalRoute, LIVE_ROUTE, TERMINAL_ROUTE } from './host.ts'
import { createLiveSocket, type LiveSocketEndpoint } from './mission-control/live-socket.ts'
import { createPictureService, type PictureService } from './mission-control/picture-service.ts'
import {
  type LaunchContext,
  parseLaunchContext,
  resolveBrainRepositories,
  statisticsPlaceOf,
  type TeamLaunchContext
} from './repositories.ts'
import { isWellFormedSecret } from './session.ts'
import { createStatisticsRoute } from './statistics/route.ts'
import { DEMO_ROUTES } from '../lib/brain-routes.ts'
import { startDemoLog } from './demo/demo-place.ts'
import { createStatisticsService } from './statistics/service.ts'
import { STATISTICS_ROUTE } from '@vinaya/statistics'

/**
 * The normal way the Brain starts: `entry --dir <next project> [--dev] --context-stdin`, listening on the loopback address
 * named by `HOSTNAME` and the port named by `PORT`. The CLI sets both; the Brain never listens anywhere else. The launch
 * context (the one-time secret and the selected repositories) arrives as one JSON document on standard input, never in
 * an argument, an environment variable or a URL, so no process listing or page can read it. A context naming team mode
 * carries the host names the team's proxy forwards instead of a secret; the server still listens only on loopback.
 */

const FORCE_EXIT_MS = 5_000

function flag(name: string): string | null {
  const i = process.argv.indexOf(name)
  return i === -1 ? null : (process.argv[i + 1] ?? null)
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

async function readContext(): Promise<LaunchContext | TeamLaunchContext> {
  if (!process.argv.includes('--context-stdin')) {
    fail('The Brain starts from `vinaya brain`, which hands it a one-time launch context.')
  }
  let text = ''
  for await (const chunk of process.stdin) text += String(chunk)
  const context = parseLaunchContext(text)
  if ('mode' in context) return context
  if (!isWellFormedSecret(context.secret)) throw new Error('the launch context carries a malformed secret')
  return context
}

const dir = flag('--dir') ?? process.cwd()
const dev = process.argv.includes('--dev')
const hostname = process.env.HOSTNAME ?? '127.0.0.1'
const port = Number(process.env.PORT ?? '3008')

if (!['127.0.0.1', 'localhost', '::1'].includes(hostname)) {
  fail(`The Brain listens only on the loopback address, not "${hostname}".`)
}

const context = await readContext().catch((error: unknown) =>
  fail(`The Brain could not read its launch context: ${error instanceof Error ? error.message : String(error)}`)
)
const repositories = resolveBrainRepositories(context.repositories)
for (const repository of repositories) {
  if (!repository.source.ok) console.error(`Vinaya Brain: ${repository.root}: ${repository.source.message}`)
}

// The demo pages' Log: written at launch by the Log SDK's own writer, then read like any repository's.
const demo = await startDemoLog(Date.now).catch((error: unknown) => {
  console.error(
    `The Brain: the demo Log could not be written: ${error instanceof Error ? error.message : String(error)}`
  )
  return null
})

// One picture service for the whole launch: one source of records per repository, shared by every browser.
let pictures: PictureService | null = null
let live: LiveSocketEndpoint | null = null
let demoPictures: PictureService | null = null
let demoLive: LiveSocketEndpoint | null = null
const host = createBrainHost({
  dir,
  dev,
  hostname,
  port,
  repositories,
  // The laptop launch's one-time session, or team mode's host names; never both.
  ...('mode' in context ? { team: { hostNames: context.hostNames } } : { session: { secret: context.secret } }),
  compose: (composition) => {
    pictures = createPictureService({ repositories: composition.repositories, clock: composition.clock })
    // The page's WebSocket reads the one shared service; it never opens a source of its own.
    live = createLiveSocket({ service: pictures, repositories: composition.repositories })
    composition.socket(LIVE_ROUTE, (socket) => live?.handler(socket))
    // One task's terminal lines, paged over HTTP from the same service; never on the WebSocket.
    composition.route(TERMINAL_ROUTE, createTerminalRoute(pictures, composition.repositories))
    // The Statistics screens' finished pictures, from each repository's runs, read on request and shared.
    const statistics = createStatisticsService({
      repositories: composition.repositories,
      placeOf: (repository) => statisticsPlaceOf(repository),
      env: process.env,
      fetch: (input, init) => fetch(input, init),
      now: composition.clock
    })
    composition.route(STATISTICS_ROUTE, createStatisticsRoute(statistics, composition.clock))
    // Findings and Proposals, computed from the same read of the Log.
    registerFindings(composition, statistics)
    // The Configuration screen: each setting's value, from the default branch's file.
    composition.route(
      CONFIGURATION_ROUTE,
      createConfigurationRoute({
        repositories: composition.repositories,
        mode: 'mode' in context ? 'team' : 'laptop'
      })
    )
    void pictures.start()
    // The demo pages: the same picture service, live socket, terminal route and Statistics service, over the demo Log.
    if (demo !== null) {
      const demoRepositories = [demo.repository]
      demoPictures = createPictureService({ repositories: demoRepositories, clock: composition.clock })
      demoLive = createLiveSocket({ service: demoPictures, repositories: demoRepositories })
      composition.socket(DEMO_ROUTES.live, (socket) => demoLive?.handler(socket))
      composition.route(DEMO_ROUTES.terminal, createTerminalRoute(demoPictures, demoRepositories))
      const demoStatistics = createStatisticsService({
        repositories: demoRepositories,
        placeOf: () => demo.place,
        env: {},
        fetch: (input, init) => fetch(input, init),
        now: composition.clock
      })
      composition.route(DEMO_ROUTES.statistics, createStatisticsRoute(demoStatistics, composition.clock))
      void demoPictures.start()
    }
  }
})

let stopping = false
function stop(): void {
  if (stopping) return
  stopping = true
  const force = setTimeout(() => process.exit(1), FORCE_EXIT_MS)
  force.unref()
  live?.close()
  demoLive?.close()
  demo?.stop()
  Promise.all([pictures?.close(), demoPictures?.close(), host.close()]).then(
    () => process.exit(0),
    () => process.exit(1)
  )
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)

host.listen().then(
  (bound) => console.log(`> Vinaya Brain listening on http://${hostname}:${bound}${dev ? ' (development)' : ''}`),
  (error: unknown) => {
    console.error(`The Brain could not start: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
)
