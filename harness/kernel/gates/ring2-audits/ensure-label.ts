import type { Tracker } from '../../adapters/tracker/tracker'

export const LABEL_COLOR = 'B60205'

/** An absent name is meaningful only after a successful repository label read. */
export async function labelExists(tracker: Pick<Tracker, 'listLabels'>, name: string): Promise<boolean> {
  const wanted = name.toLowerCase()
  return (await tracker.listLabels()).some((label) => label.name.toLowerCase() === wanted)
}

/** Mint an audit label on first use, leaving existing repository labels as they are. */
export async function ensureLabelExists(
  tracker: Pick<Tracker, 'listLabels' | 'ensureLabel'>,
  name: string,
  description: string
): Promise<void> {
  if (!(await labelExists(tracker, name))) {
    await tracker.ensureLabel({ name, description, color: LABEL_COLOR })
  }
}
