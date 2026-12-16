/**
 * The package's reader entry, `@attalabs/vinaya-log-sdk/reader`: the part that reads records back — the folder and
 * OTLP sources, the line reader, the ordering, the reader that merges sources, the record shape and identity, the
 * trust rule, and the lookup of a span's latest open start. It also carries the span id the earlier-format
 * converter gives an agent. Every name it exports is also exported by the root entry.
 */
export { agentSpanIdFor } from './contract/convert-map.js'
export { createFolderSource, type FolderSourceOptions } from './reader/folder-source.js'
export {
  createLineReader,
  type LineProblem,
  type LineReader,
  type LineResult,
  readOtlpDocument
} from './reader/lines.js'
export { createOrdering, type Ordered, type ReadGap } from './reader/order.js'
export {
  createOtlpSource,
  type OtlpPage,
  type OtlpSourceOptions,
  type OtlpSupplier
} from './reader/otlp-source.js'
export {
  type AttributeValue,
  type Attributes,
  identityOf,
  type OtelRecord,
  type RecordKind
} from './reader/records.js'
export {
  createReader,
  type Reader,
  type ReaderOptions,
  type ReaderUpdate,
  type RecordSource,
  type SourceBatch,
  type SourceProblem
} from './reader/source.js'
export { latestOpenStart } from './reader/span-start.js'
export { applyTrust } from './reader/trust.js'
