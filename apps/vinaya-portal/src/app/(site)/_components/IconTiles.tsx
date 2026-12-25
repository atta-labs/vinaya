import { ShowcaseGrid, ShowcaseTile } from '@vinaya/ui'
import type { LucideIcon } from 'lucide-react'
import type { ComponentProps } from 'react'

/** A few points at a glance: one tile each, with its icon over its title and line. */
export function IconTiles({
  tiles,
  size,
  tileClassName
}: {
  tiles: readonly { icon: LucideIcon; title: string; line: string }[]
  size?: ComponentProps<typeof ShowcaseTile>['size']
  /** How many of the grid's columns a tile takes, where no `size` says it. */
  tileClassName?: string
}) {
  return (
    <ShowcaseGrid>
      {tiles.map(({ icon: Icon, title, line }) => (
        <ShowcaseTile
          key={title}
          icon={<Icon aria-hidden className='size-7 text-foreground' strokeWidth={1.5} />}
          title={title}
          size={size}
          className={tileClassName}
        >
          {line}
        </ShowcaseTile>
      ))}
    </ShowcaseGrid>
  )
}
