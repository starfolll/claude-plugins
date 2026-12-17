# progress

A minimal progress bar for Claude Code. When Claude takes on work with about
three or more steps, or uses subagents, it sends a plan through the plugin's
`progress` tool: milestones holding subtasks, each sized S, M or L. The plugin
draws that plan as one bar of squares above the prompt and keeps it current as
Claude works.

```
■■■■ ■■■■■■■■■ ◆ ■■■■■■■■■■■■ ■■■■■■■■ ■■■■■■■■ ◆ ■■■■■■■■ ■■■■ ◆
```

- A segment's width follows its size (S : M : L = 1 : 2 : 3).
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
call for its output). Clicking the segment the pane already shows closes it.
`/progress` opens the pane too; `/progress clear` hides the bar and ends the
plan.

A subagent is filed under the subtask it was sent for: Claude starts its
description with the subtask id ("2.1 Review the model"), so parallel
subagents on different subtasks each land on their own.

A plan carries over your follow-up messages and comes back with `--resume`. A
finished plan stays dimmed until the next one starts; the pane lists earlier
plans.

## Development

- `claude plugin validate .` checks the manifest and the hooks module.
- `claude plugin test .` runs `tests/progress.test.tsx`.
- Files: `hooks/register.tsx` (hooks, tool, drawing), `hooks/model.ts` (plan
  logic and bar layout, pure), `types/index.d.ts` (state contract).
