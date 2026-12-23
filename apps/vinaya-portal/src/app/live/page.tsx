import { LiveBoard } from './_components/LiveBoard'

export const metadata = {
  title: 'Vinaya Brain',
  description: "Vinaya's own Mission Control, live: every task its agents work on, read from the Log as it happens."
}

/** Mission Control, the screen the Brain opens on. */
export default function LivePage() {
  return <LiveBoard />
}
