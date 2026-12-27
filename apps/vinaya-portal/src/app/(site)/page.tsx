import { SELF_PLAYING_TIMELINE } from './_components/hero-canvas/hero-timeline'
import { ProductPortals } from './_components/hero-canvas/ProductPortals'
import { SkyPage } from './_components/hero-canvas/SkyPage'
import { VinayaHeroEmblem } from './_components/hero-canvas/VinayaHeroEmblem'
import { ProductStory } from './_components/hero-canvas/ProductFamily'
import { PART_WORDS } from './_components/hero-canvas/part-words'
import { VinayaIntro } from './_components/hero-canvas/VinayaIntro'
import { ZeroLockInSection } from './_components/landing/ZeroLockInSection'
import { HarnessSteps } from './vinaya-process/_components/HarnessSteps'

/* The landing: the hero over its sky (SkyPage.tsx), one screen that plays on its own clock
   (hero-timeline.ts), then what Vinaya is, in one statement and six cards (VinayaIntro.tsx), then the
   parts in the order of one task's story, the harness, the Log and the Brain (ProductFamily.tsx), then the product
   portals, then
   Zero lock-in: the install command and the eject, side by side (ZeroLockInSection.tsx). */
export default function HomePage() {
  return (
    <main>
      <SkyPage steady>
        <VinayaHeroEmblem timeline={SELF_PLAYING_TIMELINE} />
        {/* everything under the hero is one solid sheet that comes up over it as the page scrolls: the stars belong to
            the hero, and the hero's scene ends at the sheet's edge, never in mid-air */}
        <div className='relative z-10 overflow-clip rounded-t-3xl border-t border-border bg-card'>
          <VinayaIntro />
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
        </div>
      </SkyPage>
      <ZeroLockInSection />
    </main>
  )
}
