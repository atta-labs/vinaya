'use client'

import { TaskDrawer as SharedTaskDrawer } from '@vinaya/ui'
import type { ComponentProps } from 'react'
import { useBrainLinks } from './links'

export { feedMarkOf, PERSON_NEEDED_STATES, StoryMark, updateTimeText, waitText } from '@vinaya/ui'

/** The shared drawer, linking to the Brain's task page and reading the Brain's terminal endpoint. */
export function TaskDrawer(props: ComponentProps<typeof SharedTaskDrawer>) {
  return <SharedTaskDrawer links={useBrainLinks()} {...props} />
}
