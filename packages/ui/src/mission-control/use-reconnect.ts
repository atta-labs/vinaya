'use client'

import { useEffect, useState } from 'react'
import type { BoardStatus } from './live-list'

/** The standings on the way back to a connection. */
const RECONNECTING: readonly BoardStatus['kind'][] = ['connecting', 'catching-up', 'disconnected']

/** What a Reconnect button is given: what a press does, and whether the page is trying now. */
export type Reconnect = { onRetry: (() => void) | undefined; retrying: boolean }

/**
 * A Reconnect button's press and its wait. `onRetry` is withdrawn as soon as the page tries again, so the press is
 * remembered here until the connection stands or is given up once more: the button stays, busy, and keeps the focus.
 * When it goes, the focus is the page's to keep: a `KeepPlace` round it, `pending` while `retrying`.
 */
export function useReconnect(status: BoardStatus | undefined, onRetry: (() => void) | undefined): Reconnect {
  const [asked, setAsked] = useState(false)
  const trying = status !== undefined && RECONNECTING.includes(status.kind)
  useEffect(() => {
    if (!trying) setAsked(false)
  }, [trying])
  const press = () => {
    setAsked(true)
    onRetry?.()
  }
  return { onRetry: onRetry && press, retrying: asked && trying && onRetry === undefined }
}
