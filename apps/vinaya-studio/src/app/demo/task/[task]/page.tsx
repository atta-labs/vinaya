import { Text } from '@vinaya/ui'
import { MockTaskPage } from '@/ui/mission-control/mock-board'

/** One mock task's page at `/demo/task/<task number>`, fed by the mock engine like the demo board. */
export default async function MockTaskRoute({ params }: { params: Promise<{ task: string }> }) {
  const { task } = await params
  if (!/^\d{1,15}$/.test(task)) return <Text tone='muted'>A demo task page is addressed by a task number.</Text>
  return <MockTaskPage taskNumber={Number(task)} />
}
