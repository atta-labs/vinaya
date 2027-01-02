import type { NextConfig } from 'next'

/** Docs addresses that changed, old to new. */
const MOVED_DOCS = {
  '/docs/process/guides/hot-issue': '/docs/process/guides/vibe-issue',
  '/docs/process/executing/hot-mode': '/docs/process/executing/vibe-issue',
  '/docs/features/studio': '/docs/features/brain/run',
  '/docs/features/studio/mission-control': '/docs/features/brain/mission-control',
  '/docs/features/studio/dashboard-and-statistics': '/docs/features/brain/statistics',
  '/docs/features/studio/many-repositories': '/docs/features/brain/many-repositories',
  '/docs/features/studio/findings': '/docs/features/brain/findings'
}

const config: NextConfig = {
  // The portal's docs read the installed doctrine at build time; these workspace packages ship raw .ts
  transpilePackages: [
    '@attalabs/process-vinaya',
    '@attalabs/harness',
    '@attalabs/vinaya-log-sdk',
    '@attalabs/vinaya-settings',
    '@vinaya/cms',
    '@vinaya/configuration',
    '@vinaya/mission-control',
    '@vinaya/mission-control-reading',
    '@vinaya/statistics',
    '@vinaya/statistics-reading',
    '@vinaya/ui'
  ],
  // The live page's server code reads the Log through the Log SDK's sources and the configuration through the harness's,
  // so no build of either has to exist first.
  turbopack: {
    rules: {
      '*.ts': {
        condition: {
          path: /(?:packages\/(?:log-sdk|settings)\/src|harness\/kernel|harness\/processes\/vinaya-strict)\//
        },
        loaders: ['./scripts/typescript-sources-loader.cjs'],
        as: '*.ts'
      }
    }
  },
  // The docs read their Markdown, and the evals their data, from disk with a computed path, which tracing cannot see.
  outputFileTracingIncludes: {
    '/docs/**': ['./src/content/docs-tree/**'],
    '/evals': ['./src/content/evals/**/*.json']
  },
  // The configuration's schema comes from harness modules that also read files by computed paths, so tracing takes the
  // whole app into this route. It reads one address and no file.
  // Next.js matches a pattern anywhere in a path, so `./*` would also take out the built code the route loads.
  outputFileTracingExcludes: {
    '/api/live/configuration': ['./src/**', './public/**', './scripts/**', './design/**']
  },
  // Next.js offers an upgrade menu during `next build` by default. Builds run
  // under turbo (and inside `bun release`), where the menu gets no input and
  // the build hangs, so it is off; upgrades go through a normal change.
  experimental: { agentUpgrade: false },
  // Docs pages that moved: the old address leads to the new one for good.
  redirects: async () =>
    Object.entries(MOVED_DOCS).map(([source, destination]) => ({ source, destination, permanent: true })),
  images: { remotePatterns: [{ protocol: 'https', hostname: 'cdn.sanity.io' }] }
}
export default config
