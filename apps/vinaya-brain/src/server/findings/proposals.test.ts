import { afterEach, describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decideProposal, proposalsFolder } from '@harness/workflow/tools/council/store.ts'
import type { ProposalAnswer, ProposalsAnswer } from '@vinaya/statistics'
import { createStatisticsStore } from '@harness/kernel/telemetry/statistics/store.ts'
import { findingsPlaceOf } from '../repositories.ts'
import { createStatisticsService } from '../statistics/service.ts'
import { createProposalsRoute } from './route.ts'
import { type Checkout, call, checkout, collectElsewhere, daysBefore, propose } from './test-store.ts'

const made: Checkout[] = []
afterEach(() => {
  for (const one of made.splice(0)) one.remove()
})

function setup() {
  const one = checkout()
  made.push(one)
  const statistics = createStatisticsService({
    repositories: [one.repository],
    placeOf: () => one.place,
    env: {},
    fetch: async () => new Response(''),
    now: () => 0
  })
  const route = createProposalsRoute({
    statistics,
    repositories: [one.repository],
    placeOf: (repository) => findingsPlaceOf(repository)
  })
  return { ...one, route }
}

const accept = (runtimeDir: string, id: string) =>
  decideProposal(runtimeDir, id, { decision: 'accepted', name: 'a person', reason: 'yes', date: daysBefore(0) })

describe('the proposals route', () => {
  test('lists those waiting, then those that found no cause, then the decided ones, newest first in each', async () => {
    const { runtimeDir, route } = setup()
    const oldWaiting = propose(runtimeDir, 9, { key: 'a' })
    const newDecided = propose(runtimeDir, 1, { key: 'b' })
    const noCause = propose(runtimeDir, 2, { key: 'c', established: false })
    const newWaiting = propose(runtimeDir, 3, { key: 'd' })
    const oldDecided = propose(runtimeDir, 8, { key: 'e', established: false })
    accept(runtimeDir, newDecided.id)
    accept(runtimeDir, oldDecided.id)
    const answer = (await call(route, '/api/proposals')).json as ProposalsAnswer
    expect(answer.proposals?.map((p) => [p.id, p.group])).toEqual([
      [newWaiting.id, 'waiting'],
      [oldWaiting.id, 'waiting'],
      [noCause.id, 'no-cause'],
      [newDecided.id, 'decided'],
      [oldDecided.id, 'decided']
    ])
    expect(answer.unreadableProposals).toBe(0)
    expect(answer.sources).toEqual([{ source: 'proposals', state: 'read' }])
  })

  test('shows a proposal in both sources once with each decision once, and one only in the store', async () => {
    const { runtimeDir, place, route } = setup()
    const elsewhere = checkout()
    made.push(elsewhere)
    const both = propose(runtimeDir, 2, { key: 'a' })
    const storeOnly = propose(elsewhere.runtimeDir, 1, { key: 'b' })
    await collectElsewhere(place.storeDir, both)
    await collectElsewhere(place.storeDir, storeOnly)
    const decided = accept(runtimeDir, both.id).decisions[0]
    if (!decided) throw new Error('no decision')
    await createStatisticsStore(place.storeDir).putFindingRecord({
      record: 'decision',
      eventId: 'w:d',
      at: decided.date,
      proposalId: both.id,
      ...decided
    })
    const answer = (await call(route, '/api/proposals')).json as ProposalsAnswer
    expect(answer.proposals?.map((p) => [p.id, p.group])).toEqual([
      [storeOnly.id, 'waiting'],
      [both.id, 'decided']
    ])
    const one = (await call(route, `/api/proposals?id=${both.id}`)).json as ProposalAnswer
    expect(one.proposal.decisions).toEqual([decided])
    expect((await call(route, `/api/proposals?id=${storeOnly.id}`)).status).toBe(200)
  })

  test('answers one proposal whole, its markup unchanged as JSON text', async () => {
    const { runtimeDir, route } = setup()
    const cause = '<script>alert("x")</script> & <b>bold</b>'
    const stored = propose(runtimeDir, 1, { key: 'a', cause })
    const reply = await call(route, `/api/proposals?id=${stored.id}`)
    const answer = reply.json as ProposalAnswer
    expect(answer.proposal).toEqual({ ...stored, group: 'waiting', decision: 'open' })
    expect(answer.proposal.cause).toBe(cause)
  })

  test('does not find an unknown id, a malformed one or one holding a path', async () => {
    const { runtimeDir, route } = setup()
    propose(runtimeDir, 1, { key: 'a' })
    for (const id of ['20261207T000000000Z-00000000', 'nope', '../vinaya.config', '..%2F..%2Fetc%2Fpasswd', ''])
      expect((await call(route, `/api/proposals?id=${id}`)).status).toBe(404)
  })

  test('counts a damaged file and answers the others', async () => {
    const { runtimeDir, route } = setup()
    const stored = propose(runtimeDir, 1, { key: 'a' })
    writeFileSync(join(proposalsFolder(runtimeDir), '20261207T000000000Z-ffffffff.json'), 'not json')
    const answer = (await call(route, '/api/proposals')).json as ProposalsAnswer
    expect(answer.proposals?.map((p) => p.id)).toEqual([stored.id])
    expect(answer.unreadableProposals).toBe(1)
  })

  test('answers unknown, never none, when the configuration cannot be read or the folder cannot be listed', async () => {
    const unlisted = setup()
    writeFileSync(proposalsFolder(unlisted.runtimeDir), 'a file where the folder belongs')
    const first = (await call(unlisted.route, '/api/proposals')).json as ProposalsAnswer
    expect(first.proposals).toBeNull()
    expect(first.sources).toEqual([{ source: 'proposals', state: 'not-read', reason: 'the folder cannot be listed' }])

    const broken = setup()
    writeFileSync(join(broken.repoRoot, 'vinaya.config.json'), 'not json')
    const answer = (await call(broken.route, '/api/proposals')).json as ProposalsAnswer
    expect(answer).toEqual({
      repository: 'acme/one',
      proposals: null,
      sources: [{ source: 'proposals', state: 'not-read', reason: 'the configuration cannot be read' }],
      unreadableProposals: null
    })
    expect((await call(broken.route, '/api/proposals?id=nope')).status).toBe(503)
  })
})
