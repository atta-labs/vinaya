// What stands over the page, lowest first. A number inside one component, between its own parts, stays in that component.

export const LAYER = {
  /** The surface under an open site menu: over the page, under the menu's own panel. */
  menuSurface: 'z-45',
  /** Everything that opens over the page: a dialog, a sheet, a menu, a list, a tooltip. */
  popup: 'z-50'
} as const

/** How far the page behind something open over it is blurred: menus, dialogs and sheets alike. A dialog also darkens it. */
export const BACKDROP_BLUR = 'backdrop-blur-[3px]'
