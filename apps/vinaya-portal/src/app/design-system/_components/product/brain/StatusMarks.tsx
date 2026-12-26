'use client'

import { STATUS_TABLE, type StatusKind, StatusMark, type StatusMarkProps } from '@vinaya/ui'
import { Row } from '../../sheet'

const KINDS = Object.keys(STATUS_TABLE) as StatusKind[]

/** One mark of the table. An agent's also says whose it is; the table pairs each kind with its own states. */
const markOf = (kind: StatusKind, state: string) =>
  ({ kind, state, ...(kind === 'seat' && { seat: 'Developer', mark: 'developer' }) }) as StatusMarkProps

/** Every kind and state of the library's one status table, printed from it. */
export function StatusMarks() {
  return KINDS.map((kind) => (
    <Row key={kind} name={kind.replaceAll('-', ' ')}>
      <ul aria-label={`States of a ${kind.replaceAll('-', ' ')}`} className='flex flex-wrap gap-x-8 gap-y-5'>
        {Object.keys(STATUS_TABLE[kind]).map((state) => (
          <li key={state} className='min-w-0'>
            <StatusMark {...markOf(kind, state)} />
          </li>
        ))}
      </ul>
    </Row>
  ))
}
