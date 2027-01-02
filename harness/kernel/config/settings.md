# The settings library

`packages/settings` reads and explains settings from a catalogue. It knows no setting of its own, depends only on `zod` and `jsonc-parser`, and never reads the current directory: a caller declares the settings and names the folder. Vinaya's own readers, described in [README.md](README.md), do not use it yet.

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
| `machineFile` | whether the machine-wide file may set it (`may-set`) or is ignored for it (`ignored`) |
| `ownFile` | what a developer's own file may do |
| `writtenBy` | who writes it: `team`, `developer` or `vinaya`, never an agent |
| `public` | whether its value may be shown in public |

<!-- VINAYA:CLAIM: packages/settings/src/entry.ts contains:if (byName.has(name)) throw new Error(`setting "${name}" is declared twice`) -->
`createCatalogue` takes the three file names and the entries. It refuses a name declared twice, an empty help or group, and a default outside the valid values. It may also name one setting as the lock list: that setting must be read from the default branch and take no own value.

## Reading order

<!-- VINAYA:CLAIM: packages/settings/src/open.ts contains:const machine = checkout ? null : machineWide -->
`openSettings` reads every file once and gives each declared setting its value. The result is a snapshot; a caller that must see a later change opens again.

1. **The team's file**, for a `checkout` setting: found by walking up from the folder, never past the repository root.
2. **The machine-wide file**, in `.vinaya` in the home directory, gives values only when there is no team's file; it is checked either way. A setting it may not set is left at its default.
3. **The default branch's copy**, for a `default-branch` setting: the only source of its team value. The caller passes the reader; neither the checkout nor the machine-wide file stands in for it.
4. **The developer's own file**, over any of the above, as far as the entry allows.
5. **The default**, when none of them sets it.

`explain` gives the value, its source (`team`, `machine`, `own` or `default`), the file, why something in the own file was not used, and why a machine-wide value was not used.

## Trust rules

**The team's word.** A setting that protects a merge is declared `default-branch`, so a change under review cannot set it. Names the lock list holds, by their own name or their group's, take no own value.

<!-- VINAYA:CLAIM: packages/settings/src/own-file.ts contains:export const OWN_FILE_SUPPRESSED_BY = ['VINAYA_ROLE', 'GITHUB_ACTIONS'] as const -->
**The own file** is looked for only at the primary checkout's root. A repository without one has no own file. The entry says what it may do:

- `nothing`: an own value is ignored.
- `choose`: a valid own value replaces the team's; for a group value, key by key. It does not count when `VINAYA_ROLE` or `GITHUB_ACTIONS` is set or the folder is in a linked worktree, unless the entry says `anywhere`. It never counts when git tracks the file, the file is a link or not a regular file, or git cannot say where the primary checkout is.
- `tighten`: the own file may only move the setting to its careful value, such as adding a stop. This holds wherever a command runs. A file that cannot be trusted counts as the careful value.
- `remove`: the own file may only keep fewer of the team's list items. It holds wherever a command runs; a file that cannot be trusted keeps none.

## When opening stops

<!-- VINAYA:CLAIM: packages/settings/src/open.ts contains:export class SettingsError extends Error -->
Opening stops with a `SettingsError` naming the file, the settings and the reason, and gives no value at all, when:

- the team's file, the machine-wide file or the default branch's copy cannot be read, is not a JSON object, or holds an invalid value for a declared setting;
- a declared setting is read from the default branch and the caller passes no reader;
- the own file cannot be read, is not a JSON object, or holds a value an own file cannot give a declared setting. This holds wherever the command runs, whether or not the value would count there.

A missing file or a missing setting is not a failure: it gives the default. Two own files are not checked: one git tracks, and one that is a link or not a regular file. Neither stops the opening; `choose` ignores it and `tighten` and `remove` take their careful value. A bad own value of a setting the team locked stops nothing, and neither does one of a `nothing` setting. For broken JSON, the error names the setting at the fault where it can be told, and every declared setting where it cannot.

The reason can quote what a file holds. A caller that reports a machine-wide or own file where other people read leaves the reason out.

Only declared settings are checked. Keys nobody declared, and rules that join two settings, are the caller's.
