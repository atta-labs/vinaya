/**
 * Complex work's last end, as data: what the Log teaches once it is done. The diagram's Self-improvement cards
 * (`diagram/mocks.tsx`), the menu's previews and the milestone report (`FeatureSections.tsx`) render these same
 * values, so they can never disagree.
 */

/** A share of a figure drawn as a bar under it, in percent of the bar, in a theme colour. */
export type StatPart = { share: number; tone: 'foreground' | 'destructive' | 'warning' }

/** The deployment's stats, as the report shows them. `hot` marks the figure the reader must notice; `parts` is the
 * figure drawn as a bar (from its own numbers: 19 of 52, 9 and 71 of 418); `flag` is a count called out on it. */
export const improveStats: {
  value: string
  label: string
  detail: string
  hot?: boolean
  parts?: StatPart[]
  flag?: string
}[] = [
  { value: '34 min', label: 'time per task', detail: 'Developer plus reviewers, median' },
  {
    value: '19 of 52',
    label: 'second rounds',
    detail: 'Reviewers asked for changes',
    parts: [{ share: (19 / 52) * 100, tone: 'foreground' }]
  },
  {
    value: '418',
    label: 'problems caught',
    detail: '9 blockers · 71 major, before merge',
    hot: true,
    parts: [
      { share: (9 / 418) * 100, tone: 'destructive' },
      { share: (71 / 418) * 100, tone: 'warning' }
    ]
  },
  { value: '18,508', label: 'checks run', detail: '39 checks · 130 bad changes stopped', flag: '130 stopped' }
]

/** Where the time goes, in shares of 100. */
export const timeSplit: { label: string; share: number }[] = [
  { label: 'Developer', share: 84 },
  { label: 'Reviewers', share: 16 }
]

/**
 * What the Council reads in the report, and the change each finding asks for.
 * The first change is the one approved and sent back to product.
 */
export const improveFindings: { found: string; change: string }[] = [
  { found: 'Most extra rounds come from one gate', change: 'Run the doc gate before push' },
  { found: 'A vague Surface doubles the rounds', change: 'Check the Surface at planning time' },
  { found: 'Rulings are hard to predict', change: 'Preview a resume in Mission Control' }
]

/** The diagram's StatRow line. */
export const improveConclusions: string[] = improveFindings.slice(0, 2).map((f) => f.found)

/** The projects the Council drafts from them. The first is the one approved. */
export const improveProposals: { title: string; kind: string; text: string }[] = [
  { title: 'Run the doc gate before push', kind: 'Fix', text: 'cuts an expected 0.7 rounds per task' },
  { title: 'Surface check at planning time', kind: 'Fix', text: 'catches vague briefs before dispatch' },
  { title: 'Resume preview in Mission Control', kind: 'New feature', text: 'shows what a ruling will change' }
]
