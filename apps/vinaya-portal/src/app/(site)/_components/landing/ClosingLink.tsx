import { NextLink, Text } from '@vinaya/ui'

/** The link that closes a section of commands: large, on a line of its own, underlined. */
export function ClosingLink({ href, children }: { href: string; children: string }) {
  return (
    <NextLink href={href} variant='unstyled' className='mt-4 inline-block border-b-2 border-foreground py-2'>
      <Text as='span' size='lg' weight='medium' className='block'>
        {children}
      </Text>
    </NextLink>
  )
}
