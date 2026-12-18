import { ArrowUpRight } from 'lucide-react'
import { NextLink, ShowcaseHeading, Text } from '@vinaya/ui'
import { BRAIN_HREF } from '../../_components/site-pages'

/* The Brain page's own section: the showcase's section heading over what the Brain never does (where it runs is the
   last two screens of How it learns). Each of the Brain's four parts has a page of its own (brain/<part>). */

/** The docs page about the Brain as a whole. */
export const BRAIN_DOCS = `/docs/features${BRAIN_HREF}`

/** A section's line, with the docs page about the Brain linked at its end. */
function WithDocs({ children }: { children: string }) {
  return (
    <>
      {children}{' '}
      <NextLink href={BRAIN_DOCS} variant='nav' className='inline-flex min-h-11 items-center gap-1.5'>
        Read the docs <ArrowUpRight aria-hidden className='size-3.5' />
      </NextLink>
    </>
  )
}

/** What the Brain never does: each rule's name, then what it means. */
const RULES: readonly [string, string][] = [
  [
    'Only reads.',
    'Planned, one exception: a named person approves a proposal. Nothing on it starts, resumes, cancels or merges.'
  ],
  ['Without a name, read-only.', 'Planned: with no login set up, the approve button is off.'],
  ['Only as true as the record.', 'A silent task shows as presumed dead. Every answer says what is unknown.'],
  ['No secret in the page.', 'No secret ever reaches the browser.'],
  ['Calls nobody.', 'Theme, fonts and images ship inside the package.']
]

/** What the Brain never does: the showcase's section heading over its rules, numbered. */
export function NeverSection() {
  return (
    <div id='never' className='scroll-mt-14'>
      <ShowcaseHeading
        id='never-title'
        // balanced over two lines, so no word is left alone on the second
        title={<span className='block text-balance'>Intelligence without surrendering control</span>}
        line={<WithDocs>Every fact on screen comes from the Log. Nothing is typed in by hand.</WithDocs>}
      >
        <ol className='mx-auto flex w-full max-w-3xl flex-col border-t border-border/60'>
          {RULES.map(([title, line], i) => (
            <li key={title} className='grid grid-cols-[3rem_minmax(0,1fr)] gap-3 border-b border-border/60 py-4'>
              <Text as='span' size='sm' family='mono' tone='accent' leading='relaxed'>
                0{i + 1}
              </Text>
              <Text as='span' size='md' leading='normal'>
                {title} <span className='text-muted-foreground'>{line}</span>
              </Text>
            </li>
          ))}
        </ol>
      </ShowcaseHeading>
    </div>
  )
}
