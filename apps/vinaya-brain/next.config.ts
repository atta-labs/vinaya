import type { NextConfig } from 'next'

const config: NextConfig = {
  // No `output: 'standalone'`: The Brain runs behind its own custom server (`src/server/host.ts`), which Next's generated
  // standalone `server.js` cannot be combined with and whose files standalone output does not trace. The CLI packs
  // the production build, the host and their runtime dependencies explicitly (`apps/cli/scripts/bundle-brain.ts`).
  // Next.js offers an upgrade menu during `next build` by default. Builds run
  // under turbo (and inside `bun release`), where the menu gets no input and
  // the build hangs, so it is off; upgrades go through a normal change.
  experimental: { agentUpgrade: false },
  // These workspace packages ship raw .ts. The Log SDK is read by the server's record reading, which the app's own
  // modules may share types with, so it is compiled like the other workspace sources.
  transpilePackages: [
    '@attalabs/process-vinaya',
    '@attalabs/vinaya-log-sdk',
    '@attalabs/vinaya-settings',
    '@vinaya/cms',
    '@vinaya/configuration',
    '@vinaya/mission-control',
    '@vinaya/mission-control-reading',
    '@vinaya/statistics',
    '@vinaya/statistics-reading',
    '@vinaya/ui'
  ]
}
export default config
