/**
 * What a sandbox shows about the code host's API host at the moment a forge
 * read is refused in it: the proxy settings a command runs under, what the
 * proxy answers to a connection request (or the connection error when no
 * proxy is set), and the addresses the host resolves to.
 *
 * Two pure functions: `forgeDiagnosisCommand` makes the one shell command,
 * which the suite runs inside a sandbox and outside it, and
 * `forgeDiagnosisLines` turns the two outputs into the lines to print. The
 * command needs only Bun, and neither function knows which agent's sandbox
 * it serves.
 */

export const FORGE_API_HOST = 'api.github.com'

/** How long each of the two commands is waited for. */
export const DIAGNOSIS_LIMIT_MS = 10_000

/** The command ends itself this long after it started: below the limit, so a sandbox's own start still fits in it. */
const COMMAND_DEADLINE_MS = 8_000

const BODY_START_CHARS = 500
const MARKER = 'FORGE-DIAGNOSIS '

/** In the order the proxy to ask is chosen. */
const PROXY_SETTINGS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']

/** The user and password of a proxy setting: everything between its scheme and the last `@`. */
const SETTING_CREDENTIAL = '^([a-z][a-z0-9+.-]*://)?.*@'

/** Credentials any other text can repeat: a request's authorization header, an authorization value, a URL's user. */
const CREDENTIAL_PATTERNS: readonly (readonly [source: string, flags: string, replacement: string])[] = [
  ['(authorization["\']?\\s*[:=]\\s*)[^\\r\\n]*', 'gi', '$1<removed>'],
  ['\\b(basic|bearer)\\s+[a-z0-9+/=._~-]{8,}', 'gi', '$1 <removed>'],
  ['(://)[^/\\s"\']*@', 'g', '$1']
]

const withoutCredentials = (text: string): string =>
  CREDENTIAL_PATTERNS.reduce((out, [source, flags, to]) => out.replace(new RegExp(source, flags), to), text)

/**
 * The program the command runs. It holds no exclamation mark: the sandbox
 * runtime's shell quoting puts a backslash before each one, which breaks the
 * program.
 */
const program = (config: object): string => String.raw`
const fs = require("node:fs")
const net = require("node:net")
const tls = require("node:tls")
const CONFIG = ${JSON.stringify(config)}
const emit = (fact) => fs.writeSync(1, CONFIG.marker + JSON.stringify(fact) + "\n")
const secrets = []
const clean = (text) => {
  let out = String(text)
  for (const secret of secrets) out = out.split(secret).join("<removed>")
  for (const [source, flags, to] of CONFIG.patterns) out = out.replace(new RegExp(source, flags), to)
  return out
}
const settings = []
for (const name of CONFIG.names) {
  const value = process.env[name]
  if (value) settings.push({ name, value })
}
for (const { name, value } of settings) {
  emit({ kind: "setting", name, value: clean(value.replace(new RegExp(CONFIG.userinfo, "i"), "$1")) })
}
emit({ kind: "settings-read" })

let proxy
for (const { name, value } of settings) {
  try {
    const url = new URL(value.includes("://") ? value : "http://" + value)
    if (url.protocol === "http:" || url.protocol === "https:") {
      proxy = { name, url }
      break
    }
  } catch {}
}
const decoded = (text) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
let authorization = ""
if (proxy && (proxy.url.username || proxy.url.password)) {
  const password = decoded(proxy.url.password)
  authorization = Buffer.from(decoded(proxy.url.username) + ":" + password).toString("base64")
  for (const secret of [authorization, password, proxy.url.password]) if (secret.length >= 3) secrets.push(secret)
}

let answered = false
let resolved = false
const done = () => {
  if (answered && resolved) process.exit(0)
}

let socket
let received = Buffer.alloc(0)
let idle
let connected = false
const via = proxy ? proxy.name : null
const answer = (note) => {
  if (answered) return
  answered = true
  clearTimeout(idle)
  const text = received.toString("utf8")
  if (text) {
    const end = text.indexOf("\r\n\r\n")
    const head = (end >= 0 ? text.slice(0, end) : text).split("\r\n")
    const body = end >= 0 ? clean(text.slice(end + 4)).slice(0, CONFIG.bodyStart) : ""
    emit({ kind: "answer", via, status: clean(head[0]), headers: head.slice(1, 21).map(clean), body })
  } else {
    emit({ kind: "connection", via, text: clean(note) })
  }
  if (socket) socket.destroy()
  done()
}
const ask = () => {
  if (proxy === undefined && settings.length > 0) return answer("not asked: no proxy setting names an HTTP proxy")
  const secure = proxy ? proxy.url.protocol === "https:" : false
  const host = proxy ? proxy.url.hostname.replace(/^\[|\]$/g, "") : CONFIG.host
  const port = proxy ? Number(proxy.url.port || (secure ? 443 : 80)) : CONFIG.port
  socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port })
  socket.once(secure ? "secureConnect" : "connect", () => {
    connected = true
    if (proxy === undefined) return answer("connected directly to " + host + ":" + port)
    const target = CONFIG.host + ":" + CONFIG.port
    const credential = authorization ? "Proxy-Authorization: Basic " + authorization + "\r\n" : ""
    socket.write("CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n" + credential + "\r\n")
  })
  socket.on("data", (chunk) => {
    received = Buffer.concat([received, chunk])
    const end = received.indexOf("\r\n\r\n")
    if (end < 0) {
      if (received.length > 65536) answer("")
      return
    }
    const head = received.subarray(0, end).toString("utf8")
    const bodyBytes = received.length - end - 4
    const length = head.match(/content-length:\s*(\d+)/i)
    const complete = length ? bodyBytes >= Number(length[1]) : false
    if (/^HTTP\/\S+ 2/.test(head) || complete || bodyBytes >= CONFIG.bodyStart) return answer("")
    clearTimeout(idle)
    idle = setTimeout(() => answer(""), 1000)
  })
  socket.on("error", (error) => answer("error: " + (error.code || error.message)))
  socket.on("close", () => answer("closed with no answer"))
}

const resolution = (fact) => {
  if (resolved) return
  resolved = true
  emit(fact)
  done()
}
const resolve = async () => {
  try {
    const found = await Bun.dns.lookup(CONFIG.host, { family: 0, backend: "system", flags: 0 })
    const of = (family) => [...new Set(found.filter((a) => a.family === family).map((a) => a.address))]
    resolution({ kind: "addresses", ipv4: of(4), ipv6: of(6) })
  } catch (error) {
    resolution({ kind: "addresses", error: clean(error.code || error.message) })
  }
}

setTimeout(() => {
  const waited = "within " + CONFIG.deadlineMs / 1000 + " seconds"
  answer((connected ? "no answer " : "no connection ") + waited)
  resolution({ kind: "addresses", error: "no answer from the resolver " + waited })
  process.exit(0)
}, Math.max(0, CONFIG.deadlineMs - process.uptime() * 1000))

resolve()
try {
  ask()
} catch (error) {
  answer("error: " + (error.code || error.message))
}
`

/** The one shell command of a diagnosis: the same inside a sandbox and outside it. */
export function forgeDiagnosisCommand(host: string = FORGE_API_HOST): string {
  const script = program({
    host,
    port: 443,
    marker: MARKER,
    names: PROXY_SETTINGS,
    userinfo: SETTING_CREDENTIAL,
    patterns: CREDENTIAL_PATTERNS,
    bodyStart: BODY_START_CHARS,
    deadlineMs: COMMAND_DEADLINE_MS
  })
  return `bun -e '${script.replaceAll("'", "'\\''")}'`
}

/** One side's run of the command: what it printed, or why there is no run to read. */
export type DiagnosisRun = { exitCode: number; output: string } | { error: string }

type Fact =
  | { kind: 'setting'; name: string; value: string }
  | { kind: 'settings-read' }
  | { kind: 'answer'; via: string | null; status: string; headers: string[]; body: string }
  | { kind: 'connection'; via: string | null; text: string }
  | { kind: 'addresses'; ipv4?: string[]; ipv6?: string[]; error?: string }

function factsOf(output: string): Fact[] {
  const facts: Fact[] = []
  for (const line of output.split('\n')) {
    if (!line.startsWith(MARKER)) continue
    try {
      facts.push(JSON.parse(line.slice(MARKER.length)) as Fact)
    } catch {
      // A line cut short when the command was ended.
    }
  }
  return facts
}

/** Why a side gave nothing to read, on one line. */
function notTaken(run: DiagnosisRun): string {
  if ('error' in run) return `not taken: ${run.error.split('\n')[0]}`
  const last = run.output.trim().split('\n').at(-1) ?? ''
  return `not taken: the command exited ${run.exitCode}: ${last.slice(0, 300)}`
}

function addressLine(side: string, host: string, facts: Fact[]): string {
  const found = facts.find((f) => f.kind === 'addresses')
  if (found === undefined) return `${side} addresses of ${host}: not reported`
  if (found.error !== undefined) return `${side} addresses of ${host}: ${found.error}`
  const list = (addresses: string[] | undefined) => (addresses?.length ? addresses.join(', ') : 'none')
  return `${side} addresses of ${host}: IPv4 ${list(found.ipv4)}; IPv6 ${list(found.ipv6)}`
}

/** The lines of one diagnosis, from the run inside the sandbox and the run outside it, with every credential removed. */
export function forgeDiagnosisLines(
  inside: DiagnosisRun,
  outside: DiagnosisRun,
  host: string = FORGE_API_HOST
): string[] {
  const lines: string[] = []
  const within = 'error' in inside ? [] : factsOf(inside.output)
  if (within.length === 0) {
    lines.push(`inside: ${notTaken(inside)}`)
  } else {
    const settings = within.filter((f) => f.kind === 'setting')
    for (const { name, value } of settings) {
      lines.push(`inside proxy setting ${name}=${value.replace(new RegExp(SETTING_CREDENTIAL, 'i'), '$1')}`)
    }
    if (settings.length === 0 && within.some((f) => f.kind === 'settings-read')) {
      lines.push('inside proxy settings: none')
    }
    const reply = within.find((f) => f.kind === 'answer' || f.kind === 'connection')
    if (reply === undefined) {
      lines.push(`inside connection to ${host}:443: not reported`)
    } else if (reply.kind === 'connection') {
      lines.push(
        `inside connection to ${host}:443 ${reply.via ? `through ${reply.via}` : 'with no proxy'}: ${reply.text}`
      )
    } else {
      lines.push(`inside proxy answer to CONNECT ${host}:443 through ${reply.via}: ${reply.status}`)
      for (const header of reply.headers) lines.push(`  header ${header}`)
      lines.push(`  body starts ${JSON.stringify(reply.body)}`)
    }
    lines.push(addressLine('inside', host, within))
  }
  const around = 'error' in outside ? [] : factsOf(outside.output)
  lines.push(around.length === 0 ? `outside: ${notTaken(outside)}` : addressLine('outside', host, around))
  return lines.map(withoutCredentials)
}
