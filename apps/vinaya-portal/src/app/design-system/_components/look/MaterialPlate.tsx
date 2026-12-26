import { cn, CONTAINER_TONE, ShowcaseLight, textureClass } from '@vinaya/ui'
import type { ReactNode } from 'react'
import type { MaterialSample } from './material-samples'

/**
 * A plate of one material, whatever material the visitor picked for the site. `data-swatch` is what the library's own
 * style sheet leaves alone when it changes every other surface; the classes are the ones every container gets from
 * `textureClass`. Flat is what a flat container is: the card's fill, with no picture on it.
 *
 * A large plate has a showcase panel's light over its material. That light is part of the panel, not of the material,
 * so it goes out with every other one when the visitor picks flat.
 */
export function MaterialPlate({
  material: { texture },
  small,
  className,
  children
}: {
  material: MaterialSample
  small?: boolean
  className?: string
  children?: ReactNode
}) {
  return (
    <div
      data-swatch=''
      data-texture={texture}
      className={cn(
        'relative isolate overflow-hidden border border-border',
        small ? 'rounded-xl' : 'rounded-3xl',
        texture ? textureClass(texture, CONTAINER_TONE) : 'bg-card',
        className
      )}
    >
      {texture && !small && <ShowcaseLight light='top-left' />}
      {children}
    </div>
  )
}
