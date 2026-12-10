import { ProposalsGrid } from './_components/ProposalsGrid'

/* Proposals, the Brain's Improve part, on a page of its own: what it will do, one tile per thing. */

export const metadata = {
  title: 'Proposals · Vinaya Brain',
  description:
    'Planned: the Council reads the Log across many runs and proposes changes to the process, and a person approves. Not built yet.'
}

export default function ProposalsPage() {
  return (
    <main className='bg-background text-foreground'>
      <ProposalsGrid />
    </main>
  )
}
