import { createCatalogue, openSettingsText } from '@attalabs/vinaya-settings/text'
import { z } from 'zod'
import { KERNEL_CHECK_ENTRY_FIELDS, type KernelConfig } from '../schema/config-schema.js'
import { InvalidConfigError } from './config-loader.js'

/**
 * What the kernel asks of opened settings: a value by its catalogue name. Any opening of the settings library gives
 * it. The type is written here because these declarations are published and the library's package is not.
 */
export type KernelSettings = { get: (name: string) => unknown }

/**
 * Where a process's composition registers the type of its composed
 * configuration, by augmenting this interface with `config: <that type>`. A
 * program that holds no composition reads `KernelConfig`; one that holds one
 * reads the composed type, so a kernel reader's results stay assignable
 * wherever the composed configuration is expected — without the kernel ever
 * importing the process.
 */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by a process's composition
export interface ComposedConfigRegistry {}

/** The configuration type a provider returns: the registered composed type, else `KernelConfig`. */
export type ProvidedConfig = ComposedConfigRegistry extends { config: infer Config extends KernelConfig }
  ? Config
  : KernelConfig

/**
 * How kernel code reads configuration. The kernel never imports a process's
 * composed schema or its loader: a composition root — a command-line entry
 * point, a process's runner entry — installs one provider before any command
 * or run starts, and every kernel read goes through `configProvider()`. A read
 * with no provider installed is refused, naming the call that installs one.
 */
export interface ConfigProvider {
  /** The machine-wide home folder: the global file, the log outbox and the per-repository runtime folders sit under it. */
  readonly homeDir: string
  /** The working tree's configuration, or `null` when none is found; an invalid one throws `InvalidConfigError`. */
  loadConfig(): ProvidedConfig | null
  /** The default branch's configuration, or `null` on any failure; `quiet` prints no fallback line. */
  loadTrustAnchorConfig(options?: { quiet?: boolean }): ProvidedConfig | null
  /** `loadTrustAnchorConfig` without blocking the event loop. */
  loadTrustAnchorConfigAsync(
    fetcher?: () => Promise<string>,
    options?: { quiet?: boolean }
  ): Promise<ProvidedConfig | null>
}

let installed: ConfigProvider | null = null

export const NO_CONFIG_PROVIDER_MESSAGE =
  'no configuration provider is installed — a composition root must call installConfigProvider() before any configuration read'

/** Installs the provider every kernel read uses; a later install replaces it. */
export function installConfigProvider(provider: ConfigProvider): void {
  installed = provider
}

/** Whether a provider is installed. */
export function hasConfigProvider(): boolean {
  return installed !== null
}

/** The installed provider; throws when none is installed. */
export function configProvider(): ConfigProvider {
  if (!installed) throw new Error(NO_CONFIG_PROVIDER_MESSAGE)
  return installed
}

/**
 * `loadConfig` for a caller that must never throw into its host, such as log recording: an invalid file reads as
 * `null`. A command does not use this: it stops on an invalid file.
 */
export function readConfigIfValid(): ProvidedConfig | null {
  try {
    return configProvider().loadConfig()
  } catch (error) {
    if (error instanceof InvalidConfigError) return null
    throw error
  }
}

type CatalogueModule = typeof import('../catalogue.js')

const buildHarnessCatalogue = () => {
  // Required here: the catalogue loads a Log SDK source file, and the shared test setup loads this module.
  const { kernelSettings } = require('../catalogue.js') as CatalogueModule
  return createCatalogue(
    { teamFile: 'vinaya.config.json', machineFile: 'config.json', ownFile: 'vinaya.config.local.json' },
    kernelSettings({
      agentVendors: ['none'],
      hookBlockPrefixes: [],
      logEvents: z.unknown(),
      checkEntryFields: KERNEL_CHECK_ENTRY_FIELDS
    }).map((setting) => ({ ...setting, schema: z.unknown() }))
  )
}

let builtCatalogue: ReturnType<typeof buildHarnessCatalogue> | null = null

/**
 * The harness and Log entries the kernel asks for settings by. Their valid values are left open: the provider's
 * loader has already checked the whole file against the process's composed schema, which knows the names and fields
 * a process adds, so an opening here checks nothing a second time and drops none of them.
 */
function harnessCatalogue() {
  builtCatalogue ??= buildHarnessCatalogue()
  return builtCatalogue
}

/**
 * The settings a loaded configuration holds, opened from its text; every default for `null`, which says there is no
 * file. A caller whose read of the default branch failed keeps its `null` (`defaultBranchSettingsFrom`).
 */
export function settingsFrom(config: object | null): KernelSettings {
  return openSettingsText(harnessCatalogue(), { team: config === null ? null : JSON.stringify(config) })
}

/** `settingsFrom` for the default branch's configuration, where `null` is a read that gave nothing and stays one. */
export function defaultBranchSettingsFrom(config: object | null): KernelSettings | null {
  return config === null ? null : settingsFrom(config)
}

/** The settings of the configuration the provider loads; a broken file throws `InvalidConfigError`. */
export function loadSettings(): KernelSettings {
  return settingsFrom(configProvider().loadConfig())
}

/** `loadSettings` that never throws into its host: a broken file answers with every default (`readConfigIfValid`). */
export function readSettingsIfValid(): KernelSettings {
  return settingsFrom(readConfigIfValid())
}

/** The default branch's settings, or `null` where the provider's read gives none. */
export function loadDefaultBranchSettings(options?: { quiet?: boolean }): KernelSettings | null {
  return defaultBranchSettingsFrom(configProvider().loadTrustAnchorConfig(options))
}

/** `loadDefaultBranchSettings` without blocking the event loop. */
export async function loadDefaultBranchSettingsAsync(options?: { quiet?: boolean }): Promise<KernelSettings | null> {
  return defaultBranchSettingsFrom(await configProvider().loadTrustAnchorConfigAsync(undefined, options))
}

/** The `logs` settings, each asked for by its name, in the shape the schema's `logs` rules take. */
export function logsOf(settings: KernelSettings): Pick<KernelConfig, 'logs'> {
  const whole = settings.get('logs')
  if (whole === false || whole === undefined) return { logs: whole }
  const get = <T>(name: string) => settings.get(name) as T | undefined
  const otlpUrl = get<string>('logs.otlp.url')
  return {
    logs: {
      folder: get<string>('logs.folder'),
      url: get<string>('logs.url'),
      headers: get<Record<string, string>>('logs.headers'),
      readHeaders: get<Record<string, string>>('logs.readHeaders'),
      otlp:
        otlpUrl === undefined ? undefined : { url: otlpUrl, headers: get<Record<string, string>>('logs.otlp.headers') },
      events: settings.get('logs.events')
    }
  }
}

/** The `runtimeDir` setting, asked for by its name, in the shape the schema's `runtimeDir` rules take. */
export function runtimeDirOf(settings: KernelSettings): Pick<KernelConfig, 'runtimeDir'> {
  return { runtimeDir: settings.get('runtimeDir') as string | undefined }
}

/** Removes the installed provider — for tests that prove the refusal. Returns the one it removed. */
export function uninstallConfigProvider(): ConfigProvider | null {
  const previous = installed
  installed = null
  return previous
}
