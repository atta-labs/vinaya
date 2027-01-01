/**
 * What identifies an external effect and how a reading of it answers: the
 * values and types `effects.ts` runs on, kept apart from its executor so a
 * module can compare a payload without loading the control store or the Log.
 */

import { createHash } from 'node:crypto'

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** The bytes used for a marked comment and its effect identity. */
export function markedCommentBody(marker: string, body: string): string {
  return `${marker}\n${body}\n`
}

/** What one external effect is: the operation, its target, the input version it was derived from, and a digest of the exact payload — the four facts a retry must reconcile before it is allowed to repeat a write. */
export type EffectIdentity = {
  operation: string
  target: string
  inputVersion: number
  payloadDigest: string
}

/**
 * `'confirmed'` — the remote already carries this exact identity; the URL
 * it can be found at. `'absent'` — the remote was read successfully and
 * genuinely does not carry it; safe to post now. `'ambiguous'` — the remote
 * could not be read (or its content could not be trusted); the caller
 * cannot tell, so the effect stays `'uncertain'` rather than retrying
 * blind.
 */
export type EffectReconcileResult =
  | { outcome: 'confirmed'; url: string }
  | { outcome: 'absent' }
  | { outcome: 'ambiguous'; reason: string }

export type EffectReconciler = (identity: EffectIdentity) => EffectReconcileResult
export type AsyncEffectReconciler = (identity: EffectIdentity) => Promise<EffectReconcileResult>
