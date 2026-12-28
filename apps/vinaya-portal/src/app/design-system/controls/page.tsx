import { getPortalThemes } from '@/lib/portal-cms'
import { Controls } from '../_components/controls/Controls'
import { tabTitle } from '../_data/nav'

export const metadata = {
  title: tabTitle('Controls'),
  description:
    'Every control a page of the Vinaya site or the Brain uses, live on one sheet with its states and its keys.'
}

export default async function ControlsPage() {
  return <Controls themes={await getPortalThemes()} />
}
