/**
 * The package's forge entry, `@attalabs/vinaya-log-sdk/forge`: the part that reads a code forge and records what it
 * finds into the Log, with the types of the forge commands it runs. Every name it exports is also exported by the
 * root entry.
 */
export {
  type FollowOptions,
  followPullRequest,
  type Gh,
  type RunSync,
  type SyncOptions,
  syncForge
} from './forge/sync.js'
