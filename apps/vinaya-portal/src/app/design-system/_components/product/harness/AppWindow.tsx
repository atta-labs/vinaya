import { DEFAULT_STATISTICS_FILTERS } from '@vinaya/statistics'
import { demoStatisticsPicture } from '@vinaya/statistics/demo'
import { ChromeFrame, StatisticsBarList, Text } from '@vinaya/ui'

const picture = demoStatisticsPicture(DEFAULT_STATISTICS_FILTERS)
const answer = picture.kind === 'answers' ? picture.answers.find(({ id }) => id === 'q6') : undefined

export function AppWindow() {
  if (!answer) return null
  return (
    <ChromeFrame variant='window' className='w-full max-w-lg'>
      <div className='border-b border-border px-4 py-3'>
        <Text as='span' variant='eyebrow' size='2xs' tone='muted'>
          {answer.question}
        </Text>
      </div>
      <div className='p-4'>
        <StatisticsBarList bars={answer.bars} />
      </div>
    </ChromeFrame>
  )
}
