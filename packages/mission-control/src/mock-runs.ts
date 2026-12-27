/**
 * The demo's runs: made-up tasks, each told once as a script of rounds. The mock engine (`mock.ts`) plays them on the
 * Mission Control board, and Studio's demo-statistics script writes the same runs as a Log and has the real Statistics
 * answer over it, so the two pictures hold the same tasks, rounds, findings, checks and times. No clock and no
 * randomness: everything a run does, and when, follows from its script.
 */

export type MockSeat = 'developer' | 'code-reviewer' | 'security'
export type MockReviewer = Exclude<MockSeat, 'developer'>

/** One finding a reviewer reports: how bad, where, and what is wrong. A critical or major one blocks the merge. */
export type MockFinding = readonly [severity: 'critical' | 'major' | 'minor' | 'nit', place: string, words: string]

/** What one round of a run does. A round no reviewer blocks is green, and ends the run. */
export type MockRound = {
  /** The files it edits, read first. */
  readonly files: readonly string[]
  /** The confidence the developer states with its push; absent when it states none. */
  readonly confidence?: number
  /** The check that fails before the developer's fix, and what it said. */
  readonly fails?: readonly [check: string, words: string]
  readonly code?: readonly MockFinding[]
  readonly security?: readonly MockFinding[]
  /** The seat whose turn records no token count, so the screens show one as unknown. */
  readonly uncounted?: MockSeat
  /** Ends the round waiting on a person: who asked, the question, the decision, and how long the answer took (s). */
  readonly ruling?: {
    readonly by: MockReviewer
    readonly ask: string
    readonly decision: string
    readonly waits: number
  }
  /** After the round the loop pauses itself for this long (s), and goes on by itself. */
  readonly selfPause?: number
}

export type MockRun = {
  readonly task: number
  readonly title: string
  readonly milestone: string
  readonly group: string
  /** The developer's model. */
  readonly model: string
  readonly machine: 'mac' | 'linux'
  readonly sources: readonly string[]
  /** The test file its checks run. */
  readonly test: string
  readonly roundLimit: number
  /** How slowly it works: every length is multiplied by it. */
  readonly pace: number
  readonly rounds: readonly MockRound[]
  /**
   * How it ends: merged some time after it is ready (s), left ready for a person, stopped by itself at its round limit,
   * or gone silent in the middle of its last round.
   */
  readonly end: { readonly merged: number } | 'ready' | 'stopped' | 'silent'
}

// ---------------------------------------------------------------------------
// When each thing happens

/** One tool step of an agent, in seconds from the run's start. */
export type MockStep = {
  readonly seat: MockSeat
  readonly kind:
    | 'reading'
    | 'searching'
    | 'editing'
    | 'type-checking'
    | 'running'
    | 'running tests'
    | 'running git'
    | 'reporting'
  readonly target: string
  readonly from: number
  readonly to: number
  readonly failed?: boolean
  /** A second line under the step: what a failed check said, or what a finding is. */
  readonly detail?: string
  /** Whether it reports a finding that blocks the merge. */
  readonly blocking?: boolean
}

/** One round with every moment in it, in seconds from the run's start. */
export type MockRoundTimes = {
  readonly n: number
  readonly round: MockRound
  readonly from: number
  readonly sent: number
  readonly steps: readonly MockStep[]
  /** When a check failed before the push; the developer fixes it in the same turn. */
  readonly failedAt: number | null
  readonly pushed: number
  readonly checked: number
  readonly reviewFrom: number
  readonly codeTo: number
  readonly securityTo: number
  readonly to: number
  /** When the wait after it ended: a person's ruling, or the loop's own pause. */
  readonly resumedAt: number | null
  readonly outcome: 'green' | 'changes_requested' | 'escalated'
}

export type MockTimes = {
  readonly rounds: readonly MockRoundTimes[]
  /** When its last sign came, for a run that goes silent. */
  readonly silentFrom: number | null
  readonly readyAt: number | null
  readonly mergedAt: number | null
  readonly stoppedAt: number | null
  /** The last moment of its story. */
  readonly to: number
}

/** A steady number from 0 to 1 for a run, a round and a purpose: variety with no randomness. */
export function mockVariety(task: number, n: number, purpose: number): number {
  const x = Math.sin(task * 12.9898 + n * 78.233 + purpose * 37.719) * 43758.5453
  return x - Math.floor(x)
}

export const mockBlocks = ([severity]: MockFinding): boolean => severity === 'critical' || severity === 'major'

/** How long a step of each kind takes at most, in seconds; a crowded turn makes it shorter. */
const STEP_SECONDS: Record<MockStep['kind'], number> = {
  reading: 1.6,
  searching: 1.1,
  editing: 4.2,
  'type-checking': 12.4,
  running: 5.6,
  'running tests': 16.8,
  'running git': 0.4,
  reporting: 0.3
}

type Step = Omit<MockStep, 'seat' | 'from' | 'to'>

/** Lays an agent's steps out evenly over its turn, each as long as its kind takes. */
function laidOut(seat: MockSeat, steps: readonly Step[], from: number, to: number, task: number): MockStep[] {
  const room = (to - from) / steps.length
  return steps.map((step, i) => {
    const at = from + i * room
    const takes = Math.min(room * 0.85, STEP_SECONDS[step.kind] * (0.7 + 0.6 * mockVariety(task, i, 5)))
    return { ...step, seat, from: at, to: at + takes }
  })
}

function developerSteps(run: MockRun, round: MockRound, n: number, from: number, to: number): MockStep[] {
  const [first = run.test, ...rest] = round.files
  const steps: Step[] = [
    { kind: 'reading', target: n === 1 ? (run.sources[0] ?? first) : 'the findings of the last round' },
    { kind: 'reading', target: first },
    {
      kind: 'searching',
      target:
        first
          .split('/')
          .at(-1)
          ?.replace(/\.\w+$/, '') ?? first
    },
    { kind: 'editing', target: first },
    ...rest.flatMap((file): Step[] => [
      { kind: 'reading', target: file },
      { kind: 'editing', target: file }
    ]),
    { kind: 'editing', target: run.test }
  ]
  const types: Step = { kind: 'type-checking', target: 'bun run typecheck' }
  const tests: Step = { kind: 'running tests', target: `bun test ${run.test}` }
  const [check, words] = round.fails ?? []
  // The step of the check that fails: fixed and run again before the rest go on.
  const failing: Step | null =
    check === undefined
      ? null
      : check === 'type check'
        ? types
        : check === 'unit tests'
          ? tests
          : { kind: 'running', target: check === 'lint' ? 'bun run lint' : 'bun run docs:check' }
  const checks = failing === types || failing === tests || failing === null ? [types, tests] : [types, failing, tests]
  for (const step of checks)
    steps.push(
      ...(step === failing
        ? [{ ...step, failed: true, detail: words }, { kind: 'editing', target: first } as const]
        : []),
      step
    )
  steps.push({ kind: 'reporting', target: `round ${n}${round.confidence ? ` (confidence ${round.confidence})` : ''}` })
  return laidOut('developer', steps, from, to, run.task + n)
}

function reviewerSteps(run: MockRun, round: MockRound, seat: MockReviewer, from: number, to: number): MockStep[] {
  const findings = (seat === 'security' ? round.security : round.code) ?? []
  const steps: Step[] = [
    { kind: 'running git', target: 'diff origin/main...HEAD' },
    ...round.files.map((file): Step => ({ kind: 'reading', target: file })),
    seat === 'security'
      ? { kind: 'searching', target: 'callers that skip the permission check' }
      : { kind: 'running tests', target: `bun test ${run.test}` },
    { kind: 'reading', target: run.test },
    ...findings.map(
      (finding): Step => ({
        kind: 'reporting',
        target: `a ${finding[0]} finding at ${finding[1]}`,
        detail: finding[2],
        blocking: mockBlocks(finding)
      })
    ),
    { kind: 'reporting', target: findings.some(mockBlocks) ? 'changes requested' : 'an approval' }
  ]
  return laidOut(seat, steps, from, to, run.task + (seat === 'security' ? 1 : 2))
}

/** A silent run is presumed dead after ten minutes; the board shows it so for this long after. */
const DEAD_SHOWS = 160

/** Every moment of a run, worked out from its script. */
export function mockTimes(run: MockRun): MockTimes {
  const rounds: MockRoundTimes[] = []
  let at = 0
  let silentFrom: number | null = null
  const slow = (seconds: number) => seconds * run.pace
  run.rounds.forEach((round, index) => {
    const n = index + 1
    const vary = (purpose: number) => 0.85 + 0.3 * mockVariety(run.task, n, purpose)
    const from = at
    const sent = from + 3
    const pushed = sent + slow((62 + 11 * round.files.length + (round.fails ? 26 : 0)) * vary(1))
    const checked = pushed + slow(9 * vary(2))
    const reviewFrom = checked + 3
    const securityTo = reviewFrom + slow((44 + 5 * round.files.length) * vary(3))
    const codeTo = reviewFrom + slow((60 + 6 * round.files.length) * vary(4))
    const to = Math.max(securityTo, codeTo) + 3
    const silent = run.end === 'silent' && n === run.rounds.length
    const developer = developerSteps(run, round, n, sent + 2, pushed - 1)
    const failed = developer.find((step) => step.failed)
    const wait = round.ruling?.waits ?? round.selfPause ?? null
    const blocked = [...(round.code ?? []), ...(round.security ?? [])].some(mockBlocks)
    const cut = silent ? sent + (pushed - sent) * 0.45 : Number.POSITIVE_INFINITY
    if (silent) silentFrom = cut
    rounds.push({
      n,
      round,
      from,
      sent,
      steps: [
        ...developer,
        ...reviewerSteps(run, round, 'security', reviewFrom + 1, securityTo - 1),
        ...reviewerSteps(run, round, 'code-reviewer', reviewFrom + 2, codeTo - 1)
      ].filter((step) => step.to < cut),
      failedAt: failed ? failed.to : null,
      pushed,
      checked,
      reviewFrom,
      codeTo,
      securityTo,
      to,
      resumedAt: wait === null ? null : to + wait,
      outcome: round.ruling ? 'escalated' : blocked ? 'changes_requested' : 'green'
    })
    at = (wait === null ? to : to + wait) + 2
  })
  const last = rounds.at(-1)
  const end = last?.to ?? 0
  const readyAt = run.end === 'silent' || run.end === 'stopped' ? null : end + 2
  const mergedAt = typeof run.end === 'object' && readyAt !== null ? readyAt + run.end.merged : null
  const stoppedAt = run.end === 'stopped' ? end + 2 : null
  return {
    rounds,
    silentFrom,
    readyAt,
    mergedAt,
    stoppedAt,
    to: silentFrom !== null ? silentFrom + 600 + DEAD_SHOWS : (mergedAt ?? readyAt ?? stoppedAt ?? end)
  }
}

/** The tokens one seat's turn used, the figures both the task's page and the demo Log give. */
export function mockTokens(
  run: MockRun,
  round: MockRound,
  n: number,
  seat: MockSeat
): { input: number; output: number; cached: number } {
  const size = (seat === 'developer' ? 1 : seat === 'security' ? 0.32 : 0.45) * (n === 1 ? 1.6 : 1)
  const work = size * (0.7 + 0.18 * round.files.length + (round.fails ? 0.25 : 0)) * run.pace
  const vary = (purpose: number) => 0.8 + 0.4 * mockVariety(run.task + n, seat.length, purpose)
  return {
    input: Math.round(86_300 * work * vary(6)),
    output: Math.round(9_140 * work * vary(7)),
    cached: Math.round(612_000 * work * vary(8))
  }
}

// ---------------------------------------------------------------------------
// The runs

const SONNET = 'claude-sonnet-5-5'
const OPUS = 'claude-opus-5-5'
const TERRA = 'gpt-6.1-terra'

const DELIVERY = {
  milestone: 'Reliable delivery',
  group: 'webhooks-v2',
  sources: ['docs/specs/webhooks.md', 'docs/specs/log-delivery.md']
}
const ACCESS = {
  milestone: 'Access control',
  group: 'access-v1',
  sources: ['docs/specs/roles.md', 'docs/security/sessions.md', 'docs/specs/audit-log.md']
}
const BILLING = {
  milestone: 'Billing safety',
  group: 'billing-v3',
  sources: ['docs/specs/billing.md', 'docs/specs/ledger.md']
}
const PUBLIC_API = {
  milestone: 'Public API',
  group: 'api-limits-v1',
  sources: ['docs/specs/public-api.md', 'docs/specs/rate-limits.md']
}
const BOARD = {
  milestone: 'Mission Control',
  group: 'studio-canvas-v1',
  sources: [
    'apps/vinaya-studio/specs/mission-control.md',
    'apps/vinaya-studio/specs/studio.md',
    'docs/design/terminal.md'
  ]
}
const STATISTICS = {
  milestone: 'Statistics',
  group: 'statistics-otel-v1',
  sources: ['apps/vinaya-studio/specs/statistics.md', 'docs/specs/run-summaries.md']
}
const PLATFORM = {
  milestone: 'Platform speed',
  group: 'platform-v1',
  sources: ['docs/specs/storage.md', 'docs/runbooks/migrations.md']
}

/** The demo's runs by task number. */
const RUNS = {
  2597: {
    ...DELIVERY,
    task: 2597,
    title: 'Webhook retries with backoff',
    model: TERRA,
    machine: 'linux',
    test: 'packages/webhooks/src/deliver.test.ts',
    roundLimit: 6,
    pace: 1.45,
    end: { merged: 100 },
    rounds: [
      {
        files: [
          'packages/webhooks/src/deliver.ts',
          'packages/webhooks/src/backoff.ts',
          'packages/webhooks/src/queue.ts'
        ],
        confidence: 64,
        fails: ['unit tests', 'expected the 3rd attempt after 40s, received it after 10s'],
        code: [
          ['major', 'packages/webhooks/src/backoff.ts:41', 'The delay restarts at zero when the worker restarts.'],
          ['minor', 'packages/webhooks/src/queue.ts:88', 'The attempt count is read twice in one transaction.']
        ],
        security: [
          ['nit', 'packages/webhooks/src/deliver.ts:17', 'The signing header name is spelled out in two places.']
        ]
      },
      {
        files: ['packages/webhooks/src/backoff.ts', 'packages/webhooks/src/schema.sql'],
        confidence: 71,
        code: [
          [
            'major',
            'packages/webhooks/src/schema.sql:12',
            'Existing rows have no next_attempt_at, so they never retry.'
          ]
        ],
        security: [['major', 'packages/webhooks/src/deliver.ts:63', 'A redirect is followed to a private address.']]
      },
      {
        files: [
          'packages/webhooks/src/deliver.ts',
          'packages/webhooks/src/schema.sql',
          'packages/webhooks/src/address.ts'
        ],
        confidence: 78,
        fails: ['type check', "Property 'nextAttemptAt' is missing in type 'Delivery'"],
        code: [['minor', 'packages/webhooks/src/address.ts:29', 'IPv6 loopback has no test.']],
        security: [
          ['major', 'packages/webhooks/src/address.ts:22', 'The address is checked before DNS resolves it, not after.']
        ]
      },
      {
        files: ['packages/webhooks/src/address.ts', 'packages/webhooks/src/deliver.ts'],
        confidence: 84,
        code: [
          ['major', 'packages/webhooks/src/deliver.ts:96', 'A timeout is counted as a success in the delivery log.']
        ],
        security: []
      },
      {
        files: ['packages/webhooks/src/deliver.ts', 'packages/webhooks/src/metrics.ts'],
        confidence: 93,
        code: [['nit', 'packages/webhooks/src/metrics.ts:8', 'The histogram could name its unit.']]
      }
    ]
  },
  2611: {
    ...ACCESS,
    task: 2611,
    title: 'Audit log for role changes',
    model: SONNET,
    machine: 'mac',
    test: 'apps/api/src/roles/audit.test.ts',
    roundLimit: 6,
    pace: 1.2,
    end: { merged: 70 },
    rounds: [
      {
        files: ['apps/api/src/roles/update-role.ts', 'apps/api/src/roles/audit.ts', 'apps/api/src/db/schema.ts'],
        confidence: 72,
        code: [
          ['major', 'apps/api/src/roles/audit.ts:34', 'The record is written after the response, so a crash loses it.']
        ],
        security: [['minor', 'apps/api/src/roles/audit.ts:19', 'The actor is stored by email; the id does not change.']]
      },
      {
        files: ['apps/api/src/roles/audit.ts', 'apps/api/src/db/transaction.ts'],
        confidence: 80,
        fails: ['unit tests', 'expected 1 audit row after a rolled-back update, found 2'],
        code: [['minor', 'apps/api/src/db/transaction.ts:51', 'The retry comment no longer matches the code.']],
        security: [['major', 'apps/api/src/roles/audit.ts:58', 'A workspace admin can read rows of another workspace.']]
      },
      {
        files: ['apps/api/src/roles/audit.ts', 'apps/api/src/roles/read-audit.ts', 'apps/api/src/routes.ts'],
        confidence: 86,
        code: [['major', 'apps/api/src/roles/read-audit.ts:27', 'The list has no page limit.']]
      },
      {
        files: ['apps/api/src/roles/read-audit.ts', 'apps/api/src/db/schema.ts', 'apps/api/src/roles/filters.ts'],
        confidence: 85,
        fails: ['type check', "Argument of type 'string' is not assignable to parameter of type 'Cursor'"],
        security: [['major', 'apps/api/src/roles/filters.ts:16', 'The filter text reaches the query unescaped.']]
      },
      {
        files: ['apps/api/src/roles/read-audit.ts', 'apps/api/src/routes.ts'],
        confidence: 92,
        security: [['nit', 'apps/api/src/routes.ts:140', 'The route could sit beside the other admin routes.']]
      }
    ]
  },
  2604: {
    ...BOARD,
    task: 2604,
    title: 'Terminal keeps its place while you read',
    model: OPUS,
    machine: 'mac',
    test: 'packages/ui/src/terminal/follow.test.tsx',
    roundLimit: 6,
    pace: 1.2,
    end: 'ready',
    rounds: [
      {
        files: ['packages/ui/src/terminal/log-lines.tsx', 'packages/ui/src/terminal/follow.ts'],
        confidence: 76,
        fails: ['unit tests', 'expected scrollTop 420 after a new line, received 0'],
        code: [['major', 'packages/ui/src/terminal/follow.ts:33', 'A filter change is read as the reader scrolling.']]
      },
      {
        files: ['packages/ui/src/terminal/follow.ts', 'packages/ui/src/terminal/toolbar.tsx'],
        confidence: 88,
        code: [['nit', 'packages/ui/src/terminal/toolbar.tsx:71', 'The button could say how many lines are new.']]
      }
    ]
  },
  2609: {
    ...STATISTICS,
    task: 2609,
    title: 'Statistics read run summaries',
    model: TERRA,
    machine: 'linux',
    test: 'apps/studio/src/statistics/summary.test.ts',
    roundLimit: 3,
    pace: 1,
    end: 'stopped',
    rounds: [
      {
        files: ['apps/studio/src/statistics/summary.ts', 'apps/studio/src/statistics/store.ts'],
        confidence: 70,
        code: [['major', 'apps/studio/src/statistics/summary.ts:112', 'A run with no end is counted as green.']]
      },
      {
        files: ['apps/studio/src/statistics/summary.ts', 'apps/studio/src/statistics/collect.ts'],
        confidence: 74,
        fails: ['unit tests', 'expected 3 unfinished runs, received 0'],
        code: [
          ['major', 'apps/studio/src/statistics/collect.ts:58', 'Runs that cross midnight are counted on both days.']
        ]
      },
      {
        files: ['apps/studio/src/statistics/collect.ts', 'apps/studio/src/statistics/store.ts'],
        confidence: 61,
        code: [
          ['major', 'apps/studio/src/statistics/store.ts:40', 'The cached total is not cleared when a summary changes.']
        ],
        security: [['minor', 'apps/studio/src/statistics/store.ts:12', 'The folder path is written to the error text.']]
      }
    ]
  },
  2588: {
    ...DELIVERY,
    group: 'log-delivery-v2',
    task: 2588,
    title: 'Log server retries a refused batch',
    model: SONNET,
    machine: 'mac',
    test: 'apps/log-server/src/intake.test.ts',
    roundLimit: 6,
    pace: 1,
    end: { merged: 150 },
    rounds: [
      {
        files: ['apps/log-server/src/intake.ts', 'packages/log/src/sender.ts', 'packages/log/src/batch.ts'],
        confidence: 75,
        code: [['minor', 'packages/log/src/batch.ts:77', 'The batch size is read from two settings.']],
        ruling: {
          by: 'code-reviewer',
          ask: 'the reviewers disagree on the retry limit',
          decision: 'Rule on the retry limit: three attempts, or five with backoff.',
          waits: 410
        }
      },
      {
        files: ['packages/log/src/sender.ts', 'packages/log/src/limits.ts'],
        confidence: 90,
        security: [['nit', 'packages/log/src/limits.ts:9', 'The limit could link to the spec.']]
      }
    ]
  },
  2614: {
    ...PUBLIC_API,
    task: 2614,
    title: 'Rate limits per API key',
    model: OPUS,
    machine: 'linux',
    test: 'apps/api/src/limits/window.test.ts',
    roundLimit: 6,
    pace: 1,
    end: { merged: 90 },
    rounds: [
      {
        files: ['apps/api/src/limits/window.ts', 'apps/api/src/limits/middleware.ts', 'apps/api/src/keys/read-key.ts'],
        confidence: 77,
        code: [['major', 'apps/api/src/limits/window.ts:48', 'Two requests in the same millisecond share one slot.']],
        security: [['minor', 'apps/api/src/limits/middleware.ts:31', 'The refusal says whether the key exists.']]
      },
      {
        files: ['apps/api/src/limits/window.ts', 'apps/api/src/limits/middleware.ts'],
        confidence: 91,
        code: [['nit', 'apps/api/src/limits/window.ts:14', 'The window length deserves a name.']]
      }
    ]
  },
  2631: {
    ...PUBLIC_API,
    task: 2631,
    title: 'Cursor pagination on lists',
    model: SONNET,
    machine: 'mac',
    test: 'apps/api/src/lists/cursor.test.ts',
    roundLimit: 6,
    pace: 0.95,
    end: { merged: 60 },
    rounds: [
      {
        files: [
          'apps/api/src/lists/cursor.ts',
          'apps/api/src/lists/list-invoices.ts',
          'apps/api/src/lists/list-members.ts'
        ],
        confidence: 82,
        fails: ['unit tests', 'expected 20 rows on the last page, received 21'],
        code: [['major', 'apps/api/src/lists/cursor.ts:22', 'A row created while paging appears on two pages.']]
      },
      { files: ['apps/api/src/lists/cursor.ts', 'apps/api/src/lists/list-invoices.ts'], confidence: 94 }
    ]
  },
  2618: {
    ...BILLING,
    task: 2618,
    title: 'Idempotency keys on refunds',
    model: OPUS,
    machine: 'linux',
    test: 'packages/billing/src/refund.test.ts',
    roundLimit: 6,
    pace: 1.1,
    end: { merged: 80 },
    rounds: [
      {
        files: [
          'packages/billing/src/refund.ts',
          'packages/billing/src/idempotency.ts',
          'packages/billing/src/ledger.ts'
        ],
        confidence: 73,
        code: [['minor', 'packages/billing/src/refund.ts:19', 'The amount is parsed in two places.']],
        security: [
          ['critical', 'packages/billing/src/idempotency.ts:37', 'A key from one account replays a refund of another.']
        ]
      },
      {
        files: ['packages/billing/src/idempotency.ts', 'packages/billing/src/refund.ts'],
        confidence: 83,
        fails: ['unit tests', 'expected one ledger entry for a replayed refund, found 2'],
        code: [['major', 'packages/billing/src/idempotency.ts:64', 'A key expires while its refund is still pending.']]
      },
      { files: ['packages/billing/src/idempotency.ts', 'packages/billing/src/clock.ts'], confidence: 92 }
    ]
  },
  2602: {
    ...BILLING,
    task: 2602,
    title: 'Invoice PDF matches the ledger',
    model: SONNET,
    machine: 'linux',
    test: 'packages/billing/src/invoice-pdf.test.ts',
    roundLimit: 6,
    pace: 1,
    end: 'silent',
    rounds: [
      {
        files: ['packages/billing/src/invoice-pdf.ts', 'packages/billing/src/ledger.ts'],
        confidence: 69,
        code: [
          [
            'major',
            'packages/billing/src/invoice-pdf.ts:83',
            'Tax is rounded per line on the PDF and per invoice in the ledger.'
          ]
        ]
      },
      { files: ['packages/billing/src/invoice-pdf.ts', 'packages/billing/src/rounding.ts'], confidence: 80 }
    ]
  },
  2620: {
    ...BOARD,
    task: 2620,
    title: 'Search tasks by branch',
    model: SONNET,
    machine: 'mac',
    test: 'apps/studio/src/search/query.test.ts',
    roundLimit: 6,
    pace: 1,
    end: { merged: 75 },
    rounds: [
      {
        files: ['apps/studio/src/search/query.ts', 'apps/studio/src/search/search-box.tsx'],
        confidence: 85,
        code: [['minor', 'apps/studio/src/search/query.ts:30', 'A branch with a slash matches only its last part.']]
      }
    ]
  },
  2633: {
    ...BOARD,
    task: 2633,
    title: 'Keyboard shortcuts on the board',
    model: TERRA,
    machine: 'mac',
    test: 'apps/studio/src/keys/shortcuts.test.tsx',
    roundLimit: 6,
    pace: 1,
    end: { merged: 90 },
    rounds: [
      {
        files: ['apps/studio/src/keys/shortcuts.ts', 'apps/studio/src/keys/help-dialog.tsx'],
        confidence: 79,
        code: [['major', 'apps/studio/src/keys/shortcuts.ts:45', 'The shortcuts fire while typing in the find box.']]
      },
      { files: ['apps/studio/src/keys/shortcuts.ts', 'apps/studio/src/keys/focus.ts'], confidence: 95 }
    ]
  },
  2606: {
    ...ACCESS,
    group: 'auth-hardening-v1',
    task: 2606,
    title: 'Session tokens rotate on refresh',
    model: OPUS,
    machine: 'mac',
    test: 'apps/api/src/auth/rotate.test.ts',
    roundLimit: 6,
    pace: 1.05,
    end: { merged: 70 },
    rounds: [
      {
        files: ['apps/api/src/auth/rotate.ts', 'apps/api/src/auth/session-store.ts', 'apps/web/src/auth/refresh.ts'],
        confidence: 74,
        fails: ['unit tests', 'expected the old token refused, received 200'],
        code: [['minor', 'apps/web/src/auth/refresh.ts:26', 'Two tabs refresh at the same moment.']],
        security: [
          ['major', 'apps/api/src/auth/session-store.ts:52', 'A stolen token still works until the next refresh.']
        ]
      },
      {
        files: ['apps/api/src/auth/session-store.ts', 'apps/api/src/auth/rotate.ts'],
        confidence: 81,
        ruling: {
          by: 'security',
          ask: 'signing out every device needs a decision',
          decision: 'Decide whether a reused token signs out every device, or only that one.',
          waits: 340
        }
      },
      { files: ['apps/api/src/auth/session-store.ts', 'apps/api/src/auth/sign-out.ts'], confidence: 93 }
    ]
  },
  2623: {
    ...STATISTICS,
    task: 2623,
    title: 'Export runs as CSV',
    model: SONNET,
    machine: 'linux',
    test: 'apps/studio/src/export/csv.test.ts',
    roundLimit: 6,
    pace: 1,
    end: { merged: 100 },
    rounds: [
      {
        files: ['apps/studio/src/export/csv.ts', 'apps/studio/src/export/export-button.tsx'],
        confidence: 78,
        code: [['minor', 'apps/studio/src/export/csv.ts:18', 'Dates are written in the reader’s zone.']],
        security: [['major', 'apps/studio/src/export/csv.ts:41', 'A title that starts with = runs as a formula.']],
        selfPause: 190
      },
      { files: ['apps/studio/src/export/csv.ts', 'apps/studio/src/export/escape.ts'], confidence: 90 }
    ]
  },
  2599: {
    ...PLATFORM,
    group: 'ci-speed-v1',
    task: 2599,
    title: 'Split the nightly tests by shard',
    model: TERRA,
    machine: 'linux',
    test: 'scripts/ci/shards.test.ts',
    roundLimit: 6,
    pace: 1,
    end: 'ready',
    rounds: [
      {
        files: ['scripts/ci/shards.ts', 'scripts/ci/nightly.yml', 'scripts/ci/timings.ts'],
        confidence: 80,
        code: [['major', 'scripts/ci/shards.ts:36', 'A new test file lands in no shard.']]
      },
      {
        files: ['scripts/ci/shards.ts', 'scripts/ci/timings.ts'],
        confidence: 85,
        fails: ['lint', 'scripts/ci/timings.ts: import is never used'],
        code: [['major', 'scripts/ci/timings.ts:20', 'A failed run overwrites the good timings.']]
      },
      {
        files: ['scripts/ci/timings.ts', 'scripts/ci/nightly.yml'],
        confidence: 94,
        code: [['nit', 'scripts/ci/nightly.yml:14', 'The shard count could be a variable.']]
      }
    ]
  },
  2626: {
    ...BILLING,
    group: 'usage-alerts-v1',
    task: 2626,
    title: 'Usage alerts at 80 percent',
    model: SONNET,
    machine: 'mac',
    test: 'packages/billing/src/usage-alert.test.ts',
    roundLimit: 6,
    pace: 1.1,
    end: 'ready',
    rounds: [
      {
        files: [
          'packages/billing/src/usage-alert.ts',
          'packages/billing/src/usage.ts',
          'packages/email/src/usage-alert.tsx'
        ],
        confidence: 83,
        code: [
          [
            'major',
            'packages/billing/src/usage-alert.ts:29',
            'The alert is sent again on every new event past 80 percent.'
          ]
        ]
      },
      {
        files: ['packages/billing/src/usage-alert.ts', 'packages/email/src/usage-alert.tsx'],
        confidence: 91,
        security: [['nit', 'packages/email/src/usage-alert.tsx:33', 'The link could open the billing page directly.']]
      }
    ]
  },
  2640: {
    ...BILLING,
    task: 2640,
    title: 'Proration on plan changes',
    model: TERRA,
    machine: 'linux',
    test: 'packages/billing/src/proration.test.ts',
    roundLimit: 6,
    pace: 1.05,
    end: { merged: 70 },
    rounds: [
      {
        files: ['packages/billing/src/proration.ts', 'packages/billing/src/plan.ts', 'packages/billing/src/ledger.ts'],
        confidence: 68,
        fails: ['unit tests', 'expected 14.52 for 15 of 31 days, received 14.51'],
        code: [
          ['minor', 'packages/billing/src/proration.ts:55', 'The charge keeps three decimals until the last step.']
        ],
        ruling: {
          by: 'code-reviewer',
          ask: 'credits and charges round differently',
          decision: 'Rule on rounding: half a cent up for both, or in the customer’s favour.',
          waits: 320
        }
      },
      {
        files: ['packages/billing/src/proration.ts', 'packages/billing/src/rounding.ts'],
        confidence: 89,
        code: [['minor', 'packages/billing/src/rounding.ts:11', 'Half a cent rounds down for credits.']]
      }
    ]
  },
  2592: {
    ...PLATFORM,
    task: 2592,
    title: 'Index the events table online',
    model: OPUS,
    machine: 'linux',
    test: 'apps/log-server/src/migrations/index-events.test.ts',
    roundLimit: 6,
    pace: 1.1,
    end: { merged: 110 },
    rounds: [
      {
        files: ['apps/log-server/src/migrations/0042-index-events.sql', 'apps/log-server/src/migrations/run.ts'],
        confidence: 87,
        code: [
          [
            'major',
            'apps/log-server/src/migrations/run.ts:61',
            'The index build runs inside a transaction and locks writes.'
          ]
        ]
      },
      {
        files: ['apps/log-server/src/migrations/run.ts', 'docs/runbooks/migrations.md'],
        confidence: 96,
        uncounted: 'security'
      }
    ]
  },
  2637: {
    ...PLATFORM,
    group: 'log-storage-v1',
    task: 2637,
    title: 'Retention policy per workspace',
    model: SONNET,
    machine: 'mac',
    test: 'apps/log-server/src/retention.test.ts',
    roundLimit: 6,
    pace: 1,
    end: { merged: 80 },
    rounds: [
      {
        files: ['apps/log-server/src/retention.ts', 'apps/log-server/src/settings.ts', 'apps/log-server/src/sweep.ts'],
        confidence: 76,
        code: [['minor', 'apps/log-server/src/sweep.ts:44', 'The sweep reads every workspace at once.']],
        security: [
          ['major', 'apps/log-server/src/settings.ts:23', 'A member can shorten the retention of the workspace.']
        ]
      },
      { files: ['apps/log-server/src/settings.ts', 'apps/log-server/src/sweep.ts'], confidence: 90 }
    ]
  }
} as const satisfies Record<number, MockRun>

/** Every run of the demo, by task number. */
export const MOCK_RUNS: readonly MockRun[] = Object.values(RUNS)

const run = (task: keyof typeof RUNS): MockRun => RUNS[task]

/**
 * One place on the board: the runs that take it, one after another, over one loop. `offset` is where in the loop the
 * clock's zero falls, so no two places start together; `before` starts the place that many rounds into its first run,
 * so a task a page shows large is never at its bare beginning.
 */
export type MockPlace = { readonly runs: readonly MockRun[]; readonly offset: number; readonly before?: number }

/** How long every place's loop lasts, in seconds: seventeen minutes. A place holds its last picture until its loop ends. */
export const MOCK_LOOP = 1_020

export const MOCK_PLACES: readonly MockPlace[] = [
  { runs: [run(2597)], offset: 373, before: 2 },
  { runs: [run(2611)], offset: 711, before: 1 },
  { runs: [run(2604)], offset: 656 },
  { runs: [run(2609)], offset: 300 },
  { runs: [run(2588)], offset: 25 },
  { runs: [run(2614), run(2631)], offset: 88 },
  { runs: [run(2618)], offset: 741 },
  { runs: [run(2602)], offset: 246 },
  { runs: [run(2620), run(2633)], offset: 474 },
  { runs: [run(2606)], offset: 593 },
  { runs: [run(2623)], offset: 57 },
  { runs: [run(2599)], offset: 28 },
  { runs: [run(2626)], offset: 459 },
  { runs: [run(2592), run(2637)], offset: 882 },
  { runs: [run(2640)], offset: 690 }
]
