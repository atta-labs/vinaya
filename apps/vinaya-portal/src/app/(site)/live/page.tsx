import { LiveMissionControl } from './_components/LiveMissionControl'

export const metadata = {
  title: 'Live · Vinaya Brain',
  description: "Vinaya's own Mission Control, live: every task its agents work on, read from the Log as it happens."
}

export default function LivePage() {
  return <LiveMissionControl />
}
