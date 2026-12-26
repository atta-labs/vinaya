/* What the system holds to, and what keeps each rule. */

export const RULES: readonly { title: string; line: string; by: string }[] = [
  {
    title: 'Every colour comes from the theme',
    line: 'The theme in the CMS holds the one set of colours. The code has no second one.',
    by: 'a check on every pull request'
  },
  {
    title: 'Behaviour comes from one base; we never write our own',
    line: 'Focus, keys and roles come from Ariakit, even when a small home-made version would be quicker.',
    by: 'a check that refuses a raw button, link or input outside the library'
  },
  {
    title: 'Material belongs to containers, never to dense text',
    line: 'Titanium is one material at one strength everywhere, and only the visitor can change it.',
    by: 'one constant in the code, for every container'
  },
  {
    title: 'Lit 3D is for heroes',
    line: 'A page’s body is drawn flat, apart from a few named places, even where depth would impress.',
    by: 'whoever draws a page'
  },
  {
    title: 'The same things sit on the same lines',
    line: 'In a row of cards, title stands beside title and text beside text, and no card is stretched past its content.',
    by: 'the library’s four shapes for a row, which bring their own spacing'
  }
]
