'use client'

import { ChromeFrame, type FeedMarkName, LiveFeed, StoryMark, useMockMissionControl } from '@vinaya/ui'
import { memo } from 'react'
import { OnScreen, State, States } from '../../sheet'
import { useFeedState } from './demo'

const MARK_WORDS: Record<FeedMarkName, string> = {
  chevron: 'Progress',
  tick: 'Done',
  cross: 'Failed',
  warning: 'Warning',
  person: 'Needs a person'
}

const SteadyFeed = memo(LiveFeed)

function Live() {
  return <SteadyFeed state={useFeedState(useMockMissionControl().state)} />
}

/** The five signs a line can start with, then the feed they are read in. */
export function Feed() {
  return (
    <>
      <States label='Signs of a feed line'>
        {(Object.keys(MARK_WORDS) as FeedMarkName[]).map((mark) => (
          <State key={mark} name={MARK_WORDS[mark]}>
            <StoryMark mark={mark} />
          </State>
        ))}
      </States>
      <OnScreen>
        <ChromeFrame variant='window' className='flex h-110 flex-col'>
          <Live />
        </ChromeFrame>
      </OnScreen>
    </>
  )
}
