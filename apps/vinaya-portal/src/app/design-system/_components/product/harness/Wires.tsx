'use client'

import { LiveMark, type LiveMarkSignal, Wire, WireLight } from '@vinaya/ui'
import { State, States } from '../../sheet'

const WIRES = [
  { name: 'Not yet', done: false, lit: false },
  { name: 'Done', done: true, lit: false },
  { name: 'Working', done: false, lit: true }
]

export function StationWire() {
  return (
    <States label='States of a wire'>
      {WIRES.map(({ name, done, lit }) => (
        <State key={name} name={name}>
          <Wire done={done} className='w-24'>
            {lit ? <WireLight className='top-0 left-1/2' /> : null}
          </Wire>
        </State>
      ))}
    </States>
  )
}

const SIGNALS: readonly { signal: LiveMarkSignal; name: string }[] = [
  { signal: 'live', name: 'Sending' },
  { signal: 'quiet', name: 'Quiet' }
]

export function LiveHexagon() {
  return (
    <States label='States of the live hexagon'>
      {SIGNALS.map(({ signal, name }) => (
        <State key={signal} name={name}>
          <LiveMark signal={signal} />
        </State>
      ))}
    </States>
  )
}
