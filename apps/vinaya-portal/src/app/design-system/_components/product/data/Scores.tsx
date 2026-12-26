import { ScoreBadge } from '@vinaya/ui'
import { Row } from '../../sheet'

const LOOKS = [
  { variant: 'plain', name: 'plain, in a table' },
  { variant: 'pill', name: 'pill, on its own' }
] as const

export function Scores() {
  return LOOKS.map(({ variant, name }) => (
    <Row key={variant} name={name}>
      <ScoreBadge variant={variant} right={5} tries={5} />
      <ScoreBadge variant={variant} right={3} tries={5} />
      <ScoreBadge variant={variant} right={0} tries={5} />
      <ScoreBadge variant={variant} label='Stopped' />
      <ScoreBadge variant={variant} label='Ran out of time' tone='warning' />
      <ScoreBadge variant={variant} label='Not run' tone='muted' />
    </Row>
  ))
}
