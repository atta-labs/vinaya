import { mock } from 'bun:test'
import { createContext, useContext } from 'react'

/** The search params a test gives the component it renders; none reads as empty. */
export const TestSearchParams = createContext<URLSearchParams | null>(null)

/**
 * Replaces `next/navigation` with a stand-in whose search params come from `TestSearchParams`, so a test needs no
 * private Next module. Bun keeps a module mock for the whole run, so every test file that calls this gets the same one.
 */
export function mockNextNavigation(): void {
  mock.module('next/navigation', () => ({
    usePathname: () => '/',
    useRouter: () => ({ replace: () => {} }),
    useSearchParams: () => useContext(TestSearchParams) ?? new URLSearchParams()
  }))
}
