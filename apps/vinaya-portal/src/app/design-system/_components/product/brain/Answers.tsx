'use client'

import type { StatisticsAnswerId } from '@vinaya/statistics'
import { demoStatisticsDetail } from '@vinaya/statistics/demo'
import { ChromeFrame, StatisticsAnswerCard, StatisticsAnswerTable, StatisticsQuestionList } from '@vinaya/ui'
import { useState } from 'react'
import { ANSWERS } from './demo'

/** A figure the Log gives, and one it cannot give. */
const CARDS = [ANSWERS.find(({ figure }) => figure !== null), ANSWERS.find(({ figure }) => figure === null)].filter(
  (answer) => answer !== undefined
)

export function AnswerCards() {
  return (
    <div className='grid w-full gap-x-4 md:grid-cols-2'>
      {CARDS.map((answer) => (
        <StatisticsAnswerCard key={answer.id} answer={answer} picture />
      ))}
    </div>
  )
}

const DETAIL = demoStatisticsDetail('q1')

export function AnswerTable() {
  return DETAIL ? <StatisticsAnswerTable detail={DETAIL} /> : null
}

export function Questions() {
  const [picked, setPicked] = useState<StatisticsAnswerId>('q1')
  return (
    <ChromeFrame variant='window' className='w-full'>
      <StatisticsQuestionList answers={ANSWERS} picked={picked} onPick={setPicked} />
    </ChromeFrame>
  )
}
