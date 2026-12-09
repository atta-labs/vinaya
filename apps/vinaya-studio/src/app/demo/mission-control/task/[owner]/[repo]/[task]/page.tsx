import { TaskRoute, type TaskRouteParams } from '@/ui/mission-control/task-route'

/** One task of the demo Log, on the same task view: `/demo/mission-control/task/<owner>/<repo>/<task number>`. */
export default function DemoMissionControlTaskPage({ params }: { params: TaskRouteParams }) {
  return TaskRoute({ params })
}
