import type { ReactNode } from 'react'
import { BrainShell } from '@vinaya/ui'
import { LiveHeader } from './_components/LiveHeader'
import { LiveProvider } from './_components/live-picture'
import { getPortalThemes } from '@/lib/portal-cms'

/* Vinaya Brain itself, on the real Log of Vinaya's own repository. It is the app the Brain serves on a machine, drawn with
   the same shell and screens, so it stands outside the site's own bar and has no footer; the header's first link leads
   back to the site. Every page shares one reading of the picture, so moving between them asks for nothing again. */

export default async function LiveLayout({ children }: { children: ReactNode }) {
  const themes = await getPortalThemes()
  return (
    <LiveProvider>
      <BrainShell footer={false}>
        <LiveHeader themes={themes} />
        <main className='flex flex-1 flex-col'>{children}</main>
      </BrainShell>
    </LiveProvider>
  )
}
