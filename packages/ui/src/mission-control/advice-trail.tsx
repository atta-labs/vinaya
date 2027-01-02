import type { RoundView } from '@vinaya/mission-control'
import { ActivityGlyph, Text } from '../components'
import { clockText } from '../lib/format'
import { cn } from '../lib/utils'
import { adviceAgents, adviceDecisionShort, adviceGlyphState } from './task-words'

type Advice = NonNullable<RoundView['advice']>[number]

/** The questions of a round with something to say: asked of the Advisor, or ruled on. */
export function adviceWithWords(round: RoundView): Advice[] {
  return round.advice?.filter((entry) => entry.decision || adviceAgents(entry).length > 0) ?? []
}

/** Every question of a round that reached the Advisor, in the order they were asked. */
export function askedAdvice(round: RoundView): Advice[] {
  return round.advice?.filter((entry) => entry.asked) ?? []
}

/** The Advisor, its check when one ran, and the recorded decision, in plain words on one line. */
export function AdviceTrail({
  advice,
  animated,
  timeZone,
  className
}: {
  advice: Advice
  animated: boolean
  timeZone: string | undefined
  className?: string
}) {
  const { advisor, checker, decision } = advice
  const checked = checker.outcome !== null || checker.state !== 'not_started'
  const says =
    advisor.state === 'working'
      ? 'is working'
      : advisor.outcome === 'ruling'
        ? 'has an answer'
        : advisor.outcome === 'person'
          ? 'proposed no ruling'
          : advisor.state === 'not_started'
            ? 'was asked'
            : 'gave no answer'
  const check =
    checker.state === 'working'
      ? { words: 'checking', tone: 'muted' as const }
      : checker.outcome === 'holds'
        ? { words: 'check ✓', tone: 'success' as const }
        : checker.outcome === 'wrong' || checker.outcome === 'not_proven'
          ? { words: 'check ✕', tone: 'destructive' as const }
          : { words: 'unchecked', tone: 'muted' as const }
  return (
    <span className={cn('flex flex-wrap items-center gap-x-1.5', className)} data-advice-trail=''>
      <ActivityGlyph mark='advisor' state={adviceGlyphState(advisor)} seat='Advisor' animated={animated} />
      <Text as='span' size='xs' tone='foreground'>
        Advisor {says}
      </Text>
      {checked ? (
        <>
          <ActivityGlyph
            mark='advice-check'
            state={adviceGlyphState(checker)}
            seat='Advice check'
            animated={animated}
          />
          <Text as='span' size='xs' tone={check.tone}>
            {check.words}
          </Text>
        </>
      ) : null}
      {decision ? (
        <Text as='span' size='xs' tone='foreground'>
          {adviceDecisionShort(advice)}
        </Text>
      ) : null}
      {advisor.startedAt !== null ? (
        <Text as='span' size='xs' family='mono' tone='muted'>
          {clockText(advisor.startedAt, timeZone)}
        </Text>
      ) : null}
    </span>
  )
}

/** The same, cut to fit a round's box on the Clock view; the full words are its tooltip. */
export function AdviceMark({
  advice,
  animated,
  timeZone
}: {
  advice: Advice
  animated: boolean
  timeZone: string | undefined
}) {
  const { advisor, checker, decision } = advice
  const says =
    advisor.state === 'working'
      ? 'working'
      : advisor.outcome === 'ruling'
        ? 'answered'
        : advisor.outcome === 'person'
          ? 'no ruling'
          : advisor.state === 'not_started'
            ? 'asked'
            : 'no answer'
  const check =
    checker.outcome === 'holds' ? ' ✓' : checker.outcome === 'wrong' || checker.outcome === 'not_proven' ? ' ✕' : ''
  const ruled = decision ? ' · ruled' : ''
  const asked = advisor.startedAt === null ? '' : ` at ${clockText(advisor.startedAt, timeZone)}`
  const label = `Advisor ${says}${check}${ruled}${asked}`
  return (
    <span className='flex min-w-0 items-center gap-1' title={label} data-advice-trail=''>
      <ActivityGlyph mark='advisor' state={adviceGlyphState(advisor)} seat='Advisor' animated={animated} />
      <Text as='span' size='xs' tone='foreground' className='truncate' aria-hidden>
        {says}
        {check}
        {ruled}
      </Text>
      <span className='sr-only'>{label}</span>
    </span>
  )
}
