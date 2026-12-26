import { FindingsGrid } from './_components/FindingsGrid'

/* Findings, the Brain's Learn part, on a page of its own: what a finding holds, one tile per thing. */

export const metadata = {
  title: 'Findings · Vinaya Brain',
  description:
    'What keeps costing you, with the evidence: patterns that repeat across runs, and the Log records behind them. The command is built. The screen is planned.'
}

export default function FindingsPage() {
  return (
    <main className='bg-background text-foreground'>
      <FindingsGrid />
    </main>
  )
}
