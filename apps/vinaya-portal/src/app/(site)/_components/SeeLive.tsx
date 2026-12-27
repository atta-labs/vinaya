'use client'

import { Button, LiveMark, NextLink } from '@vinaya/ui'
import { useSyncExternalStore } from 'react'
import { liveSignal } from './live-signal'

/**
 * The way to the real thing from a page that presents the Brain: a link to the live screen with the live hexagon. It
 * looks live only while the Log is sending; when the Log is quiet or cannot be read it is a plain outlined link.
 */
export function SeeLive({ href = '/live', size = 'lg' }: { href?: '/live' | '/live/statistics'; size?: 'sm' | 'lg' }) {
  const signal = useSyncExternalStore(liveSignal.subscribe, liveSignal.read, () => 'unknown' as const)
  return (
    <Button asChild size={size} variant={signal === 'live' ? 'live' : 'outline'}>
      <NextLink href={href} variant='unstyled' data-see-live={signal}>
        <LiveMark signal={signal} />
        See live now
      </NextLink>
    </Button>
  )
}
