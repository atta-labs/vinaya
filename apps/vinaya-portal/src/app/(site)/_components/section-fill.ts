import { cn } from '@vinaya/ui'

/* The fills of the portal's full-screen scenes, the ones that take a whole screen of their own outside a showcase page
   (the Harness's stages, the Brain's hero and its How it learns scroll). Their titles are the showcase's; only the fill and
   the screen's frame are kept here. */

/** The two fills a page's sections take in turn: the recessed one, then the page's own. The theme's other surfaces
 * are no use here: card and popover are one colour, and in the light scheme muted, accent and secondary are nearly
 * one, so two neighbours on them would read as one section. The footer's site map sits on the page's own fill, so a
 * page ends on the recessed one. */
const SECTION_FILLS = ['bg-muted text-foreground', 'bg-background text-foreground']

/** A section's fill and ink: `false` the page's own background, `true` the recessed one, a number the two
 * fills in turn (SECTION_FILLS). */
export const surface = (shade: boolean | number) =>
  typeof shade === 'number' ? SECTION_FILLS[shade % SECTION_FILLS.length] : shade ? 'bg-muted' : 'bg-background'

/**
 * The frame of one full-screen section. Sections take the whole screen under the top bar, their content centred with
 * room around it. `shade` picks the fill: `false` the page's own background, `true` the recessed one, and a number
 * the two fills in turn (SECTION_FILLS), so each section reads as one screen. `top` keeps the content at the
 * top instead (a page's opening screen, whose head leads); `fill` off lets a short closing section be only as tall as
 * it is.
 */
export const band = (shade: boolean | number, { fill = true, top = false }: { fill?: boolean; top?: boolean } = {}) =>
  cn(
    'scroll-mt-14 py-8',
    surface(shade),
    fill && 'flex min-h-[calc(100dvh-3.5rem)] flex-col',
    fill && !top && 'justify-center'
  )
