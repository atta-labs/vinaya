import { Product } from '../_components/product/Product'
import { tabTitle } from '../_data/nav'

export const metadata = {
  title: tabTitle('Product'),
  description:
    'The pieces Vinaya is made of, live: the bento cards, panels and heads of a page, the stations of the Harness, and the board, the feed and the answers of the Brain.'
}

export default function ProductPage() {
  return <Product />
}
