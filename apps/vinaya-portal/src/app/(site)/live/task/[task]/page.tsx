import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { WHOLE_NUMBER } from '@/lib/live/wire'
import { LiveTask } from '../../_components/LiveTask'

type Params = { params: Promise<{ task: string }> }

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { task } = await params
  return WHOLE_NUMBER.test(task) ? { title: `Task ${Number(task)} · Live · Vinaya Brain` } : {}
}

/** One task of the live board, with its rounds, its people and its terminal. */
export default async function LiveTaskPage({ params }: Params) {
  const { task } = await params
  if (!WHOLE_NUMBER.test(task)) notFound()
  return <LiveTask taskNumber={Number(task)} />
}
