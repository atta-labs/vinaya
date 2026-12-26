import { CommandBand, EngravedMark } from '@vinaya/ui'
import { INSTALL_COMMAND } from '../install-command'
import { WipeReveal } from './WipeReveal'

// Zero lock-in, the landing's last word: a titanium plate with the install and the eject on it, and beside them the
// Vinaya mark, forged into the bare metal once as the plate comes into view. The one place on the site where the mark
// burns, so the footer right below carries no mark on this page (`FooterStamp`).
export function ZeroLockInSection() {
  return (
    <section className='bg-background px-4 py-12 text-foreground sm:px-8 lg:px-12 lg:py-16'>
      <CommandBand
        heading={
          <>
            <WipeReveal>In with one command</WipeReveal>
            <WipeReveal late>Out with one command</WipeReveal>
          </>
        }
        commands={[
          { label: 'plug in', command: INSTALL_COMMAND, href: '/docs/start/cli#command-quickstart' },
          { label: 'unplug', command: 'vinaya eject', href: '/docs/start/cli#command-eject' }
        ]}
        lead="Eject removes Vinaya's managed setup from your repository, and lists any GitHub labels it created for you to remove by hand."
        link={{ href: '/docs/start/cli', label: 'See the CLI' }}
        aside={<EngravedMark fire hover={false} className='w-56 sm:w-72 xl:w-76 min-[1400px]:w-98' />}
      />
    </section>
  )
}
