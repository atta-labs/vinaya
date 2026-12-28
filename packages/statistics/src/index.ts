// @vinaya/statistics — Statistics' data, with no React and no UI in it: the filters a picture is built for
// (`filters`), the picture every Statistics screen draws and the runs behind its figures (`picture`), fixed links for a
// page that shows Statistics (`links`). Two finished pictures for a landing page stand apart, each its own entry so a page ships only the one
// it shows: the real answers to the demo's made-up Log (`./demo`), and a fixed copy of the real answers from Vinaya's own
// Log (`./snapshot`). A server, a page and the components in `@vinaya/ui` all read it.

export * from './filters'
export * from './findings'
export * from './findings-commands'
export * from './links'
export * from './picture'
export * from './shown'
