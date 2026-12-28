import { Suspense } from 'react'
import { LiveFindings } from '@vinaya/ui'

export default function FindingsPage() {
  return (
    <Suspense>
      <LiveFindings />
    </Suspense>
  )
}
