'use client'

import { useLive, waitText } from '@vinaya/ui'
import { useEffect, useState } from 'react'

/** How long a drawn task has waited, counting on each second from `from` seconds while its tile is on screen. */
export function Waiting({ from }: { from: number }) {
  const live = useLive()
  const [seconds, setSeconds] = useState(from)
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setSeconds((held) => held + 1), 1_000)
    return () => clearInterval(timer)
  }, [live])
  // counted from a moment past the epoch: a wait since zero reads as unknown
  return waitText(1 + seconds * 1_000, 1, 'seconds').toUpperCase()
}
