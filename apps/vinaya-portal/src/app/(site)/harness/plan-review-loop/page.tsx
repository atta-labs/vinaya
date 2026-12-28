import { BrandIcon } from '@/process/components/BrandIcon'
import { ApproveArt } from '../../_components/loop-page/ApproveArt'
import { DocToCodeArt } from '../../_components/loop-page/DocToCodeArt'
import { ReviewRoundsArt } from '../../_components/loop-page/ReviewRoundsArt'
import { LoopLanding } from '../../_components/loop-page/LoopLanding'
import { DEV_REVIEW_LOOP_HREF } from '../../_components/site-pages'

/** The page's lead, on the page and in its description. */
const LEAD = 'Your doc becomes tasks an agent can finish. Nothing is published until you approve.'

export const metadata = { title: 'Plan review loop · Vinaya Harness', description: LEAD }

export default function PlanReviewLoopPage() {
  return (
    <LoopLanding
      page={{
        kind: 'plan',
        tag: 'Plan review loop',
        title: ['Draft, review,', 'approve'],
        lead: LEAD,
        docs: '/docs/process/thinking',
        stats: [
          ['13', 'Planner tools'],
          ['6', 'review questions'],
          ['2', 'rounds max'],
          ['5', 'plan-wide gates']
        ],
        stack: [
          { icon: <BrandIcon brand='linear' />, name: 'Linear' },
          { icon: <BrandIcon brand='jira' />, name: 'Jira' },
          { icon: <BrandIcon brand='claude' />, name: 'Claude Code' },
          { icon: <BrandIcon brand='codex' />, name: 'Codex' },
          { icon: <BrandIcon brand='github' />, name: 'GitHub Issues' }
        ],
        blocks: [
          {
            eyebrow: 'Plan',
            title: 'From your doc to the real code',
            line: 'The Planner reads your doc in Linear or Jira, finds every file it touches, and writes tasks with their proof.',
            art: <DocToCodeArt />
          },
          {
            eyebrow: 'Review',
            title: 'A fresh reviewer, six questions',
            line: 'Read-only, with evidence for every answer. Rules check the rest.',
            art: <ReviewRoundsArt />
          },
          {
            eyebrow: 'Approve',
            title: 'Nothing is published until you approve',
            line: 'The exact plan that was reviewed, read back after it is written.',
            art: <ApproveArt />
          }
        ],
        next: {
          kind: 'dev',
          href: DEV_REVIEW_LOOP_HREF,
          label: 'Develop, review, merge',
          eyebrow: 'Next · Dev review loop',
          title: 'Develop, review, merge',
          lead: 'One task goes round until it is ready to merge. Or it stops and tells you why.',
          docs: '/docs/process/executing/the-loop'
        }
      }}
    />
  )
}
