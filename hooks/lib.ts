// Pure helpers for claude-trace: no `$`, so they are easy to test.
import type {
  TraceCache,
  TraceFailure,
  TraceFile,
  TraceMcp,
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
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
  const m = Math.floor(ms / 60_000)
  const s = Math.round((ms % 60_000) / 1000)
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

/**
 * Reads the bytes from `from` to `size` as text, in pieces of at most READ_CHUNK.
 * Each piece is cut at its last line break and the next piece starts there, so
 * no JSON line is split. From the middle of a line (from > 0), the partial line
 * is dropped, as it is when reading the tail of a file.
 */
export async function readLinesFrom(
  readAt: (offset: number, length: number) => Promise<string>,
  from: number,
  size: number,
): Promise<string> {
  const enc = new TextEncoder()
  const out: string[] = []
  let pos = from
  let skipFirst = from > 0
  while (pos < size) {
    const len = Math.min(READ_CHUNK, size - pos)
    const text = await readAt(pos, len)
    const lastBreak = text.lastIndexOf('\n')
    const isLast = pos + len >= size
    const cut = isLast || lastBreak < 0 ? text.length : lastBreak + 1
    let kept = text.slice(0, cut)
    if (skipFirst) {
      const i = kept.indexOf('\n')
      if (i < 0) kept = ''
      else {
        kept = kept.slice(i + 1)
        skipFirst = false
      }
    }
    out.push(kept)
    const used = enc.encode(text.slice(0, cut)).length
    pos += used > 0 ? used : len
  }
  return out.join('')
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
}

export type UsageRecord = { at: number; usage: UsageRow }

export type Parsed = {
  tasks: TaskRecord[]
  usage: UsageRecord[]
  skills: { name: string; at: number; source: string }[]
}

type Row = {
  type?: string
  timestamp?: string
  cwd?: string
  message?: { id?: string; model?: string; content?: unknown; usage?: Record<string, unknown> }
}

/** Reads the session's JSONL transcript into task, usage and skill records. */
export function parseTranscript(text: string, before = Infinity): Parsed {
  const uses = new Map<string, { tool: string; args: Record<string, unknown>; at: number; cwd: string }>()
  const tasks: TaskRecord[] = []
  const usage: UsageRecord[] = []
  const skills: Parsed['skills'] = []
  const seenMsg = new Set<string>()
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
          if (b?.type === 'tool_use' && typeof b.id === 'string') {
            const args = (b.input ?? {}) as Record<string, unknown>
            uses.set(b.id, { tool: String(b.name), args, at, cwd: row.cwd ?? '' })
          }
        }
      }
    } else if (row.type === 'user' && Array.isArray(content)) {
      for (const b of content as Record<string, unknown>[]) {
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
        })
        if (use.tool === 'Skill' && typeof use.args.skill === 'string') {
          skills.push({ name: use.args.skill, at: use.at, source: 'tool' })
        }
      }
    } else if (row.type === 'user' && typeof content === 'string') {
      const m = /<command-name>\/?([^<\s]+)<\/command-name>/.exec(content)
      if (m?.[1]) skills.push({ name: m[1], at, source: 'slash' })
    }
  }
  return { tasks, usage, skills }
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

/** Reads a subagent's JSONL transcript: its span, tool calls, requests and tokens. */
export function parseAgentTranscript(text: string): AgentTranscriptStats {
  let startedAt = 0
  let endedAt = 0
  let model = ''
  const tools = new Map<string, number>()
  const seen = new Set<string>()
  let tokens = 0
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
  const list = [...tools].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
  return {
    startedAt,
    endedAt,
    tools: list,
    toolCalls: list.reduce((n, t) => n + t.count, 0),
    requests: seen.size,
    tokens,
    model,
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
      return ['open', dir]
    case 'windows':
      return ['explorer.exe', dir.replace(/\//g, '\\')]
    case 'wsl':
      return ['explorer.exe', dir]
    default:
      return ['xdg-open', dir]
  }
}

/** argv that opens `path` with its default application. */
export function openArgv(platform: Platform, path: string): string[] {
  switch (platform) {
    case 'macos':
      return ['open', path]
    case 'windows':
    case 'wsl':
      return ['explorer.exe', platform === 'windows' ? path.replace(/\//g, '\\') : path]
    default:
      return ['xdg-open', path]
  }
}
