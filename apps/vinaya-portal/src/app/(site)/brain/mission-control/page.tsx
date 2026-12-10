import { MissionControlGrid } from './_components/MissionControlGrid'

/* Mission Control, the Brain's See part, on a page of its own: what it shows, one tile per thing. */

export const metadata = {
  title: 'Mission Control · Vinaya Brain',
  description: 'One board for every task in every repository, live from the Log.'
}

export default function MissionControlPage() {
  return (
    <main className='bg-background text-foreground'>
      <MissionControlGrid />
    </main>
  )
}
