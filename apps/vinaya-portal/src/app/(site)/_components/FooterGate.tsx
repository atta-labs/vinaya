'use client'

import { usePathname } from 'next/navigation'
import { createContext, type ReactNode, useContext } from 'react'

const FooterContext = createContext<ReactNode>(null)

export function FooterGate({
  children,
  footer,
  docsFooter
}: {
  children: ReactNode
  footer: ReactNode
  docsFooter: ReactNode
}) {
  const docsPage = (usePathname() ?? '').startsWith('/docs/')

  return (
    <FooterContext.Provider value={docsFooter}>
      {children}
      {docsPage ? null : footer}
    </FooterContext.Provider>
  )
}

/** Renders the compact footer below the docs columns. */
export function FooterContentSlot() {
  const footer = useContext(FooterContext)
  return <>{footer}</>
}
