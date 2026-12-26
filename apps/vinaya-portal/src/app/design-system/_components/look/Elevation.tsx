'use client'

import { ShowcaseHeading, Text } from '@vinaya/ui'
import { SHADOW_NAMES } from '../../_data/colour-roles'
import { SHADOW_STEPS } from '../../_data/look'
import { useSchemes } from '../../_lib/theme-schemes'
import { inWords } from '../../_lib/words'
import { Fact, Words } from '../page-parts'
import { shadowWords } from './lengths'

const WORN = SHADOW_NAMES.filter((name) => SHADOW_STEPS[name].worn !== null)

/** Elevation: the theme's shadows, each on a plain card, and the few things that wear one. */
export function Elevation() {
  const schemes = useSchemes()
  return (
    <ShowcaseHeading
      id='elevation-title'
      title='Almost no shadows'
      line={`The theme gives ${inWords(SHADOW_NAMES.length).toLowerCase()}. ${inWords(WORN.length)} are used, by showcase parts and one drawing. In dark a shadow is a faint light edge.`}
    >
      <ul className='grid grid-cols-2 gap-x-6 gap-y-12 md:grid-cols-4'>
        {SHADOW_NAMES.map((name) => {
          const { className, worn } = SHADOW_STEPS[name]
          return (
            <li key={name} className='flex flex-col gap-1'>
              {/* each shadow is the subject here: this is the one place that lays all of them on a card */}
              <span aria-hidden className={`mb-4 h-28 rounded-xl border border-border bg-card ${className}`} />
              <Fact tone='foreground'>{name}</Fact>
              <Fact>{shadowWords(schemes?.light[name])}</Fact>
              <Text as='span' size='xs' tone='muted'>
                <Words>{worn ?? 'Not worn'}</Words>
              </Text>
            </li>
          )
        })}
      </ul>
    </ShowcaseHeading>
  )
}
