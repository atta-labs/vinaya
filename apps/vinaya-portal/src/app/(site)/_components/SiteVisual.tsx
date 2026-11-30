'use client'

import { ChatWindow } from '@/process/components/ChatWindow'
import { FlowDiagram } from '../docs/_components/FlowDiagrams'
import { architectChat } from '@/process/flows/complex/scripts'
import { backlogChat } from '@/process/flows/simple/scripts'
import type { ChatLine, Environment, Surface } from '@/process/types'
import { defaultEnvironment, fillEnv } from '@/process/types'
import { ConfigLive, ImproverLive, LogLive, StudioLive, TelemetryLive } from './feature-page/live'
import type { SiteVisual } from './site-pages'

/** One of the demo's sessions, in the window of a given agent and surface, with the tracker's name filled in. */
function Session({ lines, surface, env }: { lines: readonly ChatLine[]; surface: Surface; env: Environment }) {
  return (
    <div aria-hidden='true' className='min-w-0'>
      <ChatWindow
        surface={surface}
        env={env}
        lines={lines.map((line) => ({ ...line, text: fillEnv(line.text, env) }))}
      />
    </div>
  )
}

const TERMINAL: Environment = { ...defaultEnvironment, os: 'mac', agent: 'claude', mode: 'terminal' }
const DESKTOP: Environment = { ...defaultEnvironment, os: 'mac', agent: 'claude', mode: 'chat' }
const CODEX: Environment = { ...defaultEnvironment, os: 'mac', agent: 'codex', mode: 'terminal' }

/**
 * What a section or a page shows: one of the views the site already draws, picked by name. The live views play on a
 * clock, the sessions are the demo's own scripts and the flows are the diagrams the docs embed, so a page shows the
 * product as the rest of the site does.
 */
export function SiteVisualView({ visual }: { visual: SiteVisual }) {
  switch (visual) {
    case 'log':
      return <LogLive />
    case 'telemetry':
      return <TelemetryLive />
    case 'improver':
      return <ImproverLive />
    case 'config':
      return <ConfigLive />
    case 'studio':
      return <StudioLive />
    case 'flow-feature':
      return <FlowDiagram flow='feature' />
    case 'flow-medium':
      return <FlowDiagram flow='medium' />
    case 'flow-backlog':
      return <FlowDiagram flow='backlog' />
    case 'flow-hot':
      return <FlowDiagram flow='hot' />
    case 'session-terminal':
      return <Session lines={architectChat} surface='claude' env={TERMINAL} />
    case 'session-desktop':
      return <Session lines={architectChat} surface='claude' env={DESKTOP} />
    case 'session-codex':
      return <Session lines={architectChat} surface='codex' env={CODEX} />
    case 'session-planner':
      return <Session lines={backlogChat} surface='claude' env={TERMINAL} />
  }
}
