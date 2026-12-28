// @vinaya/mission-control-reading — Mission Control's server side, with no listener and no page in it: the source that
// follows a repository's records route, the service that keeps each repository's task picture, and the projection of
// that picture onto the wire format. The Brain's server and the portal's live page both read a Log through it.

export * from './picture-service'
export * from './projection'
export * from './repository'
export * from './server-feed'
