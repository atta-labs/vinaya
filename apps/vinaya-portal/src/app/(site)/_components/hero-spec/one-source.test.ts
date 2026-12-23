import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'bun:test'
import ts from 'typescript'

/* What the heroes share has one home each: the hexagon, its metal, its fire and what it stands in, this folder; the
   material a visitor picked, packages/ui/src/lib/material.ts. This keeps a second copy from growing in a hero, its `.js`
   scenes included. It reads the code's own names and texts, never its comments, and sees three things: a name of this
   folder made again elsewhere, a hexagon's outline written out again, and the picked material read past its reader. It does
   not see a copy under another name with its corners worked out another way, or a shared number typed again. */

const SITE = join(import.meta.dir, '../..')
const HEROES = ['_components/hero-canvas', '_components/hero-spec', '_components/hero-tiles', 'harness', 'brain']
const SPEC = '_components/hero-spec/'

const sources = HEROES.flatMap((folder) =>
  readdirSync(join(SITE, folder), { recursive: true, encoding: 'utf8' }).map((file) => join(folder, file))
)
  .filter((file) => /\.(tsx?|js)$/.test(file) && !/\.test\./.test(file))
  .map((file) => {
    const kind = file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX
    return parse(file, readFileSync(join(SITE, file), 'utf8'), kind)
  })

/** a file's own top-level names, its texts and numbers, what it imports, and whether it reads `dataset.material` */
function parse(file: string, code: string, kind = ts.ScriptKind.TSX) {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind)
  const names: string[] = []
  const texts: string[] = []
  const imports: string[] = []
  let readsMark = false
  for (const line of tree.statements) {
    if (ts.isImportDeclaration(line) && ts.isStringLiteral(line.moduleSpecifier))
      imports.push(line.moduleSpecifier.text)
    if (ts.isFunctionDeclaration(line) && line.name) names.push(line.name.text)
    if (ts.isVariableStatement(line)) names.push(...line.declarationList.declarations.map(({ name }) => name.getText()))
  }
  const visit = (node: ts.Node) => {
    if (ts.isLiteralExpression(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node))
      texts.push(node.text)
    if (ts.isJsxText(node)) texts.push(node.text)
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === 'material' &&
      /\bdataset$/.test(node.expression.getText())
    )
      readsMark = true
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return { file, names, texts, imports, readsMark }
}

const HOME = sources.filter(({ file }) => file.startsWith(SPEC))
const OTHERS = sources.filter(({ file }) => !file.startsWith(SPEC))
const outlined = ({ texts }: { texts: string[] }) =>
  texts.some((text) => /0?\.5773\d*/.test(text) || /polygon\(50%[ _]0%?,[ _]?100%[ _]25%/.test(text))
const pastTheReader = ({ texts, readsMark }: { texts: string[]; readsMark: boolean }) =>
  readsMark || texts.some((text) => /data-material|vinaya-material/.test(text))
const filesWhere = (test: (source: (typeof sources)[number]) => boolean) =>
  OTHERS.filter(test)
    .map(({ file }) => file)
    .sort()

describe('what the heroes share', () => {
  it('is made in one place: none of its names is made again in a hero', () => {
    /* the names that mean nothing else; `FIRE` or `FLOW` is a fair name for something of a file's own */
    const shared = [
      'hexagonPath',
      'outside',
      'TALL',
      'CORNER',
      'COLORS',
      'LIGHT_FROM',
      'MACHINE',
      'METAL',
      'OWN',
      'gathered'
    ]
    expect(HOME.flatMap(({ names }) => names)).toEqual(expect.arrayContaining(shared))
    expect(filesWhere(({ names }) => names.some((name) => shared.includes(name)))).toEqual([])
  })

  it('is one hexagon, whose outline no hero writes out', () => {
    /* these two do: a shader that works out how far round the hexagon a pixel is, and the portal's own opening. Never add one */
    expect(filesWhere(outlined)).toEqual([
      '_components/hero-canvas/factory-hexagon.js',
      '_components/hero-canvas/portal-dive.js'
    ])
  })

  it("reads the picked material through the library's reader alone", () => {
    /* this one gives the older 3D harness finishes of its own. Never add one */
    expect(filesWhere(pastTheReader)).toEqual(['_components/hero-canvas/harness-metal.js'])
  })

  it('is what both drawings of the machine are made from', () => {
    const readers = OTHERS.filter(({ imports }) => imports.some((from) => from.endsWith('hero-spec/metal'))).map(
      ({ file }) => relative('_components', file)
    )
    expect(readers).toEqual(
      expect.arrayContaining([
        'hero-canvas/factory-hexagon.js',
        'hero-canvas/factory-scene.js',
        'hero-tiles/tiles-scene.js'
      ])
    )
  })

  it('would see a copy', () => {
    const copy = parse(
      'copy.js',
      'const METAL = {}\nconst glsl = `k = vec3(-0.866, 0.5, 0.57735);`\nroot.dataset.material'
    )
    expect(copy.names).toContain('METAL')
    expect(outlined(copy)).toBe(true)
    expect(pastTheReader(copy)).toBe(true)
    expect(outlined(parse('fine.js', '// 0.57735 in a comment\nconst a = 1'))).toBe(false)
  })
})
