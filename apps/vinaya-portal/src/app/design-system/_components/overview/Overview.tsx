import { ShowcaseHeading, ShowcasePage, Text } from '@vinaya/ui'
import { RULES } from '../../_data/rules'
import { inWords } from '../../_lib/words'
import { ANCHOR, Fact, Line, Ordinal, PAGE_TITLE, PageHead, Rows } from '../page-parts'
import { Doors } from './Doors'

export function Overview() {
  return (
    <ShowcasePage titleId={PAGE_TITLE}>
      <div id='what-it-is' className={ANCHOR}>
        <PageHead part='Overview' title='Design system' second='What every Vinaya screen is made of'>
          One look for this site and for the app. Everything here is live: the real parts, in the theme you are reading
          this in.
        </PageHead>
      </div>

      <div id='four-rules' className={ANCHOR}>
        <ShowcaseHeading id='four-rules-title' title={`${inWords(RULES.length)} rules`}>
          <Rows ordered className='mx-auto w-full max-w-3xl'>
            {RULES.map(({ title, line, by }, at) => (
              <li key={title} className='flex gap-6 py-6 sm:gap-10'>
                <Ordinal at={at} />
                <div className='flex min-w-0 flex-col gap-2'>
                  <Text as='span' size='lg' weight='semibold' tone='foreground' leading='snug' tracking='tight'>
                    {title}
                  </Text>
                  <Line size='md'>{line}</Line>
                  <Fact>Kept by {by}</Fact>
                </div>
              </li>
            ))}
          </Rows>
        </ShowcaseHeading>
      </div>

      <div id='three-doors' className={ANCHOR}>
        <ShowcaseHeading id='three-doors-title' title='Where to look'>
          <Doors />
        </ShowcaseHeading>
      </div>
    </ShowcasePage>
  )
}
