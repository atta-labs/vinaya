'use client'

import { Button, ShowcaseHead, ShowcaseHeading, Text } from '@vinaya/ui'
import { PART_WORDS } from '../../../../(site)/_components/hero-canvas/part-words'
import { BRAIN_PARTS } from '../../../../(site)/_components/site-pages'
import { PartBadge } from '../../../../(site)/brain/_components/PartBadge'
import { Shown } from './Shown'

const [SEE] = BRAIN_PARTS

/** The two heads of the site, in the words of the pages that open on them (`HarnessHero`, `MissionControlGrid`). */
export function PageHeads() {
  return (
    <>
      <Shown picture where='Centred, over a hero: Vinaya Harness'>
        <ShowcaseHead
          level={4}
          center
          eyebrow={PART_WORDS.harness.title}
          title='From plan to merge.'
          actions={
            <>
              <Button size='lg'>Install</Button>
              <Button size='lg' variant='outline'>
                See how it works
              </Button>
            </>
          }
        >
          <Text as='span' variant='intro' tone='muted' className='block text-balance'>
            Your coding agents do the work. You approve the plan.
          </Text>
        </ShowcaseHead>
      </Shown>
      <Shown picture where='To the left, with its path and its state: Mission Control'>
        <ShowcaseHead
          level={4}
          eyebrow={SEE.verb}
          context='Vinaya Brain'
          badge={<PartBadge status='built' />}
          docs={SEE.docs}
          title={SEE.name}
          line='Every agent and every task, live'
        >
          One board for every task in every repository, live from the Log. Vinaya Brain only reads: it shows you what to
          run, and never runs it for you.
        </ShowcaseHead>
      </Shown>
    </>
  )
}

export function SectionHeading() {
  return (
    <Shown picture where='Over the Log, on the landing'>
      <ShowcaseHeading id='section-heading-words' title={PART_WORDS.log.title} line={PART_WORDS.log.line} />
    </Shown>
  )
}
