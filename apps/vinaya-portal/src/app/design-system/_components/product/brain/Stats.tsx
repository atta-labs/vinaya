import { Stat } from '@vinaya/ui'
import { Row } from '../../sheet'

export function Stats() {
  return (
    <>
      <Row name='in a strip'>
        <div className='flex flex-wrap gap-x-10 gap-y-5'>
          <Stat layout='row' value={3} label='Running' />
          <Stat layout='row' value={1} label='Ready to merge' tone='success' />
          <Stat layout='row' value={null} label='Presumed dead' />
        </div>
      </Row>
      <Row name='in a card'>
        <Stat value='24m 05s' label='Running for' />
      </Row>
      <Row name='on its own'>
        <Stat size='lg' value='8 of 24' label='review runs asked for the same change' note='In the last 30 days' />
      </Row>
      <Row name='in body text'>
        <Stat
          size='md'
          value='75%'
          label='Tries that passed'
          notes={['30 of 40 tries', '30 of 38 without the 2 that ran out of time', '1 stopped, not counted']}
        />
      </Row>
    </>
  )
}
