/**
 * Every pause code the review loop writes, read out of the source files that write it, so a new code reaches the tests
 * without anyone adding it to a list. The tests that word a pause take their codes from here. Each place a code is
 * written must be one this reader understands: any other one throws, so no code is passed over unread.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const PROCESS = join(import.meta.dir, '../../../processes/vinaya-strict')

/** The folders whose code decides and records a pause. */
const WRITING_FOLDERS = ['executing', 'bin', 'loops/dev-review', 'tools/dev-review-policy']

/** The functions that take a code and hand it on, with the argument that is the code; `in` names the one file. */
const TAKES_A_CODE: Readonly<Record<string, { argument: number; in?: string }>> = {
  driverDecidedPauseEvents: { argument: 4 },
  pausedEvent: { argument: 3 },
  pause: { argument: 1, in: 'executing/actions.ts' },
  paused: { argument: 0, in: 'executing/log-events.ts' }
}

/** Calls that read back the code of a pause already decided, which is read where it was written. */
const READS_BACK: ReadonlySet<string> = new Set(['decidedCodeOf', 'handoffCodeOf'])

/** The quoted words of the union type `name` declared in `source`. */
function unionOf(source: string, name: string): string[] {
  const declared = new RegExp(`export type ${name} =([^\\n]*(?:\\n\\s*\\|[^\\n]*)*)`).exec(source)?.[1]
  const words = [...(declared ?? '').matchAll(/'([a-z_]+)'/g)].map((match) => match[1] as string)
  if (words.length === 0) throw new Error(`no words read for the type ${name}`)
  return words
}

/** The name a function is called by: its own, or that of the constant or getter holding it. */
function nameOf(fn: ts.SignatureDeclaration): string | null {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text
  return ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name) ? fn.parent.name.text : null
}

/** The parameter or constant that `name` means at `from`. */
function declarationOf(name: string, from: ts.Node): ts.ParameterDeclaration | ts.VariableDeclaration | null {
  for (let scope: ts.Node | undefined = from.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      const parameter = scope.parameters.find((p) => ts.isIdentifier(p.name) && p.name.text === name)
      if (parameter) return parameter
    }
    if (ts.isBlock(scope) || ts.isSourceFile(scope))
      for (const statement of scope.statements)
        if (ts.isVariableStatement(statement))
          for (const declared of statement.declarationList.declarations)
            if (ts.isIdentifier(declared.name) && declared.name.text === name) return declared
  }
  return null
}

/** The codes written as text that `code` can be; none for one that is read at another place. Throws on any other. */
function codesOf(code: ts.Expression, file: string): string[] {
  const unread = (): never => {
    const { line } = code.getSourceFile().getLineAndCharacterOfPosition(code.getStart())
    throw new Error(`a pause code that cannot be read: ${file}:${line + 1} ${code.getText()}`)
  }
  if (ts.isStringLiteralLike(code)) return [code.text]
  if (ts.isParenthesizedExpression(code)) return codesOf(code.expression, file)
  if (ts.isAsExpression(code)) return code.type.getText() === 'PauseReason' ? [] : codesOf(code.expression, file)
  if (ts.isBinaryExpression(code) && code.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    return [...codesOf(code.left, file), ...codesOf(code.right, file)]
  if (ts.isConditionalExpression(code)) {
    // A token check's other branch is the stand-in for a malformed value, never a code the loop decides on.
    const checked = code.condition.getText().startsWith('CODE_TOKEN_PATTERN.test(')
    return [...codesOf(code.whenTrue, file), ...(checked ? [] : codesOf(code.whenFalse, file))]
  }
  // The code of a Developer turn's pause, built from the kind of its result.
  if (ts.isPropertyAccessExpression(code) && code.name.text === 'reasonCode') return []
  if (ts.isCallExpression(code) && READS_BACK.has(code.expression.getText())) return []
  if (!ts.isIdentifier(code)) return unread()
  const declared = declarationOf(code.text, code)
  if (!declared) return unread()
  const type = declared.type
  if (type?.getText() === 'PauseReason') return []
  if (type && ts.isUnionTypeNode(type))
    return type.types.map((member) =>
      ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal) ? member.literal.text : unread()
    )
  if (ts.isParameter(declared)) {
    // Handed on by a function whose own callers are read.
    const name = nameOf(declared.parent)
    return name !== null && Object.hasOwn(TAKES_A_CODE, name) ? [] : unread()
  }
  return declared.initializer ? codesOf(declared.initializer, file) : unread()
}

/** Every code written as text in one source file; `file` is its path under the process folder. */
export function codesWrittenIn(file: string, text: string): string[] {
  const codes: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node) && node.name.getText() === 'reason_code')
      codes.push(...codesOf(node.initializer, file))
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === 'reason_code')
      codes.push(...codesOf(node.name, file))
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text
      const taker = Object.hasOwn(TAKES_A_CODE, name) ? TAKES_A_CODE[name] : undefined
      const code = node.arguments[taker?.argument ?? -1]
      if (taker && (taker.in === undefined || taker.in === file) && code) codes.push(...codesOf(code, file))
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true))
  return codes
}

export function writtenPauseCodes(): string[] {
  const read = (file: string) => readFileSync(join(PROCESS, file), 'utf8')
  const files = WRITING_FOLDERS.flatMap((folder) =>
    readdirSync(join(PROCESS, folder), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .map((file) => `${folder}/${file}`)
  )
  const codes = new Set(files.flatMap((file) => codesWrittenIn(file, read(file))))
  for (const reason of unionOf(read('tools/dev-review-policy/types.ts'), 'PauseReason')) codes.add(reason)
  // A Developer turn's pause code is built from the kind of its result.
  for (const kind of unionOf(read('loops/dev-review/driver/turn-result.ts'), 'TurnResultPauseKind'))
    codes.add(`developer_turn_${kind}`)
  return [...codes].sort()
}
