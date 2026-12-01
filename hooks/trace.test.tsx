import { expect, mock, test } from 'claude-code/testing'

import { READ_CHUNK, bumpMcp, bumpSkill, failureReason, fit, readLinesFrom, heatOf, parseTranscript, scriptsInCommand, EMPTY_CACHE, revealArgv, toolLabel, trimMiddle } from './lib'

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
  on('fs.read', () => ({ value: TRANSCRIPT }))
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
  on('fs.read', () => ({ value: '' }))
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
  on('fs.read', (_, e) => ({ value: files[String((e as { path?: string }).path)] ?? '' }))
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
  const content = `${'x'.repeat(999)}\n`.repeat(9000) // about 9 MB: more than two reads
  const lengths: number[] = []
  const readAt = async (offset: number, length: number) => {
    if (length > READ_CHUNK) throw new Error(`length ${length} is more than ${READ_CHUNK}`)
    lengths.push(length)
    return content.slice(offset, offset + length)
  }
  expect(await readLinesFrom(readAt, 0, content.length)).toBe(content)
  expect(lengths.length).toBeGreaterThan(1)
  // From the middle of a line, the partial line is dropped and reading resumes at the next line.
  const from = 12345
  expect(await readLinesFrom(readAt, from, content.length)).toBe(content.slice(content.indexOf('\n', from) + 1))
})
