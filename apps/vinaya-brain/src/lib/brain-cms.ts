import 'server-only'
import { cache } from 'react'
import { type CMSTheme, createProductClient, getProductCms, getThemes, type ProductCms } from '@vinaya/cms'

/**
 * The one CMS read for this app: The Brain's config and branding under its own product key, `vinayaStudio`. Read on
 * every request (the root layout is dynamic), deduped within one render by `cache()`, so a theme changed in the CMS
 * shows on the next page load. When the CMS cannot be reached, `getProductCms` returns no config and the page
 * renders unthemed — there is no fallback theme.
 */
export const getBrainCms = cache(async (): Promise<ProductCms> => getProductCms('vinayaStudio'))

/** The themes Settings offers: the company's, as the Vinaya site offers them. None when the CMS cannot be reached. */
export const getBrainThemes = cache(async (): Promise<CMSTheme[]> => {
  try {
    return await getThemes(createProductClient('attalabs', { useCdn: false }))
  } catch {
    return []
  }
})
