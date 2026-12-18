import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentInfo, On, ToolCallInput } from 'claude-code'

import { GREY, MAIN_COLOR, PALETTE, SKIPPED_BLOCK, TRACK, applyUpdates, buildPlan, hostFor, layoutBar, layoutTimeline, planCalls, rekeyCalls, replan, timeLeft, unitMs } from '../hooks/model'
import type { Plan } from '../types'

const TOOL = 'mcp__progress__progress'

const BAND = {
  plugin: 'progress',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: true,
    maxRows: 10,
    bodyColumns: 81,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const PANE = {
  plugin: 'progress',
  component: 'Pane',
  requestId: 'progress',
  props: {
    title: 'Progress',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const PLAN = {
  action: 'plan',
  title: 'Fix the flaky test',
  milestones: [
    { title: 'Reproduce', subtasks: [{ title: 'Run it 20 times', size: 'S' }, { title: 'Find the race', size: 'M' }] },
    { title: 'Fix', subtasks: [{ title: 'Await the mock', size: 'L' }] },
  ],
}

let n = 0
/** The plugin's own tool, run as the engine runs it once a call is allowed. */
const run = ($: Engine, input: Record<string, unknown>) =>
  $.tool.run({ tool: TOOL, tool_use_id: `t${++n}`, ...input } as unknown as ToolCallInput)

/** The engine beneath the plugin: registrations, panes, the agent list and the tools. */
function engine(on: On, agents: { id: string; description: string; type: string; parentId?: string }[] = []) {
  const opened: string[] = []
  const shown = new Set<string>()
  on('command.register', () => ({ value: { command: 'progress' } }))
  on('tool.register', () => ({ value: { tool: TOOL } }))
  on('ui.open', (_, e) => {
    opened.push(e.id)
    shown.add(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    shown.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: [...shown].map((id) => ({ id, title: 'Progress', isShown: true, isFocused: false })) as never }))
  on('agent.list', () => ({ value: agents.map((a) => ({ ...a, status: 'running' })) as unknown as AgentInfo[] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', (_, e) => ({ result: {}, text: `ran ${String(e.tool)}\nsecond line` }))
  on('agent.report', (_, e) => ({ text: e.text }))
  // The Agent tool: starts the listed agent its description names.
  on('agent.spawn', (_, e) => ({ model: 'opus', agentId: agents.find((a) => a.description === e.description)?.id }))
  return { opened, shown }
}

test('a plan draws one segment per subtask and ◆ after each milestone', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = (await run($, PLAN)) as { result?: unknown }
  // The engine refuses a plugin tool's result unless it is text.
  expect(typeof r.result).toBe('string')
  expect(r.result as string).toContain('1.1 Run it 20 times')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ key: 'seg-1.1' })).toBeDefined()
    expect(await ui.find({ key: 'seg-1.2' })).toBeDefined()
    expect(await ui.find({ key: 'seg-2.1' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: ' ◆ ' })).toBeDefined()
    await ui.unmount()
  }
})

test('no plan, no band', async ($, on) => {
  mock.clock(on)
  engine(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})

test('a narrow bar fills its columns exactly, and a sampled segment still opens its subtask', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const { shown } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const subtasks = Array.from({ length: 12 }, (_, i) => ({ title: `step ${i + 1}`, size: 'S' }))
  await run($, { action: 'plan', title: 'Many steps', milestones: [{ title: 'All', subtasks }] })
  // 19 cells fit all 12 with ◆ and no gaps; 5 cells sample the plan.
  for (const [cols, segments] of [[20, 12], [6, 5]] as const) {
    const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: cols } })
    const cells = (await band.findAll({ type: 'Text' })).reduce((n, t) => n + t.text.length, 0)
    expect(cells).toBe(cols - 1)
    expect((await band.findAll({ type: 'Button' })).length).toBe(segments)
    await band.unmount()
  }
  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, bodyColumns: 6 } })
  const key = (await band.findAll({ type: 'Button' }))[2]!.key!
  await band.press({ key })
  expect(shown.has('progress')).toBe(true)
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: `${key.slice('seg-'.length)} · S small · pending` })).toBeDefined()
  await pane.unmount()
})

test('pressing a segment opens the pane at that subtask, with its tool calls', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const { opened } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'npx jest checkout', tool_use_id: 'b1' })
  await clock.advance(30_000)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'running' }] })

  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await band.press({ key: 'seg-1.1' })
  expect(opened).toContain('progress')
  await band.unmount()

  for (const surface of ['terminal', 'desktop'] as const) {
    const pane = await $.ui.mount({ ...PANE, surface })
    expect(await pane.find({ type: 'Text', text: 'Fix the flaky test' })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /took 30s/ })).toBeDefined()
    const call = await pane.find({ key: 'call-b1' })
    expect(call?.text).toContain('npx jest checkout')
    await pane.unmount()
  }
})

test('the bar hides while the pane is open and comes back when it closes', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const { shown } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await band.press({ key: 'seg-1.2' })
  expect(shown.has('progress')).toBe(true)
  expect(await band.find({ key: 'seg-1.1' })).toBeUndefined()
  let pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ key: 'row-1.2' })).toBeDefined()
  await pane.unmount()
  await band.unmount()
  // Closed by its mark (a test cannot raise the engine's close, so the pane just
  // goes): the next drawing asks the engine, shows the bar, and a click reopens.
  shown.delete('progress')
  const again = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await again.find({ key: 'seg-1.1' })).toBeDefined()
  await again.press({ key: 'seg-1.1' })
  expect(shown.has('progress')).toBe(true)
  expect(await again.find({ key: 'seg-1.1' })).toBeUndefined()
  await again.unmount()
  // /progress opens the overview and hides the bar; /progress clear brings a new plan's bar back.
  await $.command.run({ command: 'progress', args: '' } as never)
  pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ key: 'lane-1.1' })).toBeDefined()
  await pane.unmount()
  const hidden = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await hidden.find({ key: 'seg-1.1' })).toBeUndefined()
  await hidden.unmount()
  await $.command.run({ command: 'progress', args: 'clear' } as never)
  await run($, PLAN)
  const fresh = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await fresh.find({ key: 'seg-1.1' })).toBeDefined()
  await fresh.unmount()
})

test('a subagent is filed under the running subtask in its own color, with its report', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on, [{ id: 'a1', description: 'Find the race', type: 'Explore' }])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.2', status: 'running' }] })
  await $.tool.call({ tool: 'Read', file_path: '/repo/tests/checkout.test.ts', agentId: 'a1' })
  const steps = await run($, {
    agentId: 'a1',
    action: 'plan',
    milestones: [{ title: 'x', subtasks: [{ title: 'Grep for sleeps', size: 'S' }, { title: 'Read the mock', size: 'S' }] }],
  })
  expect(typeof (steps as { result?: unknown }).result).toBe('string')
  expect(JSON.stringify(steps)).toContain('1 Grep for sleeps')
  await $.agent.report({ agentId: 'a1', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'builtin' } as never, status: 'completed', text: 'The test sleeps 500 ms.' })

  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: 'row-1.2' })
  expect(await pane.find({ type: 'Text', text: 'The test sleeps 500 ms.' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /Grep for sleeps/ })).toBeDefined()
  await pane.unmount()
})

test('bad input is refused with the reason', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const r = await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }] })
  expect(r).toEqual({ deny: 'There is no plan yet: send action "plan" first.' })
  const bad = await run($, { action: 'plan', milestones: [] })
  expect(bad).toEqual({ deny: 'a plan needs at least one milestone' })
})

test('updates the plan cannot apply are refused, and the rest still go through', async ($, on) => {
  mock.clock(on)
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  expect(await run($, { action: 'update', updates: [{ id: '9.9', status: 'done' }] })).toEqual({ deny: 'no subtask 9.9' })
  expect(await run($, { action: 'update', updates: [{ id: '1.1', status: 'finished' }] })).toEqual({
    deny: '1.1: status must be one of pending, running, done, failed, skipped',
  })
  expect(await run($, { action: 'update', updates: [] })).toEqual({ deny: 'update needs updates: [{ id, status }]' })
  expect(await run($, { action: 'add', milestone: '7', subtasks: [{ title: 'x', size: 'S' }] })).toEqual({ deny: 'no milestone 7' })
  expect(await run($, { action: 'restart' })).toEqual({ deny: 'action must be plan, update, add or finish' })
  // None of those changed the plan: 1.1 is still pending, so it can start now.
  const mixed = (await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }, { id: '9.9', status: 'done' }] })) as { result?: string }
  expect(mixed.result).toBe('Updated 1.1 running. Not applied: no subtask 9.9.')
})

test('the bar fits its width: S, M, L take 1:2:3, and narrow drops the spaces first', () => {
  const plan = buildPlan(PLAN, 0, null) as Plan
  const width = (items: ReturnType<typeof layoutBar>) =>
    items.reduce((n, it) => n + (it.kind === 'sep' ? it.text.length : it.pieces.reduce((m, p) => m + p.text.length, 0)), 0)
  const wide = layoutBar(plan, 80, 0)
  expect(width(wide)).toBe(80)
  const segs = wide.filter((it) => it.kind === 'seg').map((it) => (it.kind === 'seg' ? it.pieces.reduce((m, p) => m + p.text.length, 0) : 0))
  expect(segs[1]! / segs[0]!).toBeGreaterThan(1.8)
  expect(segs[2]! / segs[0]!).toBeGreaterThan(2.7)
  const narrow = layoutBar(plan, 7, 0)
  expect(width(narrow)).toBe(7)
  expect(narrow.some((it) => it.kind === 'sep' && it.text === ' ◆ ')).toBe(false)
})

test('with fewer cells than subtasks the bar samples the plan and keeps its width', () => {
  const many = { title: 'x', milestones: [{ title: 'm', subtasks: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((title, i) => ({ title, size: i === 7 ? 'L' : 'S' })) }] }
  const plan = applyUpdates(buildPlan(many, 1_000, null) as Plan, [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'done' }], 1_000).plan
  for (const w of [1, 3, 5, 7]) {
    const items = layoutBar(plan, w, 1_000)
    expect(items.every((it) => it.kind === 'seg')).toBe(true)
    expect(items.reduce((n, it) => n + (it.kind === 'seg' ? it.pieces.reduce((m, p) => m + p.text.length, 0) : 0), 0)).toBe(w)
    // In plan order, each subtask once.
    const ids = items.map((it) => (it.kind === 'seg' ? it.id : ''))
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort((a, b) => Number(a.split('.')[1]) - Number(b.split('.')[1]))).toEqual(ids)
  }
  // 10 units in 5 cells of 2: the done 1.1–1.2, then 1.3–1.4, 1.5–1.6, 1.7 with half of 1.8, the rest of 1.8.
  const five = layoutBar(plan, 5, 1_000)
  expect(five.map((it) => (it.kind === 'seg' ? `${it.id}×${it.pieces.reduce((m, p) => m + p.text.length, 0)}` : ''))).toEqual(['1.1×1', '1.3×1', '1.5×1', '1.7×1', '1.8×1'])
  expect(five[0]!.kind === 'seg' && five[0]!.pieces[0]!.color).toBe(MAIN_COLOR)
  expect(layoutBar(plan, 0, 1_000)).toEqual([])
})

test('a sampled bar never hides running or failed work, and its done cells follow the done units', () => {
  const twelve = { title: 'x', milestones: [{ title: 'm', subtasks: Array.from({ length: 12 }, (_, i) => ({ title: `s${i + 1}`, size: 'S' })) }] }
  const plan = buildPlan(twelve, 1_000, null) as Plan
  const shown = (items: ReturnType<typeof layoutBar>) => items.map((it) => (it.kind === 'seg' ? it.id : ''))
  // 1.3 sits between two cells' shares and is outweighed in both; it still gets one.
  let p = applyUpdates(plan, [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'done' }, { id: '1.3', status: 'running' }], 1_000).plan
  expect(shown(layoutBar(p, 5, 1_000))).toEqual(['1.1', '1.3', '1.6', '1.9', '1.11'])
  p = applyUpdates(p, [{ id: '1.3', status: 'failed' }], 2_000).plan
  const failed = layoutBar(p, 5, 2_000).find((it) => it.kind === 'seg' && it.id === '1.3')
  expect(failed?.kind === 'seg' && failed.pieces.map((x) => x.color)).toEqual(['error'])
  // Finishing in order: done cells = done units scaled to the width, rounded.
  for (let k = 0; k <= 12; k++) {
    const done = applyUpdates(plan, Array.from({ length: k }, (_, i) => ({ id: `1.${i + 1}`, status: 'done' })), 1_000).plan
    const cells = layoutBar(done, 5, 1_000).reduce((n, it) => {
      if (it.kind !== 'seg' || done.milestones[0]!.subtasks.find((x) => x.id === it.id)!.status !== 'done') return n
      return n + it.pieces.reduce((m, x) => m + x.text.length, 0)
    }, 0)
    expect(cells).toBe(Math.round((k * 5) / 12))
  }
  // Any mix of sizes and statuses, any width: each subtask at most once, in order, and the width exactly.
  let seed = 7
  const rand = (n: number) => (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n
  const statuses = ['pending', 'running', 'done', 'failed', 'skipped'] as const
  for (let round = 0; round < 300; round++) {
    const n = 2 + rand(20)
    const mixed = buildPlan({ title: 'x', milestones: [{ title: 'm', subtasks: Array.from({ length: n }, (_, i) => ({ title: `s${i}`, size: 'SML'[rand(3)] })) }] }, 1_000, null) as Plan
    const q = applyUpdates(mixed, mixed.milestones[0]!.subtasks.map((x) => ({ id: x.id, status: statuses[rand(5)] })), 1_000).plan
    const w = 1 + rand(n - 1)
    const items = layoutBar(q, w, 1_000)
    const ids = shown(items).map((id) => Number(id.split('.')[1]))
    expect(ids).toEqual([...new Set(ids)].sort((x, y) => x - y))
    expect(items.reduce((m, it) => m + (it.kind === 'seg' ? it.pieces.reduce((k2, x) => k2 + x.text.length, 0) : 0), 0)).toBe(w)
  }
})

test('re-sending a plan with the same titles keeps their progress', () => {
  const first = buildPlan(PLAN, 0, null) as Plan
  first.milestones[0]!.subtasks[0]!.status = 'done'
  const again = buildPlan(
    { ...PLAN, milestones: [...PLAN.milestones, { title: 'Verify', subtasks: [{ title: 'Run it 50 times', size: 'M' }] }] },
    5,
    first,
  ) as Plan
  expect(again.id).toBe(first.id)
  expect(again.milestones[0]!.subtasks[0]!.status).toBe('done')
  expect(again.milestones[2]!.subtasks[0]!.id).toBe('3.1')
})

test('a re-sent plan that renumbers subtasks keeps their tool calls with them', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.2', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'grep -rn sleep tests', tool_use_id: 'race1' })
  // "Add logging" goes in before "Find the race", which becomes 1.3.
  const again = { ...PLAN, milestones: [{ ...PLAN.milestones[0]!, subtasks: [PLAN.milestones[0]!.subtasks[0]!, { title: 'Add logging', size: 'S' }, PLAN.milestones[0]!.subtasks[1]!] }, PLAN.milestones[1]!] }
  expect(String((await run($, again) as { result?: unknown }).result)).toContain('1.3 Find the race (M, running)')

  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: 'row-1.3' })
  expect((await pane.find({ key: 'call-race1' }))?.text).toContain('grep -rn sleep tests')
  await pane.press({ key: 'row-1.2' })
  expect(await pane.find({ key: 'call-race1' })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: 'No tool calls yet' })).toBeDefined()
  await pane.unmount()

  // The pure step: ids no subtask carried are dropped, other plans' are kept.
  const c = { id: 'x', tool: 'Bash', arg: '', res: '', out: [], by: 'main' }
  expect(rekeyCalls({ 'p/1.2': [c], 'p/1.3': [c], 'q/1.2': [c] }, 'p', { '1.2': '1.3' })).toEqual({ 'p/1.3': [c], 'q/1.2': [c] })
})

test('subagents spawned for different running subtasks are each filed under their own', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  engine(on, [
    { id: 'a1', description: '1.1 Loop the test', type: 'Explore' },
    { id: 'a2', description: 'Find the race in checkout', type: 'Explore' },
    { id: 'a3', description: 'Await the mock properly', type: 'general-purpose' },
  ])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }, { id: '1.2', status: 'running' }, { id: '2.1', status: 'running' }] })
  for (const description of ['1.1 Loop the test', 'Find the race in checkout', 'Await the mock properly']) {
    const call = { tool_use_id: `spawn-${description}`, prompt: 'go', description, subagentType: 'Explore', parentModel: 'opus', background: false, fork: false }
    await $.agent.spawn({ ...call, provider: { plugin: 'engine', tier: 'builtin' } } as never)
  }
  // Claude moves on before a1's first call: it stays where it was sent.
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }] })
  await $.tool.call({ tool: 'Bash', command: 'npx jest checkout', tool_use_id: 'a1call', agentId: 'a1' })

  // Each segment is drawn in its own agent's color: a1, a2, a3 in that order.
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  for (const [seg, color] of [['seg-1.1', PALETTE[0]], ['seg-1.2', PALETTE[1]], ['seg-2.1', PALETTE[2]]] as const) {
    expect(colorsOf(await band.find({ key: seg }))).toEqual([color])
  }
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: 'row-1.1' })
  expect(await pane.find({ key: 'call-a1call' })).toBeDefined()
  await pane.unmount()
})

/** The colors a drawn node's text is in. */
function colorsOf(node: unknown): string[] {
  const out = new Set<string>()
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    const { props, children } = n as { props?: { color?: string }; children?: unknown[] }
    if (props?.color) out.add(props.color)
    for (const c of children ?? []) walk(c)
  }
  walk(node)
  return [...out]
}

test('which subtask a subagent is filed under', () => {
  const plan = buildPlan(PLAN, 0, null) as Plan
  const all = applyUpdates(plan, [{ id: '1.1', status: 'running' }, { id: '1.2', status: 'running' }], 10).plan
  expect(hostFor(all, '2.1 Fix it')?.id).toBe('2.1')
  expect(hostFor(all, '[1.1] Loop')?.id).toBe('1.1')
  expect(hostFor(all, 'Look for the race')?.id).toBe('1.2')
  // No word in common, or a version number: the subtask started last.
  expect(hostFor(all, 'Check v1.2.3 notes')?.id).toBe('1.2')
  expect(hostFor(plan, 'anything')?.id).toBe('1.1')
})

test('a subtask marked done without running is not timed, and does not skew the pace', () => {
  const plan = buildPlan(
    { title: 'x', milestones: [{ title: 'm', subtasks: [{ title: 'a', size: 'M' }, { title: 'b', size: 'S' }, { title: 'c', size: 'S' }, { title: 'd', size: 'L' }] }] },
    0,
    null,
  ) as Plan
  let p = applyUpdates(plan, [{ id: '1.1', status: 'running' }], 1_000).plan
  p = applyUpdates(p, [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'done' }, { id: '1.3', status: 'skipped' }], 241_000).plan
  expect(p.milestones[0]!.subtasks[1]!.startedAt).toBeUndefined()
  expect(p.milestones[0]!.subtasks[2]!.startedAt).toBeUndefined()
  expect(unitMs(p)).toBe(120_000)
  expect(timeLeft(p, 241_000)).toBe(360_000)
  // Nothing timed yet: no estimate rather than a wrong one.
  const direct = applyUpdates(plan, [{ id: '1.1', status: 'done' }], 5_000).plan
  expect(timeLeft(direct, 5_000)).toBeUndefined()
})

test('a cleared plan ends: its clock stops and what was open is skipped', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await clock.advance(60_000)
  await $.command.run({ command: 'progress', args: 'clear' } as never)
  await clock.advance(600_000)
  await $.command.run({ command: 'progress', args: '' } as never)
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await pane.find({ type: 'Text', text: /0\/3 done · finished in 1m 00s/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /left/ })).toBeUndefined()
  await pane.unmount()
})

test('repeated titles are matched one to one when a plan is re-sent', () => {
  const twice = {
    title: 'x',
    milestones: [
      { title: 'Build', subtasks: [{ title: 'Run tests', size: 'S' }] },
      { title: 'Ship', subtasks: [{ title: 'Run tests', size: 'S' }] },
    ],
  }
  const first = buildPlan(twice, 0, null) as Plan
  const p = applyUpdates(first, [{ id: '1.1', status: 'running' }], 0).plan
  const done = applyUpdates(p, [{ id: '1.1', status: 'done' }], 30_000).plan
  done.milestones[0]!.subtasks[0]!.agents = ['a1']
  const again = replan(twice, 40_000, done)
  if (typeof again === 'string') throw new Error(again)
  const [build, ship] = again.plan.milestones.map((m) => m.subtasks[0]!)
  expect(build!.status).toBe('done')
  expect(ship!.status).toBe('pending')
  expect(ship!.agents).toEqual([])
  expect(build!.agents).not.toBe(done.milestones[0]!.subtasks[0]!.agents)
  // Milestones swapped: each "Run tests" still keeps its own state.
  const swapped = replan({ ...twice, milestones: [twice.milestones[1]!, twice.milestones[0]!] }, 50_000, done)
  if (typeof swapped === 'string') throw new Error(swapped)
  expect(swapped.plan.milestones.map((m) => `${m.title}:${m.subtasks[0]!.status}`)).toEqual(['Ship:pending', 'Build:done'])
  expect(swapped.moved).toEqual({ '1.1': '2.1', '2.1': '1.1' })
})

test('the overview draws a timeline lane per subtask and subagent, and the latest calls from all of them', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const { opened } = engine(on, [{ id: 'a1', description: '1.2 Find the race', type: 'Explore' }])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await run($, PLAN)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'running' }] })
  await $.tool.call({ tool: 'Bash', command: 'npx jest checkout', tool_use_id: 'early' })
  await clock.advance(30_000)
  await run($, { action: 'update', updates: [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'running' }] })
  await $.agent.spawn({ tool_use_id: 'sp', prompt: 'go', description: '1.2 Find the race', subagentType: 'Explore', parentModel: 'opus', background: false, fork: false, provider: { plugin: 'engine', tier: 'builtin' } } as never)
  await clock.advance(10_000)
  await $.tool.call({ tool: 'Read', file_path: '/repo/tests/checkout.test.ts', tool_use_id: 'late', agentId: 'a1' })

  await $.command.run({ command: 'progress', args: '' } as never)
  expect(opened).toContain('progress')

  for (const surface of ['terminal', 'desktop'] as const) {
    const pane = await $.ui.mount({ ...PANE, surface })
    // Every subtask at once, the subagent under the one it works on.
    for (const key of ['lane-1.1', 'lane-1.2', 'lane-agent-a1', 'lane-2.1']) expect(await pane.find({ key })).toBeDefined()
    expect((await pane.find({ key: 'lane-1.1' }))?.text).toContain('30s')
    // The subagent's lane drops the subtask id it sits under.
    expect((await pane.find({ key: 'lane-agent-a1' }))?.text).toMatch(/^\s*▸ Find the race/)
    // Calls from both subtasks, newest first, each with its subtask id.
    const feed = (await pane.findAll({ type: 'Button' })).filter((b) => b.key?.startsWith('feed-'))
    expect(feed.map((b) => b.key)).toEqual(['feed-late', 'feed-early'])
    expect(feed[0]!.text).toContain('1.2')
    expect(await pane.find({ key: 'row-1.1' })).toBeUndefined()
    await pane.unmount()
  }

  // A call in the feed opens its subtask's details with that call open.
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await pane.press({ key: 'feed-early' })
  expect(await pane.find({ key: 'row-1.1' })).toBeDefined()
  expect(await pane.find({ key: 'call-early' })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: 'second line' })).toBeDefined()
  expect(await pane.find({ key: 'lane-1.1' })).toBeUndefined()
  // The tabs switch back and forth.
  await pane.press({ key: 'tab-overview' })
  expect(await pane.find({ key: 'lane-2.1' })).toBeDefined()
  await pane.press({ key: 'lane-1.2' })
  expect(await pane.find({ type: 'Text', text: /Find the race/ })).toBeDefined()
  expect(await pane.find({ key: 'call-late' })).toBeDefined()
  await pane.unmount()
})

test('the timeline places each run along the plan\'s time', () => {
  const T = 1_000_000
  const plan = buildPlan(PLAN, T, null) as Plan
  let p = applyUpdates(plan, [{ id: '1.1', status: 'running' }], T).plan
  p = applyUpdates(p, [{ id: '1.1', status: 'done' }, { id: '1.2', status: 'running' }], T + 50_000).plan
  p.agents.a1 = { id: 'a1', name: 'Explore', type: 'Explore', colorIndex: 0, status: 'completed', subtaskId: '1.2', startedAt: T + 60_000, endedAt: T + 80_000 }
  p.milestones[0]!.subtasks[1]!.agents = ['a1']
  const tl = layoutTimeline(p, 10, T + 100_000)
  const lane = (key: string) => tl.lanes.find((l) => l.key === key)!
  const cells = (key: string) => lane(key).track.map((x) => x.text).join('')
  expect(tl.lanes.map((l) => l.key)).toEqual(['lane-1.1', 'lane-1.2', 'lane-agent-a1', 'lane-2.1'])
  for (const l of tl.lanes) expect(l.track.reduce((n, x) => n + x.text.length, 0)).toBe(10)
  // The first half, the second half to now, the subagent's 60–80s, nothing yet.
  expect(cells('lane-1.1')).toBe('■■■■■' + TRACK.repeat(5))
  expect(cells('lane-1.2')).toBe(TRACK.repeat(5) + '■■■■■')
  expect(cells('lane-agent-a1')).toBe(TRACK.repeat(6) + '■■' + TRACK.repeat(2))
  expect(cells('lane-2.1')).toBe(TRACK.repeat(10))
  expect(lane('lane-1.1').track[0]!.color).toBe(MAIN_COLOR)
  expect(lane('lane-agent-a1').track[1]!.color).toBe(PALETTE[0])
  expect(lane('lane-1.2').track[1]!.color).toBe(PALETTE[0])
  expect(lane('lane-1.1').time).toBe('50s')
  expect(lane('lane-agent-a1').time).toBe('20s')

  // Calls of other plans stay out; untimed ones sort after timed ones.
  const c = (id: string, at?: number) => ({ id, tool: 'Bash', arg: '', res: '', out: [], by: 'main', ...(at ? { at } : {}) })
  const all = { 'p/1.1': [c('old'), c('a', 10)], 'p/1.2': [c('b', 20)], 'q/1.1': [c('x', 99)] }
  expect(planCalls(all, 'p').map((f) => `${f.subtaskId}:${f.call.id}`)).toEqual(['1.2:b', '1.1:a', '1.1:old'])
})

test('done stays in the color of who did it, also once the plan is finished', () => {
  const plan = buildPlan(PLAN, 1_000, null) as Plan
  const running = applyUpdates(plan, [{ id: '1.1', status: 'running' }], 1_000).plan
  const one = applyUpdates(running, [{ id: '1.1', status: 'done' }], 31_000).plan
  const seg = (items: ReturnType<typeof layoutBar>, id: string) => items.find((it) => it.kind === 'seg' && it.id === id)
  const colors = (items: ReturnType<typeof layoutBar>, id: string) => {
    const s = seg(items, id)
    return s?.kind === 'seg' ? [...new Set(s.pieces.map((p) => p.color))] : []
  }
  expect(colors(layoutBar(one, 40, 31_000), '1.1')).toEqual([MAIN_COLOR])
  // Finished: Claude's work stays orange, a subagent's in its color, not dimmed; skipped keeps its dots.
  one.agents.a1 = { id: 'a1', name: 'Fix', type: 'general-purpose', colorIndex: 0, status: 'completed', subtaskId: '2.1', startedAt: 32_000, endedAt: 60_000 }
  one.milestones[1]!.subtasks[0]!.agents = ['a1']
  const over = applyUpdates(one, [{ id: '1.2', status: 'skipped' }, { id: '2.1', status: 'done' }], 61_000).plan
  expect(over.finishedAt).toBe(61_000)
  const bar = layoutBar(over, 40, 61_000)
  expect(colors(bar, '1.1')).toEqual([MAIN_COLOR])
  expect(colors(bar, '2.1')).toEqual([PALETTE[0]])
  const done = seg(bar, '2.1')
  expect(done?.kind === 'seg' && done.pieces.every((p) => !p.dim && /^■+$/.test(p.text))).toBe(true)
  const skipped = seg(bar, '1.2')
  expect(skipped?.kind === 'seg' && skipped.pieces[0]!.color === GREY && skipped.pieces[0]!.text.startsWith(SKIPPED_BLOCK)).toBe(true)
})
