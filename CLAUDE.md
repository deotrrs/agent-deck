# Agent Deck

Local Next.js dashboard that runs Claude Code agents across the repos in `~/Documents/develop`.
It reads each repo's `.claude/` folder, launches the `claude` CLI headless, and streams the results to the browser.
It is a local-only tool: it is never deployed and binds to `127.0.0.1`.

## Commands

Config comes from `.env` (copy `.env.example`). Never commit `.env`.

- `nvm use`: Node 24, from `.nvmrc`
- `npm install`
- `npm run dev`: dev server on http://localhost:3000
- `npm run typecheck`: `tsc --noEmit`, run this after every change
- `npm run build`: production build, run this before calling a change done

Git hooks live in `.githooks/` (`npm install` sets `core.hooksPath` through the `prepare` script): pre-commit runs
`typecheck`, pre-push runs `typecheck` and `build`.

There is no test suite yet. Verify API changes with `curl` against the dev server.

## Stack

- Next.js 16 App Router, React 19, TypeScript (strict)
- Plain CSS in `app/globals.css`, with design tokens as CSS variables on `:root`. Do not add Tailwind or a UI library.
- Every colour comes from those variables: no hex or rgba in rules (shades are `color-mix(in srgb, var(--accent) 12%,
  transparent)`), so the themes work. Themes are `[data-theme="…"]` blocks of base values (Violet is the default, then
  Ocean, Teal, Light), listed in `THEMES` in `lib/types.ts`; `components/ThemePicker.tsx` in the top bar sets `data-theme`
  on `<html>` and saves it, and a script in `app/layout.tsx` applies it before the first paint. A new colour needs a
  variable in every theme block. Avatars keep their own hues.
- No database. Task history lives in `.data/history.json`, which is gitignored.
- No runtime dependencies beyond `next`, `react` and `react-dom`. Ask before adding one.

## Layout

```
app/page.tsx               client shell: tabs, repo picker, polling, console
app/api/*/route.ts         API routes, all Node runtime and force-dynamic
components/                one component per tab, plus Console.tsx (one-off tasks), ChatWindow.tsx (sessions),
                           SessionParts.tsx (SSE hook, reply box, approval card, event log), Picker.tsx (the
                           mode/model/effort menus in the reply box), RepoMenu.tsx (top-bar repo picker with
                           search, Clone a repo and New folder), SlashMenu.tsx (suggests skills and commands when a
                           reply or New task starts with `/`, in New task also after `@agent `), listKeys.ts (list typing in the reply and New task boxes: a new line
                           continues a `- `/`1. ` list, Tab/Shift+Tab nests it), MapView.tsx (Map tab: every project → agents →
                           sessions), ThemePicker.tsx (colour theme menu in the top bar) and Avatar.tsx
lib/config.ts              PROJECT_ROOTS (from .env), repo ids, CLAUDE_BIN, resolveRepo(), handle()/json()
lib/claudefs.ts            reads and writes agents, commands, skills and CLAUDE.md
lib/git.ts                 status, numstat and per-file diff via execFile
lib/projects.ts            POST /api/repos: new folder (mkdir + git init) or git clone into a projects root. Folder
                           names are validated, URLs must be https/ssh/git or git@host:path (no file:// or ext::),
                           git runs with `--`, no terminal prompt and a 10-minute timeout
lib/tasks.ts               spawns claude, parses stream-json, task store and history
lib/models.ts              asks the CLI for its model list (with versions), cached per repo
lib/usage.ts               your plan's limits (5-hour session, week) from the CLI's `get_usage` control request (no
                           message, no tokens; experimental in the CLI, so read defensively), cached a minute, served by
                           GET /api/usage and shown by components/PlanMeter.tsx in the top bar. null (meter hidden) on
                           an API key or a CLI that doesn't know the request
lib/types.ts               types shared by the API and the UI
```

## Conventions

- Route handlers wrap their body in `handle(async () => ...)` and throw `HttpError(status, msg)` for user errors.
- Next 16 route params are a Promise: `{ params }: { params: Promise<{ id: string }> }`, then `await params`.
- Types used by both the server and the client go in `lib/types.ts`. Components never import from `lib/` modules that use Node APIs.
- Client fetches go through `api()` in `components/api.ts`.
- Status colors: orange `--work` means working, green `--ok` done, red `--bad` error.
- UI copy is short and plain.

## Safety rules (keep these intact)

- Every repo id from a request goes through `resolveRepo()`, which rejects slashes, dot-names, unknown root labels and anything outside the configured roots.
- Repo ids are the folder name for the primary root and `<root label>:<folder>` for the others. Task history stores these ids, so keep the format stable.
- "Just chat" (talk to Claude with no project) is the fixed id `CHAT_REPO` (`:chat`, which no real repo id can be). `resolveRepo()` maps it to `.data/chat`, created with its own `git init` so Claude doesn't see agent-deck's repo. Its runs add `--setting-sources user`, because Claude Code otherwise loads every `CLAUDE.md` in the parent folders, including agent-deck's own. Routes that write project files (agents, instructions, changes) use `resolveProject()`, which refuses it, and the UI hides those tabs.
- Agent names must match `AGENT_NAME` (lowercase, digits, dashes) before touching the filesystem.
- `fileDiff()` rejects `..` and absolute paths.
- Never delete user files. Renamed agents are moved to `<name>.md.bak`.
- "Keep out of git" on an agent (`setAgentLocal()` in `lib/git.ts`) only adds or removes the line `/.claude/agents/<name>.md*` in `.git/info/exclude` (the `*` also hides the `.bak` from a rename). It never edits the repo's `.gitignore` and never untracks a committed agent; those are refused with a note. "Add starter team" has the same option for the agents it creates. `GET /api/repo` reports each project agent's `git` state: `tracked`, `local`, `ignored` or `new`.
- Run git and the CLI with `execFile`/`spawn` and argument arrays, never through a shell string.
- Keep the dev and start scripts bound to `127.0.0.1`.

## How tasks work (lib/tasks.ts)

- Command: `claude -p <prompt> --output-format stream-json --verbose --permission-mode <mode>`, plus `--resume <sessionId>` for follow-ups.
- Models come from the CLI, not a list in the code: `lib/models.ts` starts `claude -p --input-format stream-json` and sends `{"type":"control_request","request":{"subtype":"initialize"}}`, whose answer lists the same models as Claude Code's VS Code picker (value, name, effort levels, whether Auto mode works). The version is in `displayName` ("Opus 5.5") on CLI 2.1.33x, and at the start of `description` ("Opus 5 · …") on 2.1.23x; `toInfo()` reads both. No message is sent, so no tokens. It is cached per repo for 10 minutes and served by `GET /api/models?repo=`. The same answer's `commands` (skills, custom commands, plugins' skills, built-ins) feed the reply box's slash suggestions through `GET /api/commands?repo=`; built-ins are dropped except the few that work headless (`HEADLESS_BUILTINS`), and if the CLI can't answer the repo's and your user-level commands and skills are read from disk. If the CLI can't answer, `FALLBACK_MODELS` (aliases without versions) is used. A picked model must be one the CLI lists or a built-in alias, and must not start with a dash. The agent editor offers only the aliases from that list (not full IDs like `claude-fable-5[1m]`): the CLI doesn't check an agent's `model:` until the agent runs. `writeAgent()` rejects a model that isn't `inherit` or a well-formed value.
- `--model <alias>` and `--effort <level>` are added only when picked (`modelChoice`/`effort` on the task, whitelisted by `asModel()`/`asEffort()` in `lib/types.ts`). A follow-up keeps the task's picks unless the request sends `model`/`effort`, where `""` means back to the default.
- Assigning a task to an agent runs that agent as the session itself with `--agent <name>` and sets `direct: true`. There is no main session relaying its work, and follow-ups pass `--agent` again so they continue the same agent context. Tasks from before this change have no `direct` flag and resume without `--agent`.
- "Let Claude choose" runs the main session, which can delegate to subagents.
- Sessions (`session: true`, started by an agent card's Ask button) keep one process open: `claude -p --input-format stream-json …`, with each message written to stdin as `{"type":"user","message":{"role":"user","content":[…]}}`. Each turn ends with a `result` line and the process stays alive, so the task goes to `waiting` (your turn). The CLI re-sends `system/init` every turn; "Session started" is shown once per process.
- Sessions start from a card's Ask button, or from the New task box when the text starts with `@<agent>` (or `@claude` for the main session); the mention is stripped and the rest is the first message. An `@name` that isn't an agent is refused with the list of agents instead of being run. A bare `@<agent>` just opens the chat.
- Sessions open in the chat window, one-off tasks in the docked console, but either view can show either: the console's "Open in chat" and the chat's "Open in console" move a task between them. Opening a one-off task in the chat first sends `PATCH /api/tasks/[id] { session: true }` (`makeSession()`), so its next message starts a live session that resumes the same conversation. A reply sent from the console stays in the console.
- The chat sidebar lists every task for an agent: sessions and one-off tasks (tagged "task"). Sending to a one-off task there first turns it into a session (`PATCH`), like "Open in chat".
- Claude Code history (`lib/history.ts`): the chat sidebar also lists the repo's past conversations from Claude Code itself (VS Code, terminal), in an accordion grouped by where they ran (the Agent Deck group, runs no longer in its task list, starts closed; the section's open state is kept in localStorage), read from `~/.claude/projects/<repo path with non-alphanumerics as dashes>/<session id>.jsonl`. Titles come from `custom-title` (your /rename), then `ai-title`, then the first message; the agent from `agent-setting`; where it ran from `entrypoint`. The files are large (mostly request logs), so lines are filtered by their first 600 characters before parsing (records start with their type; message lines have the message `role` near the start, while their own `type` can come after the whole message) and each file's summary is cached by size and mtime. `GET /api/history?repo=` lists them (leaving out sessions Agent Deck already has), `GET /api/history/[id]` returns one as events, `POST /api/history/[id]` imports it as a session (`importSession()`, `importedFrom`). Its first resume adds `--fork-session`, so the original conversation, maybe still open in VS Code, is never written to.
- Map tab (`components/MapView.tsx`): every project, grouped by projects root, with "Just chat" first. `GET /api/tree` lists each repo's own agents (`readProjectAgents()`), your user-level agents once, and `hasHistory` (`hasPastSessions()`, a folder listing, no parsing), with no git calls. Only active projects show (own agents, Agent Deck tasks or Claude Code history) unless "Show all projects" is on. Under each agent: its Agent Deck tasks from the polled task list plus, once the project is expanded, its `GET /api/history` sessions; user-level agents appear only where they have sessions. Two views (saved in localStorage): the default Diagram is hub and spoke (a folder with its projects around it; click a project to focus it, shown top to bottom: the project, its agents in a row, each with its latest 3 sessions stacked under it; "+N more" focuses the agent: all its sessions as a list on a rail under it, like the List view; breadcrumb or Esc goes back), positions computed in `orbit()`/`projectPlot()` from the fixed node sizes in `SIZE` (keep them in step with the `.dg-*` CSS). List is the indented accordion. Clicking switches the repo and opens the chat (or console, or the chat's history view via `ChatWindow`'s `pastId` prop) in the same click, which is why `chat` state in `page.tsx` carries its `repo`: picking a different repo closes a chat, but one opened together with a repo switch stays.
- An agent can have several sessions; the sidebar lists them with End and Delete. `DELETE /api/tasks/[id]?remove=1` stops the process if there is one, drops the task from history and removes its `.data/uploads/<id>` folder; Claude Code's own transcript in `~/.claude/projects` is left alone.
- The chat view is built from the same events: `delegate` events become task cards, events attributed to a subagent go under its card, and a subagent's final report (the `tool_result` text, saved as a `text` event with `final: true`) shows as a bubble from that agent.
- Ending a session closes stdin: the CLI finishes its turn and exits. Sessions also close after 30 idle minutes (`AGENT_DECK_IDLE_MS` overrides it) and when more than `MAX_LIVE` (6) are open, oldest waiting first. A message to a closed or crashed session resumes it in a new process with `--resume`. Changing the model or effort restarts the process the same way, since those flags are set at start.
- Approvals: sessions also pass `--permission-prompt-tool stdio`, so instead of refusing a call the permission mode doesn't allow, the CLI sends `{"type":"control_request","request_id","request":{"subtype":"can_use_tool","tool_name","input","permission_suggestions",…}}` and waits. They show as `approvals` on the task; `POST /api/tasks/[id]/approve` answers with `{"type":"control_response","response":{"subtype":"success","request_id","response":{"behavior":"allow","updatedInput"}|{"behavior":"deny","message"}}}`.
  - Only a `request_id` that is still open on that task is accepted. Nothing is approved automatically: an approval left for 10 minutes is denied.
  - "Always allow" sends back only the `addRules` suggestion, with `destination: "session"`. The CLI suggests `localSettings`, which would write to the repo's settings file, and also offers `setMode` suggestions that we never send.
  - Claude's questions (`AskUserQuestion`) arrive the same way. Answer with `updatedInput: { ...input, answers: { "<question>": "<answer>" } }`; allowing them unchanged tells Claude you didn't answer.
  - Stop in a session sends `{"type":"control_request","request":{"subtype":"interrupt"}}`. The turn ends (shown as "Stopped by you", not an error) and the process stays open; if no result arrives in 15 seconds the process is killed.
- Permission modes (`PERMISSION_MODES` in `lib/types.ts`, worded like Claude Code's VS Code chat in sessions): a follow-up can change the mode. A live session switches with `{"type":"control_request","request":{"subtype":"set_permission_mode","mode"}}`, no restart. Switching into or out of `bypassPermissions` restarts with `--resume`, because the CLI only allows bypass for a process started in it. `auto` isn't available with Haiku (the CLI refuses it), so `modeUnavailable()` rejects that pair up front. The CLI reports mode changes it makes itself (leaving plan mode once you approve the plan, an `ExitPlanMode` approval) as `system/status` with `permissionMode`, which updates the task. A `control_response` with `subtype: "error"` is shown as "Claude Code refused: …".
- Queue and picks while working: a follow-up sent while a task is `running` goes to `t.queue` (`queued` on the summary, at most `MAX_QUEUED`) instead of being refused; the reply box stays visible and says Queue. When the turn ends (`turnDone()`) or a one-off run finishes `done` (`finish()`), everything queued goes out as one message, so it is one turn (`sendQueued()`). Stop, an error, or End drop the queue with a "Not sent" note. `DELETE /api/tasks/[id]?queued=<id>` takes one back. The reply box's menus save on the task right away (`PATCH /api/tasks/[id] { model?, effort?, permissionMode? }`, `setPicks()`): a live process switches the mode at once (`procMode` tracks the mode it is in), while model, effort and bypass apply when the next turn restarts the process (`needsRestart()` compares with `ranWith`, the picks the latest process started with). `RecacheNote` warns, with Undo, when the picked model or effort differs from `ranWith` on a chat of 20k+ tokens, since the next turn writes the whole conversation to the cache again.
- `total_cost_usd` adds up within a process and starts over in the next one, so `costUsd` adds `costBase` (the earlier processes) to it. `duration_ms` and `num_turns` are per turn and are summed.
- Token use (`countUsage()`): each `assistant` line carries `message.usage`. The CLI repeats the same message `id` and usage for every content block, so usage is kept per message id and only the difference is added to `tokens`. That is only a running estimate (their `output_tokens` is counted as the reply starts, so most output is missing): the `result` line's `modelUsage` (`inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, per process like the cost) replaces it with the exact totals, added to `tokensBase` from earlier processes (new input, cache write, cache read, output; subagents included). `context` is the input side of the latest main-thread request (input + cache write + cache read), i.e. how full the conversation is. `contextWindow` comes from the `result` line's `modelUsage[<model>].contextWindow` (a `[1m]` model counts as 1M until then). The chat header and the console show them with `UsageMeter` (bar turns yellow at 80%); when the window is unknown only the token counts show. `ColdCacheNote` warns above the reply box when a chat's `context` is 50k or more and it has been idle over an hour (the prompt cache's lifetime): the next message writes the whole conversation to the cache again, so it suggests a new chat (with a New chat button in the chat window) for work that doesn't need the history.
- `Task`/`Agent` tool_use blocks with `subagent_type` mark that agent as active. Messages with `parent_tool_use_id` are attributed to it, and the matching `tool_result` marks it finished.
- A `run_in_background` agent call returns only a launch receipt (`agentId: …`). The agent stays active until a `system/task_notification` for it arrives, or the process ends, which logs it as stopped before finishing.
- The store lives on `globalThis.__agentDeck` so it survives dev hot reloads. Events go out on an EventEmitter that `/api/tasks/[id]/stream` relays as SSE.
- Output from a process that was already stopped is ignored through the `current()` guard in `run()`.

## Testing without spending tokens

Point `CLAUDE_BIN` at a fake script that prints stream-json lines, then run against a throwaway repo:

```bash
PROJECTS_ROOTS=/tmp/ad-root,/tmp/ad-dev CLAUDE_BIN=/tmp/fakeclaude npm run dev
```

The fake should emit `system/init`, an `assistant` message with a `Task` tool_use, a `user` tool_result, and a final `result` line with `total_cost_usd`, `duration_ms` and `session_id`. To see the usage meter, give assistant messages an `id` and `usage`, and the result `modelUsage: { "<model>": { "contextWindow": 200000 } }`.

For sessions, the fake also needs a live mode: when called with `--input-format stream-json`, read one JSON line per message from stdin, print one turn (init, assistant, result) for each, and exit when stdin closes. To test approvals, print a `control_request` (`can_use_tool`) instead of finishing the turn, wait for the matching `control_response` on stdin, then print the `tool_result` and the `result`.
