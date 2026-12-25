import type { ReactNode } from 'react'
import { DEV_REVIEW_LOOP_HREF, HARNESS_HREF, PLAN_REVIEW_LOOP_HREF } from '@/app/(site)/_components/site-pages'
import { TilesShell } from '@/app/(site)/_components/hero-tiles/TilesShell'
import { TilesStage } from '@/app/(site)/_components/hero-tiles/TilesStage'
import { weighsOf } from '@/app/(site)/_components/hero-tiles/tiles-place'
import type { TilesConfig } from '@/app/(site)/_components/hero-tiles/tiles-scene'

/* the four steps of the Harness, and one fire that comes in from the left and ends on Merge. Each leads to where it is told:
   the planning loop's page, the build loop's page and its part on reviews, and the gates further down this page */
export const STEPS: TilesConfig = {
  tiles: [
    {
      word: 'Plan',
      detail: { kind: 'check', text: 'Approved by you' },
      link: { href: PLAN_REVIEW_LOOP_HREF, name: 'Plan: how planning works' }
    },
    {
      word: 'Build',
      detail: { kind: 'code', text: '+ settle(o)' },
      link: { href: DEV_REVIEW_LOOP_HREF, name: 'Build: how the loop works' }
    },
    {
      word: 'Review',
      detail: { kind: 'check', text: 'Round 2', after: true },
      link: { href: `${DEV_REVIEW_LOOP_HREF}#review-3`, name: 'Review: how the loop reviews' }
    },
    {
      word: 'Merge',
      detail: { kind: 'branch' },
      link: { href: `${HARNESS_HREF}#what-you-get`, name: 'Merge: nothing merges unchecked' }
    }
  ],
  opening: { mark: 'harness' },
  enters: true
}

const weighs = weighsOf(STEPS)

const STORY =
  'A metal tile with the Harness mark breaks into four tiles, and one fire runs through them in order: Plan, approved by you. Build. Review, approved in round 2. Merge, merged into main.'

/**
 * The Harness page's opening screen as one piece of metal that becomes the four steps of the work: under the page's
 * head, a hexagon with the Harness mark breaks into Plan, Build, Review and Merge (TilesStage), each a link to where that step
 * is told, once the fire has finished it. One screen tall (TilesShell), and the next section follows.
 */
export function HarnessTilesHero({ head }: { head: ReactNode }) {
  return (
    <TilesShell id='hero' head={head}>
      <TilesStage config={STEPS} label={STORY} weighs={weighs} />
    </TilesShell>
  )
}
