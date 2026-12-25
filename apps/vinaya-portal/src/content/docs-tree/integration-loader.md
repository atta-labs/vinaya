# Loader — Vinaya

Summary: How the Vinaya process is packaged, selected, pinned into each Run and extended through the public loader.
Parent: Integration
Badges: One package · Own version · No privileged path

## About how Vinaya is loaded

This page answers the generic [Loader](/docs/dev-process/loader) for the Vinaya process.

## How it works

```steps
### Package
Vinaya's process ships in the Vinaya package, kept apart from the harness. It declares its id, version, flows and roles in a file that is checked before use.

### Selection
Vinaya's process is the one that runs. No setting chooses another today.

### Pinning
Today a run resumes on the current code, and its records name every version that ran. Holding a run on the version it started with is planned.

### Extensions
Its brief parser, Surface parser, required-source provider and 20 Vinaya-specific checks are registered as versioned extensions. The loader refuses what does not fit.
```

Vinaya's process gets no privileged path: it is loaded through the public contract.

```callout-note
Checking the declaration is built. Choosing, pinning and upgrading a process are planned.
```

## Configuration

None. `vinaya init` installs the harness and Vinaya together. See [Setup commands](/docs/features/configuration/setup-commands).

## What's next

```cards
- [Conformance](/docs/process/integration/conformance) When Vinaya conforms
- [Loader](/docs/dev-process/loader) The generic loader
- [Setup commands](/docs/features/configuration/setup-commands) init, doctor, upgrade, eject
```
