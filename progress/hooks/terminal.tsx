// The terminal's drawing: the bar and the pane in character cells.
import type { RenderElement } from 'claude-code'

import type { AgentRun, Milestone, Subtask, Tab } from '../types'
import { FEED_LIMIT, NO_PLAN, shownPlan, tabOf } from './draw'
import type { BarData, Els, PaneActions, PaneData } from './draw'
import type { Lane } from './model'
import {
  GREY,
  MAIN_COLOR,
  SIZE_WORD,
  UNITS,
  agentColor,
  counts,
  defaultSelection,
  findSubtask,
  fit,
  fmtClock,
  fmtDuration,
  glyphOf,
  layoutBar,
  isOneRow,
  laneLabelColumns,
  layoutTimeline,
  milestoneState,
  planCalls,
  ranFor,
  rowTime,
  statsLine,
  subtaskPieces,
  timingText,
  whoColor,
} from './model'

/** The band: the bar alone, a segment per subtask across `columns` cells. */
export function terminalBar({ Box, Text, Button }: Els, d: BarData & { columns: number }): RenderElement {
  const { plan, now } = d
  const items = layoutBar(plan, d.columns, now)
  return (
    <Box flexDirection="row">
      {items.map((it) => {
        if (it.kind === 'sep') return <Text color={GREY}>{it.text}</Text>
        const s = findSubtask(plan, it.id)
        return (
          <Button key={`seg-${it.id}`} plain label={`${it.id} ${s?.title ?? ''}: ${s?.status ?? ''}`} onPress={() => d.open(it.id)}>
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
}

/** The pane: the plan's header and tabs, then the overview or the tree with one subtask's details. */
export function terminalPane({ Box, Text, Button }: Els, d: PaneData & { columns: number }, act: PaneActions): RenderElement {
  const { board: b, view: v, calls: allCalls, now } = d
  const { plan, isEarlier } = shownPlan(b, v)
  if (!plan) return <Text dimColor>{NO_PLAN}</Text>
  const W = Math.max(30, d.columns)
  const agents = Object.values(plan.agents)
  const sel = findSubtask(plan, v.selected) ?? findSubtask(plan, defaultSelection(plan))
  const tab = tabOf(v)
  const { pick, showSubtask } = act
  const whoOf = (by: string) => (by === 'main' ? MAIN_COLOR : plan.agents[by] ? agentColor(plan.agents[by]!) : GREY)

  const tabButton = (t: Tab, label: string) => (
    <Button key={`tab-${t}`} plain label={label} onPress={() => act.setTab(t)}>
      <Text bold={tab === t} underline={tab === t} dimColor={tab !== t}>
        {label}
      </Text>
    </Button>
  )

  /** A milestone's heading, the same on both tabs: its id and title, and how it stands. */
  const milestoneHead = (m: Milestone) => {
    const state = milestoneState(m)
    return (
      <Text>
        <Text color={GREY}>◆ </Text>
        <Text bold>{fit(`${m.id} ${m.title}`, W - 2 - state.length - 1)}</Text> <Text dimColor>{state}</Text>
      </Text>
    )
  }

  // The overview: every subtask's execution at once. A timeline lane per
  // subtask and subagent, then the latest tool calls from all of them. A lane
  // is two lines, so it fits a narrow pane: what it is and how long it took,
  // then its run across the plan's time, the pane wide. A click on the first
  // opens that subtask's details.
  const overview = () => {
    const timeW = 7
    // A lane's cells: its glyph, name, track and time on one row where the pane has the room;
    // else the name and time, and the track on a row of its own beneath them.
    const oneRow = isOneRow(W)
    // The names' column holds the glyph too; `labelW` is what is left of it for the name.
    const labelW = oneRow ? laneLabelColumns(layoutTimeline(plan, 1, now).lanes, W) - 2 : Math.max(4, W - 2 - 1 - timeW)
    const trackW = oneRow ? Math.max(4, W - 2 - labelW - 1 - 1 - timeW) : Math.max(4, W - 2)
    const tl = layoutTimeline(plan, trackW, now)
    const span = `${fmtClock(tl.start)} – ${plan.finishedAt ? fmtClock(tl.end) : 'now'}`
    const feed = planCalls(allCalls, plan.id)
    const resW = Math.min(16, Math.max(6, Math.floor(W / 5)))
    const argW = Math.max(6, W - 2 - 5 - 7 - 1 - resW)
    const track = (l: Lane) =>
      l.track.map((p) => (
        <Text color={p.color} dimColor={p.dim}>
          {p.text}
        </Text>
      ))
    const lane = (l: Lane) => [
      <Button key={l.key} plain label={`${l.label}: ${l.status}`} onPress={() => showSubtask(l.subtaskId)}>
        {l.isAgent ? <Text>{'  '}</Text> : null}
        <Text color={l.color}>{glyphOf(l.status)} </Text>
        <Text dimColor={l.status === 'pending' || l.status === 'skipped'}>{fit(l.label, l.isAgent ? labelW - 2 : labelW)}</Text>
        {oneRow ? <Text> </Text> : null}
        {oneRow ? track(l) : null}
        <Text dimColor> {l.time.padStart(timeW)}</Text>
      </Button>,
      ...(oneRow
        ? []
        : [
            <Text>
              {'  '}
              {track(l)}
            </Text>,
          ]),
    ]
    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column" mono>
          <Text dimColor>
            {fit('Timeline', Math.max(8, W - span.length - 1))} {span}
          </Text>
          {plan.milestones.flatMap((m) => [
            milestoneHead(m),
            ...tl.lanes.filter((l) => m.subtasks.some((s) => s.id === l.subtaskId)).flatMap(lane),
          ])}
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
    const timing = timingText(plan, s, now)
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
                <Button key={`call-${c.id}`} plain label={`${c.tool} ${c.arg}`} onPress={() => act.toggleCall(c.id)}>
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
  // Every other plan there is to open: the current one first, when an earlier one is shown.
  const past = [...(isEarlier && b.current ? [b.current] : []), ...b.past].filter((p) => p.id !== plan.id)
  return (
    <Box flexDirection="column">
      <Box flexDirection="column" marginBottom={1}>
        {isEarlier ? (
          <Button key="plan-back" plain label={b.current ? 'Back to the current plan' : 'Back to the last plan'} onPress={() => act.showPlan()}>
            <Text dimColor>← {b.current ? 'Back to the current plan' : 'Back to the last plan'}</Text>
          </Button>
        ) : null}
        <Text bold>{plan.title}</Text>
        <Text dimColor>
          {statsLine(plan, now)}
          {isEarlier ? ' · earlier plan' : !b.current ? ' · last plan' : ''}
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
          ? plan.milestones.map((m) => (
              <Box flexDirection="column">
                {milestoneHead(m)}
                {m.subtasks.map(row)}
              </Box>
            ))
          : null}
        {tab === 'subtask' && sel ? details(sel) : null}
        {past.length > 0 ? (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>{'─'.repeat(W)}</Text>
            <Text dimColor>{isEarlier ? 'Other plans' : 'Earlier plans'}</Text>
            {past.map((p) => {
              const c = counts(p)
              const isNow = p.id === b.current?.id
              return (
                <Button key={`plan-${p.id}`} plain label={`Open the plan: ${p.title}`} onPress={() => act.showPlan(isNow ? undefined : p.id)}>
                  <Text dimColor>
                    {isNow ? '▸' : c.done === c.total ? '✓' : '–'} {fit(p.title, Math.max(6, W - (isNow ? 34 : 24)))} {isNow ? 'current · ' : ''}
                    {c.done}/{c.total} · {fmtDuration(ranFor(p))}
                  </Text>
                </Button>
              )
            })}
          </Box>
        ) : null}
        {done === total && plan.finishedAt && b.current && !isEarlier ? <Text dimColor>/progress clear hides the bar.</Text> : null}
      </Box>
    </Box>
  )
}
