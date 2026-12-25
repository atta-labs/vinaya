import type { Texture } from '@vinaya/ui'

/** The three materials a visitor can pick, as the pages show them. */
export interface MaterialSample {
  id: 'titanium' | 'aluminium' | 'flat'
  name: string
  line: string
  code: string
  texture?: Texture
}

export const MATERIALS: readonly MaterialSample[] = [
  {
    id: 'titanium',
    name: 'Titanium',
    line: 'Bead-blasted: a fine, even grain with no direction. The default.',
    code: 'data-material absent, or "titanium"',
    texture: 'titanium'
  },
  {
    id: 'aluminium',
    name: 'Brushed aluminium',
    line: 'Fine lines running across, under the same light.',
    code: 'data-material="aluminium"',
    texture: 'aluminium'
  },
  { id: 'flat', name: 'Flat', line: 'No picture and no light, only the theme’s fill.', code: 'data-material="flat"' }
]
