import type { FlowKey, Tone } from '../types'

/** A Log event, named as the real families name them: `family.event`. */
type LogEvent = { name: string; detail: string; tone: Tone }

/** What a finished run of a flow leaves, as the diagram's Log and Mission Control cards show it. */
type FlowRecord = {
  /** Its loops, one to a task; a vibe issue has none, only its own run. */
  loops: number
  /** How many events the Log holds, and the last of them, oldest first. */
  events: number
  last: readonly LogEvent[]
}

export const FLOW_RECORDS: Record<FlowKey, FlowRecord> = {
  feature: {
    loops: 52,
    events: 678,
    last: [
      { name: 'dev_review_loop.verdicts_read', detail: 'APPROVE · APPROVE', tone: 'exec' },
      { name: 'dev_review_loop.round_ended', detail: 'outcome=green', tone: 'exec' },
      { name: 'forge_write.written', detail: 'op=pr.merge', tone: 'exec' },
      { name: 'forge_write.written', detail: 'op=archive · task_closed', tone: 'retro' }
    ]
  },
  medium: {
    loops: 12,
    events: 53,
    last: [
      { name: 'forge_write.written', detail: 'op=merge · #521 → integration/gift-cards', tone: 'think' },
      { name: 'forge_write.written', detail: 'op=merge · #522 → integration/gift-cards', tone: 'think' },
      { name: 'forge_write.written', detail: 'op=merge · #523 → integration/gift-cards', tone: 'think' },
      { name: 'forge_write.written', detail: 'op=merge · integration/gift-cards → main', tone: 'think' }
    ]
  },
  backlog: {
    loops: 1,
    events: 14,
    last: [
      { name: 'dev_review_loop.round_ended', detail: 'outcome=green', tone: 'exec' },
      { name: 'forge_write.written', detail: 'op=pr.merge', tone: 'exec' },
      { name: 'forge_write.written', detail: 'op=archive · task_closed', tone: 'retro' },
      { name: 'forge_write.written', detail: 'op=issue.create · #1001', tone: 'think' }
    ]
  },
  hot: {
    loops: 0,
    events: 6,
    last: [
      { name: 'change.opened', detail: '#1472', tone: 'hot' },
      { name: 'agent.sent', detail: 'reviewer ×2 · workflow=vibe', tone: 'hot' },
      { name: 'review.verdicts', detail: 'code=approve security=pass', tone: 'think' },
      { name: 'change.merged', detail: '#1472', tone: 'think' }
    ]
  }
}
