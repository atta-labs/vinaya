const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen'
]
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

/** A count in words, for a title: "Sixty-four". A hundred and over stays in figures. */
export function inWords(count: number): string {
  const words =
    count >= 100
      ? String(count)
      : count < 20
        ? (ONES[count] ?? String(count))
        : [TENS[Math.floor(count / 10)], count % 10 ? ONES[count % 10] : undefined].filter(Boolean).join('-')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
