import type { ReactNode } from 'react'
import { DocsPager } from '../_components/DocsPager'
import { DocsShell } from '../_components/DocsShell'
import { DocsToc } from '../_components/DocsToc'
import { PortalDocsSidebar } from '../_components/PortalDocsSidebar'

export default function GuideLayout({ children }: { children: ReactNode }) {
  return (
    <DocsShell sidebar={<PortalDocsSidebar />} sidebarLabel='Docs'>
      <div className='flex min-h-0 flex-1'>
        <main className='min-w-0 flex-1 bg-background'>
          <div id='doc-sticky-slot' className='sticky top-0 z-20 h-0 overflow-visible' />
          <div className='mx-auto max-w-[51rem] px-6 pt-10 pb-16 lg:px-12'>
            <article data-doc-article>{children}</article>
            <DocsPager />
          </div>
        </main>
        <aside className='sticky top-0 hidden max-h-[100cqh] w-72 shrink-0 self-start overflow-y-auto px-8 pt-10 xl:block'>
          <DocsToc />
        </aside>
      </div>
    </DocsShell>
  )
}
