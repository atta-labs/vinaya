import { clamp01 } from '@vinaya/ui'

/** Starts when the top crosses `start` of the viewport height; completes after `span` viewport heights. */
export const enterProgress = (top: number, viewport: number, start: number, span: number) =>
  clamp01((viewport * start - top) / (viewport * span))
