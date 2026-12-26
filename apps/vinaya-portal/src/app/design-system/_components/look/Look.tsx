import type { CMSTheme } from '@vinaya/cms'
import { ShowcasePage } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { ANCHOR, PAGE_TITLE, PageHead } from '../page-parts'
import type { LOOK } from '../../_data/nav'
import { Carved } from './Carved'
import { Colour } from './Colour'
import { Elevation } from './Elevation'
import { Icons } from './Icons'
import { Materials } from './Materials'
import { Motion } from './Motion'
import { SpaceAndRadius } from './SpaceAndRadius'
import { Type } from './Type'

type LookId = (typeof LOOK)[number]['id']

/** What everything is made of, on one page, each part under its own anchor: material first, measures last. */
export function Look({ themes }: { themes: CMSTheme[] }) {
  const sections: Record<LookId, ReactNode> = {
    materials: <Materials themes={themes} />,
    carved: <Carved />,
    colour: <Colour />,
    type: <Type />,
    icons: <Icons />,
    motion: <Motion />,
    'space-and-radius': <SpaceAndRadius />,
    elevation: <Elevation />
  }
  return (
    <ShowcasePage titleId={PAGE_TITLE}>
      <PageHead part='Look' title='Look' second='Material, colour and type'>
        The values are read from the theme this page is wearing now, so when the theme changes, the page does too.
      </PageHead>
      {Object.entries(sections).map(([id, section]) => (
        <div key={id} id={id} className={ANCHOR}>
          {section}
        </div>
      ))}
    </ShowcasePage>
  )
}
