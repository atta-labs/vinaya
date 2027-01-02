import { z } from 'zod'
import { type CustomEventDeclarations, CustomEventDeclarationsSchema } from './contract/custom.js'

/*
 * The Log's settings, one entry each: its valid values and its default, written here once. It imports only `zod` and
 * the event declaration rules, so a website can load it. The entries are plain data typed here, because the package
 * is published alone and names no private package.
 */

export type LogSetting<T> = {
  /** The dotted path of the setting inside a settings file. */
  name: string
  help: string
  group: string
  schema: z.ZodType<T, z.ZodTypeDef, unknown>
  /** The value when no file sets one; `undefined` when there is none. */
  default: T
  /** The team's file in the checkout. */
  readFrom: 'checkout'
  /**
   * What a caller running with nobody at it must do beyond that. `both-copies`: a value the checkout gives counts
   * only when the default branch gives the same. `default-branch`: take the default branch's. `default`: take the
   * default. Absent, no such rule.
   */
  unattended?: 'both-copies' | 'default-branch' | 'default'
  machineFile: 'may-set'
  ownFile: { may: 'nothing' }
  writtenBy: 'team'
  public: boolean
}

/** `path.isAbsolute` of the platform the program runs on, without loading `node:path`. */
function isAbsolutePath(path: string): boolean {
  const windows = (globalThis as { process?: { platform?: string } }).process?.platform === 'win32'
  return windows ? /^(?:[\\/]|[A-Za-z]:[\\/])/.test(path) : path.startsWith('/')
}

export const absolutePathSchema = (label: string) =>
  z
    .string()
    .min(1)
    .refine((v) => isAbsolutePath(v), { message: `${label}: must be an absolute path` })

const urlSchema = z.string().url()
const otlpUrlSchema = z
  .string()
  .url()
  .regex(/^https?:\/\//i)
const headersSchema = z.record(z.string())
const otlpSchema = z.object({ url: otlpUrlSchema, headers: headersSchema.optional() }).strict()
const wholeDaysSchema = z
  .number({ invalid_type_error: 'must be a whole number of days' })
  .int({ message: 'must be a whole number of days' })
  .min(1, { message: 'must be at least 1' })
const sendSecondsSchema = z
  .number({ invalid_type_error: 'must be a number of seconds' })
  .min(1, { message: 'must be at least 1' })
  .max(60, { message: 'must be at most 60' })

function entry<T>(
  name: string,
  help: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  fallback: T,
  shown: boolean,
  unattended?: LogSetting<T>['unattended']
): LogSetting<T> {
  return {
    name,
    help,
    group: 'Log',
    schema,
    default: fallback,
    readFrom: 'checkout',
    ...(unattended === undefined ? {} : { unattended }),
    machineFile: 'may-set',
    ownFile: { may: 'nothing' },
    writtenBy: 'team',
    public: shown
  }
}

const folder = entry(
  'logs.folder',
  'The folder records are written to.',
  absolutePathSchema('logs.folder').optional(),
  undefined,
  false,
  'both-copies'
)
const url = entry('logs.url', 'The server records are sent to.', urlSchema.optional(), undefined, false, 'both-copies')
const otlpAddress = entry(
  'logs.otlp.url',
  'The OpenTelemetry base address.',
  otlpUrlSchema.optional(),
  undefined,
  false,
  'default-branch'
)
const otlpHeaders = entry(
  'logs.otlp.headers',
  'The headers sent to the OpenTelemetry address.',
  headersSchema.optional(),
  undefined,
  false,
  'default-branch'
)
const headers = entry(
  'logs.headers',
  'The headers sent to the server.',
  headersSchema.optional(),
  undefined,
  false,
  'default-branch'
)
// These hold a credential: a caller sends them only to the `logs.url` of the same file they were read from.
const readHeaders = entry(
  'logs.readHeaders',
  'The headers a read of the server carries, sent only to the logs.url of the same configuration.',
  headersSchema.optional(),
  undefined,
  false
)
// Its own constant keeps the published `DEFAULT_KEEP_DAYS` typed as the number itself.
const KEEP_DAYS = 90 as const
const keepDays = {
  ...entry<number>('logs.keepDays', "Days a run's local copy is kept.", wholeDaysSchema, KEEP_DAYS, true, 'default'),
  default: KEEP_DAYS
}
const keepUnsentDays = entry<number>(
  'logs.keepUnsentDays',
  'Days a file with an undelivered record is kept.',
  wholeDaysSchema,
  30,
  true,
  'default'
)
const sendSeconds = entry<number>(
  'logs.sendSeconds',
  "Seconds a process's exit waits on sending.",
  sendSecondsSchema,
  3,
  true,
  'default'
)
const events = entry<CustomEventDeclarations | undefined>(
  'logs.events',
  "The repository's own log events.",
  CustomEventDeclarationsSchema.optional(),
  undefined,
  true
)

/** The `logs` object as the Log's own settings files hold it. */
const logsObjectSchema = z
  .object({
    folder: folder.schema,
    url: url.schema,
    otlp: otlpSchema.optional(),
    headers: headers.schema,
    readHeaders: readHeaders.schema,
    keepDays: wholeDaysSchema.optional(),
    keepUnsentDays: wholeDaysSchema.optional(),
    sendSeconds: sendSecondsSchema.optional(),
    events: z.unknown().optional()
  })
  .strict()
  .refine((v) => [v.folder, v.url].filter((x) => x !== undefined).length <= 1, {
    message: 'logs: set at most one of folder/url'
  })
  .refine((v) => v.headers === undefined || v.url !== undefined, { message: 'logs: headers requires url' })
  .refine((v) => v.readHeaders === undefined || v.url !== undefined || v.otlp !== undefined, {
    message: 'logs: readHeaders requires otlp or url'
  })

export const logsValueSchema = logsObjectSchema.or(z.literal(false))

/** The whole `logs` setting: `false` turns the Log off. */
const logs = entry<z.infer<typeof logsValueSchema> | undefined>(
  'logs',
  'Where the Log keeps and sends its records; false turns it off.',
  logsValueSchema.optional(),
  undefined,
  false,
  'both-copies'
)

/** Every Log setting. `logs` comes last, so a bad value is reported under the key that holds it. */
export const LOG_SETTINGS = {
  folder,
  url,
  otlpUrl: otlpAddress,
  otlpHeaders,
  headers,
  readHeaders,
  keepDays,
  keepUnsentDays,
  sendSeconds,
  events,
  logs
} as const
