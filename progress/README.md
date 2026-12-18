# progress

A minimal progress bar for Claude Code. When Claude takes on work with about
three or more steps, or uses subagents, it sends a plan through the plugin's
`progress` tool: milestones holding subtasks, each sized S, M or L. The plugin
draws that plan as one bar of squares above the prompt and keeps it current as
Claude works.

```
■■■■ ■■■■■■■■■ ◆ ■■■■■■■■■■■■ ■■■■■■■■ ■■■■■■■■ ◆ ■■■■■■■■ ■■■■ ◆
```

- A segment's width follows its size (S : M : L = 1 : 2 : 3). With more
  subtasks than columns, each cell covers an equal share of the plan and
  shows what most of that share is doing; running and failed subtasks always
  keep a cell.
- Color says who did the work: Claude in the theme's accent, each subagent in
  its own color. A subtask shared by subagents splits into a stripe for each;
  a subagent that planned its own steps shows them inside its stripe.
- Fill says how far along it is: solid is done; a running subtask fills
  from the left over dark grey, the same grey as pending; a subagent's
  running stripe is dimmed in its color; red is failed; a dotted grid (⠶)
  is skipped.
- ` ◆ ` marks the end of each milestone.

Click any segment (or press ctrl+x tab, then the arrow keys and Enter) to open
the side pane at that subtask: its description, status and timing, the
subagents on it with their reports, and every tool call made under it (click a
call for its output). While the pane is open the bar steps aside, since the
pane shows the same plan in full; it comes back when you close the pane.
`/progress` opens the pane on its overview; `/progress clear` hides the bar and
ends the plan.

The pane has two tabs. **Subtasks** is the plan's tree with one subtask's
details. **Overview** shows every subtask's execution at once:

```
Timeline             16:02                   now
✓ 1.1 Read the code  ■■■■■■·····················  1m 00s
✓ 1.2 Plan the pane  ······■■■■■■■■■············  1m 30s
▸ 2.1 Overview tab   ···············■■■■■■■■■■■■  2m 00s
  ✓ Review the model ···············■■■■■■■■■···  1m 30s
○ 3.1 Tests          ···························     ~1m
Tool calls · 4
■ 2.1  Bash   claude plugin test .           12 passed
■ 1.2  Read   hooks/model.ts                 542 lines
```

- A timeline with a lane for each subtask, and one under it for each subagent
  that worked on it. Each lane is placed across the plan's time, from its
  start to its end, or to now while it runs. Lanes that overlap ran in
  parallel.
- The latest tool calls from every subtask, newest first, each with the
  subtask it was filed under.

Click a lane or a call to open that subtask's details, with the call open.

A subagent is filed under the subtask it was sent for: Claude starts its
description with the subtask id ("2.1 Review the model"), so parallel
subagents on different subtasks each land on their own.

A plan carries over your follow-up messages and comes back with `--resume`. A
finished plan's bar stays, in full color, until the next one starts; the
pane lists earlier plans.

## Development

- `claude plugin validate .` checks the manifest and the hooks module.
- `claude plugin test .` runs `tests/progress.test.tsx`.
- Files: `hooks/register.tsx` (hooks, tool, drawing), `hooks/model.ts` (plan
  logic and bar layout, pure), `types/index.d.ts` (state contract).
