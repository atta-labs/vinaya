/**
 * The silence limits, in minutes, of a configuration that sets none. It imports nothing, so Mission Control's
 * reading, which is bundled for a screen, can take them without the configuration schema.
 */
export const MISSION_CONTROL_DEFAULT_MINUTES = { quiet: 5, presumedDead: 10 } as const
