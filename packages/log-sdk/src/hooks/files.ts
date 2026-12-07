import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'

/**
 * Opens `path` for reading only when it is a regular file, never following a final link and never waiting: a FIFO or
 * device put where a file is expected is refused at once instead of holding the hook open.
 */
export function openRegularFile(path: string): number {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    if (!fstatSync(fd).isFile()) throw new Error('expected a regular file')
    return fd
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

/** Up to `limit` bytes from the start of a regular file; `undefined` when it is not one or cannot be read. */
export function readRegularFile(path: string, limit: number): Buffer | undefined {
  let fd: number
  try {
    fd = openRegularFile(path)
  } catch {
    return undefined
  }
  try {
    const head = Buffer.alloc(limit)
    return head.subarray(0, readSync(fd, head, 0, limit, 0))
  } catch {
    return undefined
  } finally {
    closeSync(fd)
  }
}
