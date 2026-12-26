import { ArrowUpRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { NextLink } from '../lib/next-link'
import { CONTAINER_MATERIAL, textureClass } from '../lib/texture'
import { cn } from '../lib/utils'
import type { HeadingLevel } from '../types'
import { TerminalCommand } from './terminal-command'
import { Heading } from './typography/heading'
import { Text } from './typography/text'

export interface BandCommand {
  /** The small words over the command, a link to its docs. */
  label: string
  command: string
  href: string
  /** What the command does, in a sentence under it. */
  does?: ReactNode
}

export interface CommandBandProps {
  /** One phrase, or the lines it is made of. */
  heading?: ReactNode
  level?: HeadingLevel
  commands: readonly BandCommand[]
  /** What holds for all the commands, under them. */
  lead?: ReactNode
  /** The way on, closing the band: large, underlined, on its own line. */
  link?: { href: string; label: string }
  /** What stands at the band's right, a mark for one; over the words on a narrow screen. */
  aside?: ReactNode
}

/** A command stays on one line and is scrolled inside its box where even a whole row is too narrow for it; the room over
 * and under it keeps its descenders from being cut. */
const ONE_LINE =
  '**:data-[slot=terminal-command-text]:-my-1 **:data-[slot=terminal-command-text]:overflow-x-auto **:data-[slot=terminal-command-text]:py-1 **:data-[slot=terminal-command-text]:whitespace-nowrap'

/**
 * Commands to copy, on one metal plate. Bare commands keep their own width and stand beside each other while they fit.
 * Explained ones share the width evenly, with the labels, the commands and the sentences each on one line across them,
 * and fold to a column where half the band is too narrow for a whole command.
 */
export function CommandBand({ heading, level = 2, commands, lead, link, aside }: CommandBandProps) {
  const explained = commands.some(({ does }) => does)
  return (
    <div
      data-slot='command-band'
      data-texture={CONTAINER_MATERIAL}
      className={cn(
        'flex flex-col items-center gap-12 overflow-hidden rounded-3xl px-6 py-12 sm:px-12 lg:px-14 lg:py-20',
        aside && 'lg:flex-row lg:justify-between min-[1400px]:px-20',
        textureClass(CONTAINER_MATERIAL, 'muted')
      )}
    >
      {aside && (
        <div data-slot='command-band-aside' className='shrink-0 lg:order-last'>
          {aside}
        </div>
      )}
      <div className='flex w-full min-w-0 flex-col items-start'>
        {heading && (
          <Heading level={level} weight='normal' variant='display' className='mb-9'>
            {heading}
          </Heading>
        )}
        <div className='@container w-full'>
          <ul
            className={cn(
              'm-0 list-none p-0',
              explained
                ? '-mt-5 grid grid-cols-1 gap-x-5 @4xl:grid-cols-2'
                : 'flex flex-col gap-5 sm:flex-row sm:flex-wrap'
            )}
          >
            {commands.map(({ label, command, href, does }) => (
              <li
                key={command}
                className={cn(
                  'min-w-0 gap-2.5 [&>button]:w-full',
                  explained
                    ? cn(
                        'row-span-3 mt-5 grid grid-cols-1 grid-rows-subgrid items-start justify-items-start sm:@max-4xl:[&>button]:w-auto',
                        ONE_LINE
                      )
                    : 'flex w-full max-w-full flex-col items-start sm:w-auto sm:[&>button]:w-auto'
                )}
              >
                <NextLink href={href} variant='unstyled' className='inline-flex items-center gap-1.5'>
                  <Text as='span' variant='eyebrow' tone='muted'>
                    {label}
                  </Text>
                  <ArrowUpRight aria-hidden className='size-4 shrink-0' />
                </NextLink>
                <TerminalCommand command={command} size='sm' />
                {does && (
                  <Text tone='muted' leading='normal' className='m-0 text-balance'>
                    {does}
                  </Text>
                )}
              </li>
            ))}
          </ul>
        </div>
        {lead && (
          // under explained commands it runs on beneath all of them, not only the first
          <Text
            variant='lead'
            tone='muted'
            className={cn('mt-8', explained && !aside ? 'max-w-3xl text-pretty' : 'max-w-xl text-balance')}
          >
            {lead}
          </Text>
        )}
        {link && (
          <NextLink href={link.href} variant='unstyled' className='mt-4 inline-block border-b-2 border-foreground py-2'>
            <Text as='span' size='lg' weight='medium' className='block'>
              {link.label}
            </Text>
          </NextLink>
        )}
      </div>
    </div>
  )
}
