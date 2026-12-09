import { redirect } from 'next/navigation'

/** Vinaya Brain opens on Mission Control; the header's repository and workflow choice rides along. */
export default async function BrainHome({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[]>>
}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(await searchParams)) {
    for (const one of Array.isArray(value) ? value : [value]) query.append(key, one)
  }
  const rest = query.toString()
  redirect(rest ? `/mission-control?${rest}` : '/mission-control')
}
