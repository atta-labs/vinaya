import { describe, expect, it } from 'bun:test'
import { parse } from 'yaml'
import { installVinayaCheckRegistry } from '../checks/registry'
import { buildInitOps } from './artifacts.js'
import {
  GATE_TRIGGER_EVENT,
  GATE_TRIGGER_NOTE,
  GATE_TRIGGER_WORKFLOW_PATHS,
  type GitHubRead,
  readGateTriggerPolicy,
  readRepositoryIsPublic
} from './gate-trigger-policy.js'

installVinayaCheckRegistry()

type Step = { uses?: string; run?: string; with?: { ref?: string } }
type Workflow = {
  on: Record<string, unknown>
  permissions?: Record<string, string>
  jobs: Record<string, { permissions?: Record<string, string>; steps: Step[] }>
}

const [REVIEW, BODY] = GATE_TRIGGER_WORKFLOW_PATHS

const SHAPES = [
  ['published', null],
  ['vendored', { dir: 'apps/cli', bin: 'apps/cli/dist/index.js' }]
] as const

/** Every workflow file `init` renders, of one shape. */
function renderedWorkflows(selfHost: (typeof SHAPES)[number][1]): Map<string, Workflow> {
  const ops = buildInitOps({
    owner: 'acme',
    repo: 'widget',
    hookDir: '.husky',
    selfHost,
    ciSetup: 'npm ci',
    agents: new Set()
  })
  const files = new Map<string, Workflow>()
  for (const op of ops) {
    if (op.kind === 'create-file' && op.path.startsWith('.github/workflows/')) {
      files.set(op.path, parse(op.content) as Workflow)
    }
  }
  return files
}

describe('the workflow files the printed policy names', () => {
  it.each(SHAPES)('are exactly the rendered files that use the event (%s)', (_shape, selfHost) => {
    const using = [...renderedWorkflows(selfHost)].filter(([, file]) => GATE_TRIGGER_EVENT in file.on)

    expect(using.map(([path]) => path).sort()).toEqual([...GATE_TRIGGER_WORKFLOW_PATHS].sort())
    for (const [, file] of using) expect(Object.keys(file.on)).toEqual([GATE_TRIGGER_EVENT])
  })

  it.each(SHAPES)('check out the default branch only, hold no write right and check out no head (%s)', (_s, host) => {
    const files = renderedWorkflows(host)
    for (const path of GATE_TRIGGER_WORKFLOW_PATHS) {
      const file = files.get(path) as Workflow
      expect(Object.values(file.permissions ?? {})).not.toContain('write')
      for (const job of Object.values(file.jobs)) {
        expect(job.permissions).toBeDefined()
        expect(Object.values(job.permissions ?? {}).filter((right) => right !== 'read')).toEqual([])
        for (const step of job.steps) {
          if (step.uses?.startsWith('actions/checkout@')) {
            expect(step.with?.ref).toBe('${{ github.event.repository.default_branch }}')
          }
          expect(step.run ?? '').not.toMatch(
            /\bgit (checkout|switch|reset|restore|merge|worktree|pull)(?![-\w])|gh pr checkout/
          )
        }
      }
    }
  })
})

describe('the printed command', () => {
  it('sends a policy for those two files and that one event', () => {
    expect(GATE_TRIGGER_NOTE).toContain('gh api -X POST repos/{owner}/{repo}/actions/policies --input - <<<')
    const body = JSON.parse(GATE_TRIGGER_NOTE.match(/<<<'(\{[\s\S]*?\})'\n/)?.[1] ?? 'null')

    expect(body).toEqual({
      name: 'Vinaya review gate',
      enforcement: 'active',
      conditions: {
        workflow_path: {
          include: ['.github/workflows/vinaya-review.yml', '.github/workflows/vinaya-body-checks.yml'],
          exclude: []
        }
      },
      rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }]
    })
  })
})

type Policy = { enforcement: string; conditions?: unknown; rules: unknown[] }

function policy(
  include: string[] | null,
  { exclude = [] as string[], events = [GATE_TRIGGER_EVENT], enforcement = 'active' } = {}
): Policy {
  return {
    enforcement,
    ...(include ? { conditions: { workflow_path: { include, exclude } } } : {}),
    rules: [{ type: 'restrict_action_events', parameters: { allowed_events: events } }]
  }
}

/** A forge holding these policies: the list answers without conditions and rules, as GitHub's does. */
function forge(policies: Policy[]): GitHubRead {
  return async (path) => {
    const id = /\/actions\/policies\/(\d+)$/.exec(path)?.[1]
    if (id) return policies[Number(id)]
    return {
      total_count: policies.length,
      policies: policies.map(({ enforcement }, index) => ({ id: index, enforcement }))
    }
  }
}

const reading = (...policies: Policy[]) => readGateTriggerPolicy(forge(policies), 'acme', 'widget')

describe('reading the policies', () => {
  it('allows a policy on both files, on `~ALL`, or with no condition', async () => {
    expect(await reading(policy([REVIEW, BODY]))).toBe('allowed')
    expect(await reading(policy(['~ALL']))).toBe('allowed')
    expect(await reading(policy(null))).toBe('allowed')
    expect(await reading(policy([REVIEW]), policy([BODY]))).toBe('allowed')
  })

  it('blocks with no policy, a disabled one, or one with no event rule', async () => {
    expect(await reading()).toBe('blocked')
    expect(await reading(policy([REVIEW, BODY], { enforcement: 'disabled' }))).toBe('blocked')
    expect(await reading(policy(['~ALL'], { enforcement: 'evaluate' }))).toBe('blocked')
    expect(await reading({ enforcement: 'active', rules: [{ type: 'require_lockfile' }] })).toBe('blocked')
  })

  it('blocks a policy that covers a single file, excludes a file or covers another file', async () => {
    expect(await reading(policy([REVIEW]))).toBe('blocked')
    expect(await reading(policy(['~ALL'], { exclude: [BODY] }))).toBe('blocked')
    expect(await reading(policy(['.github/workflows/ci.yml']))).toBe('blocked')
  })

  it('blocks when a second policy that counts leaves the event out', async () => {
    expect(await reading(policy([REVIEW, BODY]), policy(['~ALL'], { events: ['push'] }))).toBe('blocked')
  })

  it('cannot check another path pattern, included or excluded', async () => {
    expect(await reading(policy(['.github/workflows/*.yml']))).toBe('unknown')
    expect(await reading(policy(['~ALL'], { exclude: ['**/vinaya-*'] }))).toBe('unknown')
  })

  it('cannot check a refused read of the list or of one policy', async () => {
    const refused: GitHubRead = async () => {
      throw new Error('HTTP 403')
    }
    expect(await readGateTriggerPolicy(refused, 'acme', 'widget')).toBe('unknown')

    const oneRefused: GitHubRead = async (path) => {
      if (path.endsWith('/policies/0')) throw new Error('HTTP 404')
      return forge([policy(['~ALL'])])(path)
    }
    expect(await readGateTriggerPolicy(oneRefused, 'acme', 'widget')).toBe('unknown')
  })

  it('cannot check an answer of another form, or a list cut short', async () => {
    for (const answer of [undefined, 'not json', [], { policies: [] }, { total_count: 2, policies: [] }]) {
      expect(await readGateTriggerPolicy(async () => answer, 'acme', 'widget')).toBe('unknown')
    }
    expect(await reading({ enforcement: 'active' } as Policy)).toBe('unknown')
  })

  it('reads visibility, and never takes a missing answer for private', async () => {
    const visibility = (answer: unknown) => readRepositoryIsPublic(async () => answer, 'acme', 'widget')

    expect(await visibility({ visibility: 'public' })).toBe(true)
    expect(await visibility({ visibility: 'private' })).toBe(false)
    expect(await visibility({ visibility: 'internal' })).toBe(false)
    expect(await visibility(undefined)).toBe('unknown')
  })
})
