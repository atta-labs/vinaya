import { Suspense } from 'react'
import { LiveProposals } from '@/ui/proposals/live-proposals'

export default function ProposalsPage() {
  return (
    <Suspense>
      <LiveProposals />
    </Suspense>
  )
}
