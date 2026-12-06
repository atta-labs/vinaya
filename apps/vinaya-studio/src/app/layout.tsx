import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { buildFaviconIcons } from '@vinaya/cms'
import { getLogoMarkup } from '@vinaya/cms/logo'
import { VINAYA_SITE_URL, VinayaFooter } from '@vinaya/ui'
import { NextWebShell } from '@vinaya/ui/server'
import { getStudioCms } from '@/lib/studio-cms'
import { StudioHeader } from '@/ui/header'
import { MissionControlProvider } from '@/ui/mission-control/connection-provider'
import { MotionProvider } from '@/ui/mission-control/motion'
import '@/ui/styles/studio.css'

// The theme is read from the CMS on every request, never baked in at build time.
export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const { branding } = await getStudioCms()
  return {
    title: 'Vinaya Brain',
    description: "Watch this repository's tasks from its Log, on your own machine.",
    icons: buildFaviconIcons(branding)
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { config, branding } = await getStudioCms()
  const logoUrl = branding?.logoSolidDark?.url ?? branding?.logoSolidLight?.url ?? null
  const logoMarkup = await getLogoMarkup(branding)
  return (
    <NextWebShell
      config={config}
      branding={branding}
      styleId='vinaya-studio-theme'
      cookieName='vinaya-studio-color-scheme'
    >
      <MissionControlProvider>
        <MotionProvider>
          <div className='flex min-h-dvh w-full flex-col bg-card text-card-foreground'>
            <StudioHeader />
            <main className='flex flex-1 flex-col'>{children}</main>
            {/* The Vinaya site's own footer; its pages are linked on the site, and "Vinaya Brain" is this app. */}
            <VinayaFooter logoUrl={logoUrl} logoMarkup={logoMarkup} siteUrl={VINAYA_SITE_URL} brainHref='/' />
          </div>
        </MotionProvider>
      </MissionControlProvider>
    </NextWebShell>
  )
}
