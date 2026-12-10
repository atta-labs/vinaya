import { FindingsGrid } from './_components/FindingsGrid'

/* Findings, the Brain's Learn part, on a page of its own: what a finding holds, one tile per thing. */

export const metadata = {
  title: 'Findings · Vinaya Brain',
  description:
    'Planned: what keeps costing you, with the evidence, as recurring patterns across runs and the Log records behind them. Not built yet.'
}

export default function FindingsPage() {
  return (
    <main className='bg-background text-foreground'>
      <FindingsGrid />
    </main>
  )
}
