import { getPortalCms } from '@/lib/portal-cms'
import { SELF_PLAYING_TIMELINE } from './_components/hero-canvas/hero-timeline'
import { ProductPortals } from './_components/hero-canvas/ProductPortals'
import { SkyPage } from './_components/hero-canvas/SkyPage'
import { VinayaHeroEmblem } from './_components/hero-canvas/VinayaHeroEmblem'
import { ProductStory } from './_components/hero-canvas/ProductFamily'
import { PART_WORDS } from './_components/hero-canvas/part-words'
import { VinayaIntro } from './_components/hero-canvas/VinayaIntro'
import { ZeroLockInSection } from './_components/landing/ZeroLockInSection'
import { HarnessSteps } from './vinaya-process/_components/HarnessSteps'

/* The landing, as one scroll over one sky (SkyPage.tsx): the hero, one screen that plays on its own clock
   (hero-timeline.ts), then what Vinaya is, in one statement and the five parts in brief (VinayaIntro.tsx), then the
   parts in the order of one task's story, the harness, the Log and the Brain (ProductFamily.tsx), then the product
   portals, then
   Zero lock-in: the install command and the eject, side by side (ZeroLockInSection.tsx). */
export default async function HomePage() {
  const { branding } = await getPortalCms()
  const logoUrl = branding?.logoSolidDark?.url ?? branding?.logoSolidLight?.url ?? null
  return (
    <main>
      <SkyPage>
        <VinayaHeroEmblem timeline={SELF_PLAYING_TIMELINE} />
        {/* the hero is not pinned (the page does not scroll until its intro is up at the mark): it scrolls
            away natively, scene and words together, and the statement follows it */}
        <VinayaIntro logoUrl={logoUrl} />
        {/* one task's story: the harness runs it, in three steps on one frame after its opening crossing (the harness
            page owns the detail), the Log records it and the Brain reads the record */}
        <HarnessSteps
          id={PART_WORDS.harness.id}
          title={PART_WORDS.harness.title}
          line={PART_WORDS.harness.short}
          docs='/harness'
          docsLabel='See how it works'
        />
        <ProductStory />
        <ProductPortals sky />
      </SkyPage>
      <ZeroLockInSection />
    </main>
  )
}
