import { MissionControlLiveList } from '@/ui/mission-control/live-list'

/**
 * Mission Control on the demo Log: the same view, reading the made-up Log the Brain's server writes at launch through the
 * same live socket every real repository goes through. Only the Log is made up.
 */
export default function DemoMissionControlPage() {
  return <MissionControlLiveList />
}
