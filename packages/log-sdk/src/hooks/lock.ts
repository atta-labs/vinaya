import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

function gone(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

function alive(id: string): boolean {
  try {
    process.kill(Number(id.split('-')[0]), 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

function remove(directory: string): void {
  try {
    for (const ticket of readdirSync(directory)) rmdirSync(join(directory, ticket))
    rmdirSync(directory)
  } catch (error) {
    if (!gone(error)) throw error
  }
}

function ticketOf(directory: string): number | undefined {
  try {
    const ticket = readdirSync(directory)[0]
    return ticket === undefined ? 0 : Number(ticket)
  } catch (error) {
    if (gone(error)) return undefined
    throw error
  }
}

/**
 * A filesystem bakery lock. Publishing a contender directory announces that
 * its owner is choosing a ticket. Publishing the ticket finishes that choice.
 * Lowest ticket wins, with the unique directory name breaking ties.
 */
export async function acquireHookLock(directory: string, waitMs: number): Promise<() => void> {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const deadline = performance.now() + waitMs
  const owner = `${process.pid}-${randomUUID()}`
  const ours = join(directory, owner)
  mkdirSync(ours, { mode: 0o700 })
  const peers = () => readdirSync(directory).filter((id) => id !== owner && /^\d+-[a-f0-9-]{36}$/.test(id))

  try {
    let ticket = 1
    for (const id of peers()) {
      ticket = Math.max(ticket, (ticketOf(join(directory, id)) ?? 0) + 1)
    }
    mkdirSync(join(ours, String(ticket)), { mode: 0o700 })

    // The ticket was published before listing peers. A newcomer absent from
    // this list must see our ticket when it chooses its own.
    const waiting = peers()
    for (const id of waiting) {
      const peer = join(directory, id)
      for (;;) {
        const other = ticketOf(peer)
        if (other === undefined) break
        if (!alive(id)) {
          // Each owner has a unique path, so a concurrent reaper cannot
          // remove any later owner's lock.
          remove(peer)
          break
        }
        if (other > ticket || (other === ticket && id > owner)) break
        if (performance.now() >= deadline) throw new Error('hook state lock timed out')
        await delay(10 + Math.random() * 15)
      }
    }
    return () => remove(ours)
  } catch (error) {
    remove(ours)
    throw error
  }
}
