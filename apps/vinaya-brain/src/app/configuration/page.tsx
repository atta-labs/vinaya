import { Suspense } from 'react'
import { LiveConfiguration } from '@/ui/configuration/live-configuration'

export default function ConfigurationPage() {
  return (
    <Suspense>
      <LiveConfiguration />
    </Suspense>
  )
}
