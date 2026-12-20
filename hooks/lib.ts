// Pure helpers for claude-trace: no `$`, so they are easy to test.
import type {
  TraceCache,
  TraceFailure,
  TraceFile,
  TraceMcp,
  TraceModelUse,
  TraceSkill,
  TraceTask,
  TraceTaskStats,
} from '../types'

export const TOP_TASKS = 10
export const MAX_FILES = 15
export const MAX_FULL = 20000
export const HISTORY = 32
export const MAX_SKILLS = 20
export const MAX_AGENTS = 20
export const MAX_MCP = 20
export const MAX_FAILURES = 10

// ---------------------------------------------------------------- palette

export const C = {
  accent: '#A78BFA', // violet
  cyan: '#22D3EE',
  teal: '#2DD4BF',
  amber: '#FBBF24',
  orange: '#FB923C',
  rose: '#FB7185',
  pink: '#F472B6',
  green: '#34D399',
  lime: '#A3E635',
  blue: '#60A5FA',
  indigo: '#818CF8',
  slate: '#94A3B8',
  hot: '#F43F5E',
  warm: '#F59E0B',
  cool: '#38BDF8',
  cold: '#6366F1',
}

export const SERIES = [
  C.accent,
  C.cyan,
  C.amber,
  C.pink,
  C.green,
  C.blue,
  C.orange,
  C.lime,
  C.rose,
  C.teal,
  C.indigo,
]

// ---------------------------------------------------------------- format

export function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  // Round to whole seconds first, so 59.7s reads "1m", never "60s" or "1m 60s".
  const totalS = Math.round(ms / 1000)
  if (totalS < 60) return `${(ms / 1000).toFixed(ms < 9_950 ? 1 : 0)}s`
  const m = Math.floor(totalS / 60)
  const s = totalS % 60
  if (m < 60) return `${m}m${s ? ` ${s}s` : ''}`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export function fmtTok(n: number): string {
  if (n < 1000) return `${n}`
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(2)}M`
}

export function fmtUsd(n: number): string {
  if (n < 0.01) return `$${n.toFixed(4)}`
  if (n < 10) return `$${n.toFixed(3)}`
  return `$${n.toFixed(2)}`
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function fmtAgo(ms: number): string {
  if (ms < 0) ms = 0
  if (ms < 5000) return 'just now'
  return `${fmtMs(ms).replace(/ \d+s$/, '')} ago`
}

export function pct(part: number, whole: number): number {
  return whole > 0 ? (part / whole) * 100 : 0
}

export function durColor(ms: number): string {
  if (ms >= 60_000) return C.hot
  if (ms >= 15_000) return C.orange
  if (ms >= 3_000) return C.amber
  return C.green
}

const SPARK = '▁▂▃▄▅▆▇█'
export function spark(values: number[]): string {
  return values
    .map(v => SPARK.charAt(Math.max(0, Math.min(7, Math.round((v / 100) * 7)))))
    .join('')
}

// ---------------------------------------------------------------- paths

/** Shortens a path to `max` characters by cutting its middle, so the start and the file name stay. */
export function trimMiddle(p: string, max: number): string {
  if (max < 8 || p.length <= max) return p
  const tail = Math.ceil((max - 1) * 0.6)
  return `${p.slice(0, max - 1 - tail)}…${p.slice(p.length - tail)}`
}

/** Pads or cuts `s` to exactly `w` characters, for monospaced columns. */
export function fit(s: string, w: number): string {
  if (w <= 0) return ''
  return s.length > w ? `${s.slice(0, w - 1)}…` : s.padEnd(w)
}

/** A short label for a tool: `mcp__github__search_issues` reads `github·search_issues`. */
export function toolLabel(tool: string): string {
  const m = mcpSplit(tool)
  return m ? (m.name ? `${m.server}·${m.name}` : m.server) : tool
}

export function isAbs(p: string): boolean {
  return /^(\/|~|[A-Za-z]:[\\/]|\\\\)/.test(p)
}

export function joinPath(cwd: string, p: string): string {
  if (!cwd || isAbs(p)) return p
  const sep = cwd.includes('\\') && !cwd.includes('/') ? '\\' : '/'
  const rel = p.replace(/^\.[\\/]/, '')
  return cwd.replace(/[\\/]+$/, '') + sep + rel
}

export function dirName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  if (i <= 0) return i === 0 ? p.slice(0, 1) : '.'
  if (/^[A-Za-z]:$/.test(p.slice(0, i))) return p.slice(0, i + 1)
  return p.slice(0, i)
}

export function baseName(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i < 0 ? p : p.slice(i + 1)
}

const SCRIPT_EXT =
  /\.(sh|bash|zsh|fish|ksh|csh|command|py|pyw|rb|pl|pm|php|js|mjs|cjs|ts|mts|cts|tsx|jsx|lua|r|ps1|psm1|psd1|bat|cmd|vbs|exe|com|msi|swift|go|jar|kts|groovy|scala|jl|ex|exs|awk|sed|tcl|app|bin|run|out|appimage)$/i

export function isScriptPath(p: string): boolean {
  return SCRIPT_EXT.test(p)
}

// Files that run by themselves: shell scripts, Windows scripts, binaries.
const EXEC_EXT = /\.(sh|bash|zsh|fish|ksh|csh|command|ps1|psm1|bat|cmd|vbs|exe|com|msi|app|appimage|bin|run|out)$/i

/** A file worth opening the folder of: one that runs by itself. Source files count only once run. */
export function isExecutablePath(p: string): boolean {
  return EXEC_EXT.test(p)
}

const INTERPRETERS =
  /^(python[\d.]*|py|node|deno|bun|tsx|ts-node|bash|sh|zsh|fish|ksh|ruby|perl|php|lua|Rscript|pwsh|powershell(\.exe)?|cmd(\.exe)?|source|\.|exec|sudo|env|uv|uvx|npx|osascript|java|go|swift|cscript|wscript)$/i

// Commands that read the files they are given.
const READERS = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'sed', 'awk', 'gawk',
  'wc', 'nl', 'bat', 'diff', 'cmp', 'cut', 'sort', 'uniq', 'strings', 'file', 'od', 'xxd', 'hexdump',
  'jq', 'yq', 'tac', 'column', 'fold', 'md5', 'md5sum', 'shasum', 'sha256sum', 'type', 'get-content', 'gc',
  'select-string', 'sls',
])
// Readers whose first plain argument is a pattern or program, not a file.
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'sed', 'awk', 'gawk', 'jq', 'yq', 'select-string', 'sls'])
// Commands that create or write the files they are given.
const WRITERS = new Set(['touch', 'tee', 'new-item', 'set-content', 'out-file', 'add-content'])

/**
 * Splits a shell line into its simple commands at `;`, `|`, `&`, newlines and
 * parentheses, never inside quotes, and not at the `&` of `2>&1` or `&>`.
 */
export function splitCommands(cmd: string): string[] {
  const parts: string[] = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd.charAt(i)
    if (quote) {
      if (ch === quote) quote = ''
      else if (ch === '\\' && quote === '"') cur += cmd.charAt(++i)
      cur += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
      continue
    }
    const isRedirectAmp = ch === '&' && (cmd.charAt(i - 1) === '>' || cmd.charAt(i + 1) === '>')
    if ('\n;|()'.includes(ch) || (ch === '&' && !isRedirectAmp)) {
      parts.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  parts.push(cur)
  return parts.filter(p => p.trim())
}

/**
 * Files a shell command touches: scripts and executables it runs (`exec`),
 * files it reads (`read`: cat, grep, sed, head, ...), writes (`write`: `>`,
 * `>>`, tee, touch) or edits in place (`edit`: sed -i), and other scripts it
 * names (`shell`). A `cd` inside the command is followed, so a relative file
 * comes back relative to the folder it was in. Candidates are words, not
 * proven files: the caller keeps the ones that exist on disk.
 */
export function scriptsInCommand(cmd: string): { path: string; op: string }[] {
  const found = new Map<string, string>()
  const rank: Record<string, number> = { shell: 0, read: 1, write: 2, edit: 3, exec: 4 }
  const add = (path: string, op: string) => {
    const old = found.get(path)
    if (!old || (rank[op] ?? 0) > (rank[old] ?? 0)) found.set(path, op)
  }
  let dir = '' // folder a `cd` moved to, inside this command
  const at = (w: string) => (dir && !isAbs(w) ? joinPath(dir, w) : w)
  const usable = (w: string) => w.length > 0 && !w.includes('://') && !/[*?{}$`]/.test(w) && !w.startsWith('/dev/')

  // Split into simple commands, then words; strip quotes.
  for (const part of splitCommands(cmd)) {
    const words = part
      .trim()
      .match(/"[^"]*"|'[^']*'|\S+/g)
      ?.map(w => w.replace(/^["']|["']$/g, ''))
    if (!words) continue

    // Redirections first: `> out`, `>>out`, `2> err`, `< in`.
    const rest: string[] = []
    for (let i = 0; i < words.length; i++) {
      const w = words[i] ?? ''
      const m = /^(\d*)(>>?|<)(.*)$/.exec(w)
      if (!m) {
        rest.push(w)
        continue
      }
      const target = m[3] || words[++i] || ''
      if (target.startsWith('&') || !usable(target)) continue
      add(at(target), m[2] === '<' ? 'read' : 'write')
    }

    let k = 0
    while (k < rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[k] ?? '')) k++ // VAR=x cmd
    while (k < rest.length && /^(sudo|env|time|nice|command|builtin|xargs)$/.test(rest[k] ?? '')) k++
    const head = rest[k]
    if (!head) continue
    const name = baseName(head).toLowerCase().replace(/\.exe$/, '')
    const args = rest.slice(k + 1)

    if (name === 'cd' || name === 'pushd' || name === 'set-location') {
      const to = args.find(a => !a.startsWith('-'))
      if (to && usable(to)) dir = at(to)
      continue
    }

    if (READERS.has(name) || WRITERS.has(name)) {
      const isInPlace = name === 'sed' && args.some(a => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))
      const hasScriptFlag = args.some(a => a === '-e' || a === '-f' || a === '--regexp' || a === '--expression')
      let skipPattern = PATTERN_FIRST.has(name) && !hasScriptFlag
      for (let i = 0; i < args.length; i++) {
        const a = args[i] ?? ''
        if (a === '-e' || a === '-f' || a === '--regexp' || a === '--expression') {
          i++ // the flag's value is a pattern or script
          continue
        }
        if (a.startsWith('-')) continue
        if (a === '') continue // macOS `sed -i ''`: an empty backup suffix
        if (skipPattern) {
          skipPattern = false
          continue
        }
        if (!usable(a)) continue
        add(at(a), WRITERS.has(name) ? 'write' : isInPlace ? 'edit' : 'read')
      }
      continue
    }

    // Anything else: the program run, the script an interpreter was handed,
    // and other scripts it names.
    let expect = true
    for (const w of rest.slice(k)) {
      if (w.startsWith('-')) continue
      const plain = w.length > 1 && usable(w)
      const pathLike = /[\\/]/.test(w)
      if (expect) {
        if (plain && (pathLike || isScriptPath(w))) add(at(w), 'exec')
        expect = INTERPRETERS.test(baseName(w))
        continue
      }
      if (plain && isScriptPath(w)) add(at(w), 'shell')
    }
  }
  return [...found].map(([path, op]) => ({ path, op }))
}

/** The most one `fs.read` call returns: 4 MiB. */
export const READ_CHUNK = 4 * 1024 * 1024

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** The bytes a standard padded base64 string holds. */
export function bytesOf(base64: string): Uint8Array {
  const native = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64
  if (typeof native === 'function') return native(base64)
  const s = base64.replace(/[^A-Za-z0-9+/]/g, '')
  const out = new Uint8Array(Math.floor((s.length * 3) / 4))
  let n = 0
  for (let i = 0; i < s.length; i += 4) {
    const a = B64.indexOf(s.charAt(i))
    const b = B64.indexOf(s.charAt(i + 1))
    const c = i + 2 < s.length ? B64.indexOf(s.charAt(i + 2)) : 0
    const d = i + 3 < s.length ? B64.indexOf(s.charAt(i + 3)) : 0
    const v = (a << 18) | (b << 12) | (c << 6) | d
    out[n++] = (v >> 16) & 255
    if (i + 2 < s.length) out[n++] = (v >> 8) & 255
    if (i + 3 < s.length) out[n++] = v & 255
  }
  return out.subarray(0, n)
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 1) return parts[0] ?? new Uint8Array(0)
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

export type ReadLinesOptions = {
  /** `from` is the start of a line (where an earlier read ended), so nothing is dropped. */
  atLineStart?: boolean
  /** Leave out a last line with no line break yet (a file still being written). */
  wholeLinesOnly?: boolean
}

/**
 * Reads the bytes from `from` to `size` as text, in pieces of at most READ_CHUNK.
 * It works on bytes and decodes whole lines only, so a line longer than one
 * piece, or a character cut between two pieces, comes out intact. From the
 * middle of a line (from > 0 and not `atLineStart`), the partial line is
 * dropped, as it is when reading the tail of a file. `end` is the byte offset
 * just past the text returned: where the next read of the same file starts.
 */
export async function readLinesFrom(
  readAt: (offset: number, length: number) => Promise<Uint8Array>,
  from: number,
  size: number,
  opts: ReadLinesOptions = {},
): Promise<{ text: string; end: number }> {
  const dec = new TextDecoder()
  const out: string[] = []
  let pending: Uint8Array[] = [] // bytes after the last line break seen
  let pendingLen = 0
  let pos = from
  let skipFirst = from > 0 && !opts.atLineStart
  while (pos < size) {
    let bytes = await readAt(pos, Math.min(READ_CHUNK, size - pos))
    if (!bytes.length) break
    pos += bytes.length
    if (skipFirst) {
      const i = bytes.indexOf(10)
      if (i < 0) continue // still inside the partial first line
      bytes = bytes.subarray(i + 1)
      skipFirst = false
    }
    const last = bytes.lastIndexOf(10)
    if (last < 0) {
      pending.push(bytes)
      pendingLen += bytes.length
      continue
    }
    out.push(dec.decode(concatBytes([...pending, bytes.subarray(0, last + 1)])))
    pending = [bytes.subarray(last + 1)]
    pendingLen = bytes.length - last - 1
  }
  if (skipFirst) return { text: '', end: pos }
  if (pendingLen && !opts.wholeLinesOnly) {
    out.push(dec.decode(concatBytes(pending)))
    return { text: out.join(''), end: pos }
  }
  return { text: out.join(''), end: pos - pendingLen }
}

/** The text a failed call's result carries. */
export function resultText(c: unknown): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) {
    return c
      .map(x => (x && typeof x === 'object' && 'text' in x ? String((x as { text: unknown }).text) : ''))
      .join('\n')
  }
  return ''
}

/**
 * One line saying why a call failed: "exit 1 · No such file or directory" for a
 * shell command, "declined by you" for a refused tool use, else the first line.
 */
export function failureReason(text: string): string {
  const t = text.trim()
  if (!t) return 'failed, no message'
  if (t.startsWith("The user doesn't want to proceed")) return 'declined by you'
  const exit = /^Exit code (\d+)\n?/.exec(t)
  if (exit) {
    const first = t.slice(exit[0].length).split('\n').map(s => s.trim()).find(s => s) ?? ''
    return oneLine(`exit ${exit[1]}${first ? ` · ${first}` : ''}`, 160)
  }
  return oneLine(t, 160)
}

/** Newest first; a call seen twice (live, then in a transcript) is kept once. */
export function pushFailure(list: readonly TraceFailure[], f: TraceFailure, n = MAX_FAILURES): TraceFailure[] {
  return [f, ...list.filter(x => x.id !== f.id)].slice(0, n)
}

// ---------------------------------------------------------------- tasks

const RESERVED = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta', 'consent'])

export function argsOf(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input)) if (!RESERVED.has(k)) out[k] = v
  return out
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function cap(s: string, n = MAX_FULL): string {
  return s.length > n ? `${s.slice(0, n)}\n… [${s.length - n} more characters]` : s
}

function oneLine(s: string, n = 140): string {
  const l = s.replace(/\s+/g, ' ').trim()
  return l.length > n ? `${l.slice(0, n - 1)}…` : l
}

export function describeTask(
  tool: string,
  args: Record<string, unknown>,
): { summary: string; full: string; lang: string } {
  const json = () => cap(JSON.stringify(args, null, 2) ?? '')
  switch (tool) {
    case 'Bash':
    case 'PowerShell': {
      const command = str(args.command)
      const description = str(args.description)
      return {
        summary: oneLine(description || command),
        full: cap(command),
        lang: tool === 'Bash' ? 'bash' : 'powershell',
      }
    }
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': {
      const p = str(args.file_path) || str(args.notebook_path)
      return { summary: oneLine(p), full: json(), lang: 'json' }
    }
    case 'Grep':
    case 'Glob':
      return {
        summary: oneLine(`${str(args.pattern)} ${str(args.path)}`),
        full: json(),
        lang: 'json',
      }
    case 'Agent':
    case 'Task':
      return {
        summary: oneLine(`${str(args.subagent_type) || 'agent'}: ${str(args.description)}`),
        full: cap(str(args.prompt) || JSON.stringify(args, null, 2)),
        lang: 'markdown',
      }
    case 'Skill':
      return { summary: oneLine(`/${str(args.skill)} ${str(args.args)}`), full: json(), lang: 'json' }
    case 'WebFetch':
    case 'WebSearch':
      return { summary: oneLine(str(args.url) || str(args.query)), full: json(), lang: 'json' }
    default: {
      const first = Object.values(args).find(v => typeof v === 'string') as string | undefined
      return { summary: oneLine(first ?? JSON.stringify(args)), full: json(), lang: 'json' }
    }
  }
}

/** Keeps the N slowest, slowest first; a task with the same id replaces. */
export function pushTop(list: readonly TraceTask[], t: TraceTask, n = TOP_TASKS): TraceTask[] {
  const rest = list.filter(x => x.id !== t.id)
  const last = rest[rest.length - 1]
  if (rest.length >= n && last && last.durationMs >= t.durationMs) return [...rest]
  return [...rest, t].sort((a, b) => b.durationMs - a.durationMs).slice(0, n)
}

export function addStats(s: TraceTaskStats, t: { durationMs: number; isError: boolean }): TraceTaskStats {
  return {
    ...s,
    count: s.count + 1,
    totalMs: s.totalMs + t.durationMs,
    errors: s.errors + (t.isError ? 1 : 0),
  }
}

// ---------------------------------------------------------------- files

export type FileOp = { path: string; op: string; isScript: boolean }

/** Raw (unresolved) paths a tool call touches. */
export function pathsOf(tool: string, args: Record<string, unknown>): { path: string; op: string }[] {
  switch (tool) {
    case 'Read':
      return str(args.file_path) ? [{ path: str(args.file_path), op: 'read' }] : []
    case 'Write':
      return str(args.file_path) ? [{ path: str(args.file_path), op: 'write' }] : []
    case 'Edit':
    case 'MultiEdit':
      return str(args.file_path) ? [{ path: str(args.file_path), op: 'edit' }] : []
    case 'NotebookEdit':
      return str(args.notebook_path) ? [{ path: str(args.notebook_path), op: 'edit' }] : []
    case 'Bash':
    case 'PowerShell':
      return scriptsInCommand(str(args.command))
    default:
      return []
  }
}

export function touchFile(
  files: readonly TraceFile[],
  f: FileOp,
  at: number,
  max = MAX_FILES,
): TraceFile[] {
  const old = files.find(x => x.path === f.path)
  const ops = [f.op, ...(old?.ops ?? []).filter(o => o !== f.op)]
  const next: TraceFile = {
    path: f.path,
    ops,
    lastAt: at,
    count: (old?.count ?? 0) + 1,
    isScript: f.isScript || (old?.isScript ?? false),
  }
  return [next, ...files.filter(x => x.path !== f.path)].slice(0, max)
}

// ---------------------------------------------------------------- skills, MCP

export function bumpSkill(
  skills: readonly TraceSkill[],
  name: string,
  at: number,
  source: string,
): TraceSkill[] {
  const old = skills.find(s => s.name === name)
  // The Skill tool and the skill's own prompt both report one use.
  if (old && at - old.lastAt < 5000) {
    return skills.map(s => (s === old ? { ...s, source: s.source || source } : s))
  }
  const next: TraceSkill = {
    name,
    count: (old?.count ?? 0) + 1,
    lastAt: at,
    source: source || old?.source || '',
  }
  return [next, ...skills.filter(s => s.name !== name)].slice(0, MAX_SKILLS)
}

export function mcpSplit(tool: string): { server: string; name: string } | undefined {
  if (!tool.startsWith('mcp__')) return undefined
  const rest = tool.slice(5)
  const i = rest.indexOf('__')
  if (i < 0) return { server: rest, name: '' }
  return { server: rest.slice(0, i), name: rest.slice(i + 2) }
}

export function bumpMcp(
  list: readonly TraceMcp[],
  tool: string,
  durationMs: number,
  isError: boolean,
  at: number,
): TraceMcp[] {
  const m = mcpSplit(tool)
  if (!m) return [...list]
  const old = list.find(x => x.server === m.server)
  const next: TraceMcp = {
    server: m.server,
    calls: (old?.calls ?? 0) + 1,
    errors: (old?.errors ?? 0) + (isError ? 1 : 0),
    totalMs: (old?.totalMs ?? 0) + durationMs,
    lastAt: at,
    tools: [m.name, ...(old?.tools ?? []).filter(t => t !== m.name)].slice(0, 12),
  }
  return [next, ...list.filter(x => x.server !== m.server)].slice(0, MAX_MCP)
}

// ---------------------------------------------------------------- cache

export type UsageRow = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  ephemeral_1h_input_tokens?: number
  model?: string
}

export const EMPTY_CACHE: TraceCache = {
  requests: 0,
  input: 0,
  read: 0,
  write: 0,
  output: 0,
  lastAt: 0,
  lastInput: 0,
  lastRead: 0,
  lastWrite: 0,
  isLongTtl: false,
  history: [],
  model: '',
}

export const EMPTY_STATS: TraceTaskStats = { count: 0, totalMs: 0, errors: 0, running: 0 }

export function hitRate(input: number, read: number, write: number): number {
  return pct(read, input + read + write)
}

export function addUsage(c: TraceCache, u: UsageRow, at: number): TraceCache {
  const input = u.input_tokens ?? 0
  const read = u.cache_read_input_tokens ?? 0
  const write = u.cache_creation_input_tokens ?? 0
  return {
    requests: c.requests + 1,
    input: c.input + input,
    read: c.read + read,
    write: c.write + write,
    output: c.output + (u.output_tokens ?? 0),
    lastAt: Math.max(c.lastAt, at),
    lastInput: input,
    lastRead: read,
    lastWrite: write,
    isLongTtl: c.isLongTtl || (u.ephemeral_1h_input_tokens ?? 0) > 0,
    history: [...c.history, hitRate(input, read, write)].slice(-HISTORY),
    model: u.model || c.model,
  }
}

// ---------------------------------------------------------------- merging
// History (read from the transcript, before the mod loaded) and what was seen
// live since are kept apart and merged when the pane is rebuilt. Live values
// are bounded summaries, so a long session does not grow memory per call.

/** The slowest of both lists. */
export function mergeTasks(history: readonly TraceTask[], live: readonly TraceTask[]): TraceTask[] {
  return live.reduce((acc, t) => pushTop(acc, t), [...history])
}

/** Newest first: everything live is newer than the history. */
export function mergeFailures(history: readonly TraceFailure[], live: readonly TraceFailure[]): TraceFailure[] {
  const ids = new Set(live.map(f => f.id))
  return [...live, ...history.filter(f => !ids.has(f.id))].slice(0, MAX_FAILURES)
}

export function mergeStats(a: TraceTaskStats, b: TraceTaskStats, running: number): TraceTaskStats {
  return { count: a.count + b.count, totalMs: a.totalMs + b.totalMs, errors: a.errors + b.errors, running }
}

/** Live files on top of the history's, newest first, counts and operations added up. */
export function mergeFiles(history: readonly TraceFile[], live: readonly TraceFile[]): TraceFile[] {
  let acc = [...history]
  for (const f of [...live].reverse()) {
    const old = acc.find(x => x.path === f.path)
    const next: TraceFile = {
      ...f,
      ops: [...f.ops, ...(old?.ops ?? []).filter(o => !f.ops.includes(o))],
      count: f.count + (old?.count ?? 0),
      isScript: f.isScript || (old?.isScript ?? false),
    }
    acc = [next, ...acc.filter(x => x.path !== f.path)].slice(0, MAX_FILES)
  }
  return acc
}

export function mergeMcp(history: readonly TraceMcp[], live: readonly TraceMcp[]): TraceMcp[] {
  let acc = [...history]
  for (const m of [...live].reverse()) {
    const old = acc.find(x => x.server === m.server)
    const next: TraceMcp = {
      ...m,
      calls: m.calls + (old?.calls ?? 0),
      errors: m.errors + (old?.errors ?? 0),
      totalMs: m.totalMs + (old?.totalMs ?? 0),
      tools: [...m.tools, ...(old?.tools ?? []).filter(t => !m.tools.includes(t))].slice(0, 12),
    }
    acc = [next, ...acc.filter(x => x.server !== m.server)].slice(0, MAX_MCP)
  }
  return acc
}

export function mergeSkills(history: readonly TraceSkill[], live: readonly TraceSkill[]): TraceSkill[] {
  let acc = [...history]
  for (const s of [...live].reverse()) {
    const old = acc.find(x => x.name === s.name)
    const next: TraceSkill = { ...s, count: s.count + (old?.count ?? 0), source: s.source || old?.source || '' }
    acc = [next, ...acc.filter(x => x.name !== s.name)].slice(0, MAX_SKILLS)
  }
  return acc
}

/** The history's cache figures followed by the live ones. */
export function mergeCache(a: TraceCache, b: TraceCache): TraceCache {
  if (!b.requests) return a
  if (!a.requests) return b
  return {
    requests: a.requests + b.requests,
    input: a.input + b.input,
    read: a.read + b.read,
    write: a.write + b.write,
    output: a.output + b.output,
    lastAt: Math.max(a.lastAt, b.lastAt),
    lastInput: b.lastInput,
    lastRead: b.lastRead,
    lastWrite: b.lastWrite,
    isLongTtl: a.isLongTtl || b.isLongTtl,
    history: [...a.history, ...b.history].slice(-HISTORY),
    model: b.model || a.model,
  }
}

// ---------------------------------------------------------------- models

/**
 * List price in USD per million tokens. `readX` overrides the cache-read multiplier
 * for models with a deeper discount. `long` is a second rate card used when one
 * request's prompt (fresh + cached + written) is over `over` tokens.
 */
export type Price = {
  input: number
  output: number
  readX?: number
  long?: { over: number; input: number; output: number }
}

/** A version that is not followed by another version digit, so `opus-5` does not match `opus-5-5`. */
const END = String.raw`(?![-.]?\d)`
/** The same, but also allowing a dated snapshot (`-20250514`). */
const DATED = String.raw`(?:-20\d{6})?(?![-.]?\d)`

/**
 * List prices of the models this file knows. A model not listed here is shown
 * with its tokens but no dollar figure (`unpriced`), rather than a guessed one.
 */
const PRICES: [RegExp, Price][] = [
  [new RegExp(`claude-(fable|mythos)-5-2${END}`), { input: 8, output: 40, readX: 0.025 }],
  [new RegExp(`claude-(fable|mythos)-5-1${END}`), { input: 10, output: 50, readX: 0.025 }],
  [new RegExp(`claude-fable-5${END}`), { input: 10, output: 50 }],
  [new RegExp(`claude-opus-5-5${END}`), { input: 4, output: 20, readX: 0.05 }],
  [new RegExp(`claude-opus-5${END}`), { input: 5, output: 25 }],
  [new RegExp(`claude-opus-4-[5-8]${DATED}`), { input: 5, output: 25 }],
  [new RegExp(`claude-opus-4(-1)?${DATED}`), { input: 15, output: 75 }],
  [new RegExp(`claude-sonnet-5-5${END}`), { input: 2, output: 10, readX: 0.05 }],
  [new RegExp(`claude-sonnet-5${END}`), { input: 2, output: 10 }],
  [new RegExp(`claude-sonnet-4(-[56])?${DATED}`), { input: 3, output: 15 }],
  [new RegExp(`claude-haiku-5-5${END}`), { input: 0.1, output: 0.5, long: { over: 100_000, input: 0.5, output: 2.5 } }],
  [new RegExp(`claude-haiku-4-5${DATED}`), { input: 1, output: 5 }],
  [/claude-3-5-haiku/, { input: 0.8, output: 4 }],
]

/** Cache multipliers on the input price: reads a tenth (unless the model sets `readX`), writes 1.25× (5m TTL) or 2× (1h TTL). */
export const CACHE_READ_X = 0.1
export const CACHE_WRITE_5M_X = 1.25
export const CACHE_WRITE_1H_X = 2

/** When the PRICES table was last checked against Anthropic's list prices. The Models card shows it. */
export const PRICES_AS_OF = '2026-12-20'
/** How far our cost may sit from Claude Code's, as a fraction of ours, before a model is flagged as stale. */
export const PRICE_TOLERANCE = 0.15
/** Below this many dollars on Claude Code's side, the two figures are too small to compare. */
export const PRICE_MIN_USD = 0.01

export type PriceCheck = { model: string; ccUsd: number; ourUsd: number; ratio: number; stale: boolean }

/** What the requests of one model cost at our list prices, or undefined when that model has no price. */
export function turnsCost(model: string, turns: readonly UsageRow[]): number | undefined {
  let usd = 0
  for (const t of turns) {
    const c = costOf(model, t)
    if (c === undefined) return undefined
    usd += c
  }
  return usd
}

/**
 * Compares Claude Code's dollars with ours for the same requests. Undefined when
 * there is too little to judge; `stale` when the two differ by more than the tolerance.
 */
export function priceCheck(model: string, ccUsd: number, ourUsd: number): PriceCheck | undefined {
  if (ccUsd < PRICE_MIN_USD || ourUsd <= 0) return undefined
  const ratio = ccUsd / ourUsd
  return { model, ccUsd, ourUsd, ratio, stale: Math.abs(ratio - 1) > PRICE_TOLERANCE }
}

export function priceOf(model: string): Price | undefined {
  return PRICES.find(([re]) => re.test(model))?.[1]
}

/** What one request cost at the model's list price, or undefined when the price is not known. */
export function costOf(model: string, u: UsageRow): number | undefined {
  const p = priceOf(model)
  if (!p) return undefined
  const fresh = u.input_tokens ?? 0
  const read = u.cache_read_input_tokens ?? 0
  const write = u.cache_creation_input_tokens ?? 0
  const write1h = Math.min(u.ephemeral_1h_input_tokens ?? 0, write)
  const rate = p.long && fresh + read + write > p.long.over ? p.long : p
  const usd =
    fresh * rate.input +
    read * rate.input * (p.readX ?? CACHE_READ_X) +
    (write - write1h) * rate.input * CACHE_WRITE_5M_X +
    write1h * rate.input * CACHE_WRITE_1H_X +
    (u.output_tokens ?? 0) * rate.output
  return usd / 1_000_000
}

function emptyModelUse(model: string): TraceModelUse {
  return { model, requests: 0, input: 0, read: 0, write: 0, write1h: 0, output: 0, costUsd: 0, unpriced: false, lastAt: 0 }
}

/** Adds one request to its model's row. Rows are kept newest first. */
export function addModelUse(list: readonly TraceModelUse[], u: UsageRow, at: number): TraceModelUse[] {
  const model = u.model || 'unknown'
  const old = list.find(m => m.model === model) ?? emptyModelUse(model)
  const cost = costOf(model, u)
  const write = u.cache_creation_input_tokens ?? 0
  const next: TraceModelUse = {
    model,
    requests: old.requests + 1,
    input: old.input + (u.input_tokens ?? 0),
    read: old.read + (u.cache_read_input_tokens ?? 0),
    write: old.write + write,
    write1h: old.write1h + Math.min(u.ephemeral_1h_input_tokens ?? 0, write),
    output: old.output + (u.output_tokens ?? 0),
    costUsd: old.costUsd + (cost ?? 0),
    unpriced: old.unpriced || cost === undefined,
    lastAt: Math.max(old.lastAt, at),
  }
  return [next, ...list.filter(m => m.model !== model)]
}

/** Two sets of model rows added up, model by model: history first, then what was seen live. */
export function mergeModels(a: readonly TraceModelUse[], b: readonly TraceModelUse[]): TraceModelUse[] {
  let acc = [...a]
  for (const m of b) {
    const old = acc.find(x => x.model === m.model)
    if (!old) {
      acc = [m, ...acc]
      continue
    }
    const next: TraceModelUse = {
      model: m.model,
      requests: old.requests + m.requests,
      input: old.input + m.input,
      read: old.read + m.read,
      write: old.write + m.write,
      write1h: old.write1h + m.write1h,
      output: old.output + m.output,
      costUsd: old.costUsd + m.costUsd,
      unpriced: old.unpriced || m.unpriced,
      lastAt: Math.max(old.lastAt, m.lastAt),
    }
    acc = [next, ...acc.filter(x => x.model !== m.model)]
  }
  return acc
}

/** The model of the latest request: the current one. Undefined before any request. */
export function currentModel(list: readonly TraceModelUse[]): string | undefined {
  let best: TraceModelUse | undefined
  for (const m of list) if (!best || m.lastAt > best.lastAt) best = m
  return best?.model
}

export type Heat = { label: string; color: string; frac: number; ttlMs: number; leftMs: number }

export function heatOf(c: TraceCache, now: number): Heat {
  const ttlMs = c.isLongTtl ? 3_600_000 : 300_000
  if (!c.lastAt) return { label: 'NO DATA', color: C.slate, frac: 0, ttlMs, leftMs: 0 }
  const leftMs = Math.max(0, c.lastAt + ttlMs - now)
  const frac = leftMs / ttlMs
  if (frac > 0.66) return { label: 'HOT', color: C.hot, frac, ttlMs, leftMs }
  if (frac > 0.33) return { label: 'WARM', color: C.warm, frac, ttlMs, leftMs }
  if (frac > 0) return { label: 'COOLING', color: C.cool, frac, ttlMs, leftMs }
  return { label: 'COLD', color: C.cold, frac: 0, ttlMs, leftMs }
}

// ---------------------------------------------------------------- transcript

export type TaskRecord = {
  id: string
  tool: string
  args: Record<string, unknown>
  startedAt: number
  durationMs: number
  isError: boolean
  agentId?: string
  cwd: string
  /** The error text of a failed call. */
  error?: string
  /** What the assistant wrote just before the call (its stated reason for it). */
  intent?: string
  /** The user's message that started the turn the call belongs to. */
  request?: string
}

export type UsageRecord = { at: number; usage: UsageRow }

export type Parsed = {
  tasks: TaskRecord[]
  usage: UsageRecord[]
  skills: { name: string; at: number; source: string }[]
  /** Calls made but without a result yet (still running when the text ended). */
  pending: { id: string; intent?: string; request?: string }[]
}

type Row = {
  type?: string
  timestamp?: string
  cwd?: string
  isMeta?: boolean
  message?: { id?: string; model?: string; content?: unknown; usage?: Record<string, unknown> }
}

/** A user's message as plain text: tags such as a slash command's name are dropped. */
export function promptText(s: string): string {
  return oneLine(s.replace(/<\/?[a-zA-Z][\w-]*>/g, ' '), MAX_REQUEST)
}

export const MAX_INTENT = 1500
export const MAX_REQUEST = 500

/** Reads the session's JSONL transcript into task, usage and skill records. */
export function parseTranscript(text: string, before = Infinity): Parsed {
  const uses = new Map<
    string,
    { tool: string; args: Record<string, unknown>; at: number; cwd: string; intent?: string; request?: string }
  >()
  const tasks: TaskRecord[] = []
  const usage: UsageRecord[] = []
  const skills: Parsed['skills'] = []
  const seenMsg = new Set<string>()
  const seenText = new Set<string>()
  // The user's last message, and the assistant's text since the last tool result.
  let request = ''
  let narration = ''
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue
    let row: Row
    try {
      row = JSON.parse(line) as Row
    } catch {
      continue
    }
    const at = row.timestamp ? Date.parse(row.timestamp) : NaN
    if (!Number.isFinite(at) || at >= before) continue
    const content = row.message?.content
    if (row.type === 'assistant' && row.message) {
      const id = row.message.id
      const u = row.message.usage
      if (id && u && !seenMsg.has(id)) {
        seenMsg.add(id)
        const cc = (u.cache_creation as Record<string, number> | undefined) ?? {}
        usage.push({
          at,
          usage: {
            input_tokens: Number(u.input_tokens ?? 0),
            output_tokens: Number(u.output_tokens ?? 0),
            cache_read_input_tokens: Number(u.cache_read_input_tokens ?? 0),
            cache_creation_input_tokens: Number(u.cache_creation_input_tokens ?? 0),
            ephemeral_1h_input_tokens: Number(cc.ephemeral_1h_input_tokens ?? 0),
            model: row.message.model,
          },
        })
      }
      if (Array.isArray(content)) {
        for (const b of content as Record<string, unknown>[]) {
          // Each text block is its own row with the same message id: keep each once.
          if (b?.type === 'text' && typeof b.text === 'string') {
            const key = `${id ?? ''}\n${b.text}`
            if (!seenText.has(key)) {
              seenText.add(key)
              narration = narration ? `${narration}\n${b.text}` : b.text
            }
          }
          if (b?.type === 'tool_use' && typeof b.id === 'string') {
            const args = (b.input ?? {}) as Record<string, unknown>
            uses.set(b.id, {
              tool: String(b.name),
              args,
              at,
              cwd: row.cwd ?? '',
              intent: cap(narration.trim(), MAX_INTENT) || undefined,
              request: request || undefined,
            })
          }
        }
      }
    } else if (row.type === 'user' && Array.isArray(content)) {
      const blocks = content as Record<string, unknown>[]
      if (blocks.some(b => b?.type === 'tool_result')) narration = ''
      for (const b of blocks) {
        if (b?.type === 'text' && typeof b.text === 'string' && !row.isMeta) {
          request = promptText(b.text)
          narration = ''
        }
        if (b?.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
        const use = uses.get(b.tool_use_id)
        if (!use) continue
        uses.delete(b.tool_use_id)
        tasks.push({
          id: b.tool_use_id,
          tool: use.tool,
          args: use.args,
          startedAt: use.at,
          durationMs: Math.max(0, at - use.at),
          isError: b.is_error === true,
          cwd: use.cwd,
          error: b.is_error === true ? resultText(b.content) : undefined,
          intent: use.intent,
          request: use.request,
        })
        if (use.tool === 'Skill' && typeof use.args.skill === 'string') {
          skills.push({ name: use.args.skill, at: use.at, source: 'tool' })
        }
      }
    } else if (row.type === 'user' && typeof content === 'string') {
      const m = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(content)
      if (m?.[1]) skills.push({ name: m[1], at, source: 'slash' })
      if (!row.isMeta) {
        request = promptText(content)
        narration = ''
      }
    }
  }
  const pending = [...uses].map(([callId, u]) => ({ id: callId, intent: u.intent, request: u.request }))
  return { tasks, usage, skills, pending }
}

// ---------------------------------------------------------------- agents

export type AgentTranscriptStats = {
  startedAt: number
  endedAt: number
  tools: { name: string; count: number }[]
  toolCalls: number
  requests: number
  tokens: number
  model: string
}

/**
 * What has been read of a subagent's transcript so far, so a transcript that
 * grows is read on from where the last read stopped, never again from the start.
 */
export type AgentAcc = {
  startedAt: number
  endedAt: number
  model: string
  tokens: number
  tools: Map<string, number>
  seen: Set<string>
}

export function newAgentAcc(): AgentAcc {
  return { startedAt: 0, endedAt: 0, model: '', tokens: 0, tools: new Map(), seen: new Set() }
}

/** Reads a subagent's JSONL transcript: its span, tool calls, requests and tokens. */
export function parseAgentTranscript(text: string): AgentTranscriptStats {
  return agentStats(addAgentLines(newAgentAcc(), text))
}

/** Adds more lines of a subagent's transcript to what was read before. */
export function addAgentLines(acc: AgentAcc, text: string): AgentAcc {
  let { startedAt, endedAt, model, tokens } = acc
  const { tools, seen } = acc
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue
    let row: Row
    try {
      row = JSON.parse(line) as Row
    } catch {
      continue
    }
    const at = row.timestamp ? Date.parse(row.timestamp) : NaN
    if (Number.isFinite(at)) {
      if (!startedAt || at < startedAt) startedAt = at
      if (at > endedAt) endedAt = at
    }
    if (row.type !== 'assistant' || !row.message) continue
    const id = row.message.id
    if (id && !seen.has(id)) {
      seen.add(id)
      const u = row.message.usage ?? {}
      // The last request's whole input plus output: the agent's context size.
      tokens =
        Number(u.input_tokens ?? 0) +
        Number(u.cache_read_input_tokens ?? 0) +
        Number(u.cache_creation_input_tokens ?? 0) +
        Number(u.output_tokens ?? 0)
      if (row.message.model) model = row.message.model
    }
    const content = row.message.content
    if (Array.isArray(content)) {
      for (const b of content as Record<string, unknown>[]) {
        if (b?.type === 'tool_use' && typeof b.name === 'string') tools.set(b.name, (tools.get(b.name) ?? 0) + 1)
      }
    }
  }
  return { startedAt, endedAt, model, tokens, tools, seen }
}

export function agentStats(acc: AgentAcc): AgentTranscriptStats {
  const list = [...acc.tools].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
  return {
    startedAt: acc.startedAt,
    endedAt: acc.endedAt,
    tools: list,
    toolCalls: list.reduce((n, t) => n + t.count, 0),
    requests: acc.seen.size,
    tokens: acc.tokens,
    model: acc.model,
  }
}

/** The folder a session keeps its subagents' files in. */
export function subagentsDir(transcriptPath: string): string {
  const sep = transcriptPath.includes('\\') && !transcriptPath.includes('/') ? '\\' : '/'
  return `${transcriptPath.replace(/\.jsonl$/, '')}${sep}subagents`
}

/** A short model name: `claude-haiku-5-5` reads `haiku 5.5`. */
export function shortModel(model: string): string {
  const m = /claude-([a-z]+)-(\d+)-(\d+)/.exec(model)
  return m ? `${m[1]} ${m[2]}.${m[3]}` : model
}

// ---------------------------------------------------------------- OS

export type Platform = 'macos' | 'windows' | 'wsl' | 'linux' | 'unknown'

/** argv that shows `path` selected in the OS file manager. */
export function revealArgv(platform: Platform, path: string): string[] {
  switch (platform) {
    case 'macos':
      return ['open', '-R', path]
    case 'windows':
      return ['explorer.exe', `/select,${path.replace(/\//g, '\\')}`]
    case 'wsl':
      return ['explorer.exe', `/select,${path}`] // path already converted by wslpath
    default:
      return ['xdg-open', dirName(path)]
  }
}

/** argv that opens a folder itself in the OS file manager. */
export function openDirArgv(platform: Platform, dir: string): string[] {
  switch (platform) {
    case 'macos':
      // `open` on an app bundle (a folder ending .app) launches the app: show it instead.
      return /\.app\/?$/i.test(dir) ? ['open', '-R', dir] : ['open', dir]
    case 'windows':
      return ['explorer.exe', dir.replace(/\//g, '\\')]
    case 'wsl':
      return ['explorer.exe', dir]
    default:
      return ['xdg-open', dir]
  }
}
