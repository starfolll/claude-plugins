import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRun, Board, Calls, Plan, Subtask, Tab, View } from '../types'
import {
  GREY,
  MAIN_COLOR,
  PAST_LIMIT,
  SIZE_WORD,
  UNITS,
  activeSubtask,
  addCall,
  addSubtasks,
  agentColor,
  allSubtasks,
  applyAgentAction,
  applyUpdates,
  argOf,
  counts,
  endCall,
  findSubtask,
  finishPlan,
  fit,
  fmtClock,
  fmtDuration,
  glyphOf,
  hostFor,
  layoutBar,
  layoutTimeline,
  nextHint,
  planCalls,
  planText,
  rekeyCalls,
  replan,
  resultOf,
  retire,
  rowTime,
  statsLine,
  subtaskPieces,
  unitMs,
  whoColor,
} from './model'
import type { UpdateInput } from './model'

const PANE = 'progress'
const TOOL = 'mcp__progress__progress'

// Change a shape tag when the stored value's fields change: the new code then
// starts from the initial value instead of reading what the old code wrote.
const board = atom({ plugin: 'progress', key: 'board' } as const, { current: null, past: [] } as Board, { shape: 'board-1' })
const calls = atom({ plugin: 'progress', key: 'calls' } as const, {} as Calls, { shape: 'calls-1' })
const view = atom({ plugin: 'progress', key: 'view' } as const, { selected: '', openCall: '', isPaneOpen: false } as View)
const tick = atom({ plugin: 'progress', key: 'now' } as const, 0)

type $ = EngineInterface

/** The plan is kept with the conversation, so `--resume` brings it back. */
const saveBoard = ($: $, change: (b: Board) => Board) => update($, board, change, { lasts: 'transcript' })

const DESCRIPTION = `Shows the user a progress bar of your work, drawn above the prompt: milestones (phases) holding subtasks. Clicking it opens a pane with each subtask's details and the tool calls made under it.

When: work with about 3 or more distinct steps, or that uses subagents. Skip it for questions and one-step changes.

How:
1. action "plan", before you start: a short title and milestones, each with subtasks. Give every subtask a size, S, M or L, for its expected effort: it sets the segment's width. The answer gives IDs ("1.1", "1.2", "2.1", ...).
2. action "update", as you go: set a subtask "running" when you start it and "done", "failed" or "skipped" when it ends (a short note for failed or skipped). Several updates fit in one call: finish one and start the next together.
3. action "add" when the work grows: subtasks for an existing milestone ("milestone": "2"), or a new milestone ("title" and "subtasks").
4. action "finish" to stop early: what has not ended is marked skipped.

Tool calls you and your subagents make are filed under the running subtask by themselves. A plan carries over the user's follow-up messages; for a new task send a new plan. Sending a plan again with the same subtask titles keeps their progress. When you send subagents for different subtasks, start each Agent description with its subtask id ("2.1 Review the model"), so each is filed under its own. A subagent with several steps of its own may send its own plan: it shows inside its segment.`

const SUBTASK_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'A few words, e.g. "Wire into routes"' },
    size: { type: 'string', enum: ['S', 'M', 'L'], description: 'Expected effort' },
    description: { type: 'string', description: 'One sentence on what it involves (optional)' },
  },
  required: ['title', 'size'],
}

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['plan', 'update', 'add', 'finish'] },
    title: { type: 'string', description: 'plan: the task in a few words. add: a new milestone\'s title' },
    milestones: {
      type: 'array',
      description: 'plan: the milestones in order',
      items: {
        type: 'object',
        properties: { title: { type: 'string' }, subtasks: { type: 'array', items: SUBTASK_SCHEMA } },
        required: ['title', 'subtasks'],
      },
    },
    updates: {
      type: 'array',
      description: 'update: status changes',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'A subtask id, e.g. "2.1"' },
          status: { type: 'string', enum: ['running', 'done', 'failed', 'skipped', 'pending'] },
          note: { type: 'string', description: 'Why, for failed or skipped' },
        },
        required: ['id', 'status'],
      },
    },
    milestone: { type: 'string', description: 'add: the milestone id to add to, e.g. "2"; leave out to add a new milestone' },
    subtasks: { type: 'array', description: 'add: the subtasks to add', items: SUBTASK_SCHEMA },
    note: { type: 'string', description: 'finish: why it stopped early' },
  },
  required: ['action'],
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/**
 * Files a subagent under its subtask (see hostFor) when it is spawned, or at
 * its first tool call for one no spawn hook saw.
 */
async function attachAgent($: $, agentId: string, now: number): Promise<AgentRun | undefined> {
  const b = await read($, board)
  const plan = b.current
  if (!plan || plan.finishedAt) return undefined
  if (plan.agents[agentId]) return plan.agents[agentId]
  // The engine's own forks (compaction, memory) carry ids no list names.
  const info = (await $.agent.list()).find((a) => a.id === agentId)
  if (!info) return undefined
  const saved = await saveBoard($, (bd) => {
    const p = bd.current
    if (!p || p.finishedAt || p.agents[agentId]) return bd
    const host = hostFor(p, info.description, info.parentId ? p.agents[info.parentId] : undefined)
    if (!host) return bd
    const next = clone(p)
    const s = findSubtask(next, host.id)!
    if (s.status === 'pending') {
      s.status = 'running'
      s.startedAt = now
    }
    s.agents = [...s.agents, agentId]
    next.agents[agentId] = {
      id: agentId,
      name: info.description || info.type,
      type: info.type,
      colorIndex: Object.keys(next.agents).length,
      status: 'running',
      subtaskId: s.id,
      startedAt: now,
    }
    return { ...bd, current: next }
  })
  return saved.current?.agents[agentId]
}

/** How many of the latest tool calls the overview lists. */
const FEED_LIMIT = 10

const tabOf = (v: View): Tab => v.tab ?? 'subtask'

async function openPane($: $, tab: Tab, selected?: string): Promise<void> {
  await update($, view, (v) => ({ ...v, tab, ...(selected ? { selected, openCall: '' } : {}) }))
  const r = await $.ui.open({ id: PANE, title: 'Progress' })
  // Marked open only once the pane is up, so the bar's redraw finds it showing and steps aside.
  await update($, view, (v) => ({ ...v, isPaneOpen: r.isPlaced }))
}

/** Whether the pane is open and in front: the engine is asked, so a stale flag never hides the bar for good. */
async function isPaneShown($: $): Promise<boolean> {
  return (await $.ui.panes()).some((p) => p.id === PANE && p.isShown)
}

/** Clears the bar: the current plan ends and joins the earlier ones. */
const putAway = (bd: Board, now: number): Board => ({
  current: null,
  past: bd.current ? [retire(bd.current, now, 'Cleared'), ...bd.past].slice(0, PAST_LIMIT) : bd.past,
})

function defaultSelection(plan: Plan): string {
  const subs = allSubtasks(plan)
  return (activeSubtask(plan) ?? [...subs].reverse().find((s) => s.status !== 'pending') ?? subs[0])?.id ?? ''
}

// A plugin tool's result is the text the model reads: a string, never an object.
type ToolAnswer = { result: string } | { deny: string }
const answer = (text: string): ToolAnswer => ({ result: text })

async function runMainAction($: $, input: Record<string, unknown>, now: number): Promise<ToolAnswer> {
  const action = input.action
  let message = ''
  let error = ''
  if (action === 'plan') {
    let carried: { planId: string; moved: Record<string, string> } | undefined
    await saveBoard($, (bd) => {
      const r = replan(input, now, bd.current)
      if (typeof r === 'string') {
        error = r
        return bd
      }
      error = ''
      const made = r.plan
      message = planText(made)
      carried = bd.current && bd.current.id === made.id ? { planId: made.id, moved: r.moved } : undefined
      const replaced = bd.current && bd.current.id !== made.id ? [retire(bd.current, now, 'Replaced by a new plan')] : []
      return { current: made, past: [...replaced, ...bd.past].slice(0, PAST_LIMIT) }
    })
    if (carried) {
      const { planId, moved } = carried
      await update($, calls, (c) => rekeyCalls(c, planId, moved))
    }
    if (!error) await update($, view, (v) => ({ ...v, selected: '', openCall: '' }))
  } else if (action === 'update' || action === 'add' || action === 'finish') {
    await saveBoard($, (bd) => {
      const plan = bd.current
      if (!plan) {
        error = 'There is no plan yet: send action "plan" first.'
        return bd
      }
      error = ''
      if (action === 'update') {
        const updates = Array.isArray(input.updates) ? (input.updates as UpdateInput[]) : []
        const r = applyUpdates(plan, updates, now)
        if (r.done.length === 0) {
          error = r.errors.join('; ') || 'update needs updates: [{ id, status }]'
          return bd
        }
        message = `Updated ${r.done.join(', ')}.${r.errors.length ? ` Not applied: ${r.errors.join('; ')}.` : ''}${nextHint(r.plan)}`
        return { ...bd, current: r.plan }
      }
      if (action === 'add') {
        const r = addSubtasks(plan, input, now)
        if (typeof r === 'string') {
          error = r
          return bd
        }
        message = planText(r)
        return { ...bd, current: r }
      }
      message = 'Plan finished.'
      return { ...bd, current: finishPlan(plan, now, typeof input.note === 'string' ? input.note : '') }
    })
  } else {
    error = 'action must be plan, update, add or finish'
  }
  return error ? { deny: error } : answer(message)
}

async function runAgentAction($: $, agentId: string, input: Record<string, unknown>, now: number): Promise<ToolAnswer> {
  const agent = await attachAgent($, agentId, now)
  if (!agent) return answer('Noted. Nothing is shown: the main conversation has no plan running.')
  let message = ''
  let error = ''
  await saveBoard($, (bd) => {
    const current = bd.current?.agents[agentId]
    if (!bd.current || !current) {
      error = 'The plan this agent belonged to has ended.'
      return bd
    }
    const r = applyAgentAction(current, input, now)
    if (typeof r === 'string') {
      error = r
      return bd
    }
    error = ''
    message = r.message
    return { ...bd, current: { ...bd.current, agents: { ...bd.current.agents, [agentId]: r.agent } } }
  })
  return error ? { deny: error } : answer(message)
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'progress',
      description: 'Open the progress pane on its overview; "/progress clear" hides the bar',
      argumentHint: '[clear]',
    })
    await $.tool.register({
      name: 'progress',
      title: 'Progress',
      description: DESCRIPTION,
      inputSchema: INPUT_SCHEMA,
      isDeferred: false,
      searchHint: 'progress bar plan milestones subtasks',
    })
    // Keeps elapsed time and running fills moving while something runs.
    $.clock.every(2000, () => {
      void (async () => {
        const b = await read($, board)
        const p = b.current
        if (!p || p.finishedAt) return
        const busy = allSubtasks(p).some((s) => s.status === 'running') || Object.values(p.agents).some((a) => a.status === 'running')
        if (busy) {
          const now = await $.clock.now()
          await update($, tick, () => now)
        }
      })().catch(() => {})
    })
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      const now = await $.clock.now()
      await saveBoard($, (bd) => putAway(bd, now))
      await update($, calls, () => ({}))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const now = await $.clock.now()
    return e.agentId ? runAgentAction($, e.agentId, input, now) : runMainAction($, input, now)
  })

  // Files each tool call under the subtask that is running in its loop.
  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)
    if (tool === TOOL || tool === 'progress') return next(e)
    const b = await read($, board)
    const plan = b.current
    if (!plan || plan.finishedAt) return next(e)
    const now = await $.clock.now()
    let by = 'main'
    let subtaskId: string | undefined
    if (e.agentId) {
      const agent = await attachAgent($, e.agentId, now)
      if (!agent) return next(e)
      by = agent.id
      subtaskId = agent.subtaskId
    } else {
      subtaskId = activeSubtask(plan)?.id
    }
    if (!subtaskId) return next(e)
    const key = `${plan.id}/${subtaskId}`
    const id = e.tool_use_id ?? `${tool}-${now}`
    await update($, calls, (c) =>
      addCall(c, key, { id, tool, arg: argOf(e as unknown as Record<string, unknown>), res: 'running…', out: [], by, isRunning: true, at: now }),
    )
    const r = await next(e)
    await update($, calls, (c) => endCall(c, key, id, resultOf(tool, r as { deny?: string; text?: string; isError?: true })))
    return r
  }).catch(($, e, next) => next(e))

  // A subagent is filed when it starts, while the subtask it was sent for is
  // known, even if its first tool call comes after Claude has moved on.
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    if (r.agentId) await attachAgent($, r.agentId, await $.clock.now())
    return r
  }).catch(($, e, next) => next(e))

  // A subagent's report, kept for the pane; what the parent gets is unchanged.
  on('agent.report', async ($, e, next) => {
    const r = await next(e)
    const now = await $.clock.now()
    await saveBoard($, (bd) => {
      const a = bd.current?.agents[e.agentId]
      if (!bd.current || !a) return bd
      const done: AgentRun = { ...a, status: e.status, report: e.text.replace(/\s+/g, ' ').trim().slice(0, 600), endedAt: now }
      return { ...bd, current: { ...bd.current, agents: { ...bd.current.agents, [e.agentId]: done } } }
    })
    return r
  }).catch(($, e, next) => next(e))

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) await update($, view, (v) => ({ ...v, isPaneOpen: false }))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'progress' }, async ($, e) => {
    if (e.args.trim() === 'clear') {
      const now = await $.clock.now()
      await saveBoard($, (bd) => putAway(bd, now))
      await update($, view, (v) => ({ ...v, isPaneOpen: false }))
      await $.ui.close({ id: PANE })
      return { text: 'Progress bar cleared.' }
    }
    const b = await read($, board)
    const plan = b.current ?? b.past[0]
    if (!plan) return { text: 'No plan yet. Claude makes one for work with about 3 or more steps.' }
    const v = await read($, view)
    await openPane($, 'overview', v.selected && findSubtask(plan, v.selected) ? v.selected : defaultSelection(plan))
    return { text: 'Progress pane opened.' }
  })

  // The band: the bar alone, hidden while the pane shows the plan in full.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const b = await read($, board)
    const plan = b.current
    if (!plan) return next(e)
    // Read before the pane check, so the tick (every 2s while work runs) also
    // redraws a hidden bar and brings it back if the pane went away unheard.
    await read($, tick)
    const v = await read($, view)
    if (v.isPaneOpen && (await isPaneShown($))) return next(e)
    const now = await $.clock.now()
    const { Box, Text, Button } = $.ui.resolve(e)
    const items = layoutBar(plan, Math.max(8, e.props.bodyColumns - 1), now)
    return (
      <Box flexDirection="row">
        {items.map((it) => {
          if (it.kind === 'sep') return <Text color={GREY}>{it.text}</Text>
          const s = findSubtask(plan, it.id)
          return (
            <Button key={`seg-${it.id}`} plain label={`${it.id} ${s?.title ?? ''}: ${s?.status ?? ''}`} onPress={() => openPane($, 'subtask', it.id)}>
              {it.pieces.map((p) => (
                <Text color={p.color} dimColor={p.dim}>
                  {p.text}
                </Text>
              ))}
            </Button>
          )
        })}
      </Box>
    )
  })

  // The pane: the plan's tree, then the selected subtask's details.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const b = await read($, board)
    const v = await read($, view)
    const allCalls = await read($, calls)
    await read($, tick)
    const now = await $.clock.now()
    const plan = b.current ?? b.past[0]
    if (!plan) return <Text dimColor>No plan yet. Claude makes one for work with about 3 or more steps.</Text>
    const W = Math.max(30, e.props.bodyColumns)
    const agents = Object.values(plan.agents)
    const sel = findSubtask(plan, v.selected) ?? findSubtask(plan, defaultSelection(plan))
    const tab = tabOf(v)
    const pick = (id: string) => update($, view, (x) => ({ ...x, selected: id, openCall: '' }))
    /** Shows one subtask's details, with one of its tool calls open. */
    const showSubtask = (id: string, openCall = '') => update($, view, (x) => ({ ...x, tab: 'subtask' as const, selected: id, openCall }))
    const whoOf = (by: string) => (by === 'main' ? MAIN_COLOR : plan.agents[by] ? agentColor(plan.agents[by]!) : GREY)

    const tabButton = (t: Tab, label: string) => (
      <Button key={`tab-${t}`} plain label={label} onPress={() => update($, view, (x) => ({ ...x, tab: t }))}>
        <Text bold={tab === t} underline={tab === t} dimColor={tab !== t}>
          {label}
        </Text>
      </Button>
    )

    // The overview: every subtask's execution at once. A timeline lane per
    // subtask and subagent across the plan's time, then the latest tool calls
    // from all of them. A click on either opens that subtask's details.
    const overview = () => {
      const timeW = 7
      const avail = W - 2 - 1 - 1 - timeW
      const labelW = Math.min(26, Math.max(8, Math.round(avail * 0.4)))
      const trackW = Math.max(4, avail - labelW)
      const tl = layoutTimeline(plan, trackW, now)
      const from = fmtClock(tl.start)
      const to = plan.finishedAt ? fmtClock(tl.end) : 'now'
      const axis = trackW >= from.length + to.length + 1 ? from + to.padStart(trackW - from.length) : fit(from, trackW)
      const feed = planCalls(allCalls, plan.id)
      const resW = Math.min(16, Math.max(6, Math.floor(W / 5)))
      const argW = Math.max(6, W - 2 - 5 - 7 - 1 - resW)
      return (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column" mono>
            <Text>
              <Text bold>{fit('Timeline', 2 + labelW)}</Text>
              <Text dimColor> {axis}</Text>
            </Text>
            {tl.lanes.map((l) => (
              <Button key={l.key} plain label={`${l.label}: ${l.status}`} onPress={() => showSubtask(l.subtaskId)}>
                {l.isAgent ? <Text>{'  '}</Text> : null}
                <Text color={l.color}>{glyphOf(l.status)} </Text>
                <Text dimColor={l.status === 'pending' || l.status === 'skipped'}>{fit(l.label, l.isAgent ? labelW - 2 : labelW)} </Text>
                {l.track.map((p) => (
                  <Text color={p.color} dimColor={p.dim}>
                    {p.text}
                  </Text>
                ))}
                <Text dimColor> {l.time.padStart(timeW)}</Text>
              </Button>
            ))}
          </Box>
          <Box flexDirection="column">
            <Text dimColor>
              {feed.length === 0 ? 'No tool calls yet' : feed.length > FEED_LIMIT ? `Latest tool calls · ${FEED_LIMIT} of ${feed.length}` : `Tool calls · ${feed.length}`}
            </Text>
            {feed.slice(0, FEED_LIMIT).map(({ call: c, subtaskId }) => (
              <Button key={`feed-${c.id}`} plain label={`${subtaskId} ${c.tool} ${c.arg}`} onPress={() => showSubtask(subtaskId, c.id)}>
                <Text color={whoOf(c.by)}>■ </Text>
                <Text dimColor>{fit(subtaskId, 4)} </Text>
                <Text bold>{fit(c.tool, 6)} </Text>
                <Text>{fit(c.arg, argW)} </Text>
                <Text color={c.isError ? 'error' : undefined} dimColor={!c.isError}>
                  {fit(c.res, resW)}
                </Text>
              </Button>
            ))}
          </Box>
        </Box>
      )
    }

    // A row: "› ✓ title…   M ■■■■■■■■     1m 05s"
    const miniW = W >= 48 ? 12 : 0
    const timeW = 8
    const titleW = Math.max(6, W - 2 - 2 - 2 - (miniW ? miniW + 1 : 0) - timeW - 1)
    const row = (s: Subtask) => {
      const isSel = sel?.id === s.id
      const color = whoColor(plan, s)
      const time = rowTime(plan, s, now)
      const mini = miniW ? subtaskPieces(plan, s, UNITS[s.size] * 4, now) : []
      const pad = miniW ? miniW - UNITS[s.size] * 4 : 0
      return (
        <Button key={`row-${s.id}`} plain label={`${s.id} ${s.title}: ${s.status}`} onPress={() => pick(s.id)}>
          <Text bold={isSel}>{isSel ? '› ' : '  '}</Text>
          <Text color={color}>{glyphOf(s.status)} </Text>
          <Text bold={isSel} dimColor={s.status === 'pending' || s.status === 'skipped'}>
            {fit(s.title, titleW)}
          </Text>
          <Text dimColor> {s.size} </Text>
          {mini.map((p) => (
            <Text color={p.color} dimColor={p.dim}>
              {p.text}
            </Text>
          ))}
          <Text>{' '.repeat(pad)}</Text>
          <Text dimColor>{time.padStart(timeW)}</Text>
        </Button>
      )
    }

    const details = (s: Subtask) => {
      const list = allCalls[`${plan.id}/${s.id}`] ?? []
      const ranFor = s.startedAt ? fmtDuration((s.endedAt ?? now) - s.startedAt) : ''
      const est = fmtDuration(UNITS[s.size] * unitMs(plan))
      const timing = !s.startedAt
        ? s.endedAt
          ? `${s.status} at ${fmtClock(s.endedAt)}${s.status === 'done' ? ' · not timed: never marked running' : ''}`
          : `not started · estimate ~${est}`
        : s.endedAt
          ? `started ${fmtClock(s.startedAt)} · took ${ranFor}`
          : `started ${fmtClock(s.startedAt)} · ${ranFor} so far · estimate ~${est}`
      const runs = s.agents.map((id) => plan.agents[id]).filter((a): a is AgentRun => !!a)
      return (
        <Box flexDirection="column" gap={1} marginTop={1}>
          <Text dimColor>{'─'.repeat(W)}</Text>
          <Box flexDirection="column">
            <Text bold>{s.title}</Text>
            <Text dimColor>
              {s.id} · {s.size} {SIZE_WORD[s.size]} · {s.status} · {timing}
            </Text>
          </Box>
          {s.description ? <Text>{s.description}</Text> : null}
          {s.note ? <Text color={s.status === 'failed' ? 'error' : undefined}>{s.note}</Text> : null}
          {runs.map((a) => (
            <Box flexDirection="column">
              <Text>
                <Text color={agentColor(a)}>■ </Text>
                <Text bold>{a.name}</Text>
                <Text dimColor>
                  {' '}
                  · {a.type} · {a.status}
                  {a.endedAt ? ` · ${fmtDuration(a.endedAt - a.startedAt)}` : ''}
                </Text>
              </Text>
              {(a.steps ?? []).map((st) => (
                <Text dimColor={st.status === 'pending'}>
                  {'  '}
                  <Text color={st.status === 'failed' ? 'error' : agentColor(a)}>{glyphOf(st.status)}</Text> {st.title}
                </Text>
              ))}
              {a.report ? <Text dimColor>{a.report}</Text> : null}
            </Box>
          ))}
          <Box flexDirection="column">
            <Text dimColor>{list.length ? `Tool calls · ${list.length}` : 'No tool calls yet'}</Text>
            {list.map((c) => {
              const isOpen = v.openCall === c.id
              const who = whoOf(c.by)
              const resW = Math.min(18, Math.max(6, Math.floor(W / 4)))
              const argW = Math.max(6, W - 2 - 2 - 7 - resW - 2)
              return (
                <Box flexDirection="column">
                  <Button
                    key={`call-${c.id}`}
                    plain
                    label={`${c.tool} ${c.arg}`}
                    onPress={() => update($, view, (x) => ({ ...x, openCall: isOpen ? '' : c.id }))}
                  >
                    <Text dimColor>{isOpen ? '▾ ' : '▸ '}</Text>
                    <Text color={who}>■ </Text>
                    <Text bold>{fit(c.tool, 6)} </Text>
                    <Text>{fit(c.arg, argW)} </Text>
                    <Text color={c.isError ? 'error' : undefined} dimColor={!c.isError}>
                      {fit(c.res, resW)}
                    </Text>
                  </Button>
                  {isOpen ? (
                    <Box flexDirection="column" paddingLeft={4}>
                      {c.arg ? <Text dimColor>{c.arg}</Text> : null}
                      {c.out.map((line) => (
                        <Text color={line.startsWith('+') ? 'diffAdded' : line.startsWith('-') ? 'diffRemoved' : undefined} dimColor={!/^[+-]/.test(line)}>
                          {line}
                        </Text>
                      ))}
                    </Box>
                  ) : null}
                </Box>
              )
            })}
          </Box>
        </Box>
      )
    }

    const { done, total } = counts(plan)
    const past = b.past.filter((p) => p.id !== plan.id)
    return (
      <Box flexDirection="column">
        <Box flexDirection="column" marginBottom={1}>
          <Text bold>{plan.title}</Text>
          <Text dimColor>
            {statsLine(plan, now)}
            {!b.current ? ' · last plan' : ''}
          </Text>
          {agents.length > 0 ? (
            <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
              <Text>
                <Text color={MAIN_COLOR}>■</Text> Claude
              </Text>
              {agents.map((a) => (
                <Text>
                  <Text color={agentColor(a)}>■</Text> {a.name}
                </Text>
              ))}
            </Box>
          ) : null}
        </Box>
        <Box flexDirection="row" columnGap={2} marginBottom={1}>
          {tabButton('overview', 'Overview')}
          {tabButton('subtask', 'Subtasks')}
        </Box>
        <Box flexDirection="column" overflowY="scroll">
          {tab === 'overview' ? overview() : null}
          {tab === 'subtask'
            ? plan.milestones.map((m) => {
                const n = m.subtasks.filter((s) => s.status === 'done').length
                const state = n === m.subtasks.length ? 'done' : m.subtasks.some((s) => s.status !== 'pending') ? `${n} of ${m.subtasks.length}` : ''
                return (
                  <Box flexDirection="column">
                    <Text>
                      <Text color={GREY}>◆ </Text>
                      <Text bold>{fit(`${m.id} ${m.title}`, W - 2 - state.length - 1)}</Text> <Text dimColor>{state}</Text>
                    </Text>
                    {m.subtasks.map(row)}
                  </Box>
                )
              })
            : null}
          {tab === 'subtask' && sel ? details(sel) : null}
          {past.length > 0 ? (
            <Box flexDirection="column" marginTop={1}>
              <Text dimColor>{'─'.repeat(W)}</Text>
              <Text dimColor>Earlier plans</Text>
              {past.map((p) => {
                const c = counts(p)
                return (
                  <Text dimColor>
                    {c.done === c.total ? '✓' : '–'} {fit(p.title, Math.max(6, W - 24))} {c.done}/{c.total} · {fmtDuration(elapsed(p))}
                  </Text>
                )
              })}
            </Box>
          ) : null}
          {done === total && plan.finishedAt && b.current ? <Text dimColor>/progress clear hides the bar.</Text> : null}
        </Box>
      </Box>
    )
  })
}

function elapsed(p: Plan): number {
  return (p.finishedAt ?? p.startedAt) - p.startedAt
}
