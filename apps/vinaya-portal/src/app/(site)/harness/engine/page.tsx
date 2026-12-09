import { FileCode, Lock } from 'lucide-react'
import { BrandIcon } from '@/process/components/BrandIcon'
import { FlowArt } from '../../_components/engine-page/FlowArt'
import { GrantsArt } from '../../_components/engine-page/GrantsArt'
import { RunArt } from '../../_components/engine-page/RunArt'
import { LoopMark } from '../../_components/LoopPanel'
import { loopAccent } from '../../_components/loop-page/accent'
import { PartLanding } from '../../_components/loop-page/PartLanding'
import { DEV_REVIEW_LOOP_HREF } from '../../_components/site-pages'

export const metadata = { title: 'Vinaya Engine · Vinaya Harness' }

export default function EnginePage() {
  return (
    <PartLanding
      page={{
        accent: 'text-ring',
        // its own colours and its own shape: no aura here is drawn like a loop page's
        auras: {
          tones: ['text-chart-1', 'text-warning', 'text-destructive'],
          places: ['left', 'middle', 'right'],
          shape: 0
        },
        tag: 'Vinaya Engine',
        title: ['Write it in YAML.', 'Run it as a graph.'],
        lead: 'Every agent step a real Claude Code or Codex agent. Every step saved. Every run able to stop and pick up again.',
        // the figures are the dev review loop's own flow file, the one Vinaya runs its work on
        stats: [
          ['35', 'steps in one flow file'],
          ['3', 'agent roles'],
          ['12', 'bounded decisions'],
          ['5', 'run controls']
        ],
        stack: [
          { icon: <BrandIcon brand='langgraph' />, name: 'LangGraph' },
          { icon: <BrandIcon brand='claude' />, name: 'Claude Code' },
          { icon: <BrandIcon brand='codex' />, name: 'Codex' },
          { icon: <FileCode />, name: 'YAML flows' },
          { icon: <Lock />, name: 'Sandbox' }
        ],
        blocks: [
          {
            eyebrow: 'Flow',
            title: 'Agents and code, side by side.',
            line: 'An agent step thinks, a mechanical step runs checks, git and the forge. Every loop back is bounded, so no loop runs forever.',
            art: <FlowArt />
          },
          {
            eyebrow: 'Permissions',
            title: 'A step names its permission.',
            line: 'Your grant file says what it means: commands, files, network. Everything else is denied, in a sandbox.',
            art: <GrantsArt />
          },
          {
            eyebrow: 'Run control',
            title: 'Stop it. Pick it up tomorrow.',
            line: 'Every step is saved. A halted run resumes from its last saved step, and a finished step never runs again.',
            art: <RunArt />
          }
        ],
        next: {
          mark: <LoopMark kind='dev' running />,
          accent: loopAccent('dev'),
          href: DEV_REVIEW_LOOP_HREF,
          label: 'See the dev review loop',
          eyebrow: 'Running on it today · Dev review loop',
          title: 'It runs the work. It never decides.',
          lead: 'Vinaya’s own dev review loop is one flow file on the Engine. Gates, reviews and merges stay with the Harness and a named person.',
          docs: '/docs/process/executing/the-loop'
        }
      }}
    />
  )
}
