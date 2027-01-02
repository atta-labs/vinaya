# harness/kernel/config

Reading and validating harness configuration. Belongs to the "Any Process, One Harness" project.

- `schema/config-schema.ts` — the kernel's configuration keys (checks and their environment declarations, rings, the managed-file manifest, continuous-integration setup, the task runner, the runtime folder and the log destination) and their resolvers.
- `schema/process-config-section.ts` — the interface a process's configuration section implements: its keys, its object fragment, its cross-key refinements, its machine-wide-only keys and its resolvers.
- `loader/config-loader.ts` — the loader a process's composition creates for its composed schema: the repository-local, machine-wide, local-override and trust-anchor reads, and a writer that replaces a file in one step. <!-- VINAYA:CLAIM: harness/kernel/config/loader/config-loader.ts contains:function replaceFile(path: string, text: string): void { -->
- `loader/default-branch-copy.ts` — the read of one file of the default branch that returns this computer's copy only when the forge answers that it is unchanged ([settings.md](settings.md), "How Vinaya fetches that copy"); `default-branch-copy-world.ts` is its test world.
- `loader/config-provider.ts` — the provider kernel code reads configuration through, installed by a composition root.
- `catalogue.ts` — one entry for each setting of the kernel's keys. Vinaya's checks, git hooks, audits and `vinaya config` ask for settings by these names; the readers here do not. The Brain server and the website read by name too ([settings.md](settings.md), "The Brain and the website").
- `settings.md` — the catalogue, reading order, trust rules and changing of the settings library in `packages/settings`, and who reads through it.

## A broken file

A missing file is an ordinary state and takes the defaults. A file that exists and cannot be used is never read as missing: the loader's `loadConfig` throws `InvalidConfigError`, naming the file, the setting and the reason. An unknown key is not a fault. <!-- VINAYA:CLAIM: harness/kernel/config/loader/config-loader.ts contains:export class InvalidConfigError extends Error { -->

A process's composition decides who stops. Vinaya's composition checks three files, the team's `vinaya.config.json`, the machine-wide `~/.vinaya/config.json` and a person's own `vinaya.config.local.json`, and refuses with one line. <!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/compose.ts contains:export function findBrokenSettings(cwd: string = process.cwd()): BrokenSettings[] { -->

- Every command and program stops before it does anything, and so does every git hook and check. A check reports the refusal as a check error. <!-- VINAYA:CLAIM: harness/processes/vinaya-strict/tools/program-entry.ts contains:assertSettingsValid() -->
- A run in progress stops before its next agent turn. After the file is repaired, the run is continued as any stopped run is. What is posted on the task names a machine-wide or own file and its setting, not the reason, which can quote a private value. <!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/dispatch/dispatch.ts contains:assertSettingsValid() --> <!-- VINAYA:CLAIM: harness/processes/vinaya-strict/bin/run-engine.ts contains:export function withSettingsGate( -->
- `vinaya doctor`, `vinaya upgrade`, `vinaya init`, help and `vinaya version` still run. The health report lists each broken file in the words a command stops with. Install and upgrade write nothing from a broken team file. <!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/cli-services.ts contains:function runsWithBrokenSettings(command: string, args: readonly string[]): boolean { -->
- Log recording never throws into its host: it reads through `readConfigIfValid` and keeps its records. <!-- VINAYA:CLAIM: harness/kernel/config/loader/config-provider.ts contains:export function readConfigIfValid(): ProvidedConfig | null { -->

The default branch's copy is read as before: one that cannot be used gives each resolver its own default, and the callers that must not guess read it strictly. `vinaya config` reads it through the settings library instead: when that copy cannot be read or used it says so, shows this checkout's values and marks them not trusted ([settings.md](settings.md), "Listing and explaining"). It also leaves a parser's words out of its refusal of a file that is not valid JSON. <!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config-command.ts contains:function readLocally(folder: string, reason: string): Reading { --> <!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/cli-services.ts contains:if (command !== 'config') { -->

In the person's own file, a bad value of a setting the team locked is not used and stops nothing. A file git tracks is not checked: its readers say what they make of it.
