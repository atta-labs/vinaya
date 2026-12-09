'use client'

import { cn } from '@vinaya/ui'
import type { ReactNode } from 'react'
import { ArtCard, ArtHead, Meta } from '../loop-page/loop-kit'

/**
 * The Engine pictures' left card: a file or a log, filling the stage's left 224px, its lines in mono under its head.
 * `tone` colours each line by its place (the lines the picture is talking about lit, the rest quiet); `children` sit
 * at its foot.
 */
export function CodeCard({
  icon,
  name,
  kind,
  lines,
  tone,
  children
}: {
  icon: ReactNode
  name: string
  /** the note on the head's right: what the file is */
  kind: string
  lines: readonly string[]
  tone: (line: number) => string
  children?: ReactNode
}) {
  return (
    <ArtCard className='top-0 left-0 h-76 w-56'>
      <ArtHead icon={icon} aside={<Meta>{kind}</Meta>}>
        {name}
      </ArtHead>
      <span className='absolute inset-x-4 top-16 flex flex-col gap-2.5'>
        {/* a file can say the same line twice: each line is keyed by its place, which never changes */}
        {lines.map((text, line) => (
          <Meta key={`${line}-${text}`} className={cn('whitespace-pre transition-colors duration-300', tone(line))}>
            {text}
          </Meta>
        ))}
      </span>
      {children && <span className='absolute bottom-4 left-4'>{children}</span>}
    </ArtCard>
  )
}
