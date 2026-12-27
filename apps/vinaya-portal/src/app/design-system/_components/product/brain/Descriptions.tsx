import { DescriptionItem, DescriptionList } from '@vinaya/ui'

export function Descriptions() {
  return (
    <DescriptionList className='w-full max-w-md'>
      <DescriptionItem term='Owner'>Ada</DescriptionItem>
      <DescriptionItem term='Copies'>3</DescriptionItem>
      <DescriptionItem term='Size'>unknown</DescriptionItem>
      <DescriptionItem term='Backup' tone='warning'>
        not reached
      </DescriptionItem>
    </DescriptionList>
  )
}
