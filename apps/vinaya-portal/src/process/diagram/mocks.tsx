import { use, useEffect, useRef } from 'react'
import { Badge, cn, Text } from '@vinaya/ui'
import { BrandIcon } from '../components/BrandIcon'
import { type ChatLine, ChatWindow } from '../components/ChatWindow'
import { improveConclusions, improveProposals, improveStats, timeSplit } from '../fixtures/lifecycle'
import { FLOW_RECORDS } from '../fixtures/records'
import { toneBorder, toneText } from '../tone'
import { DrawnContext } from './links'
import type { DiagramTone, DiagramMock as Mock } from './nodes'

/** The small illustrations inside diagram cards. Each is a component; each takes only data. */

function TaskList({ label, tag, items, tone }: { label: string; tag: string; items: string[]; tone: DiagramTone }) {
  return (
    <Text
      as='div'
      size='2xs'
      family='mono'
      leading='snug'
      className='mt-1.5 grid gap-1 rounded-sm border border-border bg-background p-2'
    >
      <div className='flex justify-between'>
        <span className='text-foreground'>{label}</span>
        <span className={toneText[tone]}>{tag}</span>
      </div>
      {items.map((it) => (
        <div key={it} className='flex items-center gap-2'>
          <span className='w-9 shrink-0 text-muted-foreground'>{it}</span>
          <span className='h-1 flex-1 rounded-full bg-border' />
        </div>
      ))}
    </Text>
  )
}

function IssueChip({ n, tag, title, tone }: { n: string; tag: string; title: string; tone: DiagramTone }) {
  return (
    <div className='mt-1.5 grid gap-1 rounded-sm border border-border bg-background p-2'>
      <div className='flex items-center justify-between gap-2'>
        <Text as='span' size='2xs' family='mono' tone='foreground' className='flex items-center gap-2'>
          <i className={cn('size-2.5 rounded-full border', toneBorder[tone])} />
          {n}
        </Text>
        <Badge variant='code' size='2xs' className={cn(toneBorder[tone], toneText[tone])}>
          {tag}
        </Badge>
      </div>
      <Text as='span' size='xs' tone='foreground' className='truncate'>
        {title}
      </Text>
      <Text as='span' size='2xs' family='mono' leading='snug' tone='muted'>
        opened · no tranche
      </Text>
    </div>
  )
}

/** A vibe issue's pairing: the Principal and their agent fix it live on a branch, with no Issue yet. */
const VIBE_CHAT: readonly ChatLine[] = [
  { kind: 'out', text: 'Claude Code · atta-labs/shop · fix/cli-temp-dir' },
  { kind: 'me', text: 'The CLI test fails one CI run in five. Fix it with me now.' },
  { kind: 'agent', text: 'Two tests share TMPDIR. Each test now gets its own temp dir. 50 runs locally, 0 failures.' }
]

/** A vibe issue is a person and one agent in the agent's own app: the real ChatWindow, three lines. */
function MiniChat() {
  return (
    <div className='mt-1.5 min-w-0'>
      <ChatWindow lines={VIBE_CHAT} />
    </div>
  )
}

/** The finished run the Log and Mission Control cards show; the whole process shows complex work's. */
function useRecord() {
  const drawn = use(DrawnContext)
  return { flow: drawn, ...FLOW_RECORDS[drawn === 'all' ? 'feature' : drawn] }
}

/** The Log after the run: how many events it holds, and the last of them. */
function EventList() {
  const { events, last } = useRecord()
  // The newest event stays in view when the box is shorter than its rows.
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = box.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])
  return (
    <Text
      as='div'
      size='2xs'
      family='mono'
      leading='snug'
      ref={box}
      className='mt-1.5 grid min-h-0 flex-1 content-start gap-1 overflow-y-auto rounded-sm border border-border bg-background p-2'
    >
      <div className='flex justify-between text-muted-foreground'>
        <span>THE LOG · LIVE</span>
        <span>{events} events</span>
      </div>
      {last.map(({ name, detail, tone }) => (
        <span key={`${name}-${detail}`} className='grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] gap-2'>
          <span className={cn('truncate', toneText[tone])}>{name}</span>
          <span className='truncate text-muted-foreground'>{detail}</span>
        </span>
      ))}
      <div className='mt-1 flex items-center gap-3 border-t border-border pt-2 text-muted-foreground'>
        <span>any log server</span>
        <BrandIcon brand='cloudflare' className='size-3.5' />
        <BrandIcon brand='grafana' className='size-3.5' />
        <BrandIcon brand='datadog' className='size-3.5' />
        <BrandIcon brand='github' className='size-3.5' />
      </div>
    </Text>
  )
}

/** How many loops the picture lists before it counts the rest. */
const MAX_BARS = 6

/** Mission Control after the run: the flow's loops, all done, the first few listed and the rest counted. */
function LoopBars() {
  const { flow, loops } = useRecord()
  const bars = flow === 'hot' ? ['vibe'] : Array.from({ length: Math.min(loops, MAX_BARS) }, (_, i) => `loop ${i + 1}`)
  return (
    <Text
      as='div'
      size='2xs'
      family='mono'
      leading='tight'
      className='mt-1.5 grid min-h-0 flex-1 content-start gap-1.5 overflow-y-auto rounded-sm border border-border bg-background p-2'
    >
      <div className='flex justify-between text-muted-foreground'>
        <span>EXECUTION, LIVE</span>
        <span className='text-destructive'>now</span>
      </div>
      {bars.map((label) => (
        <div key={label} className='flex items-center gap-2'>
          <span className='w-10 shrink-0 text-muted-foreground'>{label}</span>
          <div className='h-2 flex-1 rounded-full bg-chart-2' />
          <span className='w-12 shrink-0 truncate text-right text-muted-foreground'>done</span>
        </div>
      ))}
      {loops > MAX_BARS && <span className='text-muted-foreground'>+ {loops - MAX_BARS} more loops</span>}
      <span className='text-muted-foreground'>develop · review · ruling · done</span>
    </Text>
  )
}

function StatRow() {
  return (
    <div className='mt-1.5 grid gap-2'>
      <div className='grid grid-cols-3 gap-2'>
        {improveStats.slice(0, 3).map(({ value, label, hot }) => (
          <div key={label} className='rounded-sm border border-border bg-background p-2'>
            <span
              className={cn(
                'block text-lg font-semibold tabular-nums leading-6',
                hot ? 'text-destructive' : 'text-foreground'
              )}
            >
              {value}
            </span>
            <Text as='span' size='2xs' family='mono' leading='tight' tone='muted' caps className='block'>
              {label}
            </Text>
          </div>
        ))}
      </div>
      <Text as='span' size='2xs' family='mono' leading='tight' tone='muted'>
        WHERE THE TIME GOES
      </Text>
      <div className='flex h-2 overflow-hidden rounded-full'>
        <span className='w-[84%] bg-chart-3' />
        <span className='w-[16%] bg-chart-4' />
      </div>
      <Text as='span' size='xs' tone='muted' className='truncate'>
        {timeSplit.map((s) => `${s.label} ${s.share}%`).join(' · ')} ·{' '}
        {improveConclusions.map((c) => c[0]?.toLowerCase() + c.slice(1)).join(' · ')}
      </Text>
    </div>
  )
}

function ProposalList() {
  return (
    <div className='mt-1.5 grid gap-1.5'>
      {improveProposals.map((p) => (
        <div key={p.title} className='grid rounded-sm border border-border bg-background px-2 py-1.5'>
          <Text as='span' size='xs' weight='semibold' tone='foreground' className='truncate'>
            Project: {p.title[0]?.toLowerCase() + p.title.slice(1)}
          </Text>
          <Text as='span' size='2xs' leading='snug' tone='muted' className='truncate'>
            {p.kind} · {p.text}
          </Text>
        </div>
      ))}
    </div>
  )
}

export function DiagramMock({ mock, tone }: { mock: Mock; tone: DiagramTone }) {
  switch (mock.kind) {
    case 'tasks':
      return <TaskList label={mock.label} tag={mock.tag} items={mock.items} tone={tone} />
    case 'issue':
      return <IssueChip n={mock.n} tag={mock.tag} title={mock.title} tone={tone} />
    case 'chat':
      return <MiniChat />
    case 'events':
      return <EventList />
    case 'loops':
      return <LoopBars />
    case 'stats':
      return <StatRow />
    case 'proposals':
      return <ProposalList />
  }
}
