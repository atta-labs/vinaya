/** The colour each review loop marks its numbers and labels in: the plan loop's green, the dev loop's accent. Kept
 * apart from the drawing so server pages can read it. */
export const LOOP_ACCENT = { plan: 'text-success', dev: 'text-ring' } as const

export type LoopKind = keyof typeof LOOP_ACCENT

export const loopAccent = (kind: LoopKind): string => LOOP_ACCENT[kind]
