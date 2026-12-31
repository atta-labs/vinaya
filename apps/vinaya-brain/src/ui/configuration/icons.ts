import {
  AgentIcon,
  CliIcon,
  ConfigurationIcon,
  DeliveryIcon,
  EventsIcon,
  FactoryModeIcon,
  FindingsIcon,
  type IconProps,
  LogIcon,
  MachineIcon,
  OperatorIcon,
  OwnChecksIcon,
  ReviewerIcon,
  RunBrainIcon,
  VinayaBrainIcon,
  VinayaHarnessIcon
} from '@vinaya/ui'
import type { ComponentType } from 'react'
import type { ConfigurationPart } from '@/lib/configuration/settings'

type Icon = ComponentType<IconProps>

export const PART_ICONS: Record<ConfigurationPart['id'], Icon> = {
  harness: VinayaHarnessIcon,
  log: LogIcon,
  brain: VinayaBrainIcon
}

/** One drawing for each section, from the site's own set. */
export const SECTION_ICONS: Record<string, Icon> = {
  'who-decides': FactoryModeIcon,
  'ai-agents': AgentIcon,
  reviews: ReviewerIcon,
  limits: ConfigurationIcon,
  computers: MachineIcon,
  'texts-and-tests': OwnChecksIcon,
  'set-in-another-place': CliIcon,
  'what-is-recorded': EventsIcon,
  'where-it-goes': DeliveryIcon,
  'the-copy-on-a-computer': MachineIcon,
  problems: FindingsIcon,
  help: OperatorIcon,
  'this-website': RunBrainIcon
}
