import { GitBranch, Lock } from 'lucide-react'
import { BrandIcon } from '@/process/components/BrandIcon'
import { BuildArt } from '../../_components/loop-page/BuildArt'
import { GatesArt } from '../../_components/loop-page/GatesArt'
import { TwoReviewersArt } from '../../_components/loop-page/TwoReviewersArt'
import { LoopLanding } from '../../_components/loop-page/LoopLanding'
import { PLAN_REVIEW_LOOP_HREF } from '../../_components/site-pages'

/** The page's lead, on the page and in its description. */
const LEAD = 'One task goes round until it is ready to merge. Or it stops and tells you why.'

export const metadata = { title: 'Dev review loop · Vinaya Harness', description: LEAD }

export default function DevReviewLoopPage() {
  return (
    <LoopLanding
      page={{
        kind: 'dev',
        tag: 'Dev review loop',
        title: ['Develop, review,', 'merge'],
        lead: LEAD,
        docs: '/docs/process/executing/the-loop',
        stats: [
          ['37', 'deterministic checks'],
          ['25/28', 'steps run by code'],
          ['8', 'rounds max'],
          ['15', 'loop tools']
        ],
        stack: [
          { icon: <BrandIcon brand='claude' />, name: 'Claude Code' },
          { icon: <BrandIcon brand='codex' />, name: 'Codex' },
          { icon: <BrandIcon brand='github' />, name: 'GitHub' },
          { icon: <GitBranch />, name: 'Git worktree' },
          { icon: <Lock />, name: 'Sandbox' }
        ],
        blocks: [
          {
            eyebrow: 'Build',
            title: 'A Developer that works alone',
            line: 'Its own worktree, its own sandbox. Claude Code or Codex.',
            art: <BuildArt />
          },
          {
            eyebrow: 'Gates',
            title: 'Machines check first',
            line: 'Tests, CI, mergeability and a security scan run before any reviewer is called. A red gate goes straight back to the Developer.',
            art: <GatesArt />
          },
          {
            eyebrow: 'Review',
            title: 'Two fresh reviewers, every round',
            line: 'Code and security. A clean copy each time. No way to push.',
            art: <TwoReviewersArt />
          }
        ],
        next: {
          kind: 'plan',
          href: PLAN_REVIEW_LOOP_HREF,
          label: 'Draft, review, approve',
          eyebrow: 'Before it · Plan review loop',
          title: 'Draft, review, approve',
          lead: 'Your doc becomes tasks an agent can finish. Nothing is published until you approve.',
          docs: '/docs/process/thinking'
        }
      }}
    />
  )
}
