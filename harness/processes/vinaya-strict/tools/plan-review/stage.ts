/**
 * A read-only copy of the code at one captured revision, in a scratch folder.
 *
 * A review round gives its session this copy and nothing else, so an
 * uncommitted edit in the working tree is never read and the session has no
 * history or remote to reach. The copy is the revision's own files, made
 * non-writable; `remove` makes it writable again and deletes the whole folder.
 * The staging itself is the shared read-only session's; a round hands it no
 * extra file.
 */

import { tmpdir } from 'node:os'
import { countLines, stageRevision as stageReadOnlyRevision, type StagedRevision } from '../read-only-session/stage'

export { countLines, type StagedRevision }

/** Stages the files of `revision` of the repository at `repoRoot` into a new scratch folder. */
export function stageRevision(repoRoot: string, revision: string, parent: string = tmpdir()): StagedRevision {
  return stageReadOnlyRevision(repoRoot, revision, parent)
}
