import { getPortalThemes } from '@/lib/portal-cms'
import { Look } from '../_components/look/Look'
import { tabTitle } from '../_data/nav'

export const metadata = {
  title: tabTitle('Look'),
  description:
    'The three materials, the carved mark, every colour with its live value and measured contrast, the type, the drawn icons and what moves.'
}

export default async function LookPage() {
  return <Look themes={await getPortalThemes()} />
}
