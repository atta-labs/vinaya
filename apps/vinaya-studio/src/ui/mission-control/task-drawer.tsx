'use client'

import { TaskDrawer as SharedTaskDrawer } from '@vinaya/ui'
import type { ComponentProps } from 'react'
import { useStudioLinks } from './links'

export { feedMarkOf, PERSON_NEEDED_STATES, StoryMark, updateTimeText, waitText } from '@vinaya/ui'

/** The shared drawer, linking to Studio's task page and reading Studio's terminal endpoint. */
export function TaskDrawer(props: ComponentProps<typeof SharedTaskDrawer>) {
  return <SharedTaskDrawer links={useStudioLinks()} {...props} />
}
