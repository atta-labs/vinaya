'use client'

import { ReadingLog } from '../brain/reading-log'
import { addressWith, NotRead, Screen, useAnswer } from '../findings/parts'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import {
  CONFIGURATION_ROUTE,
  type ConfigurationAnswer,
  type ConfigurationPart,
  configurationParts,
  type Setting,
  type SettingReading
} from '@vinaya/configuration'
import { ConfigurationView } from './configuration-view'

/** The query parameter that names the open part, so a reload and a link keep it. */
export const PART_PARAM = 'part'
/** The query parameter that names the open section, each a page of its own. */
const SECTION_PARAM = 'section'
/** Present when the file is read as written: `page` for the open section's lines, `file` for all of it. */
const JSON_PARAM = 'json'

const TITLE = 'Configuration could not be read'

/** A value a developer's own file cannot make stricter: the switch is off, the file refused, or the list empty. */
const isStrictest = (reading: SettingReading | undefined): boolean =>
  reading !== undefined && reading.team === undefined && (reading.value === false || reading.value === '')

/** The part where only the settings `mayOwn` keeps can be a developer's own, so no sign or text speaks of another. */
const ownOnlyWhere = (part: ConfigurationPart, mayOwn: (setting: Setting) => boolean): ConfigurationPart => ({
  ...part,
  sections: part.sections.map((section) => ({
    ...section,
    settings: section.settings.map((setting) => (mayOwn(setting) ? setting : { ...setting, own: undefined }))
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

  const shown = configurationParts(read.value.entries ?? [], read.value.hidden)
  const readings = { ...shown.readings, ...read.value.readings }
  const part = shown.parts.find((each) => each.id === params.get(PART_PARAM)) ?? shown.parts[0]!
  return (
    <ConfigurationView
      answer={{ ...read.value, readings }}
      parts={shown.parts}
      part={ownOnlyWhere(part, ({ id, own }) => {
        const reading = readings[id]
        return !visitor && !reading?.locked && !(own === 'careful' && isStrictest(reading))
      })}
      visitor={visitor}
      open={params.get(SECTION_PARAM)}
      json={params.get(JSON_PARAM)}
      onJson={(json) => {
        router.replace(addressWith(pathname, params, { [JSON_PARAM]: json }), { scroll: false })
        window.scrollTo(0, 0)
      }}
      onOpen={(id, section) => {
        // a page stays in the form it was read in; the whole file gives way to the page picked
        const json = params.get(JSON_PARAM) === 'page' ? 'page' : null
        const next = { [PART_PARAM]: id, [SECTION_PARAM]: section ?? null, [JSON_PARAM]: json }
        router.replace(addressWith(pathname, params, next), { scroll: false })
        window.scrollTo(0, 0)
      }}
    />
  )
}
