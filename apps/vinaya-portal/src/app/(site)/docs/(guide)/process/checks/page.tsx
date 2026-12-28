import { DocHead, DocLink, DocSection, P } from '../../../_components/PortalDoc'
import { ChecksCatalog } from './ChecksCatalog'

/** The page's lead, on the page and in its description. */
const LEAD = 'All 37 core checks in one table: what each refuses, where it first runs, and which gate it implements.'

export const metadata = { title: 'Checks catalog · Vinaya Docs', description: LEAD }

export default function ChecksCatalogPage() {
  return (
    <>
      <DocHead half='process' title='Checks catalog' href='/docs/process/checks' line={LEAD} />
      <DocSection title='All checks'>
        <P>
          Filter by where a check first runs, or by whether it implements a generic gate or exists only because of how
          Vinaya works. Each name links to the check&apos;s full entry. How the rings work is in{' '}
          <DocLink href='/docs/process/gates'>Gates</DocLink>.
        </P>
        <ChecksCatalog />
      </DocSection>
    </>
  )
}
