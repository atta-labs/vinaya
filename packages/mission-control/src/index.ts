// @vinaya/mission-control — Mission Control's data, with no React and no UI in it: the wire format the Log reading
// sends (`protocol`), the picture a board draws (`state`), the seats' titles, and the mock engine that plays a made-up
// picture for a demo or a landing page (`mock`) from the demo's scripted runs (`mock-runs`). A server, a page and the components in `@vinaya/ui` all read it.

export * from './mock'
export * from './mock-runs'
export * from './protocol'
export * from './seats'
export * from './state'
