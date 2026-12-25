'use client'

import { Badge, CodeWindow, Text } from '@vinaya/ui'
import { FileCode2 } from 'lucide-react'
import { ArrowLink } from '@/app/(site)/_components/ArrowLink'
import { configFile, MERGE_LINE } from './factory-line'
import { useSwitches } from './FactorySwitches'

/** The configuration file behind the line: the page's limits, each at its default, and the merge switch as the line has
 * it, lit. */
export function ConfigWindow() {
  const { switches } = useSwitches()
  return (
    <CodeWindow
      name='vinaya.config.json'
      icon={<FileCode2 aria-hidden />}
      code={configFile(switches.merge)}
      size='xs'
      lineNumbers
      highlight={[MERGE_LINE]}
      // every value here is what an absent key means already, so there is nothing to copy
      copy={false}
      status={
        <Badge
          variant='status'
          size='sm'
          tone={switches.merge ? 'success' : undefined}
          className='shrink-0 whitespace-nowrap'
        >
          {switches.merge ? 'merge: Vinaya' : 'merge: a person'}
        </Badge>
      }
      foot={
        <div className='flex flex-wrap items-center justify-between gap-x-6'>
          <Text as='span' size='sm' tone='muted'>
            Each limit here is at its default.
          </Text>
          <ArrowLink href='/docs/features/configuration/the-file-and-its-keys#factorymode' small>
            The merge switch
          </ArrowLink>
        </div>
      }
    />
  )
}
