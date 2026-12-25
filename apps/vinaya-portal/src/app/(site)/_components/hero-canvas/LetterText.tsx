/* A title whose letters come in on their own, in a random order, each flickering up (the keyframes are in
   hero-core.css). The order is drawn from each letter's place, not at random, so the server and the browser draw the
   same thing. Nothing moves until an ancestor carries `data-play` (HeroPortalCopy.tsx sets it). */

const hash = (i: number) => {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453
  return x - Math.floor(x)
}

export function LetterText({
  text,
  delay = 0,
  spread = 0.8
}: {
  text: string
  /* seconds before the first letter */
  delay?: number
  /* seconds over which the letters start */
  spread?: number
}) {
  let i = 0
  const words = text.split(' ')
  return (
    <span className='letters-flicker'>
      {words.map((word, w) => (
        <span key={`${w}-${word}`}>
          <span className='inline-block whitespace-nowrap'>
            {Array.from(word).map((ch) => {
              const n = i++
              const at = delay + hash(n) * spread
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
