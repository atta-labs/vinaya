import type { ReactNode } from 'react'
import { LiveProvider } from './_components/live-picture'

/* The live pages: Vinaya's own Mission Control, read from its Log as the work happens. They share one reading of the
   picture, so moving from the board to a task and back asks for nothing again. */

export default function LiveLayout({ children }: { children: ReactNode }) {
  return (
    <main className='bg-background text-foreground'>
      <LiveProvider>{children}</LiveProvider>
    </main>
  )
}
