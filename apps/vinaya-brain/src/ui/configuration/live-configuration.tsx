'use client'

import { addressWith, NotRead, ReadingLog, Screen, useAnswer } from '@vinaya/ui'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { type ConfigurationAnswer, CONFIGURATION_ROUTE } from '@/lib/configuration/answer'
import { CONFIGURATION_PARTS } from '@/lib/configuration/settings'
import { ConfigurationView } from './configuration-view'

/** The query parameter that names the open part, so a reload and a link keep it. */
export const PART_PARAM = 'part'

const TITLE = 'Configuration could not be read'

/** The chosen repository's configuration, as the server read it. The page reads only and changes nothing. */
export function LiveConfiguration() {
  const params = useSearchParams()
  const pathname = usePathname()
  const router = useRouter()
  const repository = params.get('repository')
  const query = repository ? `?${new URLSearchParams({ repository })}` : ''
  const { read, retry } = useAnswer<ConfigurationAnswer>(`${CONFIGURATION_ROUTE}${query}`)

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

  const part = CONFIGURATION_PARTS.find((each) => each.id === params.get(PART_PARAM)) ?? CONFIGURATION_PARTS[0]!
  return (
    <ConfigurationView
      answer={read.value}
      part={part}
      onPart={(id) => {
        router.replace(addressWith(pathname, params, { [PART_PARAM]: id }), { scroll: false })
        window.scrollTo(0, 0)
      }}
    />
  )
}
