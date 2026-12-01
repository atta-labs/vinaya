import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { resetResolveRepoCache, resolveRepo } from './resolve-repo'

describe('resolveRepo — transient vs deterministic caching', () => {
  const originalRepo = process.env.VINAYA_REPO

  beforeEach(() => {
    resetResolveRepoCache()
    process.env.VINAYA_REPO = undefined
    delete process.env.VINAYA_REPO
  })

  afterEach(() => {
    if (originalRepo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = originalRepo
    mock.restore()
  })

  it('does NOT cache a transient exec failure — a later succeeding call resolves', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})

    const throwing = mock(async () => {
      throw new Error('git remote lookup timed out')
    })
    expect(await resolveRepo(throwing)).toBeNull()
    expect(throwing).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)

    // The poisoned-cache regression: the next call must retry, not short-circuit.
    const succeeding = mock(async () => ({ stdout: 'git@github.com:acme/widgets.git\n' }))
    expect(await resolveRepo(succeeding)).toEqual({ owner: 'acme', repo: 'widgets' })
    expect(succeeding).toHaveBeenCalledTimes(1)
  })

  it('caches a successful resolution — exec is not called on the second invoke', async () => {
    const succeeding = mock(async () => ({ stdout: 'git@github.com:acme/widgets.git\n' }))
    expect(await resolveRepo(succeeding)).toEqual({ owner: 'acme', repo: 'widgets' })
    expect(await resolveRepo(succeeding)).toEqual({ owner: 'acme', repo: 'widgets' })
    expect(succeeding).toHaveBeenCalledTimes(1)
  })

  it('caches a deterministic null from an unparseable URL — no retry', async () => {
    const unparseable = mock(async () => ({ stdout: 'file:///local/mirror.git\n' }))
    expect(await resolveRepo(unparseable)).toBeNull()
    expect(await resolveRepo(unparseable)).toBeNull()
    expect(unparseable).toHaveBeenCalledTimes(1)
  })

  it('uses VINAYA_REPO when set and never calls exec', async () => {
    process.env.VINAYA_REPO = 'octo/repo'
    const exec = mock(async () => ({ stdout: 'git@github.com:acme/widgets.git\n' }))
    expect(await resolveRepo(exec)).toEqual({ owner: 'octo', repo: 'repo' })
    expect(exec).not.toHaveBeenCalled()
  })

  it('memoizes concurrent cold-cache calls into a single exec — closes the race', async () => {
    const fakeExec = mock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
      return { stdout: 'git@github.com:acme/widgets.git\n' }
    })

    const results = await Promise.all([resolveRepo(fakeExec), resolveRepo(fakeExec), resolveRepo(fakeExec)])

    expect(fakeExec).toHaveBeenCalledTimes(1)
    for (const result of results) {
      expect(result).toEqual({ owner: 'acme', repo: 'widgets' })
    }
  })
})

describe('resolveRepo — the failure warning is decided per caller', () => {
  const originalRepo = process.env.VINAYA_REPO

  beforeEach(() => {
    resetResolveRepoCache()
    delete process.env.VINAYA_REPO
  })

  afterEach(() => {
    if (originalRepo === undefined) delete process.env.VINAYA_REPO
    else process.env.VINAYA_REPO = originalRepo
    mock.restore()
  })

  /** A lookup held open until the test fails it, so two callers can be made to share it. */
  function heldFailingLookup() {
    let fail: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      fail = resolve
    })
    const exec = mock(async (): Promise<{ stdout: string }> => {
      await gate
      throw new Error('fatal: not a git repository')
    })
    return { exec, fail }
  }

  it('a failed lookup warns by default', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const { exec, fail } = heldFailingLookup()
    const lookup = resolveRepo(exec)
    fail()
    expect(await lookup).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('a failed lookup prints nothing in quiet mode, and console.warn is never replaced', async () => {
    const original = console.warn
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const spied = console.warn
    const { exec, fail } = heldFailingLookup()
    const lookup = resolveRepo(exec, { quiet: true })
    expect(console.warn).toBe(spied)
    fail()
    expect(await lookup).toBeNull()
    expect(warn).not.toHaveBeenCalled()
    expect(console.warn).toBe(spied)
    mock.restore()
    expect(console.warn).toBe(original)
  })

  it('a default caller joining a quiet caller’s in-flight failed lookup still warns once', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const { exec, fail } = heldFailingLookup()
    const quiet = resolveRepo(exec, { quiet: true })
    const loud = resolveRepo(exec)
    fail()
    expect(await Promise.all([quiet, loud])).toEqual([null, null])
    expect(exec).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('a quiet caller joining a default caller’s in-flight failed lookup prints nothing itself', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const { exec, fail } = heldFailingLookup()
    const loud = resolveRepo(exec)
    const quiet = resolveRepo(exec, { quiet: true })
    fail()
    expect(await Promise.all([loud, quiet])).toEqual([null, null])
    expect(exec).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('several default callers sharing one failed lookup warn once between them, as before', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const { exec, fail } = heldFailingLookup()
    const lookups = [resolveRepo(exec), resolveRepo(exec), resolveRepo(exec)]
    fail()
    await Promise.all(lookups)
    expect(exec).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
