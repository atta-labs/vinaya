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
  /**
   * The team's file in the checkout. A caller that runs unattended also reads the default branch's copy and honours a
   * destination, or a header, only as both copies give it.
   */
  readFrom: 'checkout'
  machineFile: 'may-set'
  ownFile: { may: 'nothing' }
  writtenBy: 'team'
  public: boolean
}

/** `path.isAbsolute` of the platform the program runs on, without loading `node:path`. */
export function isAbsolutePath(path: string): boolean {
  const windows = (globalThis as { process?: { platform?: string } }).process?.platform === 'win32'
  return windows ? /^(?:[\\/]|[A-Za-z]:[\\/])/.test(path) : path.startsWith('/')
}

export const absolutePathSchema = (label: string) =>
  z
    .string()
    .min(1)
    .refine((v) => isAbsolutePath(v), { message: `${label}: must be an absolute path` })

const urlSchema = z.string().url()
export const otlpUrlSchema = z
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
  shown: boolean
): LogSetting<T> {
  return {
    name,
    help,
    group: 'Log',
    schema,
    default: fallback,
    readFrom: 'checkout',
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
  false
)
const url = entry('logs.url', 'The server records are sent to.', urlSchema.optional(), undefined, false)
const otlpAddress = entry(
  'logs.otlp.url',
  'The OpenTelemetry base address.',
  otlpUrlSchema.optional(),
  undefined,
  false
)
const otlpHeaders = entry(
  'logs.otlp.headers',
  'The headers sent to the OpenTelemetry address.',
  headersSchema.optional(),
  undefined,
  false
)
const headers = entry('logs.headers', 'The headers sent to the server.', headersSchema.optional(), undefined, false)
const readHeaders = entry(
  'logs.readHeaders',
  'The headers a read of the server carries.',
  headersSchema.optional(),
  undefined,
  false
)
// Its own constant keeps the published `DEFAULT_KEEP_DAYS` typed as the number itself.
const KEEP_DAYS = 90 as const
const keepDays = {
  ...entry<number>('logs.keepDays', "Days a run's local copy is kept.", wholeDaysSchema, KEEP_DAYS, true),
  default: KEEP_DAYS
}
const keepUnsentDays = entry<number>(
  'logs.keepUnsentDays',
  'Days a file with an undelivered record is kept.',
  wholeDaysSchema,
  30,
  true
)
const sendSeconds = entry<number>(
  'logs.sendSeconds',
  "Seconds a process's exit waits on sending.",
  sendSecondsSchema,
  3,
  true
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
  false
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
