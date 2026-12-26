import { Button, NextLink, ShowcaseHead, Text } from '@vinaya/ui'
import { FactoryStage } from '@/app/(site)/_components/hero-factory/FactoryStage'
import { TilesShell } from '@/app/(site)/_components/hero-tiles/TilesShell'
import type { Tile, TilesConfig } from '@/app/(site)/_components/hero-tiles/tiles-scene'
import { BRAIN_HREF, HARNESS_HREF } from '@/app/(site)/_components/site-pages'

/* the two products the factory is made of, as the tiles beside it: each with its own page's mark, and a link to that page */
export const PRODUCTS: TilesConfig = {
  tiles: [
    {
      word: 'Harness',
      crest: 'harness',
      label: 'Define, build, merge',
      link: { href: HARNESS_HREF, name: 'Vinaya Harness: define, build, merge' }
    },
    {
      word: 'Brain',
      crest: 'brain',
      label: 'Learn, propose',
      link: { href: BRAIN_HREF, name: 'Vinaya Brain: learn, propose' }
    }
  ]
}

/* the factory's own tile, the larger one between them. It leads nowhere: this is its page */
export const FACTORY: Tile = { word: 'Factory', crest: 'factory', label: 'Document to merge' }

const STORY =
  'Three flat metal hexagons. The largest, between the others, is the factory: a mark of a factory hall in a hexagon is carved into it, over the words Factory, document to merge. The two products it is made of, Harness and Brain, stand one to each side of it, and a pipe comes out of the factory, runs once round each of them and goes back in.'

/** The factory page's opening screen, in the family of the Harness's and the Brain's: the page's head over the factory and the
 * two products it is made of. */
export function FactoryTilesHero() {
  return (
    <TilesShell
      aria-labelledby='factory-hero-title'
      head={
        <ShowcaseHead
          center
          eyebrow='Vinaya Factory'
          titleId='factory-hero-title'
          title='Document in. Merged code out.'
          actions={
            <>
              <Button asChild size='lg' className='max-lg:h-11'>
                <NextLink href='/docs/start/get-started' variant='unstyled'>
                  Install
                </NextLink>
              </Button>
              <Button asChild size='lg' variant='outline' className='max-lg:h-11'>
                <NextLink href='#the-line' variant='unstyled'>
                  See the line
                </NextLink>
              </Button>
            </>
          }
        >
          <Text as='span' variant='intro' tone='muted' className='block text-balance'>
            You choose where the line stops for a person.
          </Text>
        </ShowcaseHead>
      }
    >
      <FactoryStage config={PRODUCTS} plate={FACTORY} label={STORY} />
    </TilesShell>
  )
}
