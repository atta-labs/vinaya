import { notFound } from 'next/navigation'
import { BrainPager } from '../_components/BrainPager'
import { SitePageView } from '../_components/SitePageView'
import { SITE_ROUTES, findSitePage } from '../_components/site-pages'

/** Only the plain pages the top bar leads to exist under this route; every hand-built page keeps its own. */
export const dynamicParams = false

export function generateStaticParams() {
  return Object.values(SITE_ROUTES).map((page) => ({ slug: page.href.split('/').filter(Boolean) }))
}

const pageFor = (slug: string[]) => findSitePage(`/${slug.join('/')}`)

export async function generateMetadata({ params }: PageProps<'/[...slug]'>) {
  const { slug } = await params
  const page = pageFor(slug)
  return { title: page ? `${page.title} · Vinaya` : 'Vinaya' }
}

export default async function SitePageRoute({ params }: PageProps<'/[...slug]'>) {
  const { slug } = await params
  const page = pageFor(slug)
  if (!page) notFound()
  return <SitePageView page={page} after={<BrainPager href={page.href} />} />
}
