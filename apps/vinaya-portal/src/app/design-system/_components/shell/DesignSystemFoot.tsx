import { NextLink, Text, VINAYA_SITE_URL } from '@vinaya/ui'

/** The end of every design system page: the way back to the site, and whose it is. */
export function DesignSystemFoot() {
  return (
    <footer className='flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border px-4 py-4 sm:px-6'>
      <NextLink variant='nav' href='/' className='py-1'>
        <Text as='span' size='sm'>
          Back to {new URL(VINAYA_SITE_URL).host}
        </Text>
      </NextLink>
      <Text as='span' size='sm' tone='muted'>
        © {new Date().getFullYear()} AttaLabs
      </Text>
    </footer>
  )
}
