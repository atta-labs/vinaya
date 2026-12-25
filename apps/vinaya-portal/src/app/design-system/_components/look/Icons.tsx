'use client'

import { ShowcaseHeading, useLive } from '@vinaya/ui'
import { ELEMENT_ICONS, type Element } from '../../../(site)/_components/icons/registry'
import { inWords } from '../../_lib/words'
import { Fact } from '../page-parts'
import { OnScreen } from '../sheet'

const NAMES = Object.keys(ELEMENT_ICONS) as Element[]

function Grid() {
  // The Engine's reactor rests only when it is told to, and powers on only as it is first drawn: so `still` is passed
  // by hand, and every drawing starts afresh each time the section comes on screen, as it does in a menu that opens.
  const live = useLive()
  return (
    <ul className='grid grid-cols-3 gap-x-2 gap-y-10 sm:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8'>
      {NAMES.map((name) => {
        const Icon = ELEMENT_ICONS[name]
        return (
          <li key={name} data-icon={name} className='flex min-w-0 flex-col items-center gap-3 text-center'>
            <Icon key={live ? 'live' : 'away'} size='card' still={!live} />
            <Fact className='wrap-anywhere'>{name.replaceAll('-', ' ')}</Fact>
          </li>
        )
      })}
    </ul>
  )
}

/** Icons: every drawing of the site's own registry, with the name a page asks for it by, moving as it does on the site
 * for as long as the section is on screen. */
export function Icons() {
  return (
    <ShowcaseHeading
      id='icons-title'
      title={`${inWords(NAMES.length)} drawings`}
      line='One outline in the text’s colour, one detail in the accent, and a move that says what it is. Everyday interface icons come from Lucide.'
    >
      <OnScreen>
        <Grid />
      </OnScreen>
    </ShowcaseHeading>
  )
}
