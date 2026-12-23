import type { NextConfig } from 'next'

const config: NextConfig = {
  // The portal's docs read the installed doctrine at build time; these workspace packages ship raw .ts
  transpilePackages: [
    '@attalabs/process-vinaya',
    '@attalabs/harness',
    '@vinaya/cms',
    '@vinaya/mission-control',
    '@vinaya/statistics',
    '@vinaya/ui'
  ],
  // The docs read their Markdown from disk with a computed path, and the tile heroes their first pictures, which tracing
  // cannot see.
  outputFileTracingIncludes: {
    '/docs/**': ['./src/content/docs-tree/**'],
    '/harness': ['./src/**/hero-tiles/*.webp'],
    '/brain': ['./src/**/hero-tiles/*.webp']
  },
  // Next.js offers an upgrade menu during `next build` by default. Builds run
  // under turbo (and inside `bun release`), where the menu gets no input and
  // the build hangs, so it is off; upgrades go through a normal change.
  experimental: { agentUpgrade: false },
  images: { remotePatterns: [{ protocol: 'https', hostname: 'cdn.sanity.io' }] }
}
export default config
