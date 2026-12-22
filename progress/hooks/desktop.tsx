// The desktop app's drawing. It lays out in pixels and a proportional font, so
// nothing here counts columns. The bar is a row of thin lines, one per subtask,
// sized in percent, with a mark between milestones; the pane is the app's
// own type and spacing, the selected subtask's details under the list.
//
// How the app measures, which the numbers below rely on: a width is in
// characters and a height in lines of text, but a padding, margin or gap going
// down counts half-lines. A raw color is a hex or an rgb()/hsl() one: the name
// `transparent` is not read as a color, so CLEAR stands in for it. A Button
// that holds a Box is lit under the pointer by the app, in a shape with round
// corners as wide as a `round` border's.
import type { Elements, RenderElement } from 'claude-code'

import type { AgentRun, Call, Milestone, Plan, Subtask, Tab } from '../types'
import { FEED_LIMIT, NO_PLAN, shownPlan, tabOf } from './draw'
import type { BarData, Els, PaneActions, PaneData } from './draw'
import {
  GREY,
  MAIN_COLOR,
  SIZE_WORD,
  TRACK,
  UNITS,
  activeSubtask,
  agentColor,
  allSubtasks,
  counts,
  defaultSelection,
  findSubtask,
  firstPending,
  fmtClock,
  fmtDuration,
  glyphOf,
  isOneRow,
  laneLabelColumns,
  layoutTimeline,
  milestoneState,
  planCalls,
  ranFor,
  rowTime,
  runningFraction,
  split,
  statsLine,
  timingText,
  whoColor,
} from './model'
import type { Lane, Piece } from './model'

/** What the desktop drawing uses: the shared three, and the app's own code block. */
type DesktopEls = Els & Pick<Elements['desktop'], 'Code'>

/** A line not started yet, a rule between sections, a card's border. */
export const EMPTY = 'promptBorder'
/** Claude's accent as a raw color: a theme key can't be let through, and the rest of a running line is. */
const CLAY = '#D97757'
/** No color at all: what `transparent` would be. */
export const CLEAR = 'rgba(0, 0, 0, 0)'
/** Greys that read on a light and on a dark theme: behind the selected row, behind the tabs, behind the active tab. */
const SELECTED = 'rgba(128, 128, 128, 0.16)'
const TABS = 'rgba(128, 128, 128, 0.12)'
const ACTIVE_TAB = 'rgba(128, 128, 128, 0.3)'
/** The app's hairline, between sections. */
const HAIRLINE = 'promptBorderShimmer'
/** Heights in lines of text: a line of the bar, the mark under the lifted one, a rule. */
const LINE = 0.2
const UNDERLINE = 0.1
const RULE = 0.05
/**
 * Room above a line to hit it, and under its underline, in half-lines. The
 * second is larger by the underline's height, which keeps the resting line in
 * the middle: 0.4 + line + line + underline + 0.6 is one line of text.
 */
const HIT = 0.4
const HIT_UNDER = 0.6
/** How far, in characters, a button reaches past the shape it is cut to: past the app's round corners. */
const BLEED = 2
/** Room at each end of a line inside its button. The buttons touch, so two lines stand twice this apart. */
const INSET = 0.5
/**
 * The band's own measures. The app keeps 14px over a band's content and 14px
 * under the lowest thing drawn in it, wherever that is placed: margins, a
 * height of nothing and a place out of the flow were each tried, and the room
 * under the bar stayed. So the band can only lose room over the bar, and what
 * can stand in its middle is the line, not the line's button.
 *
 * The bar is placed out of the flow, 8px up into the room over its row
 * (`BAND_TOP`, in lines). A line's button there has its room over the line
 * (`BAND_HIT`, in half-lines) and none under the underline, which puts the
 * bar's lower edge 3px under the line. Measured in the app, that leaves 19px
 * under the line (the app's room there comes to 16px), and 8px up leaves the
 * same 19px over it: a band 42px tall, in place of 49px, the line in its
 * middle. Each pixel the bar goes further up comes off the room over the
 * line alone.
 */
export const BAND_TOP = -0.4
const BAND_HIT = 0.8
const BAND_HIT_UNDER = 0
/** The band's mark: a Box as tall as a line's button, in lines, and how far down the mark stands in it, in half-lines, to meet the lines. */
const BAND_MARK_HEIGHT = 0.9
const BAND_MARK_DOWN = 0.55
/** The mark between two milestones: a small diamond. */
export const MARK = '⬥'
/** A row's time column, in characters. */
const TIME_WIDTH = 7
/** In a lane on one row: how much of a column (the width of a 0) a character of a name takes on average, with some to spare, and the time's column. */
const CHAR = 0.9
const LANE_TIME = 6
/** The least a running subtask's fill takes, in percent: one that has only just started still shows as started. */
export const MIN_FILL = 8

/** A color let through: `alpha` of it over what is behind. A theme key other than Claude's stays as it is. */
export function tint(color: string, alpha: number): string {
  const hex = color === MAIN_COLOR ? CLAY : color
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return color
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}

/** One stretch of a line, in percent of it. No color: a gap. */
type Fill = { percent: number; color?: string }

/** A skipped subtask: a dashed line. */
const DASHES: Fill[] = [12, 10, 12, 10, 12, 10, 12, 10, 12].map((percent, i) => (i % 2 ? { percent } : { percent, color: GREY }))

/**
 * A subtask's line. Color says who did the work and fill how far along it is:
 * solid is done, a running one fills from the left over its own color let
 * through, a subagent still running is let through whole, and one that
 * planned its own steps shows each of them.
 */
function lineOf(plan: Plan, s: Subtask, now: number): Fill[] {
  if (s.status === 'pending') return [{ percent: 100, color: EMPTY }]
  if (s.status === 'skipped') return DASHES
  if (s.status === 'failed') return [{ percent: 100, color: 'error' }]
  const agents = s.agents.map((id) => plan.agents[id]).filter((a): a is AgentRun => !!a)
  if (agents.length > 0) {
    const shares = split(100, agents.map(() => 1))
    return agents.flatMap((a, i): Fill[] => {
      const percent = shares[i]!
      const color = agentColor(a)
      if (s.status === 'done' || a.status === 'completed') return [{ percent, color }]
      if (a.status === 'failed') return [{ percent, color: 'error' }]
      if (a.status === 'stopped') return [{ percent, color: GREY }]
      const steps = a.steps ?? []
      if (steps.length === 0 || steps.length > percent) return [{ percent, color: tint(color, 0.5) }]
      const parts = split(percent, steps.map(() => 1))
      return steps.map((st, j) => ({
        percent: parts[j]!,
        color: st.status === 'done' ? color : st.status === 'failed' ? 'error' : st.status === 'skipped' ? GREY : tint(color, st.status === 'running' ? 0.5 : 0.18),
      }))
    })
  }
  if (s.status === 'done') return [{ percent: 100, color: MAIN_COLOR }]
  const filled = Math.min(99, Math.max(MIN_FILL, Math.round(100 * runningFraction(plan, s, now))))
  return [
    { percent: filled, color: MAIN_COLOR },
    { percent: 100 - filled, color: tint(MAIN_COLOR, 0.35) },
  ]
}

/** A timeline lane's track, which the model lays out in cells: asked for 100 of them, a piece's length is its percent. */
function trackOf(pieces: Piece[]): Fill[] {
  return pieces.map((p) => (p.text.startsWith(TRACK) ? { percent: p.text.length } : { percent: p.text.length, color: p.dim ? tint(p.color, 0.5) : p.color }))
}

/** Fills side by side as one line. A gap stays empty, or is a hairline where `rule` is set. */
function strip({ Box }: Els, fills: Fill[], height: number, rule = 0): RenderElement {
  return (
    <Box flexDirection="row" alignItems="center" width="100%" minWidth={1} height={height}>
      {fills.map((f) => {
        if (f.color === undefined) return <Box width={`${f.percent}%`} height={rule || height} {...(rule ? { backgroundColor: EMPTY } : {})} />
        return <Box width={`${f.percent}%`} height={height} backgroundColor={f.color} />
      })}
    </Box>
  )
}

/**
 * A line the pointer lifts. It rests in the middle of its room; under the
 * pointer, or drawn `isUp`, it sits one line higher over an underline. The
 * surface does the lifting by itself: the upper row takes the colors and the
 * middle row gives them up, so nothing moves and no hook runs.
 *
 * It is drawn BLEED wider than it shows on each side: see `bar`.
 */
function liftLine({ Box }: Els, id: string, fills: Fill[], isUp: boolean, room: { over: number; under: number } = { over: HIT, under: HIT_UNDER }): RenderElement {
  const upper = (f: Fill) => (f.color === undefined ? {} : isUp ? { backgroundColor: f.color } : { hover: { backgroundColor: f.color } })
  const middle = (f: Fill) => (f.color === undefined || isUp ? {} : { backgroundColor: f.color, hover: { backgroundColor: CLEAR } })
  return (
    <Box key={`lift-${id}`} flexDirection="column" width="100%" minWidth={1} paddingX={BLEED + INSET} paddingTop={room.over} paddingBottom={room.under}>
      {[upper, middle].map((paint) => (
        <Box flexDirection="row" width="100%" height={LINE}>
          {fills.map((f) => (
            <Box width={`${f.percent}%`} height={LINE} {...paint(f)} />
          ))}
        </Box>
      ))}
      <Box width="100%" height={UNDERLINE} {...(isUp ? { backgroundColor: 'text' } : { hover: { backgroundColor: 'text' } })} />
    </Box>
  )
}

/**
 * The plan as a bar of lines: a line per subtask sized by S/M/L, and a small
 * diamond after each milestone, all on one middle. With `onPress` each line is
 * a button that lifts under the pointer; `selected` stays lifted. The buttons
 * of a milestone touch, so there is no dead room between them, and each line
 * keeps room at its ends inside its own.
 *
 * The app lights a button under the pointer in a shape with round corners. A
 * line's button is drawn wider than its column, which cuts it off, so what
 * shows of that shape is a square; the lines sit in one frame with round
 * corners, which cuts the first and the last one's outer end round. A mark
 * stands between two milestones, and none after the last.
 */
function bar(els: Els, plan: Plan, now: number, o: { onPress?: (id: string) => Promise<unknown>; selected?: string; isBand?: boolean }): RenderElement {
  const { Box, Text, Button } = els
  const widths = split(100, plan.milestones.map((m) => m.subtasks.reduce((n, s) => n + UNITS[s.size], 0)))
  const press = o.onPress
  const mark = () =>
    o.isBand ? (
      <Box flexDirection="column" alignItems="center" alignSelf="flex-start" flexShrink={0} width={2} height={BAND_MARK_HEIGHT} paddingTop={BAND_MARK_DOWN}>
        <Text size="caption" color={GREY}>
          {MARK}
        </Text>
      </Box>
    ) : (
      <Box flexDirection="row" justifyContent="center" alignItems="center" flexShrink={0} width={2}>
        <Text size="caption" color={GREY}>
          {MARK}
        </Text>
      </Box>
    )
  const room = o.isBand ? { over: BAND_HIT, under: BAND_HIT_UNDER } : undefined
  const groups = plan.milestones.map((m, i) => {
    const inner = split(100, m.subtasks.map((s) => UNITS[s.size]))
    return (
      <Box flexDirection="row" alignItems="center" width={`${widths[i]}%`}>
        {m.subtasks.map((s, j) => {
          const fills = lineOf(plan, s, now)
          if (!press) {
            return (
              <Box flexDirection="column" width={`${inner[j]}%`} paddingX={INSET}>
                {strip(els, fills, LINE)}
              </Box>
            )
          }
          return (
            <Box flexDirection="column" width={`${inner[j]}%`} overflow="hidden">
              <Box flexDirection="column" marginX={-BLEED}>
                <Button key={`seg-${s.id}`} plain label={`${s.id} ${s.title}: ${s.status}`} onPress={() => press(s.id)}>
                  {liftLine(els, s.id, fills, o.selected === s.id, room)}
                </Button>
              </Box>
            </Box>
          )
        })}
      </Box>
    )
  })
  if (!press) {
    return (
      <Box flexDirection="row" alignItems="center" width="100%">
        {groups.flatMap((g, i) => (i === 0 ? [g] : [mark(), g]))}
      </Box>
    )
  }
  return (
    <Box flexDirection="row" alignItems="center" padding={0} borderStyle="single" borderColor={CLEAR} overflow="hidden" {...(o.isBand ? { position: 'absolute' as const, top: BAND_TOP, left: 0, right: 0 } : { width: '100%' })}>
      {groups.flatMap((g, i) => (i === 0 ? [g] : [mark(), g]))}
    </Box>
  )
}

/** The band: the bar alone. A line opens the pane at its subtask. */
export function desktopBar(els: Els, d: BarData): RenderElement {
  const { Box } = els
  return (
    <Box flexDirection="column" width="100%" position="relative">
      {bar(els, d.plan, d.now, { onPress: d.open, isBand: true })}
    </Box>
  )
}

/** What the plan is doing now, in one line: the running subtask, else the next one, else how it ended. */
function headline(plan: Plan): { glyph: string; color: string; title: string } {
  const subs = allSubtasks(plan)
  if (plan.finishedAt) {
    const hasFailed = subs.some((s) => s.status === 'failed')
    return { glyph: glyphOf(hasFailed ? 'failed' : 'done'), color: hasFailed ? 'error' : 'success', title: plan.title }
  }
  const s = activeSubtask(plan) ?? firstPending(plan)
  return s ? { glyph: glyphOf(s.status), color: whoColor(plan, s), title: s.title } : { glyph: glyphOf('pending'), color: GREY, title: plan.title }
}

/** The pane: the plan's header and bar, then the overview, or the subtasks with the selected one's details under them. */
export function desktopPane(els: DesktopEls, d: PaneData & { placement: string; columns: number }, act: PaneActions): RenderElement {
  const { Box, Text, Button, Code } = els
  const { board: b, view: v, calls: allCalls, now } = d
  // Minimized: the current plan, and what reads at a glance, since clicks may not reach it.
  const glance = b.current ?? b.past[0]
  const { plan, isEarlier } = shownPlan(b, v)
  if (!plan || !glance) return <Text dimColor>{NO_PLAN}</Text>

  if (d.placement === 'widget') {
    const plan = glance
    const head = headline(plan)
    return (
      <Box flexDirection="column" rowGap={0.2} width="100%">
        <Text weight="medium" wrap="truncate-end">
          <Text color={head.color}>{head.glyph} </Text>
          {head.title}
        </Text>
        {bar(els, plan, now, {})}
        <Text dimColor size="caption" tabular>
          {statsLine(plan, now)}
        </Text>
      </Box>
    )
  }

  const agents = Object.values(plan.agents)
  const sel = findSubtask(plan, v.selected) ?? findSubtask(plan, defaultSelection(plan))
  const tab = tabOf(v)
  const whoOf = (by: string) => (by === 'main' ? MAIN_COLOR : plan.agents[by] ? agentColor(plan.agents[by]!) : GREY)
  const isQuiet = (status: string) => status === 'pending' || status === 'skipped'

  /** A section's name, as the app heads a list: its own text color, a step heavier. */
  const heading = (text: string) => <Text weight="medium">{text}</Text>
  /** What goes with a name: muted and a step smaller. */
  const meta = (text: string) => (
    <Text size="footnote" dimColor tabular>
      {text}
    </Text>
  )
  /** Whose work it is: a square in their color. */
  const swatch = (color: string) => <Box flexShrink={0} width={0.9} height={0.45} backgroundColor={color} />
  const rule = () => <Box width="100%" height={RULE} backgroundColor={HAIRLINE} />

  // Tabs as the app's own switch between views: one grey track, the active tab
  // a lighter block in it. A tab's corners are a step tighter than the track's,
  // so the two curves run alongside. Its button is cut to that shape (see
  // `bar`), so the app lights the tab pointed at in the active one's shape.
  const tabButton = (t: Tab, label: string) => (
    <Box key={`tabbox-${t}`} flexDirection="column" padding={0} borderStyle="single" borderColor={CLEAR} overflow="hidden" {...(tab === t ? { backgroundColor: ACTIVE_TAB } : {})}>
      <Box flexDirection="column" marginX={-BLEED}>
        <Button key={`tab-${t}`} plain label={label} onPress={() => act.setTab(t)}>
          <Box flexDirection="row" justifyContent="center" paddingX={BLEED + 1.6} paddingY={0.3}>
            {tab === t ? (
              <Text weight="medium">{label}</Text>
            ) : (
              <Text dimColor hover={{ dimColor: false }}>
                {label}
              </Text>
            )}
          </Box>
        </Button>
      </Box>
    </Box>
  )

  /** A tool call's row: who made it, the tool, what it was given and what came back. What it was given gives way first. */
  const callRow = (c: Call, lead: RenderElement) => (
    <Box flexDirection="row" alignItems="center" columnGap={1} width="100%" paddingX={1} paddingY={0.3}>
      <Box flexShrink={0}>{lead}</Box>
      {swatch(whoOf(c.by))}
      <Box flexShrink={0}>
        <Text weight="medium" size="footnote">
          {c.tool}
        </Text>
      </Box>
      <Box flexGrow={1} flexShrink={8} minWidth={0}>
        <Text mono size="footnote" dimColor wrap="truncate-end">
          {c.arg}
        </Text>
      </Box>
      <Text size="footnote" color={c.isError ? 'error' : undefined} dimColor={!c.isError} wrap="truncate-end">
        {c.res}
      </Text>
    </Box>
  )

  /** A milestone's heading, the same on both tabs: its id and title, and how it stands. */
  const milestoneHead = (m: Milestone) => (
    <Box flexDirection="row" justifyContent="space-between" alignItems="center" paddingX={1} paddingBottom={0.2}>
      {heading(`${m.id} ${m.title}`)}
      {meta(milestoneState(m))}
    </Box>
  )

  // The overview: under each milestone's heading, a lane per subtask and
  // subagent; then the latest tool calls from all of them. A lane is two
  // lines, so it fits a narrow pane: what it is and how long it took, then its
  // run across the plan's time, the pane wide. A click on either opens that subtask.
  const overview = () => {
    // A track is laid out in percent of the room it has.
    const tl = layoutTimeline(plan, 100, now)
    const oneRow = isOneRow(d.columns)
    const labelW = laneLabelColumns(tl.lanes, d.columns, CHAR)
    const feed = planCalls(allCalls, plan.id)
    const name = (l: Lane) => (
      <Text size={l.isAgent ? 'footnote' : 'body'} dimColor={isQuiet(l.status)} wrap="truncate-end">
        <Text color={l.color}>{glyphOf(l.status)} </Text>
        {l.label}
      </Text>
    )
    const time = (l: Lane) => (
      <Text dimColor size="footnote" tabular>
        {l.time}
      </Text>
    )
    // Where the pane has the room a lane is one row: its name in a column of its own width, so
    // every track starts and ends at the same place, then the track, then the time.
    // In a narrow pane the track wraps to a row of its own beneath the name, the pane wide.
    const lane = (l: Lane) => (
      <Button key={l.key} plain label={`${l.label}: ${l.status}`} onPress={() => act.showSubtask(l.subtaskId)}>
        {oneRow ? (
          <Box flexDirection="row" alignItems="center" columnGap={1.5} width="100%" paddingX={1} paddingY={0.25}>
            <Box flexShrink={0} width={labelW} paddingLeft={l.isAgent ? 2 : 0}>
              <Box flexGrow={1} flexShrink={1} minWidth={0}>
                {name(l)}
              </Box>
            </Box>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              {strip(els, trackOf(l.track), LINE, RULE)}
            </Box>
            <Box flexDirection="row" justifyContent="flex-end" flexShrink={0} width={LANE_TIME}>
              {time(l)}
            </Box>
          </Box>
        ) : (
          <Box flexDirection="column" rowGap={0.3} width="100%" paddingX={1} paddingTop={0.3} paddingBottom={0.5}>
            <Box flexDirection="row" alignItems="center" columnGap={2} paddingLeft={l.isAgent ? 2 : 0}>
              <Box flexGrow={1} flexShrink={1} minWidth={0}>
                {name(l)}
              </Box>
              <Box flexShrink={0}>{time(l)}</Box>
            </Box>
            {strip(els, trackOf(l.track), LINE, RULE)}
          </Box>
        )}
      </Button>
    )
    return (
      <Box flexDirection="column" rowGap={1.2}>
        <Box flexDirection="column" rowGap={0.8}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap={2} paddingX={1}>
            {meta('Timeline')}
            {meta(`${fmtClock(tl.start)} – ${plan.finishedAt ? fmtClock(tl.end) : 'now'}`)}
          </Box>
          <Box flexDirection="column" rowGap={1.4}>
            {plan.milestones.map((m) => (
              <Box flexDirection="column" rowGap={0.2}>
                {milestoneHead(m)}
                {tl.lanes.filter((l) => m.subtasks.some((s) => s.id === l.subtaskId)).map(lane)}
              </Box>
            ))}
          </Box>
        </Box>
        <Box flexDirection="column" rowGap={0.2}>
          <Box paddingX={1}>{heading(feed.length === 0 ? 'No tool calls yet' : feed.length > FEED_LIMIT ? `Latest tool calls · ${FEED_LIMIT} of ${feed.length}` : `Tool calls · ${feed.length}`)}</Box>
          {feed.slice(0, FEED_LIMIT).map(({ call: c, subtaskId }) => (
            <Button key={`feed-${c.id}`} plain label={`${subtaskId} ${c.tool} ${c.arg}`} onPress={() => act.showSubtask(subtaskId, c.id)}>
              {callRow(
                c,
                <Text dimColor size="footnote" tabular>
                  {subtaskId}
                </Text>,
              )}
            </Button>
          ))}
        </Box>
      </Box>
    )
  }

  const row = (s: Subtask) => {
    const isSel = sel?.id === s.id
    return (
      <Button key={`row-${s.id}`} plain label={`${s.id} ${s.title}: ${s.status}`} onPress={() => act.pick(s.id)}>
        <Box flexDirection="row" alignItems="center" columnGap={1} width="100%" paddingX={1} paddingY={0.4} borderStyle="round" borderColor={CLEAR} {...(isSel ? { backgroundColor: SELECTED } : {})}>
          <Box flexShrink={0} width={1.4}>
            <Text color={whoColor(plan, s)}>{glyphOf(s.status)}</Text>
          </Box>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text weight={isSel ? 'medium' : 'regular'} dimColor={isQuiet(s.status)} wrap="truncate-end">
              {s.title}
            </Text>
          </Box>
          <Text dimColor size="caption">
            {s.size}
          </Text>
          <Box flexDirection="row" flexShrink={0} width={UNITS.L * 2}>
            <Box width={UNITS[s.size] * 2}>{strip(els, lineOf(plan, s, now), LINE)}</Box>
          </Box>
          <Box flexDirection="row" justifyContent="flex-end" flexShrink={0} width={TIME_WIDTH}>
            <Text dimColor size="footnote" tabular>
              {rowTime(plan, s, now)}
            </Text>
          </Box>
        </Box>
      </Button>
    )
  }

  const subtasks = () => (
    <Box flexDirection="column" rowGap={1.4}>
      {plan.milestones.map((m) => (
        <Box flexDirection="column" rowGap={0.2}>
          {milestoneHead(m)}
          {m.subtasks.map(row)}
        </Box>
      ))}
    </Box>
  )

  /** A subagent on the selected subtask, in a card: its steps, then what it reported. */
  const agentCard = (a: AgentRun) => (
    <Box flexDirection="column" rowGap={0.25} paddingX={1.6} paddingY={1} borderStyle="round">
      <Box flexDirection="row" alignItems="center" columnGap={1}>
        {swatch(agentColor(a))}
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text weight="medium" wrap="truncate-end">
            {a.name}
          </Text>
        </Box>
        <Text dimColor size="footnote">
          {a.type} · {a.status}
          {a.endedAt ? ` · ${fmtDuration(a.endedAt - a.startedAt)}` : ''}
        </Text>
      </Box>
      {(a.steps ?? []).map((st) => (
        <Text size="footnote" dimColor={st.status === 'pending'}>
          <Text color={st.status === 'failed' ? 'error' : agentColor(a)}>{glyphOf(st.status)}</Text> {st.title}
        </Text>
      ))}
      {a.report ? (
        <Text dimColor size="footnote">
          {a.report}
        </Text>
      ) : null}
    </Box>
  )

  /** The selected subtask, under the list: what it is, how it went, who worked on it and every tool call made under it. */
  const details = (s: Subtask) => {
    const list = allCalls[`${plan.id}/${s.id}`] ?? []
    const runs = s.agents.map((id) => plan.agents[id]).filter((a): a is AgentRun => !!a)
    return (
      <Box flexDirection="column" rowGap={1} paddingX={1}>
        <Box flexDirection="column" rowGap={0.2}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap={2}>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text size="heading" weight="medium">
                {s.title}
              </Text>
            </Box>
            <Text dimColor size="footnote">
              {s.id} · {s.size} {SIZE_WORD[s.size]}
            </Text>
          </Box>
          <Text size="footnote">
            <Text color={whoColor(plan, s)}>{glyphOf(s.status)} </Text>
            {s.status}
            <Text dimColor> · {timingText(plan, s, now)}</Text>
          </Text>
        </Box>
        {s.description ? <Text>{s.description}</Text> : null}
        {s.note ? <Text color={s.status === 'failed' ? 'error' : undefined}>{s.note}</Text> : null}
        {runs.map(agentCard)}
        <Box flexDirection="column" rowGap={0.1}>
          {heading(list.length ? `Tool calls · ${list.length}` : 'No tool calls yet')}
          {list.map((c) => {
            const isOpen = v.openCall === c.id
            return (
              <Box flexDirection="column">
                <Button key={`call-${c.id}`} plain label={`${c.tool} ${c.arg}`} onPress={() => act.toggleCall(c.id)}>
                  {callRow(
                    c,
                    <Text dimColor size="caption">
                      {isOpen ? '▾' : '▸'}
                    </Text>,
                  )}
                </Button>
                {isOpen ? (
                  <Box flexDirection="column" marginLeft={2} marginY={0.3}>
                    <Code source={[c.arg, ...c.out].filter(Boolean).join('\n')} />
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
    <Box flexDirection="column" rowGap={1.6} width="100%">
      <Box flexDirection="column" rowGap={0.4} paddingX={1}>
        {isEarlier ? (
          <Box flexDirection="row" marginLeft={-0.8} paddingBottom={0.4}>
            <Button key="plan-back" plain dimColor label={b.current ? '← Back to the current plan' : '← Back to the last plan'} onPress={() => act.showPlan()} />
          </Box>
        ) : null}
        <Text size="heading" weight="medium">
          {plan.title}
        </Text>
        <Text dimColor size="footnote" tabular>
          {statsLine(plan, now)}
          {isEarlier ? ' · earlier plan' : !b.current ? ' · last plan' : ''}
        </Text>
        {bar(els, plan, now, { onPress: act.showSubtask, ...(tab === 'subtask' && sel ? { selected: sel.id } : {}) })}
        {agents.length > 0 ? (
          <Box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={0.2}>
            {[{ color: MAIN_COLOR, name: 'Claude' }, ...agents.map((a) => ({ color: agentColor(a), name: a.name }))].map((who) => (
              <Box flexDirection="row" alignItems="center" columnGap={0.8}>
                {swatch(who.color)}
                <Text size="footnote" dimColor>
                  {who.name}
                </Text>
              </Box>
            ))}
          </Box>
        ) : null}
      </Box>
      <Box flexDirection="row" paddingX={1}>
        <Box flexDirection="row" alignItems="center" columnGap={0.3} paddingX={0.5} paddingY={0.4} borderStyle="round" borderColor={CLEAR} backgroundColor={TABS}>
          {tabButton('overview', 'Overview')}
          {tabButton('subtask', 'Subtasks')}
        </Box>
      </Box>
      {tab === 'overview' ? overview() : subtasks()}
      {tab === 'subtask' && sel ? rule() : null}
      {tab === 'subtask' && sel ? details(sel) : null}
      {past.length > 0 ? rule() : null}
      {past.length > 0 ? (
        <Box flexDirection="column" rowGap={0.2}>
          <Box paddingX={1} paddingBottom={0.2}>
            {heading(isEarlier ? 'Other plans' : 'Earlier plans')}
          </Box>
          {past.map((p) => {
            const c = counts(p)
            const isNow = p.id === b.current?.id
            return (
              <Button key={`plan-${p.id}`} plain label={`Open the plan: ${p.title}`} onPress={() => act.showPlan(isNow ? undefined : p.id)}>
                <Box flexDirection="row" alignItems="center" columnGap={2} width="100%" paddingX={1} paddingY={0.4} borderStyle="round" borderColor={CLEAR}>
                  <Box flexGrow={1} flexShrink={1} minWidth={0}>
                    <Text dimColor wrap="truncate-end">
                      {isNow ? '▸' : c.done === c.total ? '✓' : '–'} {p.title}
                    </Text>
                  </Box>
                  <Box flexShrink={0}>
                    <Text dimColor size="footnote" tabular>
                      {isNow ? 'current · ' : ''}
                      {c.done}/{c.total} · {fmtDuration(ranFor(p))}
                    </Text>
                  </Box>
                </Box>
              </Button>
            )
          })}
        </Box>
      ) : null}
      {done === total && plan.finishedAt && b.current && !isEarlier ? (
        <Box paddingX={1}>
          <Text dimColor size="footnote">
            /progress clear hides the bar.
          </Text>
        </Box>
      ) : null}
    </Box>
  )
}
