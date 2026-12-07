import { StatisticsGrid } from './_components/StatisticsGrid'

/* Statistics, the Brain's Measure part, on a page of its own: what it answers, one tile per thing. */

export const metadata = {
  title: 'Statistics — Vinaya Brain',
  description: 'What the Log adds up to: ten questions, plus a confidence comparison, each answered with its coverage.'
}

export default function StatisticsPage() {
  return (
    <main className='bg-background text-foreground'>
      <StatisticsGrid />
    </main>
  )
}
