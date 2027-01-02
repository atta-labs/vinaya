import { kernelSettings } from '@harness/kernel/config/catalogue.js'
import { kernelConfigFragment } from '@harness/kernel/config/schema/config-schema.js'
import { createCatalogue, type Setting } from '@attalabs/vinaya-settings'
import { z } from 'zod'
import { VINAYA_SETTINGS } from './catalogue.js'
import {
  settingNames,
  VINAYA_CONFIG_FILENAME,
  VINAYA_CONFIG_FRAGMENT,
  VINAYA_GLOBAL_CONFIG_FILENAME,
  VINAYA_KERNEL_LEAVES,
  LOCAL_OVERRIDE_FILENAME
} from './vinaya-config-fragment.js'

// The one catalogue of every setting of `vinaya.config.json`: the kernel's keys, the Log's among them, and Vinaya's.

const NAMES = settingNames(z.object({ ...kernelConfigFragment(VINAYA_KERNEL_LEAVES), ...VINAYA_CONFIG_FRAGMENT }))

const { hardSettings } = VINAYA_SETTINGS

/** A misspelled lock would lock nothing, so a name that is no setting is refused, as the configuration's schema does. */
const lockList: Setting<string[], 'default-branch'> = {
  ...hardSettings,
  schema: z.array(z.string()).superRefine((locks, ctx) => {
    locks.forEach((name, index) => {
      if (NAMES.has(name)) return
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index], message: `"${name}" is not a setting` })
    })
  })
}

export const VINAYA_CATALOGUE = createCatalogue(
  {
    teamFile: VINAYA_CONFIG_FILENAME,
    machineFile: VINAYA_GLOBAL_CONFIG_FILENAME,
    ownFile: LOCAL_OVERRIDE_FILENAME,
    lockList: 'hardSettings'
  },
  [...kernelSettings(VINAYA_KERNEL_LEAVES), ...Object.values({ ...VINAYA_SETTINGS, hardSettings: lockList })]
)
