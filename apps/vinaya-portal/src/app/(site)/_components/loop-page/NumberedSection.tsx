import { cn, ShowcaseHeading } from '@vinaya/ui'
import type { ComponentProps, ReactNode } from 'react'
import { WRAP } from '../../vinaya-process/_components/process-styles'
import { AuraGlow } from '../AuraGlow'

/** every section's room above and below; the hero takes the whole first screen instead */
export const SECTION = 'py-20 md:py-28'

/** One thing a page says, in its numbered run: its number and name as a muted eyebrow, its big title and its line over
 * what it shows, with one soft light behind. */
export function NumberedSection({
  id,
  number,
  name,
  title,
  line,
  aura,
  children
}: {
  /** the title's own id, which names the section */
  id: string
  number: number
  name: string
  title: string
  line: ReactNode
  aura: ComponentProps<typeof AuraGlow>
  children: ReactNode
}) {
  return (
    <ShowcaseHeading
      id={id}
      eyebrow={`${String(number).padStart(2, '0')} · ${name}`}
      eyebrowTone='muted'
      title={title}
      line={line}
      className={cn(WRAP, SECTION, 'relative isolate')}
    >
      <AuraGlow {...aura} />
      {children}
    </ShowcaseHeading>
  )
}
