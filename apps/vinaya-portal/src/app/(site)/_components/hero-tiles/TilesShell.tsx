import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@vinaya/ui'
import { band } from '@/app/(site)/_components/section-fill'

/**
 * The opening screen of a page that leads with the tiles: the page's head over its stage of tiles (TilesStage, the
 * children), exactly one screen tall, as every full-screen section of the site is (section-fill.ts `band`), and taller
 * only where the two do not fit in one. What room they leave is shared out over, between and under them, the most
 * under them, where the fabric runs on. `shade` is `band`'s. The tiles are out of sight on a page asked for its old hero
 * (HeroSwitch.tsx).
 */
export function TilesShell({
  shade = false,
  head,
  className,
  children,
  ...section
}: { shade?: boolean | number; head: ReactNode } & ComponentProps<'section'>) {
  return (
    <section
      {...section}
      className={cn(band(shade, { top: true }), 'relative w-full bg-background pt-10 pb-12', className)}
    >
      <div aria-hidden className='grow-4' />
      <div className='mx-auto flex w-full max-w-5xl flex-col px-6'>{head}</div>
      <div aria-hidden className='min-h-5 grow-3' />
      <div className='[[data-old-hero]_&]:invisible'>{children}</div>
      <div aria-hidden className='grow-5' />
    </section>
  )
}
