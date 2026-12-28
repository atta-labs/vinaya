import { Analytics } from '@vercel/analytics/next'
import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { buildFaviconIcons } from '@vinaya/cms'
import { getPortalCms } from '@/lib/portal-cms'
import { rootMetadata, structuredDataJson } from '@/lib/site-metadata'
import { PreviewThemeListener } from '@vinaya/ui'
import { NextWebShell } from '@vinaya/ui/server'
import '@/ui/styles/site.css'

export async function generateMetadata(): Promise<Metadata> {
  const { branding } = await getPortalCms()
  return rootMetadata([
    // The theme-coloured SVG tab icon (`app/favicon.svg`) after the CMS's `.ico`, which stays the fallback
    ...buildFaviconIcons(branding),
    ...(branding?.logoFavicon?.url ? [{ rel: 'icon', type: 'image/svg+xml', url: '/favicon.svg' }] : [])
  ])
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { config, branding } = await getPortalCms()
  return (
    <NextWebShell
      config={config}
      branding={branding}
      styleId='vinaya-theme'
      cookieName='vinaya-color-scheme'
      staticColorScheme
    >
      <script type='application/ld+json' dangerouslySetInnerHTML={{ __html: structuredDataJson() }} />
      <PreviewThemeListener />
      {children}
      {/* Vercel serves the analytics script only on its own deployments; elsewhere it would 404. */}
      {process.env.VERCEL ? <Analytics /> : null}
    </NextWebShell>
  )
}
