'use client'

import { BrainHeader, latestRan, updateTimeText, useMotion } from '@vinaya/ui'
import { usePathname } from 'next/navigation'
import { pulseText } from '@/lib/live/board'
import { liveScreens } from '@/lib/live/screens'
import { LIVE_REPOSITORY_ID } from '@/lib/live/wire'
import { useLive } from './live-picture'

/** Mission Control reads tasks as Vinaya strict runs them, so the live Brain offers that one workflow. */
const WORKFLOWS = ['vinaya-strict'] as const

/** The one repository and the one workflow are fixed, so their menu has nothing to change. */
const fixed = () => {}

/** Vinaya Brain's top bar over the live picture: About lists the one repository and workflow this Brain shows. */
export function LiveHeader() {
  const { picture, pulse, standing, now } = useLive()
  const motion = useMotion()
  const zone = picture?.repository.tasks[0]?.timeZone
  return (
    <BrainHeader
      website='/'
      ran={latestRan(picture?.repository.tasks ?? [], WORKFLOWS[0])}
      lastUpdate={updateTimeText(picture?.readAt, zone)}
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
