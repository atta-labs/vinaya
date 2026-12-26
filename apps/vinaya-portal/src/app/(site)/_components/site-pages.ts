/**
 * Where the site's pages are, and the Brain's four parts, for the menus, the page heads and the links between pages.
 * Every page is built by hand under its own address; the Brain has its overview page and one page for each part.
 */

/** The docs page that explains each way of work, for its tile on the Harness page. */
export const WAY_DOCS = {
  complexWork: '/docs/process/guides/from-a-goal',
  mediumWork: '/docs/process/guides/from-a-tranche',
  simpleTask: '/docs/process/guides/from-one-issue',
  hotIssue: '/docs/process/guides/vibe-issue'
} as const

/** The Brain's overview page; Mission Control, Statistics, Findings and Proposals each have their own page under it. */
export const BRAIN_HREF = '/brain'

/**
 * The Brain's four parts in reading order: the verb the menu and the page set over each, its name, the id its own
 * page's address ends with, whether its screen is built yet (Findings and Proposals are commands today), and the docs
 * page that explains it.
 */
export const BRAIN_PARTS = [
  {
    verb: 'See',
    name: 'Mission Control',
    id: 'mission-control',
    built: true,
    docs: '/docs/features/brain/mission-control'
  },
  {
    verb: 'Measure',
    name: 'Statistics',
    id: 'statistics',
    built: true,
    docs: '/docs/features/brain/statistics'
  },
  { verb: 'Learn', name: 'Findings', id: 'findings', built: false, docs: '/docs/features/brain/findings' },
  { verb: 'Improve', name: 'Proposals', id: 'proposals', built: false, docs: '/docs/features/proposals' }
] as const

export type BrainPart = (typeof BRAIN_PARTS)[number]

/** Where a Brain part opens: its own page under the Brain's address. */
export const brainPartHref = (part: Pick<BrainPart, 'id'>) => `${BRAIN_HREF}/${part.id}`

/** The factory's page: the Harness and the Brain as one line, and where on it a person acts. */
export const FACTORY_HREF = '/factory'

/** The two review loops' own pages, each built by hand under its address. */
export const PLAN_REVIEW_LOOP_HREF = '/harness/plan-review-loop'
export const DEV_REVIEW_LOOP_HREF = '/harness/dev-review-loop'

/** Vinaya Engine's own page: the runner the harness's loops run on. */
export const ENGINE_HREF = '/harness/engine'
/** The evals: the same tasks, run on each model, with every result. */
export const EVALS_HREF = '/evals'
/** The Vinaya Harness's overview page, which leads to its loops and its Engine. */
export const HARNESS_HREF = '/harness'
