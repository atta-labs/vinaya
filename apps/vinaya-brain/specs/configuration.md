# Configuration

Status: draft

How the Configuration screen gets its values. What the screen looks like is in [brain.md](brain.md), "Configuration".

## By name

The Brain server and the public site's live Brain ask for every setting by its name in the settings catalogue ([settings.md](../../../harness/kernel/config/settings.md)), never by a field of a parsed file.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function openTeamText( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function openRootSettings( -->
- A file fetched from GitHub is opened from its text with `openTeamText`.
- A repository's folder is opened with `openRootSettings`: its own file, else, for the Brain's other screens, the machine-wide file, else every default.
<!-- VINAYA:CLAIM: apps/vinaya-brain/src/server/configuration/source.ts contains:export function readOwnFile(root: string, team: TeamSettings): OwnFile { -->
- A person's own file is asked of the factory's own readers, which give what it changes setting by setting.
<!-- VINAYA:CLAIM: apps/vinaya-portal/src/lib/live/log-reading.ts contains:const LOG_SERVER = LOG_SETTINGS.otlpUrl.name -->
- The live page reads one setting, the Log server's address, from the file built into it.

A default comes from the setting's catalogue entry. The screen keeps no copy of one.

A file that is not JSON, or that the configuration refuses, opens nothing. The Configuration route then says the file could not be read, the findings and statistics of that repository are unknown, and its Log source is reported as an invalid configuration.

## Every setting

<!-- VINAYA:CLAIM: packages/configuration/src/settings.ts contains:export function configurationParts( -->
The answer lists every setting of the catalogue with its value, its source and its default, as `vinaya config` reads them, in words and with what the screen hides left out. A setting that a written row already shows keeps that row. Every other one is drawn by a row of its own under the Harness's "More settings", so a new catalogue entry appears with no other code.

## The public site

<!-- VINAYA:CLAIM: packages/configuration/src/readings.ts contains:function publicFile(file: ShownFile, { catalogue }: TeamSettings): ShownFile { -->
The public site shows only entries marked public. A setting that is not public is in neither the list nor the shown file, and a row that shows one is left out.
