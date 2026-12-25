'use client'

import { Frame, ShowcasePanel } from '@vinaya/ui'
import { PART_ENGRAVINGS } from '../../../../(site)/_components/engravings'
import { LogShot } from '../../../../(site)/_components/hero-canvas/product-showcase/PartShots'
import { Figures } from '../../../../(site)/_components/loop-page/Figures'
import { NeverSection } from '../../../../(site)/brain/_components/sections'
import { Gates, Team } from '../../../../(site)/harness/_components/HarnessSections'
import { Replay } from '../../sheet'
import { Shown } from './Shown'

/** The Log's panel on the landing: the window behind stands, the one in front opens from the side. */
export function Panel() {
  return (
    <Replay what='showcase panel'>
      {(run) => (
        <Shown where='The Log, on the landing'>
          <ShowcasePanel key={run} height='h-152 md:h-132' light='top-left' mark={PART_ENGRAVINGS.log}>
            <LogShot />
          </ShowcasePanel>
        </Shown>
      )}
    </Replay>
  )
}

/* The next three are the pages' own sections, whole, with the words over them. */

export function ChoiceTiles() {
  return (
    <Shown picture where='The gates, on the Harness page'>
      <Gates />
    </Shown>
  )
}

export function Band() {
  return (
    <Shown picture where='The team, on the Harness page'>
      <Team />
    </Shown>
  )
}

export function NumberedLines() {
  return (
    <Shown picture where='What the Brain never does, on its page'>
      <NeverSection />
    </Shown>
  )
}

/** The plan review loop's own figures. */
const PLAN_LOOP = [
  ['13', 'Planner tools'],
  ['6', 'review questions'],
  ['2', 'rounds max'],
  ['5', 'plan-wide gates']
] as const

export function BigFigures() {
  return (
    <Replay what='figures'>
      {(run) => (
        <Shown where='The plan review loop'>
          <Frame>
            <Figures key={run} stats={PLAN_LOOP} />
          </Frame>
        </Shown>
      )}
    </Replay>
  )
}
