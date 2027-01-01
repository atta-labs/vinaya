'use client'

import type { CMSTheme } from '@vinaya/cms'
import { BrainHeader, latestRan, updateTimeText, useMotion } from '@vinaya/ui'
import { Eye } from 'lucide-react'
import { usePathname } from 'next/navigation'
import { pulseText } from '@/lib/live/board'
import { liveScreens } from '@/lib/live/screens'
import { LIVE_REPOSITORY_ID } from '@/lib/live/wire'
import { useLive } from './live-picture'

/** Mission Control reads tasks as Vinaya strict runs them, so the live Brain offers that one workflow. */
const WORKFLOWS = ['vinaya-strict'] as const

/** The one repository and the one workflow are fixed, so About has nothing to change there. */
const fixed = () => {}

/** What About says of this copy of the Brain, beside its name. */
const PUBLIC = { words: 'Public, read only', Mark: Eye }

/** Vinaya Brain's top bar over the live picture: Theme and look offers the themes, and About lists the one repository and workflow this Brain shows. */
export function LiveHeader({ themes }: { themes: CMSTheme[] }) {
  const { picture, pulse, standing, now } = useLive()
  const motion = useMotion()
  const zone = picture?.repository.tasks[0]?.timeZone
  return (
    <BrainHeader
      sticky
      website='/'
      servedFrom={PUBLIC}
      themes={themes}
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
