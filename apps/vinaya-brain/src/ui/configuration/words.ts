import type { SettingValue } from '@/lib/configuration/answer'
import { isNumberText, numberUnit, type SettingControl } from '@/lib/configuration/settings'

export const NOT_KNOWN = 'Not known'

/** A control's value in words; `standard` stands in where an empty text means nothing was set. */
export function valueWords(control: SettingControl, value: SettingValue | undefined, standard = 'Empty'): string {
  if (control.kind === 'soon') return 'Not yet'
  if (value === undefined) return NOT_KNOWN
  if (control.kind === 'switch') return value ? 'On' : 'Off'
  if (control.kind === 'sides' && typeof value === 'boolean') return control.options[value ? 1 : 0]
  if (value === '') return standard
  const text = String(value)
  return control.kind === 'number' && isNumberText(text) ? `${text} ${numberUnit(text, control.unit)}` : text
}
