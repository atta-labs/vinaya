import { Suspense } from 'react'
import { LiveFindings } from '@/ui/findings/live-findings'

export default function FindingsPage() {
  return (
    <Suspense>
      <LiveFindings />
    </Suspense>
  )
}
