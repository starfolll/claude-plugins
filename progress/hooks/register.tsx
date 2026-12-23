import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ToolCallInput } from 'claude-code'

import type { AgentRun, Board, Calls, Tab, View } from '../types'
import { desktopBar, desktopPane } from './desktop'
import { NO_PLAN } from './draw'
import type { PaneActions } from './draw'
import {
  PAST_LIMIT,
  activeSubtask,
  addCall,
  addSubtasks,
  allSubtasks,
  applyAgentAction,
  applyUpdates,
  argOf,
  defaultSelection,
  endCall,
  planMarkdown,
  findSubtask,
  finishPlan,
  hostFor,
  nextHint,
  planText,
  rekeyCalls,
  replan,
  resultOf,
  retire,
  statusText,
} from './model'
import type { UpdateInput } from './model'
import { terminalBar, terminalPane } from './terminal'

// The pane's id and the tool's full name. A hook's matcher spells each out as
// text, not by these names: the plugin directory reads a matcher only as written.
const PANE = 'progress'
const TOOL = 'mcp__progress__progress'

// Change a shape tag when the stored value's fields change: the new code then
// starts from the initial value instead of reading what the old code wrote.
const board = atom({ plugin: 'progress', key: 'board' } as const, { current: null, past: [] } as Board, { shape: 'board-1' })
const calls = atom({ plugin: 'progress', key: 'calls' } as const, {} as Calls, { shape: 'calls-1' })
const view = atom({ plugin: 'progress', key: 'view' } as const, { selected: '', openCall: '', isPaneOpen: false } as View)
const tick = atom({ plugin: 'progress', key: 'now' } as const, 0)

type Engine = EngineInterface

/** The plan is kept with the conversation, so `--resume` brings it back. */
async function saveBoard($: Engine, change: (b: Board) => Board): Promise<Board> {
  return update($, board, change, { lasts: 'transcript' })
}

const DESCRIPTION = `Shows the user a progress bar of your work, drawn above the prompt: milestones (phases) holding subtasks. Clicking it opens a pane with each subtask's details and the tool calls made under it.

When: work with about 3 or more distinct steps, or that uses subagents. Skip it for questions and one-step changes.

How:
1. action "plan", before you start: a short title and milestones, each with subtasks. Give every subtask a size, S, M or L, for its expected effort: it sets the segment's width. The answer gives IDs ("1.1", "1.2", "2.1", ...).
2. action "update", as you go: mark a subtask "running" when you start it and "done", "failed" or "skipped" when it ends (a short note for failed or skipped). Several updates fit in one call: finish one and start the next together.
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
async function attachAgent($: Engine, agentId: string, now: number): Promise<AgentRun | undefined> {
  const b = await read($, board)
  const plan = b.current
  if (!plan || plan.finishedAt) return undefined
  if (plan.agents[agentId]) return plan.agents[agentId]
  // The engine's own forks (compaction, memory) carry ids no list names.
  const agents = await $.agent.list()
  const info = agents.find((a) => a.id === agentId)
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

/** The view back on the current plan, whichever earlier one was open. */
const onCurrent = ({ plan: _, ...v }: View): View => v
/** The view with the bar shown again. */
const withBar = ({ isBarHidden: _, ...v }: View): View => v

const HELP = `/progress opens the pane on its overview. With a word after it:
- subtasks: open the pane on the subtasks
- 2.1: open the pane at that subtask
- last: open the plan before this one; 2, 3 and so on: the ones before that; current: back to this one
- status: the plan as text, here in the chat
- hide: hide the bar while the plan goes on; show: bring it back
- close: close the pane
- save: write the plan, with its timings and tool calls, to progress-plan.md in the working folder
- clear: end the plan and hide its bar
- forget: drop the earlier plans and their tool calls
- help: this list`

/** The words `/progress` takes, beside a subtask's id and an earlier plan's number. */
const WORDS = ['', 'overview', 'current', 'subtasks', 'subtask', 'status', 'last', 'hide', 'show', 'close', 'save', 'clear', 'forget']

// Opened from the bar or the command, the pane shows the current plan.
async function openPane($: Engine, tab: Tab, selected?: string): Promise<void> {
  await update($, view, (v) => ({ ...onCurrent(v), tab, ...(selected ? { selected, openCall: '' } : {}) }))
  const r = await $.ui.open({ id: PANE, title: 'Progress' })
  // Marked open only once the pane is up, so the bar's redraw finds it showing and steps aside.
  await update($, view, (v) => ({ ...v, isPaneOpen: r.isPlaced }))
}

/** Whether the pane is open and in front: the engine is asked, so a stale flag never hides the bar for good. */
async function isPaneShown($: Engine): Promise<boolean> {
  const panes = await $.ui.panes()
  return panes.some((p) => p.id === PANE && p.isShown)
}

/** Clears the bar: the current plan ends and joins the earlier ones. */
const putAway = (bd: Board, now: number): Board => ({
  current: null,
  past: bd.current ? [retire(bd.current, now, 'Cleared'), ...bd.past].slice(0, PAST_LIMIT) : bd.past,
})

// A plugin tool's result is the text the model reads: a string, never an object.
type ToolAnswer = { result: string } | { deny: string }
const answer = (text: string): ToolAnswer => ({ result: text })

async function runMainAction($: Engine, input: Record<string, unknown>, now: number): Promise<ToolAnswer> {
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
    // A new plan is shown: its bar comes back, and the pane leaves an earlier plan.
    if (!error) await update($, view, (v) => ({ ...withBar(onCurrent(v)), selected: '', openCall: '' }))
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
        const refused = r.errors.length ? ` Not applied: ${r.errors.join('; ')}.` : ''
        message = ['Updated ', r.done.join(', '), '.', refused, nextHint(r.plan)].join('')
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

async function runAgentAction($: Engine, agentId: string, input: Record<string, unknown>, now: number): Promise<ToolAnswer> {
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

/** Moves the clock the drawings read, while a subtask or a subagent runs. */
async function keepTime($: Engine): Promise<void> {
  const b = await read($, board)
  const p = b.current
  if (!p || p.finishedAt) return
  const busy = allSubtasks(p).some((s) => s.status === 'running') || Object.values(p.agents).some((a) => a.status === 'running')
  if (!busy) return
  const now = await $.clock.now()
  await update($, tick, () => now)
}

/** What `/progress save` writes: one file of this name in the working folder, written over each time. */
const PLAN_FILE = 'progress-plan.md'

/** A tool call's own fields, as the plan's logic reads them. */
function fieldsOf(call: object): Record<string, unknown> {
  return call as Record<string, unknown>
}

/** A tool call's result, as far as the pane shows it. */
function shownOf(result: object): { deny?: string; text?: string; isError?: true } {
  return result as { deny?: string; text?: string; isError?: true }
}

/** The body of the plugin's own tool: the plan or update the model sent, answered with text. */
async function runTool($: Engine, call: ToolCallInput): Promise<ToolAnswer> {
  const input = fieldsOf(call)
  const now = await $.clock.now()
  if (call.agentId) return runAgentAction($, call.agentId, input, now)
  return runMainAction($, input, now)
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'progress',
      description: 'Open the progress pane; "/progress help" lists what else it does',
      argumentHint: '[status|subtasks|2.1|last|hide|show|close|save|clear|forget|help]',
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
      void keepTime($).catch(() => {})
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

  // The body of the plugin's own tool, and of no other: nothing here decides whether a tool may run.
  on('tool.run', { tool: 'mcp__progress__progress' }, async ($, e) => {
    return runTool($, e)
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
    const arg = argOf(fieldsOf(e))
    await update($, calls, (c) =>
      addCall(c, key, { id, tool, arg, res: 'running…', out: [], by, isRunning: true, at: now }),
    )
    const r = await next(e)
    const shown = resultOf(tool, shownOf(r))
    await update($, calls, (c) => endCall(c, key, id, shown))
    return r
  }).catch(($, e, next) => next(e))

  // A subagent is filed when it starts, while the subtask it was sent for is
  // known, even if its first tool call comes after Claude has moved on.
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    if (r.agentId) {
      const now = await $.clock.now()
      await attachAgent($, r.agentId, now)
    }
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
    const [word = '', ...rest] = e.args.trim().split(/\s+/)
    const arg = word.toLowerCase()
    if (arg === 'help' || arg === '?') return { text: HELP }
    // A word it does not know is said so first, plan or no plan.
    if (!WORDS.includes(arg) && !/^\d+(\.\d+)?$/.test(arg)) return { text: `/progress does not know "${word}".\n${HELP}` }
    const now = await $.clock.now()
    if (arg === 'clear') {
      await saveBoard($, (bd) => putAway(bd, now))
      await update($, view, (v) => ({ ...v, isPaneOpen: false }))
      await $.ui.close({ id: PANE })
      return { text: 'Progress bar cleared.' }
    }
    if (arg === 'close') {
      await update($, view, (v) => ({ ...v, isPaneOpen: false }))
      await $.ui.close({ id: PANE })
      return { text: 'Progress pane closed.' }
    }
    const b = await read($, board)
    if (arg === 'forget') {
      const count = b.past.length
      const kept = b.current ? `${b.current.id}/` : undefined
      await saveBoard($, (bd) => ({ ...bd, past: [] }))
      await update($, calls, (c) => Object.fromEntries(Object.entries(c).filter(([key]) => kept !== undefined && key.startsWith(kept))))
      await update($, view, onCurrent)
      return { text: count === 0 ? 'No earlier plans to forget.' : `Forgot ${count} earlier ${count === 1 ? 'plan' : 'plans'} and the tool calls made under ${count === 1 ? 'it' : 'them'}.` }
    }
    if (arg === 'hide' || arg === 'show') {
      if (!b.current) return { text: 'No bar to hide or show: no plan is running.' }
      await update($, view, (v) => (arg === 'hide' ? { ...v, isBarHidden: true } : withBar(v)))
      return { text: arg === 'hide' ? 'Progress bar hidden. The plan goes on; /progress show brings the bar back.' : 'Progress bar shown.' }
    }
    const plan = b.current ?? b.past[0]
    if (!plan) return { text: NO_PLAN }
    if (arg === 'status') return { text: statusText(plan, now) }
    if (arg === 'save') {
      // One fixed file in the working folder, and no path from the person: the plugin writes nowhere else.
      const text = planMarkdown(plan, await read($, calls), now)
      try {
        await $.fs.write('progress-plan.md', text)
      } catch (err) {
        return { text: `Could not write ${PLAN_FILE}: ${err instanceof Error ? err.message : String(err)}` }
      }
      const folder = await $.session.cwd()
      const where = `Plan written to ${PLAN_FILE} in ${folder}`
      return { text: rest.length ? `${where}. It takes no path: it always writes that file.` : `${where}.` }
    }
    // The plans before the one the pane shows by itself, newest first, as its list has them.
    const earlier = b.past.filter((p) => p.id !== plan.id)
    if (arg === 'last' || /^\d+$/.test(arg)) {
      const picked = earlier[(arg === 'last' ? 1 : Number(arg)) - 1]
      if (!picked) {
        return { text: earlier.length === 0 ? 'No earlier plans.' : earlier.length === 1 ? 'There is one earlier plan: /progress last.' : `There are ${earlier.length} earlier plans: /progress last, or /progress 2 to /progress ${earlier.length}.` }
      }
      await openPane($, 'overview')
      await update($, view, (v) => ({ ...v, plan: picked.id, selected: '', openCall: '' }))
      return { text: `Progress pane opened on an earlier plan: ${picked.title}.` }
    }
    const v = await read($, view)
    const selected = v.selected && findSubtask(plan, v.selected) ? v.selected : defaultSelection(plan)
    if (arg === '' || arg === 'overview' || arg === 'current') {
      await openPane($, 'overview', selected)
      return { text: 'Progress pane opened.' }
    }
    if (arg === 'subtasks' || arg === 'subtask') {
      await openPane($, 'subtask', selected)
      return { text: 'Progress pane opened on the subtasks.' }
    }
    // What is left is a subtask's id.
    const s = findSubtask(plan, arg)
    if (!s) return { text: `No subtask ${arg} in this plan.` }
    await openPane($, 'subtask', s.id)
    return { text: `Progress pane opened at ${s.id} ${s.title}.` }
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
    if (v.isBarHidden) return next(e)
    if (v.isPaneOpen && (await isPaneShown($))) return next(e)
    const now = await $.clock.now()
    const open = (id: string) => openPane($, 'subtask', id)
    // The desktop app lays out in pixels and a proportional font: it gets a
    // drawing of its own. Every other surface draws the terminal's cells.
    const els = $.ui.resolve(e)
    if (e.surface === 'desktop') return desktopBar(els, { plan, now, open })
    return terminalBar(els, { plan, now, open, columns: Math.max(1, e.props.bodyColumns - 1) })
  })

  // The pane: the plan's tree, then the selected subtask's details.
  on('ui.render', { component: 'Pane', requestId: 'progress' }, async ($, e) => {
    const data = { board: await read($, board), view: await read($, view), calls: await read($, calls), now: 0 }
    await read($, tick)
    data.now = await $.clock.now()
    const act: PaneActions = {
      showPlan: (id) => update($, view, (x) => ({ ...onCurrent(x), ...(id ? { plan: id } : {}), selected: '', openCall: '' })),
      pick: (id) => update($, view, (x) => ({ ...x, selected: id, openCall: '' })),
      showSubtask: (id, openCall = '') => update($, view, (x) => ({ ...x, tab: 'subtask' as const, selected: id, openCall })),
      setTab: (tab) => update($, view, (x) => ({ ...x, tab })),
      toggleCall: (id) => update($, view, (x) => ({ ...x, openCall: x.openCall === id ? '' : id })),
    }
    const els = $.ui.resolve(e)
    if (e.surface === 'desktop') return desktopPane(els, { ...data, placement: e.props.placement, columns: e.props.bodyColumns }, act)
    return terminalPane(els, { ...data, columns: e.props.bodyColumns }, act)
  })
}
