/** Where a repository's runs are read from and kept. */
export type StatsPlace = {
  /** The Log's local-copy folder for this repository. */
  folder: string
  /** The statistics store's folder. */
  storeDir: string
  /** The Log server's records route and the raw `logs.readHeaders` (`${VAR}` references intact); absent when none is named. */
  server?: { recordsUrl: string; readHeaders: Record<string, string> | undefined }
  /** The working tree and `owner/repo`, for reading what the forge says of each run's pull request. */
  repoRoot?: string
  repository?: string
}
