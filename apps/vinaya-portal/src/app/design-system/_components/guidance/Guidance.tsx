import { NextLink, RowPanel, ShowcasePage, Text } from '@vinaya/ui'
import { ArrowUpRight } from 'lucide-react'
import { githubFile } from '@/lib/github'
import { KEPT } from '../../_data/kept'
import { Fact, PAGE_TITLE, PageHead, PageSection, Words } from '../page-parts'

/** What keeps the system, group by group: each a framed panel of rows, a name on the left, what it does, when it applies
 * and where it is on the right. Each path opens its file on GitHub, as the main branch has it. */
export function Guidance() {
  return (
    <ShowcasePage titleId={PAGE_TITLE}>
      <PageHead part='Guidance' title='Guidance' second='How the look is kept'>
        Every file in the repository that makes an agent or a person hold to this look, and where it is.
      </PageHead>
      {KEPT.map(({ id, name, line, keepers }) => (
        <PageSection key={id} id={id} title={name} line={line}>
          <RowPanel
            level={3}
            items={keepers.map(({ name: title, does, when, paths }) => ({
              title,
              text: (
                <>
                  <Words>{does}</Words>
                  <Text as='span' size='sm' tone='muted' className='mt-2 block'>
                    <Words>{when}</Words>
                  </Text>
                  <span data-paths className='mt-3 flex flex-col items-start gap-1'>
                    {paths.map((path) => (
                      <NextLink
                        key={path}
                        variant='link'
                        href={githubFile(path)}
                        target='_blank'
                        rel='noopener noreferrer'
                        className='inline-flex min-h-6 max-w-full items-center gap-1'
                      >
                        <Fact tone='foreground' className='min-w-0 wrap-anywhere'>
                          {path}
                        </Fact>
                        <ArrowUpRight aria-hidden className='size-3 shrink-0' />
                      </NextLink>
                    ))}
                  </span>
                </>
              )
            }))}
          />
        </PageSection>
      ))}
    </ShowcasePage>
  )
}
