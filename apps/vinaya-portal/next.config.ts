import type { NextConfig } from 'next'

const config: NextConfig = {
  // The portal's docs read the installed doctrine at build time; these workspace packages ship raw .ts
  transpilePackages: [
    '@attalabs/process-vinaya',
    '@attalabs/harness',
    '@attalabs/vinaya-log-sdk',
    '@vinaya/cms',
    '@vinaya/mission-control',
    '@vinaya/mission-control-reading',
    '@vinaya/statistics',
    '@vinaya/ui'
  ],
  // The live page's server code reads the Log through the Log SDK's sources, so no build of the SDK has to exist first.
  turbopack: {
    rules: {
      '*.ts': {
        condition: { path: /packages\/log-sdk\/src\// },
        loaders: ['./scripts/typescript-sources-loader.cjs'],
        as: '*.ts'
      }
    }
  },
  // The docs read their Markdown from disk with a computed path, which tracing cannot see.
  outputFileTracingIncludes: { '/docs/**': ['./src/content/docs-tree/**'] },
  // Next.js offers an upgrade menu during `next build` by default. Builds run
  // under turbo (and inside `bun release`), where the menu gets no input and
  // the build hangs, so it is off; upgrades go through a normal change.
  experimental: { agentUpgrade: false },
  images: { remotePatterns: [{ protocol: 'https', hostname: 'cdn.sanity.io' }] }
}
export default config
