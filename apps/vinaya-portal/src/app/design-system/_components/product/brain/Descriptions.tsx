import { DescriptionItem, DescriptionList } from '@vinaya/ui'

export function Descriptions() {
  return (
    <DescriptionList className='w-full max-w-md'>
      <DescriptionItem term='Repository'>acme/shop</DescriptionItem>
      <DescriptionItem term='Round limit'>3</DescriptionItem>
      <DescriptionItem term='Model'>unknown</DescriptionItem>
      <DescriptionItem term='Hosted Log' tone='warning'>
        not reached
      </DescriptionItem>
    </DescriptionList>
  )
}
