/* The hero's hold on the top bar's lockup. The hero draws no wordmark of its own: the lockup sits docked in the top
   bar from the start (`dockImmediately`), and the hero's cleanup hands every inline write back to the CSS
   (`resetLockup`). All nodes are the topbar's real DOM nodes; nothing is created here. */

export const FLIP = {
  // rem — must equal HeroLockup.tsx's `w-[2.75rem]`/`h-[2.75rem]` rest-state classes: the docked mark is drawn at
  // this width, so a mismatch pops the mark's size on the first frame.
  MARK_MAX: 2.75
}

/**
 * Undo every inline write this module (and the hero's reveal) made on the shared nodes.
 *
 * The lockup lives in the persisted `(site)/layout.tsx` topbar, so it outlives the hero:
 * the inline `transform`/`opacity`/`marginTop`/`width` written on it stay on those nodes forever — a frozen, mid-animation fragment on
 * every route navigated to afterwards, and a stale inline `opacity: 1` that defeats
 * `HeroLockup.tsx`'s `[[data-bare=true]_&]:opacity-0` first-paint guard on the next visit
 * to landing. Clearing each property to `''` hands it back to the CSS classes, which are
 * the route-correct rest state by construction (visible and docked everywhere but landing,
 * hidden-until-revealed on landing). Call from the hero's cleanup.
 *
 * `word` is accepted so the call site passes the same node set it docked with. The letters (`[data-letter]`, written by the hero's
 * reveal) are cleared too, for the same stale-opacity reason, and so is the bare
 * descriptor's control-fit scale (`[data-lockup-bare]`).
 *
 * `bar.dataset.bare` is React-owned (`TopBarChromeHost` renders it from the pathname) but
 * React only writes it when that prop CHANGES, so a value written here survives any
 * render that doesn't. It's reset to `'false'` — the value every non-landing route renders
 * — because the hero unmounts only when leaving landing (or under StrictMode's simulated
 * remount, where the re-mounted hero docks it again before paint).
 */
export function resetLockup({ lockup, word, desc, mark, bar }) {
  if (lockup) {
    lockup.style.transform = ''
    lockup.style.opacity = ''
    for (const el of lockup.querySelectorAll('[data-letter], [data-lockup-bare]')) {
      el.style.opacity = ''
      el.style.transform = ''
    }
  }
  if (word) word.style.transform = ''
  if (desc) {
    desc.style.transform = ''
    desc.style.marginTop = ''
  }
  if (mark) {
    mark.style.width = ''
    mark.style.opacity = ''
  }
  if (bar) {
    bar.dataset.bare = 'false'
  }
}

/** Dock the lockup in the top bar at once, its mark shown. */
export function dockImmediately({ lockup, desc, mark, bar }) {
  lockup.style.transform = 'none'
  if (desc) desc.style.transform = 'none'
  if (mark) {
    mark.style.width = `${FLIP.MARK_MAX}rem`
    mark.style.opacity = '1'
  }
  if (bar) {
    bar.dataset.bare = 'false'
  }
}
