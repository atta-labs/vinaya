'use client'

import { SeeLive } from '@/app/(site)/_components/SeeLive'
import { ShowcaseHeading, ShowcasePanel, cn } from '@vinaya/ui'
import { ArrowLink } from '../ArrowLink'
import { PART_ENGRAVINGS } from '../engravings'
import { PART_WORDS, type PartKey } from './part-words'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import type { ReactNode } from 'react'
import { BrainShot, EngineShot, LogShot, SdkShot } from './product-showcase/PartShots'
import { ENGINE_HREF } from '../site-pages'

/* The parts on the landing after the harness (whose part is its three steps), one showcase section to a part, in the
   order one task's story runs: the Log that records it and the Brain that reads the record, then the Engine that
   runs Vinaya's workflow and the Log SDK that records a workflow of your own (ProductStory). Each
   section names the part, says what it does (part-words.ts), shows it working on a panel, and a part with a page of
   its own links to it under its line. */

/** A caption's link to the part's own page: small, on its own line under the section's line, centred with it — the
 * one placement every section (the harness's too) shares, so they cannot drift apart. */
export function More({ href, children }: { href: string; children: string }) {
  return (
    <span className='mt-1 block'>
      <ArrowLink href={href} small>
        {children}
      </ArrowLink>
    </span>
  )
}

/** One part: its word, its name and line (from part-words.ts), the picture of it working,
 * and its page. */
interface Part {
  key: PartKey
  /** The top corner the panel's grey light falls from: the one its pieces leave empty. */
  light?: 'top-left' | 'top-right'
  action: ReactNode
  picture: ReactNode
}

/** Every panel's height: as tall as what it shows, so the whole section fits one screen. */
const PANEL_HEIGHT = 'h-152 md:h-132'

/** The record and what reads it, after the harness: the story of one task, run, recorded, read; then the
 * Engine under it, and your own workflow recorded through the Log SDK. */
const STORY: readonly Part[] = [
  {
    key: 'log',
    light: 'top-left',
    action: <More href='/docs/features/log'>Read about the Log</More>,
    picture: <LogShot />
  },
  {
    key: 'brain',
    light: 'top-left',
    action: (
      <>
        <span className='mt-3 flex justify-center'>
          <SeeLive size='sm' />
        </span>
        <More href='/brain'>See the Brain</More>
      </>
    ),
    picture: <BrainShot />
  },
  {
    key: 'engine',
    light: 'top-right',
    action: <More href={ENGINE_HREF}>See the Engine</More>,
    picture: <EngineShot />
  },
  {
    key: 'sdk',
    light: 'top-right',
    action: <More href='/docs/features/log/sdk'>Read about the Log SDK</More>,
    picture: <SdkShot />
  }
]

function PartSection({ part }: { part: Part }) {
  const words = PART_WORDS[part.key]
  return (
    // the same column and section heading as the harness's steps before them, so the parts read as one run of
    // sections; the anchor stays on the column, the heading takes its own id
    <div id={words.id} className={cn(WRAP, 'scroll-mt-14 py-10 lg:py-12')}>
      <ShowcaseHeading
        id={`${words.id}-title`}
        title={words.title}
        line={
          <>
            {words.line}
            {part.action}
          </>
        }
      >
        <ShowcasePanel height={PANEL_HEIGHT} light={part.light} mark={PART_ENGRAVINGS[part.key]}>
          {part.picture}
        </ShowcasePanel>
      </ShowcaseHeading>
    </div>
  )
}

/** The Log and the Brain, right after the harness: one task run, then its record, then what the record tells you;
 * then the Engine that runs the task, and the Log SDK for a workflow of your own. */
export function ProductStory() {
  return (
    <>
      {STORY.map((part) => (
        <PartSection key={part.key} part={part} />
      ))}
    </>
  )
}
