import { SkyPage } from '../_components/hero-canvas/SkyPage'
import { Command, Limits, Line, Products, Rules, Today } from './_components/FactorySections'
import { FactorySwitches } from './_components/FactorySwitches'
import { FactoryTilesHero } from './_components/FactoryTilesHero'

export const metadata = {
  title: 'The software factory',
  description:
    'The software factory for engineering teams. Document in. Merged code out. You choose where the line stops for a person.'
}

/* The factory page: Vinaya Harness and Vinaya Brain as one line. The hero with the factory and its two products, the
   command that starts it, the line with the stations where a person acts or Vinaya does, the limits that hold either way
   beside the file that sets them, the rules every switch keeps, what is built and what is coming, and the way into both
   products. The switches are set once for the page (FactorySwitches), so the file follows the line. */
export default function FactoryPage() {
  return (
    <main className='bg-background text-foreground'>
      <FactoryTilesHero />
      <FactorySwitches>
        {/* on the page's own plain fill, as what follows the Brain's hero is: the hero's sky and fabric end over it */}
        <Command />
        <SkyPage density={0.35}>
          <Line />
          <Limits />
          <Rules />
          <Today />
          <Products />
        </SkyPage>
      </FactorySwitches>
    </main>
  )
}
