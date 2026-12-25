'use client'

import { Code, Text, Toggle } from '@vinaya/ui'
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react'
import { ALL_SWITCHES_ON, PERSON_EVERYWHERE, type StationKey, type Switches } from './factory-line'

/* How the page's three switches are set. The line, its presets and the configuration file read the same ones; they live
   as long as the page is open and are kept nowhere. */

interface HeldSwitches {
  switches: Switches
  flip: (key: StationKey) => void
  setAll: (to: Switches) => void
}

const SwitchesContext = createContext<HeldSwitches | null>(null)

export function useSwitches(): HeldSwitches {
  const held = useContext(SwitchesContext)
  if (!held) throw new Error('useSwitches is used outside FactorySwitches')
  return held
}

export function FactorySwitches({ children }: { children: ReactNode }) {
  const [switches, setAll] = useState(PERSON_EVERYWHERE)
  const held = useMemo(
    () => ({ switches, setAll, flip: (key: StationKey) => setAll((now) => ({ ...now, [key]: !now[key] })) }),
    [switches]
  )
  return <SwitchesContext.Provider value={held}>{children}</SwitchesContext.Provider>
}

const PRESETS = [
  { name: 'A person at every station', to: PERSON_EVERYWHERE },
  { name: 'All switches on', to: ALL_SWITCHES_ON }
] as const

/** The two ways to set every station at once. */
export function FactoryPresets() {
  const { switches, setAll } = useSwitches()
  return (
    <div className='flex flex-col items-center gap-4'>
      <div className='flex flex-wrap justify-center gap-2 sm:gap-3'>
        {PRESETS.map(({ name, to }) => {
          const on = switches.plan === to.plan && switches.merge === to.merge && switches.proposal === to.proposal
          return (
            <Toggle
              key={name}
              variant='chip'
              size='lg'
              pressed={on}
              // pressed again, it stays: a preset is left by flipping a station or picking the other one
              onPressedChange={() => setAll(to)}
              className='max-lg:h-11'
            >
              {name}
            </Toggle>
          )
        })}
      </div>
      <Text size='sm' tone='muted' className='m-0 text-center text-balance'>
        One setting that turns all three on is coming. This button previews it. The key <Code>factoryMode</Code> is the
        merge switch alone.
      </Text>
    </div>
  )
}
