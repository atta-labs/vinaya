import { LiveConfiguration } from '@vinaya/ui'
import { Suspense } from 'react'

export default function ConfigurationPage() {
  return (
    <Suspense>
      <LiveConfiguration />
    </Suspense>
  )
}
