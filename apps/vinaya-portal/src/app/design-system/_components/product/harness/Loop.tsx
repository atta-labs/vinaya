'use client'

import { LoopMark } from '../../../../(site)/_components/LoopPanel'
import type { LoopKind } from '../../../../(site)/_components/loop-page/loop-kind'
import { Replay, State, States } from '../../sheet'

const LOOPS: readonly { kind: LoopKind; name: string }[] = [
  { kind: 'plan', name: 'Plan and review' },
  { kind: 'dev', name: 'Build and review' }
]

export function Loop() {
  return (
    <Replay what='loop marks'>
      {(run) => (
        <States label='The two loops'>
          {LOOPS.map(({ kind, name }) => (
            <State key={kind} name={name}>
              <span className='block w-64'>
                <LoopMark key={run} kind={kind} size='fill' />
              </span>
            </State>
          ))}
        </States>
      )}
    </Replay>
  )
}
