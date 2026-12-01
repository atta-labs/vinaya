# harness/kernel/isolation

Boundaries a role's work runs inside. Belongs to the "Any Process, One Harness" project.

What the folder holds:

- `isolation.md` — the specification of the confinement every unattended dispatch runs inside.
- `confinement.ts` — the vendor-neutral inputs to a confined launch: the request and platform facts types, the Linux sandbox tool check, the git-first `PATH`, bun's install cache, the Linux Unix-socket opt-in, the container boundary rule, and the worker environment allowlist and builder.
- `sandbox-probe.ts` — the vendor-neutral sandbox probe mechanism: the probe marker, timeout, run and result types, and the real runner.
- `worker-boundary.ts` — the after-turn check of what a worker changed: hashing, snapshots, write attribution, the per-turn protected paths, the controller store reach and credential recognition. Each vendor's sandbox and login live in that vendor's adapter folder.
- `policy.ts`, `probe.ts`, `shell-attacks.ts`, `shell-eval.ts`, `isolation-probe.ts` — the isolation contract's policy and the probes that prove it.
- `dispatch/` — the dispatch-side fakes the isolation tests launch with.
