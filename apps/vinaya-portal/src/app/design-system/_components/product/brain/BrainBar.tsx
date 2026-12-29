'use client'

import { BrainAbout, type BrainAboutProps, BrainHeader, FrameSurface, MotionProvider } from '@vinaya/ui'
import { useState } from 'react'
import { OnScreen, Row } from '../../sheet'

const SCREENS = [
  { label: 'Mission Control', href: '#brain-bar', active: true },
  { label: 'Statistics', href: '#brain-bar', active: false },
  { label: 'Findings', active: false },
  { label: 'Proposals', active: false }
] as const

const nothing = () => {}

function Specimen() {
  const [paused, setPaused] = useState(false)
  const about: BrainAboutProps = {
    repositories: [{ name: 'acme/widgets', tasks: 4 }],
    chosen: 'acme/widgets',
    onChoose: nothing,
    workflows: ['vinaya-strict'],
    workflow: 'vinaya-strict',
    onChooseWorkflow: nothing,
    ran: null,
    lastUpdate: 'unknown',
    paused,
    onPause: setPaused,
    website: '#brain-bar'
  }
  return (
    <>
      <Row name='closed'>
        {/* The bar takes its wide form from the window, so it is drawn at a window's width and scaled into the row. */}
        <div className='w-full lg:w-260 lg:[zoom:0.6]'>
          <BrainHeader {...about} homeHref='#brain-bar' screens={SCREENS} pulse={{ tone: 'live', text: 'live' }} />
        </div>
      </Row>
      <Row name='Settings, open'>
        <FrameSurface className='w-212 max-w-full overflow-x-auto'>
          <BrainAbout {...about} />
        </FrameSurface>
      </Row>
    </>
  )
}

/** Vinaya Brain's top bar, and what its Settings holds. */
export function BrainBar() {
  return (
    <OnScreen>
      <MotionProvider>
        <Specimen />
      </MotionProvider>
    </OnScreen>
  )
}
