import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ScreenPlaceholder } from '@vinaya/ui'
import { LIVE_PLACEHOLDERS } from '@/lib/live/screens'

type Params = { params: Promise<{ screen: string }> }

export const metadata: Metadata = { title: 'Vinaya Brain' }

export const dynamicParams = false

export function generateStaticParams() {
  return LIVE_PLACEHOLDERS.map(({ screen }) => ({ screen }))
}

/** A Brain screen this page does not show yet, said the way the Brain says it. */
export default async function LivePlaceholderPage({ params }: Params) {
  const { screen } = await params
  const found = LIVE_PLACEHOLDERS.find((placeholder) => placeholder.screen === screen)
  if (!found) notFound()
  return <ScreenPlaceholder name={found.label}>{found.line}</ScreenPlaceholder>
}
