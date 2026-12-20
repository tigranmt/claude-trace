# Claude Trace (cc-trace) Anthropic Mod

- Know what agent in the session invokes (being able to navigate to the exact location of a script or executable), what tasks fail and which of them are too slow. 
- Know what skills are invoked as a result of inference 
- Know what files were read and written. 
- Know about Agents and MCP servers invoked during session 
- Know costs

A Claude Code mod that sits in the middle of the current session and shows, live in a side pane ("Claude Trace"), these cards in this order:

- **Session cost**: the total so far and the average per hour (Claude Code's own estimate, as `/cost` shows it, not the bill), with the tokens behind it: fresh input, cached input (about a tenth of the price), cache writes and output.
- **Models**: every model the session has sent requests to, newest first. The model of the latest request is marked **CURRENT** (green); a model used earlier and not the latest is **ACTIVE** (grey). Switch with `/model` and the next request moves the mark. Each row shows its requests, tokens (fresh input, cached read, cache writes, output) and the cost so far, which keeps growing while that model is used. The cost is an estimate from list prices, for the models the mod knows (Claude 3.5 Haiku, the 4 family, and Opus, Sonnet, Haiku and Fable 5.x, each with its own cache-read discount and Haiku 5.5's higher rate above a 100K-token prompt); a newer model shows its tokens and is marked *unpriced* rather than given a guessed price. Subagents' requests are not counted here. A line under the rows adds up the priced models, says how many are unpriced and gives the date the list prices were last checked. The prices are checked against Claude Code's own cost figures about every 20 seconds: a model whose cost differs from Claude Code's by more than 15% is marked *list price may be stale*, with both figures. The check uses subagents that used one model (each of their requests names its model), and the main thread only when it used one model and no subagent ran. It is a hint, not a correction: Claude Code's figure can include fast mode, long-prompt rates and search fees, and it is itself an estimate.
- **Context composition**: every category in the context window (system prompt, tools, memory, skills, messages…), its tokens, its share of what is used and of the whole window, as a stacked bar.
- **Prompt cache**: session-wide and last-request hit %, a sparkline of the hit % of the last 32 requests, and a heat gauge (HOT → WARM → COOLING → COLD) counting down the cache TTL (5 min or 1 h, detected).
- **Top 10 slowest tasks** (tool calls). Click a row to expand it: first the message that started its turn, then the **intent**, which is what the assistant wrote just before that call (up to 1,500 characters; the message is cut at 500), then the command or input, up to 20,000 characters (anything longer is cut, with a note of how much was left out). The transcript keeps no reasoning (its thinking blocks are empty), so the intent is only the text the assistant showed; a call with no text before it says so. Copy it with the code block's own copy control in the desktop app, or the *Copy* button in VS Code, the terminal and elsewhere.
- **Failed tasks** (last 10): every tool call that failed or was declined, newest first, with its reason (for a shell command, the exit code and the first line of its error), when it ran and whether it was a subagent's. Expand a row to see the full command and error; copy the command.
- **Files touched**: the last 15 files read, edited, written or run, whether through Claude Code's file tools or the shell (`cat`, `grep`, `sed`, `head`, `wc`… count as reads; `>`, `tee`, `touch` as writes; `sed -i` as an edit; a `cd` inside the command is followed). Subagents' files count too. Each has a small 📂 button that opens the OS file manager at the file: selected on macOS and Windows, its folder on Linux (see below). Files that were run, and executables or shell scripts, are marked `▶`. Long names and folders are shortened on screen only: the button always opens the complete path, and for a file that has since been moved or deleted it opens the nearest folder that still exists.
- **Skills** (last 20 used) and **MCP servers** (last 20 called; calls, errors, average time, each one's 12 most recent tools).
- **Agents** (last 20): the subagents the session ran, newest first: its type and task, model, how long it ran (or that it is still running), tool calls (by tool) and context size. A 📂 button opens its complete transcript (`<session>/subagents/agent-<id>.jsonl`); a custom agent also gets a 📄 button for its definition file (`.claude/agents/<name>.md`). Built-in agents such as Explore have no definition file.
- **Session file**: the full path of the session's JSONL transcript (shortened in the middle when it is wider than the pane, so the file name stays visible), with a 📂 button that opens its folder with the file selected.

History from before the mod loaded is rebuilt from the transcript, so it can be turned on mid-session. Only the last 48 MB of the session's transcript and of the 30 most recent subagent transcripts (16 MB each) are read, so in a very long session the earliest calls and their tokens are not counted; a line under the title then says what was left out. The history is read once when the mod loads (and again on ⟳); after that, only what happens live is added.

The 📂 buttons work on macOS (`open -R`, file selected), Windows (`explorer /select,`, file selected), WSL (`wslpath` + `explorer.exe`, file selected) and Linux (`xdg-open`, falling back to `gio open`, which open the file's folder without selecting it).

## Screenshots
The pane at the top of a session: cost, context composition, prompt cache and the slowest tasks.

![Claude Trace: cost, context, prompt cache and slowest tasks](docs/images/pane-cost-context-cache.jpg)

The pane beside a session: the failed tasks, files touched and agents cards.

![Claude Trace: failed tasks, files touched and agents](docs/images/pane-files-and-failures.jpg)

## Use

The pane opens when a session starts. Reopen it with `/trace`. It updates by itself; if it ever looks stale, the ⟳ button at the top re-reads everything from the session's files, and the line under the title says when it last updated.

> **Closing the pane does not stop tracing.** While the plugin is installed and enabled, every tool call and model request is still traced in the background, and the pane refreshes its figures every 20 seconds. `/trace` reopens the pane with everything that happened while it was closed. To stop tracing, disable or uninstall the plugin (see [Turn it off or remove it](#turn-it-off-or-remove-it)).

## Privacy

Everything stays on your machine: the mod reads the session's own files and Claude Code's figures, and makes no network requests. The only programs it starts are the file manager commands above, when you press a 📂 or 📄 button.

The pane shows tool calls as they were made, including full commands and up to 2,000 characters of each error. Expanded slow tasks also show the message you typed to start that turn and the text the assistant wrote before the call. If a command carried a password or token, the pane shows it too, so close or collapse the pane before sharing your screen.

## Name

The repository is `claude-trace`; the plugin inside is `cc-trace`, because Claude Code reserves plugin names starting with `claude-` for Anthropic's own plugins.

## Install

The plugin is on as soon as it is installed: every new session traces and opens the pane.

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

## Turn it off or remove it

Closing the pane only hides it. To stop tracing, use one of these. Each takes effect in the next session; in a running session, run `/reload-plugins` (or restart Claude Code).

**Turn it off, keep it installed** (for when you are not profiling):

```
claude plugin disable cc-trace
```

Turn it back on with:

```
claude plugin enable cc-trace
```

Turned back on in the middle of a session, it rebuilds what it missed from the session's transcript (see the history limits above).

**Remove it:**

```
claude plugin uninstall cc-trace
```

To also remove the marketplace it came from:

```
claude plugin marketplace remove claude-trace
```

In a session, `/plugin` opens the same choices (in the desktop app: + next to the prompt box, then Plugins).

## Develop

Run it from this folder: `claude --plugin-dir <this folder>`.

Check and test it:

```
claude plugin validate .
claude plugin test .
```

The tests cover transcript parsing, script detection, cache heat, path trimming, the pane drawn in the terminal and the desktop app, folder buttons opening complete paths (and the fallback for moved files), subagents read from disk with their transcript and definition buttons, a new session whose transcript is not written yet, failed tasks keeping their reason and error text, a transcript larger than one read being read whole without splitting a line or a character, a growing transcript read on from where the last read stopped, history and live figures merged without losing or double counting, per-model token and cost rows (and unknown models left unpriced), a list price flagged stale only past the tolerance, the current model following the latest request, each call's intent and starting message, and the ⟳ refresh.

`tsconfig.json` extends `.claude-plugin/types/tsconfig.json`, which is not in this repository, so an editor shows type errors until that file is there. `claude plugin test .` runs without it.

## Notes

Cost figures come from Claude Code's own cost ledger and are a client-side estimate, not the bill. The per-model costs in the Models card are worked out separately from token counts and list prices, so they can differ a little from the session cost, and they leave out subagents.

## License

MIT, as declared in `.claude-plugin/plugin.json`.
