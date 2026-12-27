import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../contract/catalogue.js'
import type { SpanParent } from '../contract/ids.js'
import { FINDING_CATEGORIES } from '../contract/vocabulary.js'
import { emitEvent, runSpanRef, type WriterCore } from './attributes.js'

export type ReviewVerdicts = {
  seats: readonly { seat: string; verdict: string }[]
  blockingCount: number
  findings: readonly {
    id: string
    severity: string
    place: string
    blocking: boolean
    seat?: string
    category?: string
  }[]
  /** The round the verdicts belong to, when the writing process did not start it; else the round open here. */
  parent?: SpanParent
}

export type FindingsCompared = {
  open: readonly string[]
  resolved: readonly string[]
  new: readonly string[]
  recurring: readonly string[]
  /** Durable finding identities; left out, all of them, by a writer that keeps none. Never an empty stand-in. */
  openIds?: readonly string[]
  carriedIds?: readonly string[]
  newIds?: readonly string[]
  resolvedIds?: readonly string[]
  reopenedIds?: readonly string[]
}

const isCategory = (value: string | undefined): value is string =>
  value !== undefined && (FINDING_CATEGORIES as readonly string[]).includes(value)

/** Each finding's category, `unknown` for one that names none; nothing when no finding names a category in the list. */
function categoriesOf(findings: ReviewVerdicts['findings']): string[] | undefined {
  if (!findings.some((f) => isCategory(f.category))) return undefined
  return findings.map((f) => (isCategory(f.category) ? f.category : 'unknown'))
}

export function reviewVerdicts(core: WriterCore, detail: ReviewVerdicts): void {
  emitEvent(
    core,
    E.reviewVerdicts,
    {
      [A.seats]: detail.seats.map(({ seat }) => seat),
      [A.verdicts]: detail.seats.map(({ verdict }) => verdict),
      [A.blockingCount]: detail.blockingCount,
      [A.findingIds]: detail.findings.map(({ id }) => id),
      [A.findingSeverities]: detail.findings.map(({ severity }) => severity),
      [A.findingSeats]: detail.findings.map(({ seat }) => seat ?? ''),
      [A.findingPlaces]: detail.findings.map(({ place }) => place),
      [A.findingBlocking]: detail.findings.map(({ blocking }) => blocking),
      [A.findingCategories]: categoriesOf(detail.findings)
    },
    detail.parent ?? core.current.round ?? runSpanRef(core)
  )
}

export function findingsCompared(core: WriterCore, detail: FindingsCompared): void {
  emitEvent(
    core,
    E.findingsCompared,
    {
      [A.findingsOpen]: [...detail.open],
      [A.findingsResolved]: [...detail.resolved],
      [A.findingsNew]: [...detail.new],
      [A.findingsRecurring]: [...detail.recurring],
      [A.findingsOpenIds]: detail.openIds && [...detail.openIds],
      [A.findingsCarriedIds]: detail.carriedIds && [...detail.carriedIds],
      [A.findingsNewIds]: detail.newIds && [...detail.newIds],
      [A.findingsResolvedIds]: detail.resolvedIds && [...detail.resolvedIds],
      [A.findingsReopenedIds]: detail.reopenedIds && [...detail.reopenedIds]
    },
    core.current.round ?? runSpanRef(core)
  )
}
