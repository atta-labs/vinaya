import {
  Badge,
  Button,
  NextLink,
  RowPanel,
  ShowcaseClose,
  ShowcaseHead,
  ShowcaseHeading,
  ShowcasePage,
  Text
} from '@vinaya/ui'
import { type Evals, runsOf, suiteStanding } from '@/content/evals'
import { type ShownEvals, shownEvals } from '@/content/evals/live'
import { EvalResults } from './_components/EvalResults'

/* Evals: the same cases given to every model, with each run's result per case. The page knows no set, model or run:
   it shows the files in `@/content/evals`, whose README says how to add one, and the runs that ended since. */

export const metadata = {
  title: 'Evals · Vinaya',
  description: 'The same cases for every model: what Vinaya’s agents get right, what they miss, and every run so far.'
}

const EVALS_SOURCE = 'https://github.com/atta-labs/vinaya/tree/main/harness/kernel/evals'

/** Each suite as a row: what it asks, then where it stands and what it measures. */
const suiteRows = (evals: Evals) =>
  evals.suites.map((suite) => {
    const standing = suiteStanding(suite, evals)
    return {
      title: suite.title,
      text: (
        <span className='flex flex-col items-start gap-4'>
          {suite.line}
          <span className='flex flex-wrap items-center gap-x-3 gap-y-2'>
            <Badge variant='status' tone={standing.state === 'results' ? 'success' : undefined}>
              {standing.name}
            </Badge>
            {suite.tests}
          </span>
        </span>
      )
    }
  })

const LIST = new Intl.ListFormat('en-GB')

/** Which cases a reader can open in the repository. A set that takes its cases from another is not named beside it. */
function whereCasesAre({ sets, runs }: Evals) {
  const missing = sets.filter((set) => !set.casesInRepository && !set.sameCasesAs && runsOf(set, runs).length > 0)
  return missing.length === 0
    ? 'Every set with results is in the repository.'
    : `Every set with results is in the repository, except: ${LIST.format(missing.map((set) => set.name))}.`
}

const MOMENT = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' })
const DAY = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Asia/Bangkok' })

/** From when the results are, so that a page that could not look for newer ones says so by itself. */
function whenRead({ runs, readAt }: ShownEvals) {
  const newest = Math.max(...runs.map((run) => Date.parse(run.startedAt)))
  const last = `The newest run is from ${DAY.format(newest)}.`
  return readAt === null
    ? `We could not look for newer results. ${last}`
    : `Results last read on ${MOMENT.format(new Date(readAt))}, Bangkok time. ${last}`
}

const RULES = [
  {
    title: 'The cases stay the same',
    text: 'Each one starts from a fixed commit. A corrected case starts again from zero. A new case counts only for the models that ran it.'
  },
  {
    title: 'Every try counts',
    text: 'Agents do not answer the same way twice, so we run the same cases again. “5 of 7” means right on five of seven tries.'
  },
  {
    title: 'Small gaps can be luck',
    text: 'Compare the number of tries first. A model with one try per case has not proved much yet, and runs use different versions of Vinaya.'
  },
  {
    title: 'Naming the bug is the strict score',
    text: 'A second agent, not told which model wrote the review, checks that it describes the real bug. Some sets have only the easier score: was the right file blocked? Others pass or fail each case.'
  },
  {
    title: 'A pass is not proof',
    text: 'It means the tests we wrote passed. A bug nobody tested for can still be there: we once approved a change ourselves and found its bug later.'
  },
  {
    title: 'Compare like with like',
    text: 'Every tab tests something else, so compare figures only inside one tab. To compare effort, use tokens written, not minutes: how busy our computer is changes the time.'
  }
] as const

export default async function EvalsPage() {
  const evals = await shownEvals()
  return (
    <main className='bg-background text-foreground'>
      <ShowcasePage titleId='evals-title'>
        <ShowcaseHead
          center
          eyebrow='Evals'
          context='Vinaya Harness'
          titleId='evals-title'
          title='Same test, every model'
          line='The misses stay on the page'
        >
          We give Vinaya’s agents work where we already know the right answer: a change with a known bug, a tool to
          choose, a past change to build again. Then we count what they get right and what they miss.
        </ShowcaseHead>

        <ShowcaseHeading
          id='evals-results'
          title='What the agents got right'
          line='Each tab is its own test. Open a row to see every run behind it.'
        >
          <EvalResults sets={evals.sets} runs={evals.runs} />
          <Text tone='muted' className='m-0'>
            {whenRead(evals)}
          </Text>
        </ShowcaseHeading>

        <ShowcaseHeading
          id='evals-suites'
          title='From one step to a whole project'
          line='Some tests measure the agents. Others measure the factory around them.'
        >
          <RowPanel items={suiteRows(evals)} />
        </ShowcaseHeading>

        <ShowcaseHeading id='evals-rules' title='How to read a score'>
          <RowPanel items={RULES} />
        </ShowcaseHeading>

        <ShowcaseClose
          id='evals-close'
          title='Check it yourself'
          line={whereCasesAre(evals)}
          actions={
            <Button asChild size='lg'>
              <NextLink variant='unstyled' href={EVALS_SOURCE}>
                See the evals on GitHub
              </NextLink>
            </Button>
          }
        />
      </ShowcasePage>
    </main>
  )
}
