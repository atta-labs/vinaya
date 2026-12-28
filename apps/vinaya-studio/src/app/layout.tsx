import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { buildFaviconIcons } from '@vinaya/cms'
import { BrainShell } from '@vinaya/ui'
import { NextWebShell } from '@vinaya/ui/server'
import { getStudioCms, getStudioThemes } from '@/lib/studio-cms'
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
  const [{ config, branding }, themes] = await Promise.all([getStudioCms(), getStudioThemes()])
  return (
    <NextWebShell
      config={config}
      branding={branding}
      styleId='vinaya-studio-theme'
      cookieName='vinaya-studio-color-scheme'
    >
      <MissionControlProvider>
        <MotionProvider>
          {/* No footer: a screen is for its data, and Settings holds the links out. */}
          <BrainShell footer={false}>
            <StudioHeader themes={themes} />
            <main className='flex flex-1 flex-col'>{children}</main>
          </BrainShell>
        </MotionProvider>
      </MissionControlProvider>
    </NextWebShell>
  )
}
