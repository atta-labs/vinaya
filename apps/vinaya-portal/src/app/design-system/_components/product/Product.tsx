import { cn, Heading, ShowcasePage } from '@vinaya/ui'
import { Fragment } from 'react'
import { OLD_ANCHORS, type Piece, type PieceId, PRODUCT_GROUPS } from '../../_data/product'
import { ANCHOR, Line, PAGE_TITLE, PageHead } from '../page-parts'
import { Block } from '../sheet'
import { PIECES } from './pieces'

/** Where a place's old address still leads: to its top. */
function OldAnchor({ of }: { of: string }) {
  const old = OLD_ANCHORS[of]
  return old ? <span id={old} aria-hidden className={cn('block', ANCHOR)} /> : null
}

/** The pieces Vinaya is made of, live, each on one block of a calm sheet. */
export function Product() {
  return (
    <ShowcasePage titleId={PAGE_TITLE}>
      <PageHead part='Product' title='Product' second='The pieces Vinaya is made of'>
        Each one is the real thing, taken from the site or the app.
      </PageHead>
      {PRODUCT_GROUPS.map(({ id, name, line, pieces }) => (
        <section key={id} id={id} aria-labelledby={`${id}-title`} className={ANCHOR}>
          <OldAnchor of={id} />
          <div className='flex flex-col gap-3 pb-10 lg:pb-14'>
            <Heading id={`${id}-title`} level={2} variant='page' weight='semibold' tone='foreground'>
              {name}
            </Heading>
            <Line size='md'>{line}</Line>
          </div>
          {pieces.map((piece: Piece & { id: PieceId }, at) => {
            const Specimen = PIECES[piece.id]
            return (
              <Fragment key={piece.id}>
                <OldAnchor of={piece.id} />
                <Block level={3} group={name} at={at} {...piece}>
                  <Specimen />
                </Block>
              </Fragment>
            )
          })}
        </section>
      ))}
    </ShowcasePage>
  )
}
