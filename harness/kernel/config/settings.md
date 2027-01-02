# The settings library

`packages/settings` reads, explains and changes settings from a catalogue. It knows no setting of its own, depends only on `zod` and `jsonc-parser`, and never reads the current directory: a caller declares the settings and names the folder. Vinaya's checks, git hooks and audits read through it ([below](#checks-git-hooks-and-audits)), and so do `vinaya config`, the Configuration screen ([below](#the-brain-and-the-website)) and the Log, telemetry, run folders and check running ([below](#the-log-telemetry-run-folders-and-check-running)).

## The catalogue

A setting is declared as one entry:

| Field | Meaning |
|---|---|
| `name` | the dotted path of the setting in a settings file |
| `help` | what it does |
| `group` | where it is listed |
| `schema` | its valid values |
| `default` | the value when no file sets one, or `undefined` |
| `readFrom` | which copy of the team's file holds it: `checkout` or `default-branch` |
| `unattended` | what a caller with nobody at it must do beyond `readFrom`: `both-copies`, `default-branch` or `default`; absent when there is no such rule |
| `machineFile` | whether the machine-wide file may set it (`may-set`) or is ignored for it (`ignored`) |
| `ownFile` | what a developer's own file may do |
| `writtenBy` | who writes it: `team`, `developer` or `vinaya`, never an agent |
| `public` | whether its value may be shown in public |

<!-- VINAYA:CLAIM: packages/settings/src/entry.ts contains:if (byName.has(name)) throw new Error(`setting "${name}" is declared twice`) -->
`createCatalogue` takes the three file names and the entries. It refuses a name declared twice, an empty help or group, and a default outside the valid values. It may also name one setting as the lock list: that setting must be read from the default branch and take no own value.

<!-- VINAYA:CLAIM: packages/settings/src/values.ts contains:function hasDeclaredGroup(catalogue: Catalogue, name: string): boolean { -->
A group may be a setting itself, beside the settings inside it, as `logs` is. Its own schema then says what may stand there, such as `false`; the settings inside it are then not set and take their defaults.

## The harness and Log settings

<!-- VINAYA:CLAIM: harness/kernel/config/catalogue.ts contains:export function kernelSettings< -->
`kernelSettings` in [catalogue.ts](catalogue.ts) gives the entries of the kernel's keys. A process passes it the same names it passes `kernelConfigFragment`, and the valid values are that schema's own. The Log's entries are `LOG_SETTINGS` of `@attalabs/vinaya-log-sdk/settings-catalogue`, beside the Log's code; `kernelSettings` gives each of them the schema's valid values. A key of the schema with no entry fails `catalogue.test.ts`.

<!-- VINAYA:CLAIM: harness/kernel/config/catalogue.ts contains:const checkout = <T>(facts: Facts<T>) => entry<T, 'checkout'>('checkout', facts) -->
<!-- VINAYA:CLAIM: harness/kernel/config/catalogue.ts contains:entry<T | boolean | undefined, 'default-branch'>('default-branch', { -->
`council.automatic` and `council.advisor` are read from the default branch. Every other entry is `checkout`, the `logs` keys and `runtimeDir` among them. Today's readers also read the default branch for a run with nobody at it, and the entry's `unattended` records the rule. A `logs.folder`, `logs.url` or `runtimeDir` the checkout gives counts only when the default branch gives the same; when the checkout names no destination, the default branch's applies, while a `runtimeDir` it does not name stays unset. `logs: false` in either copy turns recording off. The server's headers, and the OpenTelemetry address and its headers, come from the default branch. The keep and send times take their defaults. `logs.readHeaders` has no such rule; it is sent only to the `logs.url` of the same configuration. No opening applies any of this, so it stays the caller's.

## The Vinaya settings

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/catalogue.ts contains:export const VINAYA_SETTINGS = { -->
`VINAYA_SETTINGS`, in the Vinaya process's `integration/config/catalogue.ts`, holds the entries of Vinaya's own keys. Their valid values are the schemas of `vinaya-config-fragment.ts`, which the configuration's composition reads too. Each entry is `default-branch` where the code reads the key from the default branch. `gateCutovers.objectivesSinceIssue` is read from both copies in different places, so it is `default-branch`.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/catalogue-all.ts contains:export const VINAYA_CATALOGUE = createCatalogue( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/settings.ts contains:export function openVinayaSettings( -->
`VINAYA_CATALOGUE`, in `catalogue-all.ts`, joins them once with the harness and Log entries, with `hardSettings` as the lock list. `openVinayaSettings`, in `settings.ts`, opens a folder against it: with `fetchDefaultBranch` for every setting, without it for the `checkout` ones. Loading the catalogue loads nothing that runs the factory.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/catalogue.ts contains:schema: z.number().int().min(least), -->
The five `reviewPolicy` entries accept only what `resolveReviewPolicy` accepts, so a value it would refuse stops the whole opening. The openings apply no rule that joins two keys, such as `prePush.roundTests` needing `prePush.readyTests`. They do not require the keys of a group, such as `securityScan.command`, or refuse an unknown key. The configuration's schema keeps those rules. A time or capacity the factory applies on its own, such as `dispatch.timeoutMs`, has its default in its entry, and the factory takes it from there.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/loops/dev-review/dispatch/dispatch.ts contains:export const DEFAULT_TIMEOUT_MS = VINAYA_SETTINGS['dispatch.timeoutMs'].default -->

## Checks, git hooks and audits

The Vinaya process's checks, git hooks and audits ask for each setting by its name, through the openings of `integration/config/read-settings.ts`. None of them opens or parses the settings file itself, apart from two kernel helpers they call, which read it as written: `computeVerificationContext` hashes its `prePush` group to decide whether a test result can be reused, and `installedHookDir` reads `managed` to find the hook folder. `scripts/ci/base-guard.ts` and `scripts/ci/config-probe.ts` stay as they are. The generated-output proof still parses the copy of the file that git holds at a ref.

<!-- VINAYA:CLAIM: harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests.ts contains:const config = json('vinaya.config.json') -->
<!-- VINAYA:CLAIM: harness/kernel/gates/local-gate-control.ts contains:export function installedHookDir(repoRoot: string): HookDir { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function checkoutSettings(): UntrustedSettings { -->
- **A setting of the checkout** comes from `checkoutSettings`. The configuration's composition first refuses a broken file in one line, with the rules that join settings, and a check writes that line as one check error. A caller that words its own refusal takes `checkedCheckoutSettings`. A locked setting's bad value in a person's own file stops nothing: only then is the default branch asked for the locks.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function teamFileSettings(): UntrustedSettings { -->
- `teamFileSettings` reads the team's file alone, as the documentation gate does: with none, every default.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:const settings = openTrustedSettingsText(READ_CATALOGUE, { team: text, defaultBranch: text }) -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function checkoutCopyAt(folder: string): CheckoutCopy | null { -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function plannerExtraDomains(folder: string): string[] { -->
- **The checkout's copy of a protected setting.** Some gates grade by the checkout's `gateCutovers`, and some scripts by its `principals`. `checkoutGateCutovers` and `checkoutCopyAt` give them that copy. `checkoutCopyAt` reads the file of one folder, never one above it nor the machine-wide one; the scripts' `principals` and the extra collision domains of a forge write come through it. The copy answers only those names and is not a `Settings`, so no caller that decides a merge can take it.
- **The planner's extra collision domains** come from `plannerExtraDomains`, which takes the list as written: a bad value elsewhere in the file does not remove them.
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function readDefaultBranch( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function trustedPrincipals( -->
- **A setting of the default branch** comes from `readDefaultBranch`, or `trustedPrincipals` for `principals`. Each keeps what its caller does when the read fails: a fallback to the defaults, a refusal, or, for `principals`, no answer at all.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:if (group !== 'reviewPolicy') return setting -->
These openings accept for a `reviewPolicy` setting what the configuration's schema accepts. A value only the review refuses stops the review, never a check that does not read it.

## The Log, telemetry, run folders and check running

<!-- VINAYA:CLAIM: harness/kernel/config/loader/config-provider.ts contains:export function settingsFrom(config: object | null): KernelSettings { -->
The kernel knows only the harness and Log settings. `loader/config-provider.ts` opens the configuration the installed provider loaded, from its text, against those entries: `loadSettings`, `readSettingsIfValid` for Log recording, and `loadDefaultBranchSettings` with its asynchronous form. The log sink and its commands, the statistics place, the runtime folder and `resolveChecks` ask the result for each setting by name, and a function that took a loaded configuration takes such settings.

<!-- VINAYA:CLAIM: harness/kernel/config/loader/config-provider.ts contains:}).map((setting) => ({ ...setting, schema: z.unknown() })) -->
- The provider's loader has already chosen the file, refused a broken one and checked it against the process's composed schema, so these openings check no value again.
- They read no file themselves and apply no own value, as these readers never did.
- A default-branch read that gives nothing stays `null`, so it is never taken for a file with no settings.

<!-- VINAYA:CLAIM: harness/kernel/log/run-recorder.ts contains:const SETTINGS_FILE = 'vinaya.config.json' -->
<!-- VINAYA:CLAIM: harness/kernel/log/local-copy-writer.ts contains:resolveSettings -->
`settings-readers.test.ts` scans these sources. Two still open the file themselves, to hash it: the pre-push failed-tests step and the run recorder.

The Log SDK reads the settings for itself, with its own `resolveSettings`, because it is a package that works without the harness. Two of these sources use it, for `logs` and its parts and for `runtimeDir`: `local-copy-writer.ts`, which decides where records are written, and `log-send.ts`, which sends them from there. The scan fails if a third one does. Its answer can differ from the library's:

- It reads `log.config.json` first. When that file exists, it does not read `vinaya.config.json`. The library does not read `log.config.json`.
- It looks only in the repository root it is given, and searches no parent folder.
- It has no machine-wide file.

The process's `tools/follow-view.ts`, which is outside these sources, calls it too, to find the records it shows.

## The Brain and the website

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function openTeamText( -->
<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config/read-settings.ts contains:export function openRootSettings( -->
The Brain server, the website and the Configuration screen ask for each setting by its name. `openTeamText` opens the text of a team's file and `openRootSettings` the file of one repository's folder. Both refuse what the configuration's schema refuses, with its rules that join settings. [The screen's specification](../../../apps/vinaya-brain/specs/configuration.md) says what it shows.

## Listing and explaining

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config-command.ts contains:export async function readVinayaSettings( -->
`vinaya config list` and `vinaya config get` read through `readVinayaSettings`, in the Vinaya process's `integration/config-command.ts`. It makes a trusted opening, with the default branch's fetch ended when it does not answer. The lock it reports is the lock list covering the setting's name or its group's. Values that may hold a credential are redacted before it returns them.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config-command.ts contains:const teamOnly = openTrustedSettingsText( -->
When the default branch cannot be read, the `checkout` settings come from an untrusted opening. The others are read with this checkout's team file standing in for the default branch's copy, and are reported as not trusted. A value an own file chooses is left out there; one that tightens or removes counts. The checkout's list of locks is shown but locks nothing, since the team's is unknown.

## The openings

An opening reads every file once and gives its settings their values. The result is a snapshot; a caller that must see a later change opens again. A **protected** setting is one read from the default branch.

<!-- VINAYA:CLAIM: packages/settings/src/trusted.ts contains:export async function openTrustedSettings( -->
<!-- VINAYA:CLAIM: packages/settings/src/trusted.ts contains:export function openTrustedSettingsSync( -->
- **Trusted**: `openTrustedSettings`, or `openTrustedSettingsSync` for a caller that cannot wait, reads this computer's files and the default branch's copy of the team's file, and answers for every setting. The two give the same answers and the same failures.
<!-- VINAYA:CLAIM: packages/settings/src/resolve.ts contains:throw new SettingsError(defaultBranchFile(catalogue), [name], 'only a trusted opening reads it') -->
- **Untrusted**: `openSettings` never reads the default branch. It answers for `checkout` settings only: asking it for a protected one does not type-check, and is refused with a `SettingsError` when the program runs.
<!-- VINAYA:CLAIM: packages/settings/src/text.ts contains:export function openTrustedSettingsText( -->
- **From text**, for a part without a disk: `openSettingsText` and `openTrustedSettingsText`, exported from `@attalabs/vinaya-settings/text`, take the text of the team's file, or `null` for no file, and give the answers a folder holding that file gives. They read no machine-wide file and no own file. A caller whose read failed stops; it does not pass `null`.

The caller passes the trusted opening its fetch of the default branch's file, which gives the content base64-encoded and throws when it cannot. <!-- VINAYA:CLAIM: packages/settings/src/trusted.ts contains:export type DefaultBranchFetch = () => string --> An error saying the file is not there (a 404, or "not found") means there is none, which gives defaults; a client that could not be started, and every other error, is a failed read. <!-- VINAYA:CLAIM: packages/settings/src/trusted.ts contains:if (code !== 'ENOENT' && /\b404\b|not found/i.test( -->

### How Vinaya fetches that copy

<!-- VINAYA:CLAIM: harness/kernel/config/loader/config-loader.ts contains:const args = ['api', endpoint, '--include', '-H', `If-None-Match: "${fingerprint}"`] -->
<!-- VINAYA:CLAIM: harness/kernel/config/loader/config-loader.ts contains:return answer?.status === 304 && answer.etag === fingerprint -->
Vinaya's own fetches read through `readDefaultBranchFile` in [config-loader.ts](loader/config-loader.ts), so that a file that has not changed is not downloaded again and does not count against the forge's hourly limit. This computer's copy is the file at `refs/remotes/origin/HEAD`, else the file in the checkout's root; there is none when the repository asked about is not that folder's `origin`, or git cannot say. The request names git's fingerprint of the copy's own bytes (`If-None-Match`), and the copy is returned only when the forge answers 304 with that same fingerprint as its `ETag`. An answer with the whole file gives that file. Any other answer, and having no copy, leads to the plain request, whose result and failures are the forge client's own.

A local copy cannot stand in for that answer: a branch under review, a stale fetch or an edited file can each hold other content, and only the forge knows what its default branch holds now. Nothing about an answer is stored between reads. The pre-merge probe of one continuous-integration job reads a local ref instead, as before.

## Reading order

<!-- VINAYA:CLAIM: packages/settings/src/resolve.ts contains:const machine = checkout ? null : machineWide -->
1. **The team's file**, for a `checkout` setting: found by walking up from the folder, never past the repository root.
2. **The machine-wide file**, in `.vinaya` in the home directory, gives values only when there is no team's file; it is checked either way. A setting it may not set is left at its default.
3. **The default branch's copy**, for a `default-branch` setting: the only source of its team value. Only a trusted opening reads it; neither the checkout nor the machine-wide file stands in for it.
4. **The developer's own file**, over any of the above, as far as the entry allows.
5. **The default**, when none of them sets it.

`explain` gives the value, its source (`team`, `machine`, `own` or `default`), the file, why something in the own file was not used, and why a machine-wide value was not used.

## Trust rules

**The team's word.** A setting that protects a merge is declared `default-branch`, so a change under review cannot set it. Names the lock list holds, by their own name or their group's, take no own value. An untrusted opening does not know the list, so when the catalogue names one it counts no `choose` value; `tighten` and `remove` still apply, since they only make a setting more careful. <!-- VINAYA:CLAIM: packages/settings/src/own-rules.ts contains:if (locks === null) return keep(LOCKS_UNREAD) -->

<!-- VINAYA:CLAIM: packages/settings/src/own-rules.ts contains:export const OWN_FILE_SUPPRESSED_BY = ['VINAYA_ROLE', 'GITHUB_ACTIONS'] as const -->
**The own file** is looked for only at the primary checkout's root. A repository without one has no own file. The entry says what it may do:

- `nothing`: an own value is ignored.
- `choose`: a valid own value replaces the team's; for a group value, key by key. It does not count when `VINAYA_ROLE` or `GITHUB_ACTIONS` is set or the folder is in a linked worktree, unless the entry says `anywhere`. It never counts when git tracks the file, the file is a link or not a regular file, or git cannot say where the primary checkout is.
- `tighten`: the own file may only move the setting to its careful value, such as adding a stop. This holds wherever a command runs. A file that cannot be trusted counts as the careful value.
- `remove`: the own file may only keep fewer of the team's list items. It holds wherever a command runs; a file that cannot be trusted keeps none.

## Changing a setting

A change takes two steps.

<!-- VINAYA:CLAIM: harness/processes/vinaya-strict/integration/config-command.ts contains:export async function planVinayaSettingChange( -->
`vinaya config set` and `unset` reach them through `planVinayaSettingChange`, in the Vinaya process's `integration/config-command.ts`, for the `team` and `own` files. It refuses inside an agent's run before planning, gives `checkFile` the configuration schema's rules for the team's file, redacts credentials in the difference, and leaves a parser's words out of a refusal.

<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:export function planChange( -->
1. `planChange` takes the setting's name, the file (`team`, `own` or `machine`) and either a value or `remove: true`. It returns a plan holding the exact lines removed and added, or a refusal with its reason. It writes nothing.
<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:export function applyChange( -->
2. `applyChange` writes the plan, unless the file changed since it was planned.

<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:after = removing ? removeAt(after, place, name) : setAt(after, place, value, name) -->
Only the text of that setting is edited, so the order and layout of the rest stay. A missing setting is added after the last member of its group. A removal takes the setting out of that one file, which returns it to what the other files and the default give; an emptied group stays.

A change is refused when:

<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:function checkWholeFile( -->
- the value is not valid, or the whole new file would not be: a declared setting in it is invalid, or the caller's `checkFile` rejects it;
<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:function checkOwnChange( -->
- an own value is for a setting an own file cannot set or the team locked, or would be less careful than the team's: a `tighten` setting takes only its careful value, and a `remove` list only items the team's list holds. Setting an own value needs `fetchDefaultBranch` when the catalogue names a lock list, and is refused when that read fails. Removing one does not;
<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:an agent never changes a setting -->
- `VINAYA_ROLE` is set, since an agent never changes a setting;
<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:setting.writtenBy === 'vinaya' && !options.vinayaCommand -->
- the setting is written by `vinaya` and the caller does not state it is a Vinaya command (`vinayaCommand`);
<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:the machine-wide file may not set it -->
- the machine-wide file is given a setting it may not set;
- the file is not a regular file or not valid JSON, it names a key of the setting twice, or it is an own file that is a link or that git tracks.

<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:renameSync(temporary, target) -->
The new text is written beside the file and renamed over it, so a write that stops halfway leaves the old file whole. A linked team's file stays a link. Two programs applying at the same moment are not kept apart: the check that the file is unchanged comes just before the swap, not inside it.

<!-- VINAYA:CLAIM: packages/settings/src/change.ts contains:function noticesOf( -->
A plan also carries what the person should know: creating an own file that git does not ignore; changing a protected setting in the team's file, which counts only once it is on the default branch; and creating a team's file, which ends the machine-wide file's values.

## When opening stops

<!-- VINAYA:CLAIM: packages/settings/src/values.ts contains:export class SettingsError extends Error -->
Opening stops with a `SettingsError` naming the file, the settings and the reason, and gives no value at all, when:

- the team's file, the machine-wide file or the default branch's copy cannot be read, is not a JSON object, or holds an invalid value for a declared setting;
- for a trusted opening, the default branch cannot be read, or its copy comes back with no content;
- the own file cannot be read, is not a JSON object, or holds a value an own file cannot give a declared setting. This holds wherever the command runs, whether or not the value would count there.

A missing file or a missing setting is not a failure: it gives the default. Two own files are not checked: one git tracks, and one that is a link or not a regular file. Neither stops the opening; `choose` ignores it and `tighten` and `remove` take their careful value. A bad own value of a setting the team locked stops nothing, and neither does one of a `nothing` setting. For broken JSON, the error names the setting at the fault where it can be told, and every declared setting where it cannot.

The reason can quote what a file holds. A caller that reports a machine-wide or own file where other people read leaves the reason out.

Only declared settings are checked. Keys nobody declared, and rules that join two settings, are the caller's.
