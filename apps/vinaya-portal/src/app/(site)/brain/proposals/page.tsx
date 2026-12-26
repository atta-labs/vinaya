import { ProposalsGrid } from './_components/ProposalsGrid'

/* Proposals, the Brain's Improve part, on a page of its own: what it does and will do, one tile per thing. */

export const metadata = {
  title: 'Proposals · Vinaya Brain',
  description:
    'The Council takes one finding, looks for its cause and proposes one change. A person decides. A first command is built. The screen is planned.'
}

export default function ProposalsPage() {
  return (
    <main className='bg-background text-foreground'>
      <ProposalsGrid />
    </main>
  )
}
