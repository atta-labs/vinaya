'use client'

import { ReadingLog } from '../brain/reading-log'
import { addressWith, NotRead, Screen, useAnswer } from '../findings/parts'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  CONFIGURATION_PARTS,
  CONFIGURATION_ROUTE,
  type ConfigurationAnswer,
  type ConfigurationPart
} from '@vinaya/configuration'
import { ConfigurationView } from './configuration-view'

/** The query parameter that names the open part, so a reload and a link keep it. */
export const PART_PARAM = 'part'

const TITLE = 'Configuration could not be read'

/** The part where only the settings `mayOwn` keeps can be a developer's own, so no sign or text speaks of another. */
const ownOnlyWhere = (part: ConfigurationPart, mayOwn: (setting: string) => boolean): ConfigurationPart => ({
  ...part,
  sections: part.sections.map((section) => ({
    ...section,
    settings: section.settings.map(({ own, ...setting }) => (own && mayOwn(setting.id) ? { ...setting, own } : setting))
  }))
})

/**
 * A repository's configuration, as the server read it. The page reads only and changes nothing. The Brain and the public
 * site's live Brain both draw it: `endpoint` answers it, and `visitor` is for a reader who has no computer of the team.
 */
export function LiveConfiguration({
  endpoint = CONFIGURATION_ROUTE,
  visitor = false
}: {
  endpoint?: string
  visitor?: boolean
}) {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
  const repository = params.get('repository')
  const query = repository ? `?${new URLSearchParams({ repository })}` : ''
  const { read, retry } = useAnswer<ConfigurationAnswer>(`${endpoint}${query}`)

  if (read.state === 'reading') {
    return (
      <Screen slot='configuration' state='reading'>
        <ReadingLog label='Reading the configuration' />
      </Screen>
    )
  }
  const reason = read.state === 'failed' ? read.message : read.value.state === 'not-read' ? read.value.reason : null
  if (read.state === 'failed' || read.value.state === 'not-read') {
    return (
      <Screen slot='configuration' state='failed'>
        <NotRead title={TITLE} message={reason ?? ''} onRetry={retry} />
      </Screen>
    )
  }

  const { readings } = read.value
  const part = CONFIGURATION_PARTS.find((each) => each.id === params.get(PART_PARAM)) ?? CONFIGURATION_PARTS[0]!
  return (
    <ConfigurationView
      answer={read.value}
      part={ownOnlyWhere(part, (id) => !visitor && !readings[id]?.locked)}
      visitor={visitor}
      onPart={(id) => {
        router.replace(addressWith(pathname, params, { [PART_PARAM]: id }), { scroll: false })
        window.scrollTo(0, 0)
      }}
    />
  )
}
