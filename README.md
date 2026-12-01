# Claude Trace (cc-trace) Anthropic Mod

Know what agent in the session invokes (being able to navigate to the exact location of a script or executable), what tasks fail and which of them are too slow. 
Know what skills are invoked as a result of inference 
Know what files were read and written. 
Know about Agents and MCP servers invoked during session 
Know costs

- **Context composition**: every category in the context window (system prompt, tools, memory, skills, messages…), its tokens, its share of what is used and of the whole window, as a stacked bar.
- **Prompt cache**: session-wide and last-request hit %, a sparkline of the hit % of the last 32 requests, and a heat gauge (HOT → WARM → COOLING → COLD) counting down the cache TTL (5 min or 1 h, detected).
- **Top 10 slowest tasks** (tool calls). Click a row to expand it and see the complete command or input, copyable in full (the code block's own copy control in the desktop app; a *Copy* button in VS Code, the terminal and elsewhere).
- **Failed tasks** (last 10): every tool call that failed or was declined, newest first, with its reason (for a shell command, the exit code and the first line of its error), when it ran and whether it was a subagent's. Expand a row to see the full command and error; copy the command.
- **Files touched**: the last 15 files read, edited, written or run, whether through Claude Code's file tools or the shell (`cat`, `grep`, `sed`, `head`, `wc`… count as reads; `>`, `tee`, `touch` as writes; `sed -i` as an edit; a `cd` inside the command is followed). Subagents' files count too. Each has a small 📂 button that opens the OS file manager with the file selected; files that were run, and executables or shell scripts, are marked `▶`. Long names and folders are shortened on screen only: the button always opens the complete path, and for a file that has since been moved or deleted it opens the nearest folder that still exists.
- **Agents** (last 20): the subagents the session ran, newest first: its type and task, model, how long it ran (or that it is still running), tool calls (by tool) and context size. A 📂 button opens its complete transcript (`<session>/subagents/agent-<id>.jsonl`); a custom agent also gets a 📄 button for its definition file (`.claude/agents/<name>.md`). Built-in agents such as Explore have no definition file.
- **Skills** (last 20 used), **MCP servers** (last 20 called; calls, errors, average time, each one's 12 most recent tools), and the **session cost**: the total so far and the average per hour (Claude Code's own estimate, as `/cost` shows it, not the bill), with the tokens behind it: fresh input, cached input (about a tenth of the price), cache writes and output.
- **Session file**: the full path of the session's JSONL transcript (shortened in the middle when it is wider than the pane, so the file name stays visible), with a 📂 button that opens its folder with the file selected.

History from before the mod loaded is rebuilt from the transcript, so it can be turned on mid-session.

Works on macOS (`open -R`), Linux (`xdg-open`, falling back to `gio open`), Windows (`explorer /select,`) and WSL (`wslpath` + `explorer.exe`).

## Screenshots
The pane at the top of a session: cost, context composition, prompt cache and the slowest tasks.

![Claude Trace: cost, context, prompt cache and slowest tasks](docs/images/pane-cost-context-cache.jpg)


The pane beside a session: the failed tasks, files touched and agents cards.

![Claude Trace: failed tasks, files touched and agents](docs/images/pane-files-and-failures.jpg)



## Use

The pane opens when a session starts. Reopen it with `/trace`. It updates by itself; if it ever looks stale, the ⟳ button at the top re-reads everything from the session's files, and the line under the title says when it last updated.

## Name

The repository is `claude-trace`; the plugin inside is `cc-trace`, because Claude Code reserves plugin names starting with `claude-` for Anthropic's own plugins.

## Install

At the prompt of a terminal session:

```
/plugin install cc-trace --marketplace tigranmt/claude-trace
```

Answer `y` to add the marketplace, then pick a scope (user scope is first).

From a shell:

```
claude plugin install cc-trace --marketplace tigranmt/claude-trace
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `tigranmt/claude-trace`, then Add plugin.

This repository is private: it installs only for people who can read it on GitHub and whose machine already holds a git credential for github.com (an SSH key, or `gh auth login` then `gh auth setup-git`).

## Develop

Run it from this folder: `claude --plugin-dir <this folder>`.

Check and test it:

```
claude plugin validate .
claude plugin test .
```

The tests cover transcript parsing, script detection, cache heat, path trimming, the pane drawn in the terminal and the desktop app, folder buttons opening complete paths (and the fallback for moved files), subagents read from disk with their transcript and definition buttons, and the ⟳ refresh.

## Notes

Cost figures come from Claude Code's own cost ledger and are a client-side estimate, not the bill.
