'use client'

import { useHeroLockupRegister } from './hero-lockup-context'

/**
 * The topbar's logo: the CMS-driven brand mark (`branding.logoSolidDark/Light`, the same asset `Logo` renders), alone.
 * The product's name is the landing hero's own title and the footer's, never beside the mark here.
 *
 * It is in the page's own render, at its own size and whole, on every route: the landing's top bar fades in with the
 * mark already in it (`TopBarChromeHost`), and it needs no script to show.
 *
 * It registers its nodes for the landing hero, which docks them at once (`hero-canvas/lockup-flip.js`): the mark's
 * `2.75rem` must equal that file's `MARK_MAX`, or the mark changes size as the page's scripts start.
 */
export function HeroLockup({
  logoUrl,
  logoMarkup,
  alt = 'Vinaya'
}: {
  logoUrl?: string | null
  logoMarkup?: string | null
  alt?: string
}) {
  const setNode = useHeroLockupRegister()

  return (
    <span
      ref={(el) => setNode('lockup', el)}
      data-hero-lockup
      className='inline-flex origin-top-left items-center leading-none will-change-transform'
    >
      {(logoMarkup || logoUrl) && (
        <span ref={(el) => setNode('mark', el)} className='w-[2.75rem] shrink-0 overflow-hidden'>
          {logoMarkup ? (
            <span
              role='img'
              aria-label={alt}
              className='block size-[2.75rem] [&>svg]:size-full'
              dangerouslySetInnerHTML={{ __html: logoMarkup }}
            />
          ) : (
            // biome-ignore lint/performance/noImgElement: CMS-hosted brand asset, not a next/image-optimizable local file
            <img src={logoUrl ?? undefined} alt={alt} className='h-[2.75rem] w-auto dark:invert' />
          )}
        </span>
      )}
    </span>
  )
}
