import type { ReactNode } from 'react'
import { getLogoMarkup } from '@vinaya/cms/logo'
import { BrainShell } from '@vinaya/ui'
import { getPortalCms } from '@/lib/portal-cms'
import { LiveHeader } from './_components/LiveHeader'
import { LiveProvider } from './_components/live-picture'

/* Vinaya Brain itself, on the real Log of Vinaya's own repository. It is the app Studio serves on a machine, drawn with
   the same shell and screens, so it stands outside the site's own bar and footer; the footer's logo leads to the site.
   Every page shares one reading of the picture, so moving between them asks for nothing again. */

export default async function LiveLayout({ children }: { children: ReactNode }) {
  const { branding } = await getPortalCms()
  const logoUrl = branding?.logoSolidDark?.url ?? branding?.logoSolidLight?.url ?? null
  const logoMarkup = await getLogoMarkup(branding)
  return (
    <LiveProvider>
      <BrainShell logoUrl={logoUrl} logoMarkup={logoMarkup} brainHref='/live'>
        <LiveHeader />
        <main className='flex flex-1 flex-col'>{children}</main>
      </BrainShell>
    </LiveProvider>
  )
}
