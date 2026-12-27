import { describe, expect, test } from 'bun:test'
import { codexKeychainAccount } from '@harness/kernel/adapters/agents/codex/auth.js'
import {
  detectSignInRefusal,
  SIGN_IN_COMMANDS,
  type SignInAgainSources,
  signedInAgain,
  signInAgentFromDetail,
  signInPauseDetail
} from '../../loops/dev-review/driver/sign-in-refusal'

const AGENTS = ['claude', 'codex'] as const
type Agent = (typeof AGENTS)[number]

const lines = (...records: unknown[]): string => records.map((record) => JSON.stringify(record)).join('\n')

const WORDS = 'Please sign in again. 401 Unauthorized. authentication_failed'

/** The signed-out launch each agent prints. Codex's wording was read from the program's text, not a live run. */
const refusal = (agent: Agent): string =>
  agent === 'claude'
    ? lines(
        { type: 'system', session_id: 's' },
        {
          type: 'assistant',
          error: 'authentication_failed',
          is_api_error_message: true,
          message: { model: '<synthetic>', content: [{ type: 'text', text: 'Not logged in' }] }
        },
        { type: 'result', subtype: 'success', is_error: true }
      )
    : lines(
        { type: 'thread.started', thread_id: 't' },
        { type: 'error', message: 'Your session ended. Please sign in again.' },
        { type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }
      )

/** The same words printed by the agent or a tool, in a launch that failed for another reason. */
const agentText = (agent: Agent): string =>
  agent === 'claude'
    ? lines(
        { type: 'assistant', message: { content: [{ type: 'text', text: WORDS }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', content: refusal('claude') }] } },
        { type: 'result', is_error: true, result: WORDS }
      )
    : lines(
        { type: 'item.completed', item: { type: 'agent_message', text: WORDS } },
        { type: 'item.completed', item: { type: 'command_execution', aggregated_output: refusal('codex') } },
        { type: 'turn.failed', error: { message: 'stream disconnected' } }
      )

/** A refusal a later successful turn follows. */
const recovered = (agent: Agent): string =>
  `${refusal(agent)}\n${
    agent === 'claude' ? lines({ type: 'result', is_error: false }) : lines({ type: 'turn.completed' })
  }`

const usageLimited = (agent: Agent): string =>
  agent === 'claude'
    ? lines(
        { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', isUsingOverage: false, resetsAt: 2_000 } },
        { type: 'assistant', error: 'authentication_failed' },
        { type: 'result', is_error: true }
      )
    : lines(
        { type: 'error', message: "You've hit your usage limit. Please sign in again." },
        { type: 'turn.failed', error: { message: "You've hit your usage limit." } }
      )

describe('reading a refused sign-in', () => {
  for (const agent of AGENTS) {
    test(`${agent}: a refusal is recognised`, () => {
      expect(detectSignInRefusal(agent, refusal(agent), 1)).toBe(true)
    })

    test(`${agent}: the same words in an agent's or a tool's text are not a refusal`, () => {
      expect(detectSignInRefusal(agent, agentText(agent), 1)).toBe(false)
    })

    test(`${agent}: a launch that ended well is not a refusal`, () => {
      expect(detectSignInRefusal(agent, recovered(agent), 0)).toBe(false)
    })

    test(`${agent}: a usage limit in the same output wins`, () => {
      expect(detectSignInRefusal(agent, usageLimited(agent), 1)).toBe(false)
    })

    test(`${agent}: the exit code alone is not a refusal`, () => {
      expect(detectSignInRefusal(agent, '', 1)).toBe(false)
    })

    test(`${agent}: the detail names the agent, its sign-in command and the automatic resume`, () => {
      const detail = signInPauseDetail(agent)
      expect(detail).toContain(`${agent} is signed out on this machine`)
      expect(detail).toContain(`\`${SIGN_IN_COMMANDS[agent]}\``)
      expect(detail).toContain('goes on by itself')
      expect(signInAgentFromDetail(detail)).toBe(agent)
    })
  }

  test('a detail of another pause names no agent', () => {
    expect(signInAgentFromDetail("Usage limit: claude's usage limit was reached")).toBeNull()
    expect(signInAgentFromDetail(undefined)).toBeNull()
  })
})

const PAUSED_AT = '2026-12-26T12:00:00.500Z'
const BEFORE = Date.parse('2026-11-27T08:00:00Z')
const AFTER = Date.parse('2026-12-26T13:00:00Z')

const mdat = (at: number): string => {
  const stamp = new Date(at).toISOString().replace(/[-:T]/g, '').slice(0, 14)
  return `keychain: "login.keychain-db"\nattributes:\n    "acct"<blob>="secret-account-name"\n    "mdat"<timedate>=0x3230  "${stamp}Z\\000"\n`
}

interface Host {
  status?: number | null
  fileAt?: number | null
  /** Keychain entries by account: the change time of each. */
  entries?: Record<string, number>
  /** The entry an ask with no account would answer with. */
  unnamed?: number
  throws?: boolean
}

function host(change: Host = {}) {
  const calls: string[][] = []
  const sources: SignInAgainSources = {
    env: { USER: 'me', CODEX_HOME: '/nowhere/codex', CLAUDE_CONFIG_DIR: '/nowhere/claude' },
    home: '/nowhere',
    platform: 'darwin',
    run: (file, args) => {
      calls.push([file, ...args])
      if (file !== '/usr/bin/security') {
        if (change.throws) throw new Error('secret-account-name timed out')
        return { status: change.status === undefined ? 0 : change.status, stdout: 'secret-account-name' }
      }
      const at = args.indexOf('-a')
      const found = at < 0 ? change.unnamed : change.entries?.[args[at + 1] as string]
      return found === undefined ? { status: 44, stdout: '' } : { status: 0, stdout: mdat(found) }
    },
    modifiedMs: () => change.fileAt ?? null
  }
  return { sources, calls }
}

describe('signed in again', () => {
  for (const agent of AGENTS) {
    test(`${agent}: counts only when the status command exits with 0 and the login changed after the pause`, () => {
      expect(signedInAgain(agent, PAUSED_AT, host({ fileAt: AFTER }).sources)).toBe(true)
      expect(signedInAgain(agent, PAUSED_AT, host({ fileAt: BEFORE }).sources)).toBe(false)
      expect(signedInAgain(agent, PAUSED_AT, host({ fileAt: AFTER, status: 1 }).sources)).toBe(false)
      expect(signedInAgain(agent, PAUSED_AT, host({}).sources)).toBe(false)
    })

    test(`${agent}: a failed or late command counts as signed out`, () => {
      expect(signedInAgain(agent, PAUSED_AT, host({ fileAt: AFTER, status: null }).sources)).toBe(false)
      expect(signedInAgain(agent, PAUSED_AT, host({ fileAt: AFTER, throws: true }).sources)).toBe(false)
    })

    test(`${agent}: the newest of the file and the Keychain entry counts`, () => {
      const account = agent === 'claude' ? 'me' : codexKeychainAccount('/nowhere/codex')
      const { sources } = host({ fileAt: BEFORE, entries: { [account]: AFTER } })
      expect(signedInAgain(agent, PAUSED_AT, sources)).toBe(true)
    })

    test(`${agent}: asks for the status with the agent's own command`, () => {
      const { sources, calls } = host({ fileAt: AFTER })
      signedInAgain(agent, PAUSED_AT, sources)
      expect(calls.at(-1)).toEqual(agent === 'claude' ? ['claude', 'auth', 'status'] : ['codex', 'login', 'status'])
    })
  }

  test('of two Keychain entries with one service name, the one of the account counts', () => {
    const stale = host({ unnamed: BEFORE, entries: { me: AFTER, other: BEFORE } })
    expect(signedInAgain('claude', PAUSED_AT, stale.sources)).toBe(true)
    const others = host({ unnamed: AFTER, entries: { me: BEFORE, other: AFTER } })
    expect(signedInAgain('claude', PAUSED_AT, others.sources)).toBe(false)
  })

  test('the recorded command arguments hold neither -w nor -g', () => {
    for (const agent of AGENTS) {
      const account = agent === 'claude' ? 'me' : codexKeychainAccount('/nowhere/codex')
      const { sources, calls } = host({ entries: { [account]: AFTER } })
      signedInAgain(agent, PAUSED_AT, sources)
      expect(calls.some((call) => call[0] === '/usr/bin/security')).toBe(true)
      expect(calls.flat()).not.toContain('-w')
      expect(calls.flat()).not.toContain('-g')
    }
  })

  test('an account name in the command output appears in no returned value or line', () => {
    const written: string[] = []
    const real = { log: console.log, error: console.error }
    console.log = console.error = (...parts: unknown[]) => void written.push(parts.join(' '))
    try {
      const answers = [
        signedInAgain('claude', PAUSED_AT, host({ entries: { me: AFTER } }).sources),
        signedInAgain('claude', PAUSED_AT, host({ fileAt: AFTER, throws: true }).sources),
        signInPauseDetail('claude')
      ]
      expect(JSON.stringify(answers) + written.join('\n')).not.toContain('secret-account-name')
    } finally {
      console.log = real.log
      console.error = real.error
    }
  })
})
