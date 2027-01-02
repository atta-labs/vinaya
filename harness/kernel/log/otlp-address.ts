import { logsOf, type UntrustedSettings } from '../config/loader/config-provider.js'
import { resolveLogsHeaderValues } from '../config/schema/config-schema.js'
import { DEFAULT_BRANCH_SETTINGS_UNAVAILABLE } from './local-copy-writer.js'
import { logsCredentialMissing } from './log-sink.js'

type AddressDecision =
  | { kind: 'address'; url: string; headers?: Record<string, string> }
  | { kind: 'none'; reason: string }

export function resolveOtlpAddress(input: {
  localSettings: UntrustedSettings
  trustAnchorSettings: UntrustedSettings | null
  unattended: boolean
  env: NodeJS.ProcessEnv
}): AddressDecision {
  const ci = Boolean(input.env.GITHUB_ACTIONS || input.env.CI)
  const anchored = input.unattended || ci
  const settings = anchored ? input.trustAnchorSettings : input.localSettings
  const chosen = settings === null ? null : logsOf(settings)
  if (input.localSettings.get('logs') === false || chosen?.logs === false) {
    return { kind: 'none', reason: 'logging is disabled' }
  }
  if (anchored && !chosen) return { kind: 'none', reason: DEFAULT_BRANCH_SETTINGS_UNAVAILABLE }
  const address = chosen?.logs?.otlp
  if (!address) {
    return { kind: 'none', reason: anchored ? 'default branch has no logs.otlp address' : 'no logs.otlp address' }
  }
  if (logsCredentialMissing(address.headers, input.env)) {
    // A header whose credential variable is unset would post every record unauthenticated, to be refused and
    // retried; the records wait in the local copy instead until the variable is set.
    return {
      kind: 'none',
      reason: ci
        ? 'CI is missing an OpenTelemetry header credential'
        : 'the logs.otlp headers name a credential variable that is not set'
    }
  }
  return { kind: 'address', url: address.url, headers: resolveLogsHeaderValues(address.headers, input.env) }
}
