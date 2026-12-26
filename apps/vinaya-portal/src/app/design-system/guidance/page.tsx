import { Guidance } from '../_components/guidance/Guidance'
import { tabTitle } from '../_data/nav'

export const metadata = {
  title: tabTitle('Guidance'),
  description:
    'Every file in the repository that makes an agent or a person hold to the Vinaya look: the agent files, rules, skills, documents, checks and tests.'
}

export default function GuidancePage() {
  return <Guidance />
}
