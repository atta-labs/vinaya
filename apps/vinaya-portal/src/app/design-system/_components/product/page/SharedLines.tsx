import { BuiltAndComing, CommandSteps, SwitchRules } from '@/app/(site)/factory/_components/FactorySections'
import { GateRows, WayCards } from '@/app/(site)/harness/_components/HarnessSections'
import { Shown } from './Shown'

/* The shapes that set things on shared lines, each as the page that uses it draws it, without the words over it.
   Their titles stand one step under the block's own. */

export function RuleColumns() {
  return (
    <Shown where='The four rules, on the factory page'>
      <SwitchRules level={4} />
    </Shown>
  )
}

export function ListPair() {
  return (
    <Shown where='What you can use now, on the factory page'>
      <BuiltAndComing level={4} />
    </Shown>
  )
}

export function PanelRows() {
  return (
    <Shown where='The gates, on the Harness page'>
      <GateRows level={4} />
    </Shown>
  )
}

export function CardsWithFoot() {
  return (
    <Shown where='The four ways of work, on the Harness page'>
      <WayCards level={4} />
    </Shown>
  )
}

export function CommandsOnPlate() {
  return (
    <Shown where='The one command, on the factory page'>
      <CommandSteps level={4} />
    </Shown>
  )
}
