import { Text } from '@vinaya/ui'
import { ArrowUpRight } from 'lucide-react'
import { NamedIcon } from './icons'

/** The title of a bento tile that is a link to a product: its drawn icon, its name, and an arrow, faint at rest, that
 * lights and moves out under the pointer (the tile is the `group`). */
export function TileLinkTitle({ icon, name }: { icon: string; name: string }) {
  return (
    <Text as='span' size={{ base: 'xl', lg: '2xl' }} className='flex w-full items-center gap-2.5'>
      <NamedIcon name={icon} size='heading' />
      {name}
      <span
        aria-hidden
        className='ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground transition-all duration-300 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:border-foreground/40 group-hover:bg-foreground group-hover:text-background motion-reduce:transition-none'
      >
        <ArrowUpRight className='size-4' />
      </span>
    </Text>
  )
}
