import { createMemoryTracker } from '@harness/kernel/adapters/tracker/memory-tracker'
import { expect, it } from 'bun:test'
import { architectToolHandlers, type ArchitectOperations } from './architect-tools'
import {
  adoptMilestone,
  createMilestone,
  deleteMilestone,
  editMilestone,
  realMilestoneForge,
  type MilestoneForge
} from '@harness/workflow/tools/milestone/milestone-operations'

it('each Architect tool passes input to its library operation and preserves the outcome', async () => {
  const seen: unknown[] = []
  const written = { ok: true as const, written: true as const, number: 7, url: 'https://example.test/7' }
  const adopted = { ok: true as const, written: true as const, target: 'Goal', adopted: [] }
  const deleted = { ok: true as const, deleted: true as const, number: 7 }
  const ops: ArchitectOperations = {
    createMilestone: async (v) => {
      seen.push(v)
      return written
    },
    editMilestone: async (v) => {
      seen.push(v)
      return written
    },
    adoptMilestone: async (v) => {
      seen.push(v)
      return adopted
    },
    deleteMilestone: async (v) => {
      seen.push(v)
      return deleted
    }
  }
  const h = architectToolHandlers(ops)
  expect(await h.milestone_create({ title: 'Goal', body: 'Prose' }, null)).toEqual({ ok: true, result: written })
  expect(await h.milestone_edit({ number: '7', body: 'New prose', validateOnly: true }, null)).toEqual({
    ok: true,
    result: written
  })
  expect(await h.milestone_adopt({ target: 'Goal', slugs: ['slice'] }, null)).toEqual({ ok: true, result: adopted })
  expect(await h.milestone_delete({ number: '7' }, null)).toEqual({ ok: true, result: deleted })
  expect(seen).toEqual([
    { title: 'Goal', body: 'Prose', validateOnly: false },
    { number: '7', body: 'New prose', validateOnly: true },
    { target: 'Goal', slugs: ['slice'], validateOnly: false },
    { number: '7' }
  ])
})

for (const mode of ['missing', 'attached', 'empty'] as const) {
  it(`delete matches the real library for an ${mode} Milestone`, async () => {
    const tracker = createMemoryTracker({ reference: () => '7' })
    if (mode !== 'missing') await tracker.createGroup({ title: 'Goal' })
    const forge: MilestoneForge = {
      ...realMilestoneForge,
      resolveRepo: async () => ({ owner: 'o', repo: 'r' }),
      tracker: async () => tracker,
      readItemCount: async () => (mode === 'attached' ? 2 : 0),
      listItems: async () => ({
        status: 'ok',
        items:
          mode === 'attached'
            ? [
                { number: 11, title: 'Issue', state: 'closed', kind: 'issue' },
                { number: 12, title: 'PR', state: 'open', kind: 'pull request' }
              ]
            : []
      })
    }
    const handlers = architectToolHandlers({
      createMilestone: (v) => createMilestone(v, forge),
      editMilestone: (v) => editMilestone(v, forge),
      adoptMilestone: (v) => adoptMilestone(v, forge),
      deleteMilestone: (v) => deleteMilestone(v, forge)
    })
    const result = await handlers.milestone_delete({ number: '7' }, null)
    if (mode === 'empty') {
      expect(result).toEqual({ ok: true, result: { ok: true, deleted: true, number: 7 } })
      expect(await tracker.getGroup('7')).toBeNull()
      return
    }
    const expected = await deleteMilestone({ number: '7' }, forge)
    if (expected.ok) expect(result).toEqual({ ok: true, result: expected })
    else {
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(JSON.parse(result.error.detail ?? '[]')).toEqual(
          expected.findings.map((e) => ({ check: e.check, message: e.message, recovery: e.agent_recovery_prompt }))
        )
        if (mode === 'attached') {
          expect(result.error.message).toContain('#11 (issue, closed) Issue')
          expect(result.error.message).toContain('#12 (pull request, open) PR')
        } else expect(result.error.message).toContain('does not exist')
      }
    }
    expect(await tracker.getGroup('7')).toEqual(mode === 'missing' ? null : expect.objectContaining({ title: 'Goal' }))
  })
}

it('rejects extra deletion arguments before effects', async () => {
  const result = await architectToolHandlers().milestone_delete({ number: '7', force: true }, null)
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.error.kind).toBe('validation')
})
