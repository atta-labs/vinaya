import { Logo } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { getLogoMarkup } from '@vinaya/cms/logo'
import { getPortalCms, getPortalThemes } from '@/lib/portal-cms'
import { DesignSystemFoot } from './_components/shell/DesignSystemFoot'
import { DesignSystemShell } from './_components/shell/DesignSystemShell'

/**
 * The design system's own layout, outside the site's: its own bar and foot, with none of the site's menus or footer.
 * The theme, the visitor's scheme and material, and the fonts come from the root layout, as for every page.
 */
export default async function DesignSystemLayout({ children }: { children: ReactNode }) {
  const [{ branding }, themes] = await Promise.all([getPortalCms(), getPortalThemes()])
  const logoUrl = branding?.logoSolidDark?.url ?? branding?.logoSolidLight?.url
  const logoMarkup = await getLogoMarkup(branding)
  return (
    <DesignSystemShell
      mark={<Logo dark={logoUrl} markup={logoMarkup} alt='Vinaya' size='h-10' />}
      themes={themes}
      foot={<DesignSystemFoot />}
    >
      {children}
    </DesignSystemShell>
  )
}
