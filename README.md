# claude-plugins

My Claude Code plugins. This folder is a local plugin marketplace, `andrii-plugins`: Claude Code
reads each plugin straight from here, so an edit takes effect after
`/reload-plugins` in a running session.

| Plugin | What it does |
| --- | --- |
| [progress](progress/) | A thin progress bar above the prompt for Claude's multi-step work. Click it for a side pane with milestones, subtasks, subagents and tool calls. |

## Setup on a new machine

```sh
claude plugin marketplace add ~/Code/claude-plugins
claude plugin install progress@andrii-plugins
```
