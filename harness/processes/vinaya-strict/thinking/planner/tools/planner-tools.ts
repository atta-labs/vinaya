/**
 * The Planner's role tools — the six operations the Planner writes a task
 * Issue with, served on the Planner's own seat of the tool host. Each tool
 * validates its input, calls ONE operation of the Planner library
 * (`planner-operations.ts`, which returns an outcome and never ends the
 * process — never a command function, which parses argv and exits) and returns
 * that outcome: the written Issue's link or the rendered text on success; on
 * refusal a `validation` error in the task tools' typed shape whose `message`
 * is the first finding and whose string `detail` is the JSON text of EVERY
 * finding as `{check, message, recovery}`, so no finding loses its check name
 * or its recovery text. A handler never throws past its boundary: an
 * unexpected failure is an `infrastructure` error, so no call ends the server.
 *
 * The catalog entries (name, description, input and output JSON Schema) and
 * the handlers are defined here; the seat table (`integration/server.ts`)
 * binds them to the Planner seat and its grant (`integration/policies/roles.ts`).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { taskToolError, type TaskToolError } from '@harness/kernel/tools/catalog/task-tools'
import type { SeatCallResult, SeatHandler } from '@harness/kernel/tools/host/seat-host.js'
import type { McpToolListEntry } from '@harness/kernel/tools/mcp-protocol.js'
import type { CheckError } from '@harness/kernel/gates/checks/contract'
import type { CoordinatorFinding } from '../../../tools/plan-review/coordinator'
import {
  checkStoredPlanDraft,
  createIssue,
  editDocumentation,
  editIssue,
  editObjectives,
  previewStoredPlanDraft,
  printIssueSurface,
  readStoredPlanDraft,
  renderBrief,
  submitPlanDraft,
  draftPlanFromIssues,
  type BriefInput as BriefAddress,
  type BriefOutcome,
  type DocumentationEditInput,
  type DocumentationOutcome,
  type DraftCheckOutcome,
  type DraftPreviewOutcome,
  type DraftReadOutcome,
  type DraftSubmitOutcome,
  approveStoredPlanReview,
  decideStoredPlanReview,
  publishApprovedTasks,
  readStoredPlanReviewStatusWithDrift,
  startStoredPlanReview,
  type PublishOutcome,
  type IssueWriteOutcome,
  type ObjectivesOutcome,
  type SurfaceOutcome
} from './planner-operations'
import { PlanDraftSchema } from '@harness/workflow/tools/plan-draft/draft'
import type {
  ApproveOutcome,
  DecideOutcome,
  DecisionChoice,
  StartOutcome,
  StatusOutcome
} from '@harness/workflow/tools/plan-review/coordinator'

// --- names ------------------------------------------------------------------

/** The tools the Planner's seat is granted, in the order the seat lists them. */
export const PLANNER_TOOL_NAMES = [
  'task_issue_create',
  'task_issue_edit',
  'task_issue_surface',
  'task_objectives_edit',
  'task_documentation_edit',
  'brief_render',
  'task_issue_validate',
  'plan_draft_submit',
  'plan_draft_from_issues',
  'plan_draft_read',
  'plan_draft_check',
  'plan_draft_preview',
  'plan_review_start',
  'plan_review_status',
  'plan_review_decide',
  'plan_approve',
  'plan_publish'
] as const

export type PlannerToolName = (typeof PLANNER_TOOL_NAMES)[number]

// --- findings and the typed refusal -----------------------------------------

/** One finding as a refusal's detail carries it; `busy` and `usageLimit` are the coordinator's. */
export type PlannerFinding = Pick<CoordinatorFinding, 'check' | 'message' | 'recovery' | 'busy' | 'usageLimit'>

const finding = (check: string, message: string, recovery: string): PlannerFinding => ({ check, message, recovery })

const fromCheckError = (e: CheckError): PlannerFinding => ({
  check: e.check,
  message: e.message,
  recovery: e.agent_recovery_prompt
})

/** The refusal every tool returns: `message` is the first finding, `detail` the JSON text of all of them. */
export function findingsRefusal(findings: readonly PlannerFinding[]): TaskToolError {
  const first = findings[0]
  return taskToolError(
    'validation',
    first ? first.message : 'the operation was refused without a finding',
    JSON.stringify(findings)
  )
}

const refused = (findings: readonly PlannerFinding[]): SeatCallResult => ({
  ok: false,
  error: findingsRefusal(findings)
})
const succeeded = (result: unknown): SeatCallResult => ({ ok: true, result })

// --- input schemas ------------------------------------------------------------

const label = z
  .string()
  .min(1)
  .refine((l) => !l.includes(','), 'a label carries no comma')
const issueNumber = z.number().int().min(1)

const CreateInput = z
  .object({
    title: z.string().min(1),
    body: z.string().min(1),
    labels: z.array(label).optional(),
    milestone: z.string().min(1).optional()
  })
  .strict()

const EditInput = z
  .object({
    issue: issueNumber,
    title: z.string().min(1).optional(),
    body: z.string().min(1).optional(),
    addLabels: z.array(label).optional()
  })
  .strict()
  .refine((v) => v.title !== undefined || v.body !== undefined || (v.addLabels?.length ?? 0) > 0, {
    message: 'an edit changes at least one of title, body, addLabels'
  })

const ValidateInput = z
  .object({
    mode: z.enum(['create', 'edit']),
    issue: issueNumber.optional(),
    title: z.string().min(1).optional(),
    body: z.string().min(1),
    labels: z.array(label).optional()
  })
  .strict()
  .refine((v) => (v.mode === 'edit') === (v.issue !== undefined), {
    message: 'issue is given for mode "edit" and for no other mode'
  })

const SurfaceInput = z.object({ body: z.string().min(1) }).strict()

const ObjectivesInput = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('add'),
      issue: issueNumber,
      sentence: z.string().min(1),
      reason: z.string().min(1),
      part: z.string().min(1).optional()
    })
    .strict(),
  z.object({ op: z.literal('drop'), issue: issueNumber, id: z.string().min(1), reason: z.string().min(1) }).strict(),
  z
    .object({
      op: z.literal('replace'),
      issue: issueNumber,
      id: z.string().min(1),
      sentence: z.string().min(1),
      reason: z.string().min(1)
    })
    .strict()
])

const DocumentationInput = z
  .object({ issue: issueNumber, documentation: z.string().min(1), reason: z.string().min(1) })
  .strict()

const BriefInput = z
  .object({
    tranche: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    globs: z.array(z.string().min(1)).optional(),
    issue: issueNumber.optional()
  })
  .strict()
  .refine(
    (v) =>
      v.issue !== undefined
        ? v.tranche === undefined && v.id === undefined && v.globs === undefined
        : v.tranche !== undefined && v.id !== undefined,
    { message: 'give either an Issue number alone, or a tranche with a task id — one address per call' }
  )

const DraftReadInput = z.object({ tranche: z.string().min(1) }).strict()
const DraftFromIssuesInput = z
  .object({ tranche: z.string().min(1).optional(), issue: issueNumber.optional() })
  .strict()
  .refine((v) => (v.tranche === undefined) !== (v.issue === undefined), {
    message: 'name either a tranche slug or one Issue number, not both and not neither'
  })
const DraftCheckInput = DraftReadInput
const DraftPreviewInput = z.object({ tranche: z.string().min(1), task: issueNumber.optional() }).strict()
const PublishInput = z
  .object({
    tranche: z.string().min(1),
    tasks: z.array(issueNumber).min(1).optional(),
    fingerprint: z.string().min(1).optional()
  })
  .strict()
const DraftSubmitInput = z
  .object({ expectedFingerprint: z.string().min(1).optional() })
  .passthrough()
  .transform(({ expectedFingerprint, ...draft }) => ({ draft, expectedFingerprint }))
  .pipe(z.object({ draft: PlanDraftSchema, expectedFingerprint: z.string().optional() }))
const ReviewStartInput = DraftReadInput
const ReviewStatusInput = DraftReadInput
const ReviewApproveInput = z
  .object({
    tranche: z.string().min(1),
    fingerprint: z.string().min(1),
    by: z.literal('configuration').optional()
  })
  .strict()

const ReviewDecideInput = z
  .object({
    tranche: z.string().min(1),
    fingerprint: z.string().min(1),
    choice: z.enum(['allow_one_more', 'stop'])
  })
  .strict()

// --- JSON Schemas (the wire needs them; Zod 3 ships no exporter) ---------------

const str = { type: 'string', minLength: 1 } as const
const labelsSchema = { type: 'array', items: { type: 'string', minLength: 1, pattern: '^[^,]+$' } } as const
const issueSchema = { type: 'integer', minimum: 1 } as const

const FINDING_JSON_SCHEMA = {
  type: 'object',
  properties: { check: { type: 'string' }, message: { type: 'string' }, recovery: { type: 'string' } },
  required: ['check', 'message', 'recovery'],
  additionalProperties: false
} as const
const FINDINGS_ARRAY = { type: 'array', items: FINDING_JSON_SCHEMA } as const

/** A review finding as the coordinator stores it: open, resolved or a note, with the id a confirmation names. */
const STORED_FINDING_JSON_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    round: { type: 'integer' },
    question: { type: 'integer' },
    task: { type: ['integer', 'null'] },
    state: { enum: ['open', 'resolved', 'note'] },
    resolution: { type: 'string', description: 'What would resolve it.' },
    needsPerson: { type: 'boolean', description: 'Present and true when only a person can resolve it.' },
    evidence: { type: 'array', items: { type: 'object' } },
    resolvedInRound: { type: ['integer', 'null'] }
  },
  required: ['id', 'round', 'question', 'task', 'state', 'resolution', 'evidence', 'resolvedInRound'],
  additionalProperties: false
} as const

/** Where a plan's review stands for the stored draft's current fingerprint. */
const REVIEW_STATUS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    tranche: { type: 'string' },
    fingerprint: { type: 'string' },
    roundsSpent: { type: 'integer' },
    roundsAllowed: { type: 'integer' },
    roundLimit: { type: 'integer' },
    approved: {
      type: 'boolean',
      description: 'True only when the latest round judged this exact fingerprint and approved it.'
    },
    principalApproved: {
      type: 'boolean',
      description:
        'True when the Principal approved this exact fingerprint; publication needs `approved` and either this or `configurationApproved`.'
    },
    configurationApproved: {
      type: 'boolean',
      description:
        "True when the configuration approved this exact fingerprint (`planning.autoApprove`); never counted as the Principal's."
    },
    configurationRound: {
      type: ['integer', 'null'],
      description: "The review round the configuration's approval rests on."
    },
    principalApprovalStale: {
      type: 'boolean',
      description: 'The Principal approved only an earlier fingerprint: that approval does not apply to this draft.'
    },
    stale: {
      type: 'boolean',
      description: 'A round exists but judged a different fingerprint: its verdict does not apply.'
    },
    lastVerdict: { enum: ['approved', 'not_approved', null] },
    approvedTasks: { type: 'array', items: { type: 'integer' } },
    openFindings: { type: 'array', items: STORED_FINDING_JSON_SCHEMA },
    notes: { type: 'array', items: STORED_FINDING_JSON_SCHEMA },
    resolvedFindings: { type: 'array', items: STORED_FINDING_JSON_SCHEMA },
    stopped: { type: 'boolean' },
    limitReached: { type: 'boolean', description: 'Review has stopped: only the Principal decides what follows.' },
    nextScope: { type: ['object', 'null'], description: 'What the next round judges; null before the first round.' },
    decisions: { type: 'array', items: { type: 'object' } },
    drift: {
      type: 'object',
      description:
        "Each published task of the draft against its live Issue's title and body: `matching` tasks, `drifted` tasks (naming title, body or both) and `unread` tasks whose Issue could not be read.",
      properties: {
        matching: { type: 'array', items: { type: 'integer' } },
        drifted: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              task: { type: 'integer' },
              issue: { type: 'integer' },
              differs: { enum: ['title', 'body', 'both'] }
            },
            required: ['task', 'issue', 'differs'],
            additionalProperties: false
          }
        },
        unread: {
          type: 'array',
          items: {
            type: 'object',
            properties: { task: { type: 'integer' }, issue: { type: 'integer' }, reason: { type: 'string' } },
            required: ['task', 'issue', 'reason'],
            additionalProperties: false
          }
        }
      },
      required: ['matching', 'drifted', 'unread'],
      additionalProperties: false
    },
    records: {
      type: 'array',
      description:
        "Each published task's review record on its live Issue: `current`, `stale` (with what changed), `missing`, or `unread` when the Issue, its comments or the trusted principals could not be read.",
      items: {
        type: 'object',
        properties: {
          task: { type: 'integer' },
          issue: { type: 'integer' },
          state: { enum: ['current', 'stale', 'missing', 'unread'] },
          changed: { type: 'array', items: { type: 'string' } },
          reason: { type: 'string' }
        },
        required: ['task', 'issue', 'state', 'changed'],
        additionalProperties: false
      }
    }
  },
  required: [
    'tranche',
    'fingerprint',
    'roundsSpent',
    'roundsAllowed',
    'roundLimit',
    'approved',
    'stale',
    'lastVerdict',
    'approvedTasks',
    'openFindings',
    'notes',
    'resolvedFindings',
    'stopped',
    'limitReached',
    'nextScope',
    'decisions'
  ],
  additionalProperties: false
} as const

const WRITTEN_OUTPUT = {
  type: 'object',
  properties: {
    written: { type: 'boolean' },
    url: { type: 'string', description: "The written Issue's link; empty when nothing was written." },
    renderSkipped: { type: ['string', 'null'] },
    warnings: FINDINGS_ARRAY
  },
  required: ['written', 'url', 'renderSkipped', 'warnings'],
  additionalProperties: false
} as const

const DRAFT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    schemaVersion: { const: 1 },
    tranche: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9-]*$' },
    revision: { type: 'string', pattern: '^[0-9a-f]{40}$', description: 'A commit of the default branch.' },
    head: {
      type: 'string',
      pattern: '^[0-9a-f]{40}$',
      description:
        'Optional. The head commit of the finished branch the draft was written from; the plan review reads the change from the revision to it.'
    },
    reviewQuestionVersion: str,
    tasks: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          number: { ...issueSchema, description: 'The tranche task number, stable before and after publication.' },
          issue: { type: ['integer', 'null'], minimum: 1, description: "The published Issue's number; null before." },
          title: str,
          body: str,
          labels: labelsSchema
        },
        required: ['number', 'issue', 'title', 'body', 'labels'],
        additionalProperties: false
      }
    },
    scope: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          item: str,
          disposition: {
            oneOf: [
              {
                type: 'object',
                properties: { kind: { const: 'delivered' }, task: issueSchema },
                required: ['kind', 'task'],
                additionalProperties: false
              },
              {
                type: 'object',
                properties: { kind: { const: 'left-out' }, reason: str },
                required: ['kind', 'reason'],
                additionalProperties: false
              }
            ]
          }
        },
        required: ['item', 'disposition'],
        additionalProperties: false
      }
    },
    scopeDocument: {
      ...str,
      description:
        'Optional. The whole text of the document the plan was cut from; the plan review judges the scope against it. Stored by `vinaya build`; keep it when submitting a revised draft.'
    },
    singleIssue: {
      const: true,
      description:
        'Marks a one-task draft that becomes a single Issue outside any tranche: its title is written as it is, with no tranche prefix and no tranche label; `tranche` is then only the name the draft is stored under.'
    },
    publicationStartedAt: {
      type: 'string',
      description: 'Recorded by `plan_publish` when a single-Issue draft begins publication; never set by hand.'
    }
  },
  required: ['schemaVersion', 'tranche', 'revision', 'reviewQuestionVersion', 'tasks', 'scope'],
  additionalProperties: false
} as const

/** The input JSON Schema of each tool. */
export const PLANNER_TOOL_INPUT_JSON_SCHEMAS: Record<PlannerToolName, Record<string, unknown>> = {
  task_issue_create: {
    type: 'object',
    properties: { title: str, body: str, labels: labelsSchema, milestone: str },
    required: ['title', 'body'],
    additionalProperties: false
  },
  task_issue_edit: {
    type: 'object',
    properties: { issue: issueSchema, title: str, body: str, addLabels: labelsSchema },
    required: ['issue'],
    additionalProperties: false
  },
  task_issue_surface: {
    type: 'object',
    properties: { body: str },
    required: ['body'],
    additionalProperties: false
  },
  task_objectives_edit: {
    type: 'object',
    properties: {
      op: { enum: ['add', 'drop', 'replace'] },
      issue: issueSchema,
      sentence: { ...str, description: 'The objective sentence, for add and replace.' },
      id: { ...str, description: 'The objective id (O<k>), for drop and replace.' },
      reason: str,
      part: { ...str, description: 'The Parts line written with an added objective.' }
    },
    required: ['op', 'issue', 'reason'],
    additionalProperties: false
  },
  task_documentation_edit: {
    type: 'object',
    properties: {
      issue: issueSchema,
      documentation: {
        ...str,
        description:
          'The whole new `## Documentation` section: its source lines, or the `None` sentinel; the heading may be left out.'
      },
      reason: { ...str, description: "One line: it becomes the superseding brief's reason." }
    },
    required: ['issue', 'documentation', 'reason'],
    additionalProperties: false
  },
  brief_render: {
    type: 'object',
    properties: {
      tranche: { ...str, description: 'The tranche slug, with id; never with issue.' },
      id: { ...str, description: 'The task id within the tranche, with tranche; never with issue.' },
      globs: { type: 'array', items: str },
      issue: { ...issueSchema, description: 'A single Issue by number, alone; never with tranche and id.' }
    },
    additionalProperties: false
  },
  task_issue_validate: {
    type: 'object',
    properties: {
      mode: {
        enum: ['create', 'edit'],
        description: 'Which write gate to run: the one create or the one edit passes.'
      },
      issue: { ...issueSchema, description: 'The Issue number, for mode "edit" only.' },
      title: str,
      body: str,
      labels: labelsSchema
    },
    required: ['mode', 'body'],
    additionalProperties: false
  },
  plan_draft_submit: {
    ...DRAFT_JSON_SCHEMA,
    properties: { ...DRAFT_JSON_SCHEMA.properties, expectedFingerprint: str }
  },
  plan_draft_from_issues: {
    type: 'object',
    properties: {
      tranche: {
        ...str,
        description: "A tranche slug: the draft is built from the tranche's open task Issues; never with issue."
      },
      issue: {
        ...issueSchema,
        description: 'One Issue number outside a tranche, drafted as `issue-<n>`; never with tranche.'
      }
    },
    additionalProperties: false
  },
  plan_draft_read: {
    type: 'object',
    properties: { tranche: { ...str, description: 'The tranche slug of the draft to read.' } },
    required: ['tranche'],
    additionalProperties: false
  },
  plan_draft_check: {
    type: 'object',
    properties: { tranche: { ...str, description: 'The tranche slug of the stored draft to check.' } },
    required: ['tranche'],
    additionalProperties: false
  },
  plan_draft_preview: {
    type: 'object',
    properties: {
      tranche: { ...str, description: 'The tranche slug of the stored draft to preview.' },
      task: { ...issueSchema, description: 'One task number of the draft; omitted, every task is previewed.' }
    },
    required: ['tranche'],
    additionalProperties: false
  },
  plan_review_start: {
    type: 'object',
    properties: { tranche: { ...str, description: 'The tranche slug of the stored draft to review.' } },
    required: ['tranche'],
    additionalProperties: false
  },
  plan_review_status: {
    type: 'object',
    properties: { tranche: { ...str, description: 'The tranche slug of the stored draft.' } },
    required: ['tranche'],
    additionalProperties: false
  },
  plan_review_decide: {
    type: 'object',
    properties: {
      tranche: { ...str, description: 'The tranche slug of the stored draft.' },
      fingerprint: { ...str, description: "The draft's current fingerprint, which the decision is given for." },
      choice: {
        enum: ['allow_one_more', 'stop'],
        description:
          "The Principal's choice once review stopped for lack of progress: one more round, or stop the plan."
      }
    },
    required: ['tranche', 'fingerprint', 'choice'],
    additionalProperties: false
  },
  plan_approve: {
    type: 'object',
    properties: {
      tranche: { ...str, description: 'The tranche slug of the stored draft.' },
      fingerprint: {
        ...str,
        description: "The draft's current fingerprint: the one the Principal approved, or with `by` the newest round's."
      },
      by: {
        enum: ['configuration'],
        description:
          "Give it only to record the configuration's approval (`planning.autoApprove`) instead of the Principal's."
      }
    },
    required: ['tranche', 'fingerprint'],
    additionalProperties: false
  },
  plan_publish: {
    type: 'object',
    properties: {
      tranche: { ...str, description: 'The tranche slug of the stored, approved draft to publish.' },
      fingerprint: { ...str, description: 'When present, publish only this fingerprint.' },
      tasks: {
        type: 'array',
        items: issueSchema,
        description: 'Task numbers to publish; omitted, every approved task is published.'
      }
    },
    required: ['tranche'],
    additionalProperties: false
  }
}

/** The output JSON Schema of each tool, as a success returns it. */
export const PLANNER_TOOL_OUTPUT_JSON_SCHEMAS: Record<PlannerToolName, Record<string, unknown>> = {
  task_issue_create: WRITTEN_OUTPUT,
  task_issue_edit: WRITTEN_OUTPUT,
  task_issue_validate: WRITTEN_OUTPUT,
  task_issue_surface: {
    type: 'object',
    properties: { text: { type: 'string' }, set: { type: 'object' } },
    required: ['text', 'set'],
    additionalProperties: false
  },
  task_objectives_edit: {
    type: 'object',
    properties: { version: { type: 'string' }, url: { type: 'string' }, supersedeUrl: { type: ['string', 'null'] } },
    required: ['version', 'url', 'supersedeUrl'],
    additionalProperties: false
  },
  task_documentation_edit: {
    type: 'object',
    properties: {
      briefUrl: { type: 'string', description: 'The new frozen brief version, rendered from the corrected Issue.' },
      recordUrl: { type: 'string', description: 'The record comment: the previous lines, the new ones and the reason.' }
    },
    required: ['briefUrl', 'recordUrl'],
    additionalProperties: false
  },
  brief_render: {
    type: 'object',
    properties: {
      brief: { type: 'string' },
      waiting: {
        type: 'array',
        items: { type: 'string' },
        description: 'Each reason the task cannot start yet; empty when it can start.'
      }
    },
    required: ['brief', 'waiting'],
    additionalProperties: false
  },
  plan_draft_submit: {
    type: 'object',
    properties: {
      tranche: { type: 'string' },
      fingerprint: { type: 'string', description: 'One fingerprint covering the whole draft.' },
      tasks: { type: 'integer' }
    },
    required: ['tranche', 'fingerprint', 'tasks'],
    additionalProperties: false
  },
  plan_draft_from_issues: {
    type: 'object',
    properties: {
      tranche: { type: 'string' },
      fingerprint: { type: 'string', description: 'One fingerprint covering the whole draft.' },
      tasks: { type: 'integer' }
    },
    required: ['tranche', 'fingerprint', 'tasks'],
    additionalProperties: false
  },
  plan_draft_read: {
    type: 'object',
    properties: { draft: DRAFT_JSON_SCHEMA, fingerprint: { type: 'string' } },
    required: ['draft', 'fingerprint'],
    additionalProperties: false
  },
  plan_draft_check: {
    type: 'object',
    properties: {
      fingerprint: { type: 'string', description: 'The fingerprint of the draft that was checked.' },
      warnings: { ...FINDINGS_ARRAY, description: 'Findings that do not block; a blocking one is a refusal instead.' }
    },
    required: ['fingerprint', 'warnings'],
    additionalProperties: false
  },
  plan_draft_preview: {
    type: 'object',
    properties: {
      fingerprint: { type: 'string' },
      revision: { type: 'string', description: 'The commit the briefs were rendered at.' },
      tasks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            task: issueSchema,
            issue: {
              type: 'object',
              properties: { title: { type: 'string' }, body: { type: 'string' }, labels: labelsSchema },
              required: ['title', 'body', 'labels'],
              additionalProperties: false
            },
            brief: { type: 'string' },
            waiting: {
              type: 'array',
              items: { type: 'string' },
              description: 'Each reason the task cannot start yet; empty when it can.'
            }
          },
          required: ['task', 'issue', 'brief', 'waiting'],
          additionalProperties: false
        }
      }
    },
    required: ['fingerprint', 'revision', 'tasks'],
    additionalProperties: false
  },
  plan_review_start: {
    type: 'object',
    properties: {
      round: { type: 'integer', description: 'The number of this round among all rounds spent on the tranche.' },
      fingerprint: { type: 'string', description: 'The fingerprint of the draft the round judged.' },
      agent: { enum: ['claude-code', 'codex'] },
      verdict: { enum: ['approved', 'not_approved'], description: 'Derived by the harness from the validated answer.' },
      findings: { type: 'array', items: STORED_FINDING_JSON_SCHEMA, description: 'The findings this round made.' },
      resolved: {
        type: 'array',
        items: STORED_FINDING_JSON_SCHEMA,
        description: 'Findings this round resolved with a valid confirmation.'
      },
      openFindings: {
        type: 'array',
        items: STORED_FINDING_JSON_SCHEMA,
        description: 'Every blocking finding still open after the round.'
      },
      roundsSpent: { type: 'integer' },
      roundsAllowed: { type: 'integer' }
    },
    required: [
      'round',
      'fingerprint',
      'agent',
      'verdict',
      'findings',
      'resolved',
      'openFindings',
      'roundsSpent',
      'roundsAllowed'
    ],
    additionalProperties: false
  },
  plan_review_status: {
    type: 'object',
    properties: { status: REVIEW_STATUS_JSON_SCHEMA },
    required: ['status'],
    additionalProperties: false
  },
  plan_review_decide: {
    type: 'object',
    properties: {
      decision: {
        type: 'object',
        description: 'The decision as stored: its fingerprint, its choice and the rounds then spent.'
      },
      status: REVIEW_STATUS_JSON_SCHEMA
    },
    required: ['decision', 'status'],
    additionalProperties: false
  },
  plan_approve: {
    type: 'object',
    properties: {
      approval: {
        type: 'object',
        description:
          "The approval as stored: its fingerprint and the rounds then spent; the configuration's also carries `by` and the `round` it rests on."
      },
      status: REVIEW_STATUS_JSON_SCHEMA
    },
    required: ['approval', 'status'],
    additionalProperties: false
  },
  plan_publish: {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            task: issueSchema,
            issue: { ...issueSchema, description: "The task's Issue number." },
            url: {
              type: ['string', 'null'],
              description: 'The link the forge returned; null for a task published earlier.'
            },
            alreadyPublished: {
              type: 'boolean',
              description: 'True when the task had an Issue before this call and was not written.'
            }
          },
          required: ['task', 'issue', 'url', 'alreadyPublished'],
          additionalProperties: false
        }
      },
      warnings: { type: 'array', items: { type: 'object' }, description: 'Warning findings of the publication.' },
      withoutReviewRecord: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            task: issueSchema,
            issue: { ...issueSchema, description: "The task's Issue number." },
            check: { type: 'string' },
            message: { type: 'string' },
            recovery: { type: 'string' }
          },
          required: ['task', 'issue', 'check', 'message', 'recovery'],
          additionalProperties: false
        },
        description:
          'Published tasks that got no review record because their Issue differs from the preview; also in `warnings`.'
      },
      renewedRecords: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            task: issueSchema,
            issue: { ...issueSchema, description: "The task's Issue number." },
            changedRelated: {
              type: 'array',
              items: issueSchema,
              description: 'The Issue numbers of the related tasks whose text changed.'
            }
          },
          required: ['task', 'issue', 'changedRelated'],
          additionalProperties: false
        },
        description:
          "Published tasks whose review record only a related task's text had made stale, and that got a new one without a review; absent when there is none."
      }
    },
    required: ['tasks', 'warnings', 'withoutReviewRecord'],
    additionalProperties: false
  }
}

const REFUSAL_NOTE =
  'A refusal is a `validation` error: `message` is the first finding, `detail` is the JSON text of every finding as {check, message, recovery}.'

const DESCRIPTIONS: Record<PlannerToolName, string> = {
  task_issue_create: `Refused for every Issue: a task Issue is written only by \`plan_publish\`, from a plan draft submitted with \`plan_draft_submit\` (a single Issue is a one-task draft marked \`singleIssue\`), reviewed and approved. The write gates still run first, so a refusal for the text comes before this one; \`task_issue_validate\` dry-runs them. ${REFUSAL_NOTE}`,
  task_issue_edit: `Edit a task Issue's title, body or labels through the Issue write gate (the same gates \`task_issue_validate\` dry-runs for an edit). Returns the Issue's link. ${REFUSAL_NOTE}`,
  task_issue_surface: `Report what a draft Issue body's Boundary pins force on its Surface. Writes nothing. ${REFUSAL_NOTE}`,
  task_objectives_edit: `Add, drop or replace one objective of an Issue's \`## Objectives\` (Principal only); supersedes a frozen brief when one exists. Returns the new objectives version. ${REFUSAL_NOTE}`,
  task_documentation_edit: `Replace the \`## Documentation\` section of a task Issue whose brief is frozen (Principal only), with a one-line reason. The new body passes the whole Issue write gate and every other section stays as it was; the frozen brief is superseded from the corrected Issue, and a record comment holds the previous lines, the new ones and the reason. Refused for an Issue with no frozen brief, which \`task_issue_edit\` edits. Returns the new brief comment and the record comment. ${REFUSAL_NOTE}`,
  brief_render: `Preview a task's brief from its Issue, addressed by a tranche with a task id or by an Issue number alone. A task waiting on an unmerged dependency or an open conflicting task still renders in full, with each reason it cannot start yet in \`waiting\`; a refusal lists the facts it could not find. Writes nothing. ${REFUSAL_NOTE}`,
  task_issue_validate: `Dry-run the Issue write gate for a create or an edit: runs exactly the gates create and edit run, writes nothing, and returns the findings in the same encoding as the other tools. ${REFUSAL_NOTE}`,
  plan_draft_submit: `Store a whole plan draft — every task's title, body and labels, the task list, the agreed scope and the captured revision — on this machine, replacing any earlier draft of the same tranche. A draft of one task marked \`singleIssue\` is a single-fix Issue outside any tranche, under a name of the Planner's choosing. Writes no Issue and nothing to the repository. Returns the one fingerprint covering all of it. ${REFUSAL_NOTE}`,
  plan_draft_from_issues: `Build and store a plan draft from Issues already published, the way a plan written before drafts existed enters review: from a tranche slug (its open task Issues) or from one Issue number outside a tranche (stored as \`issue-<n>\`). Each task keeps its Issue number, and the revision is the default branch's current commit. Writes no Issue and nothing to the repository; a tranche with no open task Issue, an Issue whose title is not a tranche task title and an Issue that cannot be read are refused and store nothing. Returns the one fingerprint covering the draft. ${REFUSAL_NOTE}`,
  plan_draft_read: `Read back the stored draft of a tranche, with its fingerprint. Writes nothing. ${REFUSAL_NOTE}`,
  plan_draft_check: `Check the stored draft of a tranche as a whole: the full Issue write gate on every task as publication would run it, plus tasks that change the same files without a declared conflict, an edge naming a task the draft does not hold, a dependency cycle, a deferred fact whose producer is not a dependency, and every agreed-scope item delivered once or left out. It reads the code at the draft's captured revision, never the working tree. Writes nothing. ${REFUSAL_NOTE}`,
  plan_draft_preview: `Preview the exact Issue (title, body, labels) and the exact brief of each task of the stored draft, as the Developer will read them, rendered from the code at the draft's captured revision. A task waiting on an unmerged dependency still previews in full, with each reason in \`waiting\`. Writes nothing. ${REFUSAL_NOTE}`,
  plan_review_start: `Start one independent review round of the stored draft of a tranche. Refused unless the draft was checked as a whole at its current fingerprint with no blocking finding, and review has not stopped for lack of progress (\`planning.reviewRoundLimit\` rounds in a row that left the count of open blocking findings no lower). The harness runs one fresh read-only reviewer session, validates its answer, derives the verdict and stores the result with the round; the reviewer never decides the verdict. A later round judges only each finding still open, the tasks whose text changed since the last round and their related tasks. A round that produced no valid review is refused and not counted. Writes nothing to the repository. ${REFUSAL_NOTE}`,
  plan_review_status: `Read the stored review state of a tranche's draft: the rounds spent and allowed (the number of all rounds at which review stops for lack of progress if none of the next ones makes progress), whether the current fingerprint is approved (an earlier approval of a different fingerprint is stale and does not apply), each finding open, resolved or a note, the tasks whose approval still holds, what the next round judges, and the drift of each published task: whether its live Issue title or body still equals the draft's preview (matching, drifted, or unread when the Issue could not be read), and whether each published task's review record on its live Issue is current, stale or missing. Writes nothing. ${REFUSAL_NOTE}`,
  plan_review_decide: `Record the Principal's decision once review stopped for lack of progress for the draft's current fingerprint: allow one more round, or stop the plan. Records that a decision was given and for which fingerprint, never who gave it. Refused when review has not stopped for lack of progress or the fingerprint is not the stored draft's. ${REFUSAL_NOTE}`,
  plan_approve: `Record the Principal's approval of the reviewed plan: call it only after the Principal approved the draft's current fingerprint, which the latest review round also approved. Records that an approval was given and for which fingerprint, never who gave it. Refused when no draft is stored, when the fingerprint is not the stored draft's or when the latest round did not approve it. With \`by: configuration\` it records the configuration's approval instead, never the Principal's, and is also refused unless \`planning.autoApprove\` is on in the default branch's configuration, the forge login is on the Principal list, the session is not one Vinaya dispatched, and the newest round itself judged this fingerprint; a vibe draft never gets one. ${REFUSAL_NOTE}`,
  plan_publish: `Publish the approved tasks of a tranche's stored draft as Issues, in task order: each one's exact preview title, body and labels, through the same Issue write gate \`task_issue_create\` runs, with the draft's tasks given to the brief render so a bare task number in an edge resolves. Refused, writing nothing, when no draft is stored, when the draft's current fingerprint is not approved by the review and by the Principal or the configuration, when a publication that has only the configuration's approval is not allowed by the key, the login or the session as that approval was, or when a named task is not approved. A task that already has an Issue number is reported and not written again. Each approved published task, new or earlier, that has no current review record gets one, posted as a comment that edits nothing on its Issue. The Issue write gate first judges every task about to be written: when it refuses any, no Issue is written, and the findings name each refused task and say that nothing was written. Each new Issue's number is recorded on its task in the stored draft, which leaves the approval in force; a later failure or refusal stops at its task and keeps the numbers already recorded. A record that only a related task's text made stale is renewed this way, with no review round and no new approval, while the plan stays approved and the task's own Issue equals the preview. Returns each task's number, Issue number and link, the warnings, in \`withoutReviewRecord\` each task that got no review record because its Issue differs from the preview, and, only when a record was renewed, in \`renewedRecords\` each renewed task, its Issue and the related Issues whose text changed. ${REFUSAL_NOTE}`
}

/** The Planner seat's catalog entries, in the order the seat lists them. */
export const PLANNER_TOOL_ENTRIES: readonly McpToolListEntry[] = PLANNER_TOOL_NAMES.map((name) => ({
  name,
  description: DESCRIPTIONS[name],
  inputSchema: PLANNER_TOOL_INPUT_JSON_SCHEMAS[name],
  outputSchema: PLANNER_TOOL_OUTPUT_JSON_SCHEMAS[name]
}))

// --- handlers -------------------------------------------------------------------

/** The library operations each tool calls, replaceable so a test stubs the forge. */
export type PlannerOperations = {
  createIssue: (input: { ghArgs: string[]; validateOnly?: boolean }) => Promise<IssueWriteOutcome>
  editIssue: (input: { args: string[]; validateOnly?: boolean }) => Promise<IssueWriteOutcome>
  editObjectives: (args: string[]) => Promise<ObjectivesOutcome>
  editDocumentation: (input: DocumentationEditInput) => Promise<DocumentationOutcome>
  printIssueSurface: (args: string[]) => SurfaceOutcome
  renderBrief: (input: BriefAddress) => Promise<BriefOutcome>
  submitPlanDraft: (input: unknown, expectedFingerprint?: string) => DraftSubmitOutcome
  draftPlanFromIssues: (input: { tranche?: string; issue?: number }) => DraftSubmitOutcome
  readPlanDraft: (tranche: string) => DraftReadOutcome
  checkPlanDraft: (tranche: string) => Promise<DraftCheckOutcome>
  previewPlanDraft: (tranche: string, task?: number) => Promise<DraftPreviewOutcome>
  startPlanReview: (tranche: string) => Promise<StartOutcome>
  planReviewStatus: (tranche: string) => StatusOutcome
  decidePlanReview: (input: { tranche: string; fingerprint: string; choice: DecisionChoice }) => DecideOutcome
  approvePlanReview: (input: { tranche: string; fingerprint: string; by?: 'configuration' }) => ApproveOutcome
  publishPlan: (input: { tranche: string; tasks?: readonly number[]; fingerprint?: string }) => Promise<PublishOutcome>
}

export const realPlannerOperations: PlannerOperations = {
  createIssue: (input) => createIssue(input),
  editIssue: (input) => editIssue(input),
  editObjectives: (args) => editObjectives(args),
  editDocumentation: (input) => editDocumentation(input),
  printIssueSurface,
  renderBrief: (input) => renderBrief(input),
  submitPlanDraft: (input, expectedFingerprint) => submitPlanDraft(input, undefined, expectedFingerprint),
  draftPlanFromIssues: (input) => draftPlanFromIssues(input),
  readPlanDraft: (tranche) => readStoredPlanDraft(tranche),
  checkPlanDraft: (tranche) => checkStoredPlanDraft(tranche),
  previewPlanDraft: (tranche, task) => previewStoredPlanDraft(tranche, task),
  startPlanReview: (tranche) => startStoredPlanReview(tranche),
  planReviewStatus: (tranche) => readStoredPlanReviewStatusWithDrift(tranche),
  decidePlanReview: (input) => decideStoredPlanReview(input),
  approvePlanReview: (input) => approveStoredPlanReview(input),
  publishPlan: (input) => publishApprovedTasks(input)
}

/** Writes a body to a scratch file the library reads (`--body-file`), and removes it when the operation is over. */
async function withBodyFile<T>(body: string | undefined, run: (bodyFile: string | null) => Promise<T> | T): Promise<T> {
  if (body === undefined) return run(null)
  const dir = mkdtempSync(join(tmpdir(), 'planner-tool-'))
  try {
    const file = join(dir, 'body.md')
    writeFileSync(file, body, 'utf8')
    return await run(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const labelArgs = (flag: string, labels: readonly string[] | undefined) => (labels ?? []).flatMap((l) => [flag, l])

function issueOutcomeResult(outcome: IssueWriteOutcome): SeatCallResult {
  if (!outcome.ok) return refused(outcome.findings.map(fromCheckError))
  return succeeded({
    written: outcome.written,
    url: outcome.url,
    renderSkipped: outcome.renderSkipped,
    warnings: outcome.warnings.map(fromCheckError)
  })
}

/** Parses the caller's input; a malformed one is a refusal in the same encoding as any other. */
function parse<S extends z.ZodTypeAny>(
  schema: S,
  input: unknown
): { ok: true; value: z.infer<S> } | { ok: false; refusal: SeatCallResult } {
  const r = schema.safeParse(input ?? {})
  if (r.success) return { ok: true, value: r.data }
  return {
    ok: false,
    refusal: refused(
      r.error.issues.map((issue) =>
        finding(
          'tool-input',
          `${issue.path.length > 0 ? `${issue.path.join('.')}: ` : ''}${issue.message}`,
          'Correct the tool input to match its input schema, then call the tool again.'
        )
      )
    )
  }
}

/** Wraps a handler so nothing it throws ends the server: an unexpected failure is an `infrastructure` error. */
function guarded<S extends z.ZodTypeAny>(
  schema: S,
  run: (input: z.infer<S>) => Promise<SeatCallResult> | SeatCallResult
): SeatHandler<unknown> {
  return async (input) => {
    const parsed = parse(schema, input)
    if (!parsed.ok) return parsed.refusal
    try {
      return await run(parsed.value)
    } catch (e) {
      return { ok: false, error: taskToolError('infrastructure', e instanceof Error ? e.message : String(e)) }
    }
  }
}

/** The handler of each Planner tool, over the library operations given. */
export function plannerToolHandlers(
  ops: PlannerOperations = realPlannerOperations,
  correction?: { tranche: string; fingerprint: string }
): Record<PlannerToolName, SeatHandler<unknown>> {
  return {
    task_issue_create: guarded(CreateInput, (v) =>
      withBodyFile(v.body, async (file) =>
        issueOutcomeResult(
          await ops.createIssue({
            ghArgs: [
              '--title',
              v.title,
              '--body-file',
              file as string,
              ...labelArgs('--label', v.labels),
              ...(v.milestone ? ['--milestone', v.milestone] : [])
            ]
          })
        )
      )
    ),
    task_issue_edit: guarded(EditInput, (v) =>
      withBodyFile(v.body, async (file) =>
        issueOutcomeResult(
          await ops.editIssue({
            args: [
              String(v.issue),
              ...(v.title !== undefined ? ['--title', v.title] : []),
              ...(file !== null ? ['--body-file', file] : []),
              ...labelArgs('--add-label', v.addLabels)
            ]
          })
        )
      )
    ),
    task_issue_validate: guarded(ValidateInput, (v) =>
      withBodyFile(v.body, async (file) => {
        const common = [
          ...(v.title !== undefined ? ['--title', v.title] : []),
          '--body-file',
          file as string,
          ...labelArgs(v.mode === 'create' ? '--label' : '--add-label', v.labels)
        ]
        const outcome =
          v.mode === 'create'
            ? await ops.createIssue({ ghArgs: common, validateOnly: true })
            : await ops.editIssue({ args: [String(v.issue), ...common], validateOnly: true })
        return issueOutcomeResult(outcome)
      })
    ),
    task_issue_surface: guarded(SurfaceInput, (v) =>
      withBodyFile(v.body, (file) => {
        const outcome = ops.printIssueSurface(['--body-file', file as string])
        if (!outcome.ok) {
          return refused([
            finding(
              'issue-surface',
              outcome.message.trim(),
              "Fix the draft body's `## Surface` and Boundary pins, then call the tool again."
            )
          ])
        }
        return succeeded({ text: outcome.text, set: outcome.set })
      })
    ),
    task_objectives_edit: guarded(ObjectivesInput, async (v) => {
      const flags =
        v.op === 'add'
          ? ['--add', v.sentence, ...(v.part ? ['--part', v.part] : [])]
          : v.op === 'drop'
            ? ['--drop', v.id]
            : ['--replace', v.id, v.sentence]
      const outcome = await ops.editObjectives([String(v.issue), ...flags, '--reason', v.reason])
      if (!outcome.ok) return refused(outcome.findings.map(fromCheckError))
      return succeeded({ version: outcome.version, url: outcome.url, supersedeUrl: outcome.supersedeUrl })
    }),
    task_documentation_edit: guarded(DocumentationInput, async (v) => {
      const outcome = await ops.editDocumentation({ issue: v.issue, documentation: v.documentation, reason: v.reason })
      if (!outcome.ok) return refused(outcome.findings.map(fromCheckError))
      return succeeded({ briefUrl: outcome.briefUrl, recordUrl: outcome.recordUrl })
    }),
    brief_render: guarded(BriefInput, async (v) => {
      const outcome = await ops.renderBrief(
        v.issue !== undefined
          ? { issue: v.issue }
          : {
              trancheSlug: v.tranche as string,
              taskId: v.id as string,
              ...(v.globs ? { globs: v.globs } : {})
            }
      )
      if (!outcome.ok) {
        return refused(
          outcome.missing.length > 0
            ? outcome.missing.map((m) =>
                finding(
                  'brief-render',
                  `the brief cannot be rendered: ${m}`,
                  'Supply the missing fact in the task Issue, then render again.'
                )
              )
            : [finding('brief-render', 'the brief cannot be rendered', 'Check the task Issue, then render again.')]
        )
      }
      return succeeded({ brief: outcome.brief, waiting: outcome.waiting })
    }),
    plan_draft_submit: guarded(DraftSubmitInput, ({ draft, expectedFingerprint }) => {
      if (correction && draft.tranche !== correction.tranche) {
        return refused([
          finding('plan-draft', 'This correction belongs to another tranche.', `Submit only ${correction.tranche}.`)
        ])
      }
      const outcome = ops.submitPlanDraft(draft, correction?.fingerprint ?? expectedFingerprint)
      if (!outcome.ok) {
        return refused(
          outcome.errors.map((e) => ({
            ...finding('plan-draft', e, 'Correct the draft, then submit the whole draft again.'),
            ...(outcome.busy ? { busy: outcome.busy } : {})
          }))
        )
      }
      if (correction) correction.fingerprint = outcome.fingerprint
      return succeeded({ tranche: outcome.tranche, fingerprint: outcome.fingerprint, tasks: outcome.tasks })
    }),
    plan_draft_from_issues: guarded(DraftFromIssuesInput, (v) => {
      if (correction)
        return refused([
          finding('plan-draft', 'This seat is correcting a stored draft.', 'Submit the corrected draft instead.')
        ])
      const outcome = ops.draftPlanFromIssues(v)
      if (!outcome.ok) {
        return refused(
          outcome.errors.map((e) =>
            finding('plan-draft', e, 'Correct what the refusal names on the forge, then call the tool again.')
          )
        )
      }
      return succeeded({ tranche: outcome.tranche, fingerprint: outcome.fingerprint, tasks: outcome.tasks })
    }),
    plan_draft_read: guarded(DraftReadInput, (v) => {
      const outcome = ops.readPlanDraft(v.tranche)
      if (!outcome.ok) {
        return refused([finding('plan-draft', outcome.message, 'Submit the draft with `plan_draft_submit` first.')])
      }
      return succeeded({ draft: outcome.draft, fingerprint: outcome.fingerprint })
    }),
    plan_draft_check: guarded(DraftCheckInput, async (v) => {
      const outcome = await ops.checkPlanDraft(v.tranche)
      if (!outcome.ok) {
        return refused([finding('plan-draft', outcome.message, 'Submit the draft with `plan_draft_submit` first.')])
      }
      const { report } = outcome
      const all = [
        ...report.tasks.flatMap((t) =>
          t.findings.map((e) => fromCheckError({ ...e, message: `task ${t.task}: ${e.message}` }))
        ),
        ...report.cross.map(fromCheckError),
        ...report.coverage.map(fromCheckError)
      ]
      if (report.blocking) return refused(all)
      return succeeded({ fingerprint: report.fingerprint, warnings: all })
    }),
    plan_draft_preview: guarded(DraftPreviewInput, async (v) => {
      const outcome = await ops.previewPlanDraft(v.tranche, v.task)
      if (!outcome.ok) {
        return refused([finding('plan-draft', outcome.message, 'Submit the draft with `plan_draft_submit` first.')])
      }
      const { preview } = outcome
      if (!preview.ok) {
        return refused([...preview.findings, ...preview.tasks.flatMap((t) => t.findings)].map(fromCheckError))
      }
      return succeeded({
        fingerprint: preview.fingerprint,
        revision: preview.revision,
        tasks: preview.tasks.map((t) => ({ task: t.task, issue: t.issue, brief: t.brief, waiting: t.waiting }))
      })
    }),
    plan_review_start: guarded(ReviewStartInput, async (v) => {
      const outcome = await ops.startPlanReview(v.tranche)
      if (!outcome.ok) return refused(outcome.findings)
      return succeeded({
        round: outcome.round,
        fingerprint: outcome.fingerprint,
        agent: outcome.agent,
        verdict: outcome.verdict,
        findings: outcome.findings,
        resolved: outcome.resolved,
        openFindings: outcome.openFindings,
        roundsSpent: outcome.roundsSpent,
        roundsAllowed: outcome.roundsAllowed
      })
    }),
    plan_review_status: guarded(ReviewStatusInput, (v) => {
      const outcome = ops.planReviewStatus(v.tranche)
      if (!outcome.ok) return refused(outcome.findings)
      return succeeded({ status: outcome.status })
    }),
    plan_review_decide: guarded(ReviewDecideInput, (v) => {
      const outcome = ops.decidePlanReview(v)
      if (!outcome.ok) return refused(outcome.findings)
      return succeeded({ decision: outcome.decision, status: outcome.status })
    }),
    plan_approve: guarded(ReviewApproveInput, (v) => {
      const outcome = ops.approvePlanReview(v)
      if (!outcome.ok) return refused(outcome.findings)
      return succeeded({ approval: outcome.approval, status: outcome.status })
    }),
    plan_publish: guarded(PublishInput, async (v) => {
      const outcome = await ops.publishPlan(v)
      if (!outcome.ok) {
        const done = outcome.published.filter((t) => !t.alreadyPublished)
        const kept =
          done.length === 0
            ? []
            : [
                finding(
                  'plan-publish',
                  `published before the refusal: ${done.map((t) => `task ${t.task} as Issue #${t.issue}`).join(', ')}; their numbers stay recorded in the draft`,
                  'Fix the refused task in the draft, then publish again: a task with an Issue number is not written twice.'
                )
              ]
        const renewed =
          outcome.renewedRecords === undefined
            ? []
            : [
                finding(
                  'plan-publish',
                  `review records renewed before the refusal: ${outcome.renewedRecords.map((r) => `task ${r.task} on Issue #${r.issue}, after a change to ${r.changedRelated.map((n) => `#${n}`).join(', ')}`).join('; ')}`,
                  'Look at how each changed related task bears on the renewed one; a later call does not name it again.'
                )
              ]
        const found = outcome.findings.map(fromCheckError)
        return refused([
          ...(outcome.busy ? found.map((f) => ({ ...f, busy: outcome.busy })) : found),
          ...kept,
          ...renewed
        ])
      }
      return succeeded({
        tasks: outcome.tasks,
        warnings: outcome.warnings.map(fromCheckError),
        withoutReviewRecord: outcome.withoutReviewRecord.map(({ task, issue, finding }) => ({
          task,
          issue,
          ...fromCheckError(finding)
        })),
        ...(outcome.renewedRecords === undefined ? {} : { renewedRecords: outcome.renewedRecords })
      })
    })
  }
}
