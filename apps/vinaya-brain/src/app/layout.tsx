import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { buildFaviconIcons } from '@vinaya/cms'
import { BrainShell } from '@vinaya/ui'
import { NextWebShell } from '@vinaya/ui/server'
import { getBrainCms, getBrainThemes } from '@/lib/brain-cms'
import { BrainAppHeader } from '@/ui/header'
import { MissionControlProvider } from '@/ui/mission-control/connection-provider'
import { MotionProvider } from '@/ui/mission-control/motion'
import '@/ui/styles/brain.css'

// The theme is read from the CMS on every request, never baked in at build time.
export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const { branding } = await getBrainCms()
  return {
    title: 'Vinaya Brain',
    description: "Watch this repository's tasks from its Log, on your own machine.",
    icons: buildFaviconIcons(branding)
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [{ config, branding }, themes] = await Promise.all([getBrainCms(), getBrainThemes()])
  return (
    <NextWebShell
      config={config}
      branding={branding}
      styleId='vinaya-brain-theme'
      cookieName='vinaya-brain-color-scheme'
    >
      <MissionControlProvider>
        <MotionProvider>
          {/* No footer: a screen is for its data, and Settings holds the links out. */}
          <BrainShell footer={false}>
            <BrainAppHeader themes={themes} />
            <main className='flex flex-1 flex-col'>{children}</main>
          </BrainShell>
        </MotionProvider>
      </MissionControlProvider>
    </NextWebShell>
  )
}
