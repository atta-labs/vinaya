import { SELF_PLAYING_TIMELINE } from './_components/hero-canvas/hero-timeline'
import { ProductPortals } from './_components/hero-canvas/ProductPortals'
import { SkyPage } from './_components/hero-canvas/SkyPage'
import { VinayaHeroEmblem } from './_components/hero-canvas/VinayaHeroEmblem'
import { VinayaSections } from './_components/hero-canvas/VinayaPresentation'
import { ZeroLockInSection } from './_components/landing/ZeroLockInSection'

/* The landing, as one scroll over one sky (SkyPage.tsx): the hero, one screen that plays on its own clock
   (hero-timeline.ts), then the five sections of what Vinaya is, each one screen telling its part of the story
   (VinayaSections in VinayaPresentation.tsx), then the product portals, then
   Zero lock-in: the install command and the eject, side by side (ZeroLockInSection.tsx). */
export default function HomePage() {
  return (
    <main>
      <SkyPage>
        <VinayaHeroEmblem portal timeline={SELF_PLAYING_TIMELINE} />
        {/* EXPERIMENT: the hero is not pinned (the page does not scroll until its intro is up at the mark): it scrolls
            away natively, scene and words together, and the sections follow it */}
        <VinayaSections sky />
        <ProductPortals sky />
      </SkyPage>
      <ZeroLockInSection />
    </main>
  )
}
