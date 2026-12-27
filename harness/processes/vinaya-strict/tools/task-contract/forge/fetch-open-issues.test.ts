import { describe, expect, it, mock } from 'bun:test'

/**
 * `fetchOpenIssuesByLabel`'s "nothing found yet" states — an empty slug
 * list, a slug with no open Issues under its tranche label, and the fail-open
 * contract on a GraphQL error — plus the one batched-query mapping story:
 * each slug's aliased sub-query maps back to its own `ForgeIssue[]`, never
 * another slug's.
 */

const graphqlClient = mock()

mock.module('@octokit/graphql', () => ({
  graphql: { defaults: () => graphqlClient }
}))

const { fetchOpenIssuesByLabel } = await import('./fetch-open-issues')
const { readOpenIssuesByLabel } = await import('./fetch-open-issues')

describe('fetchOpenIssuesByLabel', () => {
  it('returns an empty map without querying when slugs is empty', async () => {
    const result = await fetchOpenIssuesByLabel([], 'acme', 'widgets', 'token')

    expect(result.size).toBe(0)
    expect(graphqlClient).not.toHaveBeenCalled()
  })

  it('maps each aliased sub-query back to its own slug, hyphens folded to underscores', async () => {
    graphqlClient.mockResolvedValueOnce({
      repository: {
        tranche_vinaya_engine_v1: {
          nodes: [{ number: 10, body: 'body a', labels: { nodes: [{ name: 'vinaya/tier:1' }] } }]
        },
        tranche_vinaya_cli_v1: { nodes: [] }
      }
    })

    const result = await fetchOpenIssuesByLabel(['vinaya-engine-v1', 'vinaya-cli-v1'], 'acme', 'widgets', 'token')

    expect(result.get('vinaya-engine-v1')).toEqual([{ number: 10, body: 'body a', labels: ['vinaya/tier:1'] }])
    expect(result.get('vinaya-cli-v1')).toEqual([])
  })

  it('defaults a null body to an empty string and missing labels to an empty array', async () => {
    graphqlClient.mockResolvedValueOnce({
      repository: {
        tranche_vinaya_engine_v1: { nodes: [{ number: 11, body: null, labels: null }] }
      }
    })

    const result = await fetchOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token')

    expect(result.get('vinaya-engine-v1')).toEqual([{ number: 11, body: '', labels: [] }])
  })

  it('returns an empty map when the query errors — fail-open, never throws', async () => {
    graphqlClient.mockRejectedValueOnce(new Error('502 Bad Gateway'))

    const result = await fetchOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token')

    expect(result.size).toBe(0)
  })

  it('returns an empty map when the repository is not visible to the token', async () => {
    graphqlClient.mockResolvedValueOnce({ repository: null })

    const result = await fetchOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token')

    expect(result.size).toBe(0)
  })
})

describe('readOpenIssuesByLabel — a failed read is reported apart from a read that found none', () => {
  it('reports a request that throws as a failed read with the error message as its reason', async () => {
    graphqlClient.mockRejectedValueOnce(new TypeError('fetch failed'))

    const read = await readOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token')

    expect(read).toEqual({ ok: false, reason: 'fetch failed' })
  })

  it('reports a gateway error and a refused token each as a failed read with its reason', async () => {
    graphqlClient.mockRejectedValueOnce(new Error('502 Bad Gateway'))
    graphqlClient.mockRejectedValueOnce(new Error('Bad credentials'))

    const gateway = await readOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token')
    const unauthorized = await readOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token')

    expect(gateway).toEqual({ ok: false, reason: '502 Bad Gateway' })
    expect(unauthorized).toEqual({ ok: false, reason: 'Bad credentials' })
  })

  it('reports a repository the token cannot see as a failed read naming the repository', async () => {
    graphqlClient.mockResolvedValueOnce({ repository: null })

    const read = await readOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token')

    expect(read).toEqual({ ok: false, reason: 'the repository acme/widgets is not visible to the token' })
  })

  it('reports a read that found no Issue as a success with an empty list', async () => {
    graphqlClient.mockResolvedValueOnce({ repository: { tranche_vinaya_engine_v1: { nodes: [] } } })

    const read = await readOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token')

    expect(read.ok).toBe(true)
    expect(read.ok ? read.issues.get('vinaya-engine-v1') : undefined).toEqual([])
  })

  it('leaves the reason out when the error message holds the token', async () => {
    const token = 'fixture-token-value-123'
    graphqlClient.mockRejectedValueOnce(new Error(`request with authorization bearer ${token} refused`))

    const read = await readOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', token)

    expect(read).toEqual({ ok: false, reason: null })
    expect(JSON.stringify(read)).not.toContain(token)
  })
})

describe('readOpenIssuesByLabel — says that no answer came only when none did', () => {
  /** What `@octokit/request` throws for a `fetch` that failed: status 500, the transport error as its `cause`. */
  const requestError = (cause: unknown) => Object.assign(new Error('read failed'), { status: 500, cause })
  const read = () => readOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token')

  it('reports no answer came for a connection code on the cause, with no host name', async () => {
    graphqlClient.mockRejectedValueOnce(requestError(Object.assign(new Error('reset'), { code: 'ECONNRESET' })))

    expect(await read()).toEqual({ ok: false, reason: 'read failed', noResponse: true })
  })

  it('does not report that no answer came for a server error, a bad token or a repository out of sight', async () => {
    graphqlClient.mockRejectedValueOnce(Object.assign(new Error('502 Bad Gateway'), { status: 502 }))
    graphqlClient.mockRejectedValueOnce(Object.assign(new Error('Bad credentials'), { status: 401 }))
    graphqlClient.mockResolvedValueOnce({ repository: null })

    for (const outcome of [await read(), await read(), await read()]) {
      expect(outcome.ok).toBe(false)
      expect('noResponse' in outcome).toBe(false)
    }
  })
})

describe('fetchOpenIssuesByLabel — the failure callback beside the empty map', () => {
  it('calls the callback with the reason and still returns an empty map on a failed read', async () => {
    graphqlClient.mockRejectedValueOnce(new Error('502 Bad Gateway'))
    const reasons: Array<string | null> = []

    const result = await fetchOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token', (reason) => {
      reasons.push(reason)
    })

    expect(result.size).toBe(0)
    expect(reasons).toEqual(['502 Bad Gateway'])
  })

  it('never calls the callback on a read that succeeded and found none', async () => {
    graphqlClient.mockResolvedValueOnce({ repository: { tranche_vinaya_engine_v1: { nodes: [] } } })
    const reasons: Array<string | null> = []

    const result = await fetchOpenIssuesByLabel(['vinaya-engine-v1'], 'acme', 'widgets', 'token', (reason) => {
      reasons.push(reason)
    })

    expect(result.get('vinaya-engine-v1')).toEqual([])
    expect(reasons).toEqual([])
  })
})
