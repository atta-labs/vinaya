/**
 * What the Worker reads of the Log SDK: the stored-event contract — the store's line classifier and identity, the
 * redaction and the schemas — and, for the OpenTelemetry routes, the record check on `vinaya.*` names and the run's
 * trace id, which the store module re-exports. The Worker cannot load the package's root entry,
 * `@attalabs/vinaya-log-sdk`, because that entry also holds the writer and the sender, which need Node modules the
 * Worker runtime does not provide; so it reads the package's declared contract entry,
 * `@attalabs/vinaya-log-sdk/contract`, whose `workerd` and `source` conditions name its source, so neither the bundle
 * nor the tests need the package built. The harness reaches the SDK by its root name; the Worker's bundle
 * (`wrangler.jsonc` `alias`, an exact-name match) and its test pool (`vitest.config.ts`, a pattern anchored at both
 * ends) resolve that root name, and only it, to this file. Every name here is one the package's root entry exports.
 */
export * from '@attalabs/vinaya-log-sdk/contract'
