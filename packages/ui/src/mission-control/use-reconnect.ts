'use client'

import { useEffect, useState } from 'react'
import type { BoardStatus } from './live-list'

/** The standings on the way back to a connection. */
const RECONNECTING: readonly BoardStatus['kind'][] = ['connecting', 'catching-up', 'disconnected']

/**
 * A Reconnect button's press and its wait. `onRetry` is withdrawn as soon as the page tries again, so the press is
 * remembered here until the connection stands or is given up once more: the button stays, busy, and keeps the focus.
 */
export function useReconnect(
  status: BoardStatus,
  onRetry: (() => void) | undefined
): { onRetry: (() => void) | undefined; retrying: boolean } {
  const [asked, setAsked] = useState(false)
  const trying = RECONNECTING.includes(status.kind)
  useEffect(() => {
    if (!trying) setAsked(false)
  }, [trying])
  const press = () => {
    setAsked(true)
    onRetry?.()
  }
  return { onRetry: onRetry && press, retrying: asked && trying && onRetry === undefined }
}
