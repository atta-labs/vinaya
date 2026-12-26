'use client'

import { BrainHeader, useMotion } from '@vinaya/ui'
import { usePathname } from 'next/navigation'
import { pulseText } from '@/lib/live/board'
import { liveScreens } from '@/lib/live/screens'
import { LIVE_REPOSITORY_ID } from '@/lib/live/wire'
import { useLive } from './live-picture'

/** Mission Control reads tasks as Vinaya strict runs them, so the live Brain offers that one workflow. */
const WORKFLOWS = ['vinaya-strict'] as const

/** The one repository and the one workflow are fixed, so their menu has nothing to change. */
const fixed = () => {}

/** Vinaya Brain's header over the live picture: the same scope menu, listing the one repository this Brain shows. */
export function LiveHeader() {
  const { picture, pulse, standing, now } = useLive()
  const motion = useMotion()
  return (
    <BrainHeader
      back={{ href: '/', label: 'Vinaya' }}
      homeHref='/live'
      screens={liveScreens(usePathname())}
      repositories={picture ? [{ name: LIVE_REPOSITORY_ID, tasks: picture.repository.tasks.length }] : []}
      chosen={LIVE_REPOSITORY_ID}
      onChoose={fixed}
      workflows={WORKFLOWS}
      workflow='vinaya-strict'
      onChooseWorkflow={fixed}
      pulse={pulse}
      pulseTitle={pulseText(pulse, standing, picture, now)}
      paused={motion.paused}
      onPause={motion.setPaused}
    />
  )
}
