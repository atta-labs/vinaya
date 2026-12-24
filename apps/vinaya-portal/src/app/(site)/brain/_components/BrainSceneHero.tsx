'use client'

import type { ReactNode } from 'react'
import { cn } from '@vinaya/ui'
import { band } from '@/app/(site)/_components/section-fill'
import { BrainSky } from './BrainSky'

/* The Brain page's other opening screen (`/brain?hero=3d`), kept to compare: the page's head over the landing's
   universe and fabric (BrainSky), one full screen. */
export function BrainSceneHero({ shade, head }: { shade: boolean | number; head: ReactNode }) {
  return (
    <section aria-labelledby='brain-hero-title' className={cn(band(shade), 'relative overflow-hidden bg-background')}>
      <BrainSky />
      <div className='relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-6 py-16'>
        {head}
      </div>
    </section>
  )
}
