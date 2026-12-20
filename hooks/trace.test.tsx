import { expect, mock, test } from 'claude-code/testing'

import {
  READ_CHUNK,
  addModelUse,
  costOf,
  currentModel,
  mergeModels,
  PRICE_TOLERANCE,
  priceCheck,
  turnsCost,
  addUsage,
  bumpMcp,
  bumpSkill,
  bytesOf,
  failureReason,
  fit,
  fmtMs,
  readLinesFrom,
  heatOf,
  mergeCache,
  mergeFiles,
  mergeMcp,
  mergeSkills,
  mergeStats,
  mergeTasks,
  openDirArgv,
  parseTranscript,
  promptText,
  scriptsInCommand,
  EMPTY_CACHE,
  revealArgv,
  toolLabel,
  trimMiddle,
} from './lib'

const PANE = {
  plugin: 'cc-trace',
  component: 'Pane',
  requestId: 'cc-trace',
  props: {
    title: 'Claude Trace',
    isFocused: false,
    bodyColumns: 70,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 80 },
    view: {},
  },
} as const

/** An `fs.read` mock that answers text, or bytes as base64 for `{ as: 'bytes', offset, length }`. */
const fsRead = (get: (path: string) => string) => (_: unknown, e: unknown) => {
  const { path, as, offset, length } = e as { path?: string; as?: string; offset?: number; length?: number }
  const body = get(String(path ?? ''))
  if (as !== 'bytes') return { value: body }
  const all = new TextEncoder().encode(body)
  const from = offset ?? 0
  const part = all.subarray(from, length === undefined ? undefined : from + length)
  let bin = ''
  for (const b of part) bin += String.fromCharCode(b)
  return { value: { base64: btoa(bin) } }
}

const T0 = Date.parse('2026-11-30T10:00:00.000Z')
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const usage = (read: number, write: number) => ({
  input_tokens: 5,
  output_tokens: 100,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  cache_creation: { ephemeral_1h_input_tokens: write, ephemeral_5m_input_tokens: 0 },
})
const TRANSCRIPT = [
  { type: 'user', timestamp: iso(0), message: { role: 'user', content: '<command-name>/review</command-name>' } },
  {
    type: 'assistant',
    timestamp: iso(1000),
    cwd: '/proj',
    message: {
      id: 'm1',
      model: 'claude-opus-5-5',
      usage: usage(0, 20000),
      content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'python3 ./scripts/build.py --fast', description: 'Build it' } }],
    },
  },
  { type: 'user', timestamp: iso(13000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
  {
    type: 'assistant',
    timestamp: iso(14000),
    message: {
      id: 'm2',
      model: 'claude-opus-5-5',
      usage: usage(20000, 1000),
      content: [
        { type: 'tool_use', id: 't2', name: 'mcp__github__search_issues', input: { q: 'bug' } },
        { type: 'tool_use', id: 't3', name: 'Skill', input: { skill: 'pdf' } },
      ],
    },
  },
  {
    type: 'user',
    timestamp: iso(16500),
    message: {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't2', content: 'Exit code 2\nrate limited by server', is_error: true },
        { type: 'tool_result', tool_use_id: 't3', content: 'y' },
      ],
    },
  },
]
  .map(r => JSON.stringify(r))
  .join('\n')


/** Whether a number matches to `digits` decimal places (the test runner has no toBeCloseTo). */
function near(actual: number | undefined, expected: number, digits = 2) {
  expect(actual).toBeTruthy()
  expect(Math.abs((actual ?? NaN) - expected) < 10 ** -digits / 2).toBe(true)
}

test('the transcript parses into tasks, usage and skills', async () => {
  const p = parseTranscript(TRANSCRIPT)
  expect(p.tasks.map(t => [t.id, t.durationMs, t.isError])).toEqual([
    ['t1', 12000, false],
    ['t2', 2500, true],
    ['t3', 2500, false],
  ])
  expect(p.usage).toHaveLength(2)
  expect(p.skills.map(s => s.name)).toEqual(['review', 'pdf'])
})

test('shell commands name the scripts they run', async () => {
  expect(scriptsInCommand('python3 ./scripts/build.py --fast && cat notes.ts | ./bin/run')).toEqual([
    { path: './scripts/build.py', op: 'exec' },
    { path: 'notes.ts', op: 'read' },
    { path: './bin/run', op: 'exec' },
  ])
  // Reading through the shell, as the redis session did: patterns and line
  // ranges are skipped, a `cd` is followed.
  expect(scriptsInCommand('sed -n 84,110p src/t_string.c; echo ----; sed -n 430,436p src/t_string.c')).toEqual([
    { path: 'src/t_string.c', op: 'read' },
  ])
  expect(scriptsInCommand('grep -n "^void setCommand" src/t_string.c src/db.c | head -40')).toEqual([
    { path: 'src/t_string.c', op: 'read' },
    { path: 'src/db.c', op: 'read' },
  ])
  expect(scriptsInCommand('cd /r/src && grep -n "^int rdbSave(" rdb.c aof.c; wc -l server.h')).toEqual([
    { path: '/r/src/rdb.c', op: 'read' },
    { path: '/r/src/aof.c', op: 'read' },
    { path: '/r/src/server.h', op: 'read' },
  ])
  expect(scriptsInCommand("grep -e foo -n notes.md > out.txt 2>/dev/null; sed -i '' 's/a/b/' cfg.ini; touch new.log")).toEqual([
    { path: 'out.txt', op: 'write' },
    { path: 'notes.md', op: 'read' },
    { path: 'cfg.ini', op: 'edit' },
    { path: 'new.log', op: 'write' },
  ])
  expect(scriptsInCommand('git status; ls -la /tmp')).toEqual([])
  expect(revealArgv('windows', 'C:/x/y.ps1')).toEqual(['explorer.exe', '/select,C:\\x\\y.ps1'])
  expect(revealArgv('linux', '/a/b/c.sh')).toEqual(['xdg-open', '/a/b'])
  const short = trimMiddle('/Users/me/.claude/projects/some-long-project-name/0cb7297f.jsonl', 30)
  expect(short.length).toBe(30)
  expect(short.endsWith('0cb7297f.jsonl')).toBe(true)
  expect(fit('Bash', 6)).toBe('Bash  ')
  // Skills keep the 20 most recent.
  let skills = [] as ReturnType<typeof bumpSkill>
  for (let i = 0; i < 25; i++) skills = bumpSkill(skills, `s${i}`, i * 10_000, 'tool')
  expect(skills).toHaveLength(20)
  expect(skills[0]?.name).toBe('s24')
  // MCP servers keep the 20 most recently called.
  let servers = [] as ReturnType<typeof bumpMcp>
  for (let i = 0; i < 25; i++) servers = bumpMcp(servers, `mcp__srv${i}__t`, 10, false, i)
  expect(servers).toHaveLength(20)
  expect(servers[0]?.server).toBe('srv24')
  expect(fit('github·search_issues', 8)).toBe('github·…')
  expect(toolLabel('mcp__github__search_issues')).toBe('github·search_issues')
})

test('cache heat cools over its TTL', async () => {
  const c = { ...EMPTY_CACHE, requests: 1, lastAt: 1000, isLongTtl: false }
  expect(heatOf(c, 1000).label).toBe('HOT')
  expect(heatOf(c, 1000 + 250_000).label).toBe('COOLING')
  expect(heatOf(c, 1000 + 400_000).label).toBe('COLD')
})

test('the pane shows the backfilled session and a live call, on every surface', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0 + 60_000)
  on('command.register', () => ({ value: { command: 'trace' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '/home/me/.claude/projects/p/s.jsonl', platform: 'linux' } }))
  on('fs.stat', (_, e) => ({
    value: { kind: 'file', size: TRANSCRIPT.length, mtimeMs: 0, isLink: false, realPath: String((e as { path?: string }).path ?? '') },
  }))
  on('fs.read', fsRead(() => TRANSCRIPT))
  on('session.usage', () => ({
    value: {
      startedAt: T0,
      rateLimits: [],
      cost: { usd: 0.4321 },
      context: {
        window: 200000,
        tokens: 50000,
        percent: 25,
        breakdown: {
          categories: [
            { name: 'System prompt', tokens: 8000, kind: 'used', color: 'x', isDeferred: false },
            { name: 'Messages', tokens: 40000, kind: 'used', color: 'x', isDeferred: false },
            { name: 'Free space', tokens: 150000, kind: 'free', color: 'x', isDeferred: false },
          ],
          totalTokens: 48000,
          maxTokens: 200000,
          rawMaxTokens: 200000,
          percentage: 24,
          model: 'claude-opus-5-5',
        } as never,
      },
    },
  }))
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'mcp__linear__list_issues', team: 'core' } as never)

  for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: '$0.432' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /≈ \$[\d.]+ per hour/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /tokens: fresh in 10\s+·\s+cached 20k\s+·\s+cache writes 21k\s+·\s+output 200/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'SLOWEST TASKS · TOP 10' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'FILES TOUCHED · LAST 15' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'SKILLS · LAST 20' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'AGENTS · LAST 20' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'MCP SERVERS · LAST 20' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'FAILED TASKS · LAST 10' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /exit 2 · rate limited by server/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /session hit · all 2 requests/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /hit % per request · last 32 \(2 so far\)/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Messages/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /83\.3%/ })).toBeTruthy()
    expect(await ui.find({ text: /build\.py/ })).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: 'reveal-/proj/scripts/build.py' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'github' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'linear' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'review' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'pdf' })).toBeTruthy()
    expect(await ui.find({ text: /s\.jsonl/ })).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: 'sf-reveal' })).toBeTruthy()
    expect(await ui.find({ type: 'Button', key: 'sf-copy' })).toBeUndefined()

    expect((await ui.find({ type: 'Button', key: 'rank-t1' }))?.text).toMatch(/#1$/)
    expect((await ui.find({ type: 'Button', key: 'task-t1' }))?.text).toMatch(/^│\s+12s\s+Bash/)
    await ui.press({ key: 'task-t1' })
    const code = await ui.find({ type: 'Code' })
    expect(code?.text).toBe('python3 ./scripts/build.py --fast')
    expect(Boolean(await ui.find({ type: 'Button', key: 'copy-t1' }))).toBe(surface !== 'desktop')
    const keys = (await ui.findAll({ type: 'Button' })).map(b => b.key ?? '')
    expect(keys.filter(k => k.startsWith('cp-'))).toEqual([])
    await ui.press({ key: 'task-t1' })
    await ui.unmount()
  }
})

test('the folder button opens the complete path, never the shortened one', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0 + 60_000)
  const longDir = `/Users/me/${'very-long-folder-name/'.repeat(6)}scripts`
  const longPath = `${longDir}/build.py`
  const ran: string[][] = []
  const gone = new Set<string>()
  on('command.register', () => ({ value: { command: 'trace' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '/t/s.jsonl', platform: 'macos' } }))
  on('session.usage', () => ({ value: { startedAt: T0, rateLimits: [], context: { window: 1 } } }))
  on('fs.read', fsRead(() => ''))
  on('fs.stat', (_, e) => {
    const path = String((e as { path?: string }).path ?? '')
    if (gone.has(path)) throw new Error('ENOENT')
    return { value: { kind: path === longPath ? 'file' : 'dir', size: 1, mtimeMs: 0, isLink: false, realPath: path } }
  })
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'Bash', command: `python3 ${longPath}` })

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 40 }, surface: 'desktop' })
  // The row shows a shortened folder...
  expect(await ui.find({ type: 'Text', text: longDir })).toBeUndefined()
  // ...but the button opens the whole path.
  await ui.press({ key: `reveal-${longPath}` })
  expect(ran.at(-1)).toEqual(['open', '-R', longPath])

  // Once the file is gone, the nearest folder that exists opens instead.
  gone.add(longPath)
  gone.add(longDir)
  await ui.press({ key: `reveal-${longPath}` })
  expect(ran.at(-1)).toEqual(['open', longDir.slice(0, longDir.lastIndexOf('/'))])
  await ui.unmount()
})

test('subagents are read from the session folder, each with its files', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0 + 60_000)
  const tp = '/home/me/.claude/projects/p/s.jsonl'
  const dir = '/home/me/.claude/projects/p/s/subagents'
  const row = (ms: number, extra: Record<string, unknown>) => JSON.stringify({ timestamp: iso(ms), ...extra })
  const sub = (model: string, tools: string[], endMs: number) =>
    [
      row(1000, { type: 'user', message: { role: 'user', content: 'go' } }),
      row(2000, {
        type: 'assistant',
        message: { id: 'a1', model, usage: usage(100, 900), content: tools.map((name, i) => ({ type: 'tool_use', id: `u${i}`, name, input: {} })) },
      }),
      row(endMs, { type: 'assistant', message: { id: 'a2', model, usage: usage(1000, 0), content: [{ type: 'text', text: 'done' }] } }),
    ].join('\n')
  const files: Record<string, string> = {
    [`${dir}/agent-aaa.meta.json`]: JSON.stringify({ agentType: 'Explore', isBuiltIn: true, description: 'Find the config', finished: true }),
    [`${dir}/agent-aaa.jsonl`]: sub('claude-haiku-5-5', ['Bash', 'Grep', 'Bash'], 7600),
    [`${dir}/agent-bbb.meta.json`]: JSON.stringify({ agentType: 'reviewer', isBuiltIn: false, description: 'Review the diff', finished: false }),
    [`${dir}/agent-bbb.jsonl`]: sub('claude-opus-5-5', ['Read'], 3000),
    '/proj/.claude/agents/reviewer.md': '---\nname: reviewer\n---',
  }
  const ran: string[][] = []
  on('command.register', () => ({ value: { command: 'trace' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: tp, platform: 'macos', configRoot: '/home/me/.claude' } }))
  on('session.usage', () => ({ value: { startedAt: T0, rateLimits: [], context: { window: 1 } } }))
  on('fs.list', () => ({
    value: Object.keys(files)
      .filter(f => f.startsWith(dir))
      .map(f => ({ name: f.slice(dir.length + 1), kind: 'file', size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.read', fsRead(path => files[path] ?? ''))
  on('fs.stat', (_, e) => {
    const path = String((e as { path?: string }).path ?? '')
    if (path === tp) return { value: { kind: 'file', size: 0, mtimeMs: 0, isLink: false } }
    const body = files[path]
    if (body === undefined) throw new Error('ENOENT')
    return { value: { kind: 'file', size: body.length, mtimeMs: 0, isLink: false, realPath: path } }
  })
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await clock.advance(50)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /^1 running$/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: 'Explore' })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /haiku 5\.5 · 6\.6s · 3 tool calls/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Bash×2, Grep/ })).toBeTruthy()
    // A built-in agent has no definition file; a custom one does.
    expect(await ui.find({ type: 'Button', key: 'agent-def-aaa' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'agent-def-bbb' })).toBeTruthy()

    // ⟳ re-reads the session folder: a new agent shows up.
    files[`${dir}/agent-ccc.meta.json`] = JSON.stringify({ agentType: 'Plan', isBuiltIn: true, description: 'Plan it', finished: true })
    files[`${dir}/agent-ccc.jsonl`] = sub('claude-opus-5-5', [], 4000)
    await ui.press({ key: 'refresh' })
    expect(await ui.find({ type: 'Text', text: 'Plan' })).toBeTruthy()
    delete files[`${dir}/agent-ccc.meta.json`]
    delete files[`${dir}/agent-ccc.jsonl`]
    await ui.press({ key: 'refresh' })

    await ui.press({ key: 'agent-aaa' })
    expect(ran.at(-1)).toEqual(['open', '-R', `${dir}/agent-aaa.jsonl`])
    await ui.press({ key: 'agent-def-bbb' })
    expect(ran.at(-1)).toEqual(['open', '-R', '/proj/.claude/agents/reviewer.md'])
    await ui.unmount()
  }
})

test('a new session whose transcript is not written yet shows no error', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0 + 60_000)
  on('command.register', () => ({ value: { command: 'trace' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '/home/me/.claude/projects/p/new.jsonl', platform: 'linux' } }))
  on('session.usage', () => ({ value: { startedAt: T0, rateLimits: [], context: { window: 1 } } }))
  on('fs.stat', () => {
    throw new Error('ENOENT: no such file or directory')
  })
  on('fs.list', () => {
    throw new Error('ENOENT: no such file or directory')
  })
  on('tool.call', () => ({ result: {} }))

  await $.session.start({ cwd: '/proj', surface: 'vscode', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'Bash', command: 'ls' })

  for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ text: /Could not read/ })).toBeUndefined()
    // What happened after the start is still traced.
    expect(await ui.find({ type: 'Text', text: /Bash/ })).toBeTruthy()
    await ui.unmount()
  }
})

test('failed tasks keep their reason and error text', async () => {
  expect(failureReason('Exit code 1\n\nNo such file or directory')).toBe('exit 1 · No such file or directory')
  expect(failureReason("The user doesn't want to proceed with this tool use.")).toBe('declined by you')
  expect(failureReason('')).toBe('failed, no message')
  const p = parseTranscript(TRANSCRIPT)
  expect(p.tasks.find(t => t.id === 't2')?.error).toBe('Exit code 2\nrate limited by server')
  expect(p.tasks.find(t => t.id === 't1')?.error).toBeUndefined()
})

test('a file bigger than one read is read whole, never split mid-line', async () => {
  const content = new TextEncoder().encode(`${'x'.repeat(999)}\n`.repeat(9000)) // about 9 MB: more than two reads
  const lengths: number[] = []
  const readAt = async (offset: number, length: number) => {
    if (length > READ_CHUNK) throw new Error(`length ${length} is more than ${READ_CHUNK}`)
    lengths.push(length)
    return content.subarray(offset, offset + length)
  }
  const text = new TextDecoder().decode(content)
  expect((await readLinesFrom(readAt, 0, content.length)).text).toBe(text)
  expect(lengths.length).toBeGreaterThan(1)
  // From the middle of a line, the partial line is dropped and reading resumes at the next line.
  const from = 12345
  expect((await readLinesFrom(readAt, from, content.length)).text).toBe(text.slice(text.indexOf('\n', from) + 1))
})

test('characters cut between reads and lines longer than a read come out intact', async () => {
  // A line of 3-byte characters longer than one read: every read boundary cuts a character.
  const long = `${'€'.repeat(Math.ceil(READ_CHUNK / 3) + 7)}é\n`
  const text = `{"a":1}\n${long}{"b":"ü"}\n`
  const bytes = new TextEncoder().encode(text)
  const readAt = async (offset: number, length: number) => bytes.subarray(offset, offset + length)
  const r = await readLinesFrom(readAt, 0, bytes.length)
  expect(r.text).toBe(text)
  expect(r.end).toBe(bytes.length)
})

test('a growing file is read on from where the last read stopped', async () => {
  const enc = new TextEncoder()
  let bytes = enc.encode('{"n":1}\n{"n":2')
  const readAt = async (offset: number, length: number) => bytes.subarray(offset, offset + length)
  const first = await readLinesFrom(readAt, 0, bytes.length, { wholeLinesOnly: true })
  expect(first.text).toBe('{"n":1}\n')
  bytes = enc.encode('{"n":1}\n{"n":2}\n{"n":3}\n')
  const next = await readLinesFrom(readAt, first.end, bytes.length, { atLineStart: true, wholeLinesOnly: true })
  expect(next.text).toBe('{"n":2}\n{"n":3}\n')
  expect(next.end).toBe(bytes.length)
})

test('base64 decoding matches the bytes', async () => {
  const bytes = new TextEncoder().encode('héllo €!\n')
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  expect([...bytesOf(btoa(bin))]).toEqual([...bytes])
})

test('durations round to whole seconds before they become minutes', async () => {
  expect(fmtMs(59_700)).toBe('1m')
  expect(fmtMs(119_700)).toBe('2m')
  expect(fmtMs(61_000)).toBe('1m 1s')
  expect(fmtMs(9_960)).toBe('10s')
  expect(fmtMs(1_500)).toBe('1.5s')
})

test('history and live values merge without losing or double counting', async () => {
  const task = (id: string, durationMs: number) => ({
    id, tool: 'Bash', summary: id, full: id, lang: 'bash', startedAt: 0, durationMs, isError: false,
  })
  const tasks = mergeTasks([task('a', 50), task('b', 10)], [task('c', 30), task('a', 50)])
  expect(tasks.map(t => t.id)).toEqual(['a', 'c', 'b'])
  expect(mergeStats({ count: 2, totalMs: 60, errors: 1, running: 9 }, { count: 1, totalMs: 30, errors: 0, running: 9 }, 0))
    .toEqual({ count: 3, totalMs: 90, errors: 1, running: 0 })
  const files = mergeFiles(
    [{ path: '/x', ops: ['read'], lastAt: 1, count: 2, isScript: false }],
    [{ path: '/x', ops: ['edit'], lastAt: 5, count: 1, isScript: false }],
  )
  expect(files).toEqual([{ path: '/x', ops: ['edit', 'read'], lastAt: 5, count: 3, isScript: false }])
  const mcp = mergeMcp(
    [{ server: 'gh', calls: 2, errors: 1, totalMs: 20, lastAt: 1, tools: ['a'] }],
    [{ server: 'gh', calls: 1, errors: 0, totalMs: 5, lastAt: 9, tools: ['b'] }],
  )
  expect(mcp).toEqual([{ server: 'gh', calls: 3, errors: 1, totalMs: 25, lastAt: 9, tools: ['b', 'a'] }])
  const skills = mergeSkills([{ name: 'pdf', count: 1, lastAt: 1, source: 'tool' }], [{ name: 'pdf', count: 2, lastAt: 9, source: '' }])
  expect(skills).toEqual([{ name: 'pdf', count: 3, lastAt: 9, source: 'tool' }])
  const u = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 9, cache_creation_input_tokens: 0 }
  const cache = mergeCache(addUsage(EMPTY_CACHE, u, 1), addUsage(EMPTY_CACHE, { ...u, cache_read_input_tokens: 0 }, 2))
  expect(cache.requests).toBe(2)
  expect(cache.read).toBe(9)
  expect(cache.lastRead).toBe(0)
  expect(cache.history.length).toBe(2)
})

test('a model is priced from its list price, and a model with no known price is not guessed', () => {
  // Haiku 4.5: $1 in, $5 out per million. 1M fresh input + 1M output = $6.
  const u = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  near(costOf('claude-haiku-4-5-20251001', u), 6, 6)
  // Cache reads at a tenth of the input price, writes at 1.25x (5m) or 2x (1h).
  const cached = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 1_000_000 }
  near(costOf('claude-haiku-4-5', cached), 0.1 + 2, 6)
  near(costOf('claude-haiku-4-5', { ...cached, ephemeral_1h_input_tokens: 0 }), 0.1 + 1.25, 6)
  // A model this file does not price has no cost at all.
  expect(costOf('claude-haiku-9-9', u)).toBeUndefined()
})

test('newer models are priced, version by version, with their own cache-read discount', () => {
  const u = { input_tokens: 1_000_000, output_tokens: 1_000_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const read = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 0 }
  // Opus 5.5 is $4/$20 and must not fall into Opus 5's $5/$25.
  near(costOf('claude-opus-5-5', u), 24, 6)
  near(costOf('claude-opus-5', u), 30, 6)
  // Opus 4.6–4.8 are $5/$25, not the $15/$75 of Opus 4 and 4.1.
  near(costOf('claude-opus-4-6', u), 30, 6)
  near(costOf('claude-opus-4-8', u), 30, 6)
  near(costOf('claude-opus-4-20250514', u), 90, 6)
  near(costOf('claude-opus-4-1-20250805', u), 90, 6)
  near(costOf('claude-sonnet-5-5', u), 12, 6)
  near(costOf('claude-sonnet-4-6', u), 18, 6)
  near(costOf('claude-fable-5-2', u), 48, 6)
  // Cache reads: 0.05× on Opus 5.5 ($0.20), 0.025× on Fable 5.2 ($0.20), 0.1× on Opus 5 ($0.50).
  near(costOf('claude-opus-5-5', read), 0.2, 6)
  near(costOf('claude-fable-5-2', read), 0.2, 6)
  near(costOf('claude-opus-5', read), 0.5, 6)
  // Haiku 5.5: $0.10/$0.50 up to a 100K prompt, $0.50/$2.50 above it.
  const small = { input_tokens: 50_000, output_tokens: 1_000, cache_read_input_tokens: 50_000, cache_creation_input_tokens: 0 }
  near(costOf('claude-haiku-5-5', small), (50_000 * 0.1 + 50_000 * 0.01 + 1_000 * 0.5) / 1e6, 9)
  const big = { ...small, cache_read_input_tokens: 50_001 }
  near(costOf('claude-haiku-5-5', big), (50_000 * 0.5 + 50_001 * 0.05 + 1_000 * 2.5) / 1e6, 9)
})

test('per-model rows add up request by request, and the newest answer is the current model', () => {
  const haiku = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-haiku-4-5' }
  const opus5 = { ...haiku, model: 'claude-opus-9-9' }
  let rows = addModelUse([], haiku, 1)
  rows = addModelUse(rows, opus5, 2)
  rows = addModelUse(rows, haiku, 3)
  expect(currentModel(rows)).toBe('claude-haiku-4-5')
  const h = rows.find(m => m.model === 'claude-haiku-4-5')!
  expect(h.requests).toBe(2)
  expect(h.input).toBe(20)
  expect(h.lastAt).toBe(3)
  expect(h.unpriced).toBe(false)
  const o = rows.find(m => m.model === 'claude-opus-9-9')!
  expect(o.unpriced).toBe(true)
  expect(o.costUsd).toBe(0)
  expect(o.output).toBe(5)
  // Switching to the other model makes it current again.
  expect(currentModel(addModelUse(rows, opus5, 4))).toBe('claude-opus-9-9')
  // History and live rows add up model by model.
  const merged = mergeModels(addModelUse([], haiku, 1), addModelUse([], haiku, 9))
  expect(merged).toHaveLength(1)
  expect(merged[0]?.requests).toBe(2)
  expect(merged[0]?.lastAt).toBe(9)
})

test('a list price is flagged stale only when Claude Code differs from it by more than the tolerance', () => {
  const u = { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  // Haiku 4.5 at $1 per million input: ours is $1.
  near(turnsCost('claude-haiku-4-5', [u]), 1, 6)
  expect(turnsCost('claude-haiku-9-9', [u])).toBeUndefined()
  // Within the tolerance: not stale. Outside it: stale, with the ratio shown.
  expect(priceCheck('claude-haiku-4-5', 1.1, 1)?.stale).toBe(false)
  const off = priceCheck('claude-haiku-4-5', 1.3, 1)
  expect(off?.stale).toBe(true)
  near(off?.ratio, 1.3, 6)
  expect(PRICE_TOLERANCE).toBeGreaterThan(0)
  expect(priceCheck('claude-haiku-4-5', 0.005, 0.004)).toBeUndefined()
  expect(priceCheck('claude-haiku-4-5', 1, 0)).toBeUndefined()
})

test('an app bundle is shown, never launched', async () => {
  expect(openDirArgv('macos', '/Applications/Foo.app')).toEqual(['open', '-R', '/Applications/Foo.app'])
  expect(openDirArgv('macos', '/Users/me/dir')).toEqual(['open', '/Users/me/dir'])
})

test('the text before a call is its intent, the message that started the turn is its request', async () => {
  const rows = [
    { type: 'user', timestamp: iso(0), message: { role: 'user', content: 'Why is the build slow?' } },
    {
      type: 'assistant',
      timestamp: iso(1000),
      message: { id: 'a1', content: [{ type: 'text', text: 'I will time the build first.' }] },
    },
    {
      type: 'assistant',
      timestamp: iso(1100),
      message: { id: 'a1', content: [{ type: 'tool_use', id: 'u1', name: 'Bash', input: { command: 'make' } }] },
    },
    {
      type: 'user',
      timestamp: iso(9000),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'done' }] },
    },
    {
      type: 'assistant',
      timestamp: iso(9100),
      message: { id: 'a2', content: [{ type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'ls' } }] },
    },
    {
      type: 'user',
      timestamp: iso(9500),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u2', content: 'ok' }] },
    },
    {
      type: 'assistant',
      timestamp: iso(9600),
      message: { id: 'a3', content: [{ type: 'tool_use', id: 'u3', name: 'Read', input: { file_path: '/x' } }] },
    },
  ]
  const p = parseTranscript(rows.map(r => JSON.stringify(r)).join('\n'))
  const u1 = p.tasks.find(t => t.id === 'u1')
  expect(u1?.intent).toBe('I will time the build first.')
  expect(u1?.request).toBe('Why is the build slow?')
  // A call made after a result has no text of its own before it: no intent, but the same request.
  expect(p.tasks.find(t => t.id === 'u2')?.intent).toBeUndefined()
  expect(p.tasks.find(t => t.id === 'u2')?.request).toBe('Why is the build slow?')
  // A call still running has no result yet: it is pending, with its intent.
  expect(p.pending).toEqual([{ id: 'u3', intent: undefined, request: 'Why is the build slow?' }])
  expect(promptText('<command-name>/review</command-name> the   diff')).toBe('/review the diff')
})

test('a live call shows the request and the text written before it, above its code', async ($, on) => {
  const clock = mock.clock(on)
  await clock.set(T0 + 120_000)
  const live = [
    { type: 'user', timestamp: iso(100_000), message: { role: 'user', content: 'Speed up the tests' } },
    {
      type: 'assistant',
      timestamp: iso(101_000),
      message: { id: 'm9', content: [{ type: 'text', text: 'Running the suite to see the slow ones.' }] },
    },
    {
      type: 'assistant',
      timestamp: iso(101_100),
      message: { id: 'm9', content: [{ type: 'tool_use', id: 'live1', name: 'Bash', input: { command: 'npm test' } }] },
    },
  ]
    .map(r => JSON.stringify(r))
    .join('\n')
  const text = `${live}\n`
  on('command.register', () => ({ value: { command: 'trace' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: '/home/me/.claude/projects/p/live.jsonl', platform: 'linux' } }))
  on('fs.stat', (_, e) => ({
    value: { kind: 'file', size: new TextEncoder().encode(text).length, mtimeMs: 0, isLink: false, realPath: String((e as { path?: string }).path ?? '') },
  }))
  on('fs.read', fsRead(() => text))
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'Bash', tool_use_id: 'live1', command: 'npm test' } as never)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'task-live1' })
  expect(await ui.find({ type: 'Text', text: /You asked: Speed up the tests/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'Running the suite to see the slow ones.' })).toBeTruthy()
  expect((await ui.find({ type: 'Code' }))?.text).toBe('npm test')
  await ui.unmount()
})
