import { cn, EngravedMark, Heading, NextLink, Text, textureClass } from '@vinaya/ui'
import { LabeledCommandCopy } from './LandingInteractions'
import { WipeReveal } from './WipeReveal'

const QUICKSTART_COMMAND = 'npx @attalabs/vinaya quickstart'

// Zero lock-in, the landing's last word: a titanium plate with the install and the eject on it, and beside them the
// Vinaya mark, forged into the bare metal once as the plate comes into view. The one place on the site where the mark
// burns, so the footer right below carries no mark on this page (`FooterStamp`).
export function ZeroLockInSection() {
  return (
    <section className='bg-background px-4 py-12 text-foreground sm:px-8 lg:px-12 lg:py-16'>
      <div
        data-texture='titanium'
        className={cn(
          'flex flex-col items-center gap-12 overflow-hidden rounded-3xl px-6 py-12 sm:px-12 lg:flex-row lg:justify-between lg:px-14 lg:py-20 min-[1400px]:px-20',
          textureClass('titanium', 'muted')
        )}
      >
        <EngravedMark fire hover={false} className='w-56 shrink-0 sm:w-72 lg:order-last xl:w-76 min-[1400px]:w-98' />
        <div className='flex w-full min-w-0 flex-col items-start lg:w-auto'>
          <Heading level={2} weight='normal' variant='display'>
            <WipeReveal>In with one command</WipeReveal>
            <WipeReveal late>Out with one command</WipeReveal>
          </Heading>
          <div className='mt-9 flex w-full flex-col gap-5 sm:flex-row sm:flex-wrap'>
            <LabeledCommandCopy
              href='/docs/start/cli#command-quickstart'
              label='plug in'
              command={QUICKSTART_COMMAND}
            />
            <LabeledCommandCopy href='/docs/start/cli#command-eject' label='unplug' command='vinaya eject' />
          </div>
          <Text variant='lead' tone='muted' className='mt-8 max-w-xl text-balance'>
            Eject removes Vinaya's managed setup from your repository, and lists any GitHub labels it created for you to
            remove by hand.
          </Text>
          <NextLink
            href='/docs/start/cli'
            variant='unstyled'
            className='mt-4 border-b-[1.5px] border-foreground py-2 text-lg font-medium'
          >
            See the CLI
          </NextLink>
        </div>
      </div>
    </section>
  )
}
