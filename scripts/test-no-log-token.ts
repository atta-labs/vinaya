/**
 * The test setup of every folder that has no fuller one: a test run never carries the Log server's credentials. The
 * repository config points the Log at the real server, so a token left in the shell lets a test write to it, or read
 * from it. Bun reads `bunfig.toml` only from the folder a run starts in, so each such folder names this file.
 */
for (const key of ['VINAYA_LOG_TOKEN', 'VINAYA_LOG_READ_TOKEN']) delete process.env[key]

// A child spawned without an `env` of its own gets the one this process started with, credentials and all.
const withCurrentEnv = <F extends (...args: never[]) => unknown>(original: F): F =>
  ((first: unknown, second?: object) => {
    const call = original as unknown as (...args: unknown[]) => unknown
    return Array.isArray(first)
      ? call(first, { env: process.env, ...second })
      : call({ env: process.env, ...(first as object) })
  }) as unknown as F
Bun.spawn = withCurrentEnv(Bun.spawn)
Bun.spawnSync = withCurrentEnv(Bun.spawnSync)
