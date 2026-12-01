'use client'

import { type RefObject, useEffect } from 'react'

/* Words whose letters come in on their own (the keyframes are in hero-core.css). `flicker`: in a random order, each
   flickering up, as the hero's name does — for titles. `type`: one after another, in reading order — for lines. The
   order is drawn from each letter's place, not at random, so the server and the browser draw the same thing. Nothing
   moves until an ancestor carries `data-play` (usePlay). */

const hash = (i: number) => {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453
  return x - Math.floor(x)
}

export function LetterText({
  text,
  mode,
  delay = 0,
  step = 0.016,
  spread = 0.8
}: {
  text: string
  mode: 'flicker' | 'type'
  /* seconds before the first letter */
  delay?: number
  /* `type`: seconds between two letters */
  step?: number
  /* `flicker`: seconds over which the letters start */
  spread?: number
}) {
  let i = 0
  const words = text.split(' ')
  return (
    <span className={mode === 'flicker' ? 'letters-flicker' : 'letters-type'}>
      {words.map((word, w) => (
        <span key={`${w}-${word}`}>
          <span className='inline-block whitespace-nowrap'>
            {Array.from(word).map((ch) => {
              const n = i++
              const at = mode === 'flicker' ? delay + hash(n) * spread : delay + n * step
              return (
                <span key={n} className='letter inline-block' style={{ animationDelay: `${at.toFixed(3)}s` }}>
                  {ch}
                </span>
              )
            })}
          </span>
          {w < words.length - 1 ? ' ' : null}
        </span>
      ))}
    </span>
  )
}

/* Mark `ref`'s element `data-play` the first time it is well in view (inside `root` when given, else the page). */
export function usePlay(ref: RefObject<HTMLElement | null>, root?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const watch = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          el.dataset.play = ''
          watch.disconnect()
        }
      },
      { root: root?.current ?? null, threshold: 0.35 }
    )
    watch.observe(el)
    return () => watch.disconnect()
  }, [ref, root])
}
