# paseo-tui

A full-screen terminal client for Paseo, built with TypeScript, OpenTUI and React. It groups agents by workspace and supports live timelines, prompts, permission answers, split panes, embedded terminals and a Command Center.

![Paseo TUI showing the project sidebar, agent timeline, and an embedded terminal tab](docs/screenshot.png)

## Requirements

- **Node 26.4 or newer.** OpenTUI needs Node's `--experimental-ffi`, which older versions lack; the installed `paseo-tui` command passes the flag for you. Check with `node --version`.
- macOS, Linux (glibc or musl) or Windows, on x64 or arm64.
- A running [Paseo](https://github.com/getpaseo/paseo) daemon, version 0.23.x. Older daemons may work, but queuing messages needs 0.18.2 or newer. The client only reads and steers it; it never starts or stops the daemon.

## Install

```sh
npm install -g paseo-tui
paseo-tui
```

Or run it once without installing: `npx paseo-tui`. With no options it connects to the local daemon (`~/.paseo`); see `paseo-tui --help`.

### Options

| Option              | Description                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| `--host <target>`   | Daemon address or SSH target (default: `PASEO_HOST`, else local)                                        |
| `--home <dir>`      | Paseo home of the local daemon (default: `PASEO_HOME` or `~/.paseo`)                                    |
| `--config <path>`   | Config file (default: `$XDG_CONFIG_HOME/paseo-tui/config.json`, else `~/.config/paseo-tui/config.json`) |
| `--prefix <key>`    | Pane prefix, `C-<letter>` only (default: config `prefix`, else `C-b`)                                   |
| `--no-mouse`        | Disable mouse input                                                                                     |
| `--notify <how>`    | Alert when an agent needs you: `osc9`, `osc777`, `bell`, `off` (default: config `notify`, else `osc9`)  |
| `--diff-tool <cmd>` | Tool `g d` opens (default: `PASEO_TUI_DIFF_TOOL`, else config `diffTool`, else `lazygit`)               |
| `-h`, `--help`      | Show help                                                                                               |
| `-v`, `--version`   | Show paseo-tui and @getpaseo/client versions                                                            |

The Command Center’s **Version** item shows both package versions and each host’s daemon version or connection status, highlighting daemon/client version differences.

Set `NO_COLOR=1` for terminal-default colors.

### Configuration

The optional config file is JSON. Flags override `prefix`, `notify` and `diffTool`; any problem (unknown setting or action, bad key or color, key conflict) stops startup with a list of every issue.

The optional `editor` setting (default `nvim`) is the command `g e` (or **Open workspace in editor** in the Command Center) runs as `sh -c "<editor> ."` in a terminal tab in the selected workspace's directory on the daemon host, so it may carry arguments, e.g. `{ "editor": "code -w" }`. If an editor tab is already open there, `g e` focuses it.

The optional `fileEditor` setting (default `vim`) is the command that opens a file from the chat (`F` hints, clicks, `g f` in copy mode) in a terminal tab on the daemon host, e.g. `{ "fileEditor": "nvim" }`. Vim-family editors (`vi`, `vim`, `nvim`, `view`, `gvim`, `mvim`) open at the line and column; other editors get `+<line>`, which nano, emacs, micro and most terminal editors accept. The command may carry arguments (`"nvim -u NONE"`); then it runs through `sh -c`.

The optional `diffTool` setting (default `lazygit`) is the command `g d` runs, e.g. `{ "diffTool": "hunk" }` to [review with Hunk](#review-with-hunk). `--diff-tool` and `PASEO_TUI_DIFF_TOOL` override it.

```json
{
  "prefix": "C-a",
  "notify": "bell",
  "keys": {
    "sidebar.toggle": "|",
    "pane.split:right": ["%", "v"],
    "tab.create": "Ctrl-t",
    "subagents.open": []
  },
  "theme": {
    "accent": "#ff9e64",
    "borderFocused": "#ff9e64",
    "status": { "running": "#7aa2f7" },
    "syntax": { "keyword": "#bb9af7" },
    "heading": ["#ff9e64", "#7dcfff", "#9ece6a"]
  }
}
```

- `keys` maps an action to a key or a list of keys, replacing its defaults; `[]` unbinds it. Actions are named by their type plus arguments joined with `:`, for example `help`, `palette.open`, `pane.split:right`, `pane.focus:left`, `pane.select:3`, `tab.select:0`, `main.toggle`, `main.promote`, `workspace.cycle:-1`, `sidebar.move:1`, `tab.move:-1`, `scroll.half:1`, `list.edge:top`; an unknown name prints the full list. Keys use the help popup's format: `x`, `X`, `Ctrl-x`, `Meta-x` (or `Alt-x`), `Cmd-x` / `Cmd-Shift-x` (or `Super-`), `Enter`, `Esc`, `Tab`, `Shift-Tab`, `Up`, `PgDn`, `F1`. A rebound action keeps its default modes, so prefix actions still follow the prefix and always-on actions (`tab.create`, `palette.open`) need a `Ctrl-`, `Meta-` or `Cmd-` key. Multi-key chords cannot be bound; `Ctrl-C`, `Z Q`, `g t` / `g T`, `Ctrl-w <dir>`, `Ctrl-w w` / `Ctrl-w Ctrl-w`, and `g` / `Z` / `Ctrl-w` in normal mode stay fixed. The help popup, status hints and Command Center show the effective keys.
- `theme` overrides colors with hex values (`#rgb`, `#rrggbb`, `#rrggbbaa`): top-level fields (`fg`, `muted`, `faint`, `accent`, `user`, `userBg`, `assistant`, `tool`, `reasoning`, `error`, `warn`, `success`, `border`, `borderFocused`, `selectionBg`, `cursorBg`, `cursorFg`, `codeBg`, `tabStripBg`, `tabBg`, `tabActiveBg`, `tabActiveFg`, `copySelectionBg`, `copySelectionFg`, `copyCursorBg`, `copyCursorFg`, and the label chip colors `labelViolet`, `labelSky`, `labelEmerald`, `labelOrange`, `labelPink`, `labelIndigo`, `labelTeal`, `labelRed`, `labelAmber`, `labelBlue`), `status` (`running`, `idle`, `error`, `attention`, `question`), `syntax` (highlight styles such as `keyword`, `string`, `comment`) and up to three `heading` levels. `NO_COLOR` still wins.

The optional `usage` setting picks which provider meters the status bar shows, in the order listed: `true` keeps a provider's default window, an array of window, balance or detail ids shows exactly those, and `false` hides it. Without `usage`, every reporting provider shows its default window. The Command Center's "Provider usage" view still lists everything and ends each row with `id <provider>.<id>`, plus `· hidden` when `usage` leaves it out of the status bar:

```json
{
  "usage": {
    "claude": ["five_hour", "seven_day"],
    "codex": true,
    "openrouter": false
  }
}
```

Each workspace remembers its split layout, what each pane shows (agent or terminal), zoom, the selected tab and its [main view](#main-view) when you leave it, and again after a restart. Layouts are saved to `$XDG_STATE_HOME/paseo-tui/layouts.json` (else `~/.local/state/paseo-tui/layouts.json`); panes whose agents or terminals no longer exist are dropped on restore. The workspace open when you quit is saved there too and reopens at the next start on the tab you had selected (an agent, terminal or subagent), with its layout. It waits until that tab, or the workspace's agents, are listed; if the tab is gone it opens the workspace's first tab, and if the workspace is gone, or you open another one first, nothing reopens.

Opening an agent shows its conversation as you last saw it, with `Updating…` above it until the newest messages arrive. This works the same on local and remote hosts, and after a restart. The last 200 timeline rows of the 50 agents you left most recently are kept in `$XDG_CACHE_HOME/paseo-tui/timelines/` (else `~/.cache/paseo-tui/timelines/`). They are plain, unencrypted files that only your user can read, and they include conversations from remote hosts and any secrets that appeared in them. Delete the directory to clear them.

Reorder the sidebar with `J` / `K` (the workspace under the cursor, within its project) and `}` / `{` (its project), and the tabs with `>` / `<` in a pane; `1`–`9` and `Alt-1`–`Alt-9` follow the new order. The daemon keeps no order, so it is saved in `$XDG_STATE_HOME/paseo-tui/order.json` (else `~/.local/state/paseo-tui/order.json`). Until you reorder a list it keeps its natural order; after that, new projects and tabs are added at the end and new workspaces at the top of their project. Moving is off while the sidebar is grouped by status (`S`) or filtered by label; clear the filter to reorder.

With a daemon that has `workspacePinning`, `p` in the sidebar pins the workspace under the cursor (or unpins a pinned one); the Command Center has **Pin workspace** / **Unpin workspace** for it, and the workspace context menu has **Pin** / **Unpin** (`p`). Pinned workspaces leave their project or status group for a **Pinned** section at the very top, in both groupings (a project whose workspaces are all pinned stays listed). Pinned is ordered newest pin first; `J` / `K` on a pinned row reorder it within Pinned (also while grouped by status), and that order is saved in `order.json` too (unpinning drops a workspace from it, so a re-pin goes back on top). `}` / `{` on a pinned row are refused with a hint to use `J` / `K`. The label filter applies to pinned rows, and `j` / `k`, `Alt-1`–`Alt-9` and `[` / `]` follow the displayed order. On a host without pinning the menu item is hidden and the Command Center says the daemon needs updating; a failed pin shows its message in the status line.

## Hosts and projects

One window can show several Paseo daemons. `--host` (or the local daemon) is the first host; every host saved with **Add host…** in the Command Center also connects at startup. Projects from all hosts are merged by repository, as in the desktop app, and each workspace row is tagged with its host. Actions go to the host that owns the agent, workspace or terminal.

- **Add host…** asks for an address (`host:port`, `tcp://host:port` or `ssh://user@host`), a name, and the daemon's `PASEO_PASSWORD` (Enter for none).
- **Hosts…** lists every host with its status; pick an offline host to reconnect it now (this also restarts its retry backoff).
- The status bar shows host health after the first host's name, e.g. `local (127.0.0.1:6767) +2 hosts · 1 offline`. When a connected host drops, the status line says `<name> went offline · retrying` once, and `<name> reconnected` once it is back; its errors stay out of the error line meanwhile.
- An offline host's workspaces stay in the sidebar, dimmed and tagged `offline`. Its agent and terminal panes show `host offline, reconnecting…` and resume when it reconnects; actions on it fail at once with `<name> is offline`. While the first host is offline, usage meters and schedules show as unavailable.
- Hosts reconnect on their own: a dropped connection is retried by the Paseo client; a host that failed to connect at startup, or whose client gave up, is retried after 5 s, 10 s, 30 s, then every 60 s.
- Saved hosts live in `$XDG_CONFIG_HOME/paseo-tui/hosts.json` (else `~/.config/paseo-tui/hosts.json`). Passwords are stored there in plain text, in a file readable only by you (mode `0600`). A `?password=` typed into an address is moved out of the address so it is never shown or logged.
- **Add project…** picks a host and finds a directory on it. **Remove project…** archives the project's workspaces and deletes their worktrees, after you confirm; the question lists what each workspace would lose (`↑` / `↓` scroll it).
- **New workspace…** picks a project, then a host when the project is on several, then Local or Worktree (a new git worktree from a base branch). **No project** makes a workspace in a new folder the host creates, straight to its first agent (or its host first, when several can); it needs a host with `projectlessWorkspaces` (Paseo 0.22). These workspaces sit in one **No project** group at the end of the sidebar, for all hosts, whose `+` makes another. The project, host, provider, and (for the same provider) model and thinking level of the last workspace created are listed first and marked "last used"; they are saved in `$XDG_STATE_HOME/paseo-tui/new-workspace.json` (else `~/.local/state/paseo-tui/new-workspace.json`).

### Archiving and undo

**Archive workspace** asks the workspace's host what would be lost. When nothing would be, it archives at once. Otherwise it lists every reason, such as running agents that stop, or uncommitted files and the contents of a No project folder that are permanently deleted, and `y` archives anyway. If something changes between the check and the archive, the host refuses, and the status line asks you to archive it again to see what would be lost. A host without `workspaceArchiveWarnings` (before Paseo 0.22) cannot say, so it always asks. The workspace stays in the sidebar until the host has archived it; a failure shows in the status line, and a worktree folder the host could not delete is shown with its path and the reason (once you leave the prompt, if you are typing).

`Ctrl-Z` in normal mode, or **Undo archive** in the Command Center, brings back the last workspace archived from this window, on its host and with its agents; press it again to go further back. One that cannot be restored is tried again after the others. It also works while the archive is still running. Files an archive deleted and turns it stopped do not come back. Workspaces archived by **Remove project…** are not part of it. It needs a host with `workspaceArchiveUndo`.

## Development

```sh
git clone https://github.com/theanht1/paseo-tui.git && cd paseo-tui
asdf install nodejs 26.13.0   # or: nvm use (.nvmrc and .tool-versions pin 26.13.0)
npm install
npm run dev
```

| Command                    | Purpose                                         |
| -------------------------- | ----------------------------------------------- |
| `npm run dev`              | Run from source                                 |
| `npm run typecheck`        | Type-check with `tsc`                           |
| `npm run lint`             | Lint and format-check with Biome                |
| `npm test`                 | Unit tests (Vitest)                             |
| `npm run test:integration` | Tests against an isolated, spawned Paseo daemon |
| `npm run build`            | Compile to `dist/`                              |

Pass options to the dev build after `--`, for example `npm run dev -- --host <target>`. Run the compiled build with `npm start` (or `node --experimental-ffi dist/cli.js`). CI runs typecheck, lint, unit tests, build and the integration tests on every push and pull request.

Tests live beside their implementation as `*.test.ts` / `*.test.tsx` and are excluded from the build. Shared test helpers live in `src/test/`.

### Project layout

```text
src/
  cli.tsx        entry point: flags, renderer, wiring
  session.ts     composes connection, state stores and UI controllers
  connection/    daemon client adapter and the port types it implements
  state/         agent, timeline and subagent stores
  ui/            OpenTUI + React; logic in plain TS modules, components stay thin
  test/          fixtures, the App test harness and the integration daemon
```

Imports only point downward, `ui/` → `state/` → `connection/`, and Biome enforces it.

## Keybindings

The UI starts in normal mode. `i` or `a` in a timeline enters insert mode; `Esc` returns to normal. `?` shows the same binding table in the app.

| Context                    | Key                                        | Action                                             |
| -------------------------- | ------------------------------------------ | -------------------------------------------------- |
| Normal                     | `\`                                        | Toggle sidebar (in main view: the others list)     |
| Normal                     | `M`                                        | Toggle main view                                   |
| Normal                     | `Ctrl-C` twice within 2 s                  | Quit                                               |
| Insert, search, palette    | `Ctrl-C`                                   | Leave the input, keeping the draft                 |
| Normal                     | `?`                                        | Help                                               |
| Normal                     | `Tab`                                      | Switch sidebar/pane                                |
| Any                        | `Cmd-Shift-A` (`Super-Shift-a`)            | New agent with the current agent's configuration   |
| Command Center             | `New agent with provider…`                 | Pick provider, model and mode, then create         |
| Command Center             | `Set mode…`                                | Pick an available mode                             |
| Command Center             | `Set model…`                               | Pick a model (with catalog access)                 |
| Command Center             | `Set thinking…`                            | Pick a thinking option                             |
| Command Center             | `Jump to prompt…`                          | Scroll the pane to an earlier prompt               |
| Command Center             | `Rewind to prompt…`                        | Undo back to before a prompt                       |
| Command Center             | `Fork from prompt…`                        | New agent from earlier history                     |
| Command Center             | `Rename…`                                  | Edit the agent title                               |
| Command Center             | `Clear session`                            | Confirm, then send `/clear` (agents with it)       |
| Command Center             | `Archive…`                                 | Confirm with `y` or click Confirm                  |
| Normal pane                | `Shift-Tab`                                | Cycle agent mode                                   |
| Normal or insert           | `Ctrl-X`                                   | Stop running turn (again retries a slow stop)      |
| Normal                     | `U`                                        | Jump to next agent that needs you                  |
| Normal or insert           | `Ctrl-Tab` / `Ctrl-^`                      | Back to the last workspace (press again to return) |
| Normal                     | `S`                                        | Group sidebar by project / status                  |
| Normal                     | `]` / `[`                                  | Next / previous workspace                          |
| Normal                     | `1`–`9`                                    | Select tab by position                             |
| Normal                     | `g d`                                      | Open changes in the diff tool (a tab)              |
| Normal                     | `g s`                                      | Send the Hunk review to the workspace's agent      |
| Normal                     | `g e`                                      | Open workspace in editor                           |
| Normal                     | `g o`                                      | Open terminals and editors in all workspaces       |
| Normal                     | `g r`                                      | Reopen the last closed tab (again: the one before) |
| Normal                     | `H`                                        | Session history                                    |
| Normal pane                | `t`                                        | Jump to a prompt in this session                   |
| Normal pane                | `F`                                        | Open a file (preview or editor) or link by hint    |
| Normal pane                | `u`                                        | Unarchive agent, restoring its archived workspace  |
| Normal                     | `Ctrl-Z`                                   | Undo the last workspace archive                    |
| Normal pane                | `C`                                        | Clear session (confirm; agents with `/clear`)      |
| Normal or insert           | `Alt-1`–`Alt-9`                            | Open workspace by sidebar position                 |
| Sidebar                    | `j` / `↓`                                  | Next agent                                         |
| Sidebar                    | `k` / `↑`                                  | Previous agent                                     |
| Sidebar                    | `g g`                                      | First agent                                        |
| Sidebar                    | `G`                                        | Last agent                                         |
| Sidebar                    | `Ctrl-d` / `Ctrl-u`                        | Half page down / up                                |
| Sidebar                    | `Enter` / `l`                              | Open agent                                         |
| Sidebar                    | `m`                                        | Mark workspace read / unread                       |
| Sidebar                    | `p`                                        | Pin / unpin workspace                              |
| Sidebar                    | `L`                                        | Workspace labels                                   |
| Sidebar                    | `J` / `K`                                  | Move workspace down / up in its project or Pinned  |
| Sidebar                    | `}` / `{`                                  | Move the cursor's project down / up                |
| Pane                       | `j` / `↓`                                  | Scroll down                                        |
| Pane                       | `k` / `↑`                                  | Scroll up                                          |
| Pane                       | `Ctrl-d` / `Ctrl-u`                        | Half page down / up                                |
| Pane                       | `Ctrl-f` / `PgDn`                          | Page down                                          |
| Pane                       | `PgUp` (also `Ctrl-b` with another prefix) | Page up                                            |
| Pane                       | `g g`                                      | History top                                        |
| Pane                       | `G`                                        | Bottom and follow                                  |
| Pane                       | `{` / `}`                                  | Previous / next expandable block                   |
| Pane                       | `>` / `<`                                  | Move tab right / left                              |
| Pane                       | `o` / `Enter`                              | Toggle selected block                              |
| Pane                       | `O`                                        | Expand/collapse all                                |
| Pane                       | `i` / `a`                                  | Edit prompt                                        |
| Pane                       | `Esc`                                      | Focus sidebar                                      |
| Insert                     | `Esc`                                      | Leave insert mode, keeping the draft               |
| Insert                     | `Enter`                                    | Send prompt; queue it while the agent works        |
| Insert, messages queued    | `Ctrl-S`                                   | Send a queued message and those before it (steer)  |
| Insert, messages queued    | `Ctrl-R`                                   | Move your own queued message into the prompt       |
| Insert, messages queued    | `Ctrl-O`                                   | Remove the queued message                          |
| Insert, messages queued    | `Ctrl-Up` / `Ctrl-Down`                    | Select a queued message                            |
| Command Center             | `Interrupt and send queued message`        | Same as `Ctrl-S`, but stop the turn first          |
| Command Center             | `Clear message queue`                      | Drop your own queued messages                      |
| Insert                     | `Shift-Enter` / `Ctrl-J`                   | Newline                                            |
| Insert                     | Arrows / `Home` / `End`, paste             | Edit text, preserving multiline paste              |
| Insert                     | `Ctrl-V`                                   | Attach the image on the clipboard                  |
| Insert, empty prompt       | `Backspace`                                | Remove the last attachment                         |
| Permission with actions    | `1`–`9`                                    | Choose action                                      |
| Permission without actions | `y` / `n`                                  | Allow / deny                                       |
| Question without actions   | `n`                                        | Deny; answer in the app                            |
| Permission or question     | `m`, type, `Enter`                         | Steer: reply with a message instead                |
| Permission                 | `Esc`                                      | Defer; reopen the agent to return                  |
| Help                       | `?` / `Esc`                                | Close help                                         |
| File preview               | `q` / `Esc`                                | Close the preview                                  |
| File preview               | `e`                                        | Open the markdown file in a `fileEditor` tab       |
| File preview               | `o`                                        | Open the file with the OS opener                   |
| File preview               | `j` / `k`, `Ctrl-d` / `Ctrl-u`             | Scroll (also `g g` / `G`, `PgDn` / `PgUp`)         |

Plan approvals show the proposed plan as markdown (`↑`/`↓` scroll it; `y` implements, `n` rejects). Instead of answering any permission, plan or question, press `m` to type a message: it is sent into the running turn (`activeTurnBehavior: "steer"`), the daemon denies the pending request, and the agent continues with your message, as in the Paseo app. `Esc` or `Ctrl-C` closes the message field. A plan you rejected or steered past stays in the timeline as a collapsed "Rejected plan" block (`}` then `o` expands it); this row comes from the daemon, so it survives reloads.

New permissions for the open agent take focus automatically.

While the agent works, `Enter` adds the message to a queue on the host, shown above the prompt. The draft is cleared once the host accepts it; if the host refuses (the limit is 100 messages), the draft stays and the status line says why. If the connection drops or the host stays silent for ten seconds, the draft stays as well and the line above it says the host may not have the message: after a reconnect the draft is cleared if the host turns out to have it, and otherwise `Enter` sends the same message again, which the host takes only once. What you typed below it stays in the prompt. A prompt sent to an idle agent also stays when its answer is lost; until you change it, `Enter` sends it as the same message, which the host runs once. When the turn ends, the host sends all waiting messages together. `Ctrl-S` steers the selected message and every one before it into the running turn; **Interrupt and send queued message** stops the turn first. The queue pauses after you stop a turn, or when the host could not deliver a message ("Queue paused · Enter to resume"); `Enter` on an empty prompt sends everything waiting. A new prompt also resumes the queue, after that prompt's turn. A failed turn alone does not pause it. `Ctrl-R` takes your own message, with its attachments, off the host and puts it in the prompt (after a reconnect, if the connection drops right then); one with a provider switch has to be edited in the Paseo app. `Ctrl-O` removes any row (press it twice for a multi-line message). Messages from other agents and pull request updates are listed too, naming their sender. A message the host has started sending is dimmed and can no longer be changed. Queued messages stay on the host, so they still go out after you quit. On a host older than 0.18.2, `Enter` while the agent works keeps the draft and asks you to update the host. `Ctrl-X` shows "Stopping…" at once; if the daemon has taken the stop but the turn has not ended after about five seconds, press `Ctrl-X` again to retry.

`t` (or **Jump to prompt…** in the Command Center) lists every prompt of the session, newest first, from the daemon's prompt index; picking one pages older history in when needed and selects and expands that message. It needs a daemon with `agentTimelinePromptIndex`.

`F` labels the file paths and `http(s)` links on screen. Markdown files and PNG, JPEG, WebP and GIF images open in the file preview. Other text files open in a `fileEditor` tab (default vim) on the daemon host. HTML, SVG, other images, video, audio, PDFs, office documents and fonts open with the OS opener of the machine running the TUI. For an agent on a remote host, the file is fetched first (up to 64 MB) into a private temp copy that is deleted on exit. Remote HTML is fetched as a single file; neighboring CSS, scripts and images are not fetched. A link opens in the default browser of the machine running the TUI (`open`, `xdg-open` or `rundll32`, started without a shell), so a `localhost` link from an agent on a remote host refers to this machine. Clicking a link and `g f` in copy mode do the same.

`g d` (or **Open changes** in the Command Center) runs the diff tool in a terminal tab in the selected workspace's directory, or focuses its tab if one is already open there. Quitting the tool closes the tab and returns to the tab you came from. Pick another tool with the `diffTool` setting, `PASEO_TUI_DIFF_TOOL` or `--diff-tool "tig status"`; the command runs through `sh -c` on the daemon host.

### Open terminals and editors

`g o` (or **Open terminals…** in the Command Center, which also shows the counts) lists the terminals open in every workspace, on every connected host: **Editors** first, then **Running** commands, then idle **Shells**. Type to filter (`nvim`, a file, a workspace, a project) and press `Enter` to go to that workspace with the terminal's tab focused, in normal mode, so `Z Q` closes it. Use it to find editors left open, whose language servers keep using memory.

What a terminal runs is read from its title, so an editor started inside a shell is recognised only if the shell sets the title (zsh under Paseo does). Renaming a terminal replaces its title, which can move an editor to **Running**. The `editor` and `fileEditor` commands count as editors besides the common ones (vim, nvim, emacs, nano, micro, helix, kakoune).

### Review with Hunk

With `"diffTool": "hunk"` in the [config file](#configuration) (or `--diff-tool hunk`), you can comment on an agent's changes in [Hunk](https://github.com/modem-dev/hunk) and have the agent answer there:

1. `g d` opens `hunk diff --watch --agent-notes` on the workspace's uncommitted changes.
2. Comment with `c` and save with `Ctrl-S`, as many times as you like, then press `Ctrl-]` to leave terminal input.
3. `g s` (or **Send Hunk review to agent** in the Command Center) asks the agent to work through your comments. It makes the changes that are needed and replies to each comment in Hunk.
4. Answer a reply with `R`, or add comments, and press `g s` again. The agent handles only threads where you wrote last.

The review goes to the main agent in [main view](#main-view), else to the workspace's only agent; with several, you pick one. While the agent's turn runs, the review waits in the agent's queue on the host.

Hunk must be installed on the daemon host, and the agent must be able to reach localhost there. Comments live only while Hunk runs: quitting it deletes them, and a file's comments disappear when it leaves the diff, for example after a commit. To review committed work too, pass the arguments yourself, e.g. `"diffTool": "hunk diff main --watch --agent-notes"`.

### File preview

The file preview covers the window above the status bar and shows the file's path in its border. Markdown is rendered and scrolls with the help popup's list keys (`j` / `k`, `Ctrl-d` / `Ctrl-u`, `Ctrl-f` / `Ctrl-b`, `g g` / `G`). Images are drawn with the terminal's graphics protocol (kitty or sixel), or with half-blocks where it has none. Inside tmux, images use kitty graphics when the terminal behind tmux supports them (kitty, Ghostty) and tmux has `set -g allow-passthrough on`: the TUI asks the terminal at startup and falls back to half-blocks when it gets no answer. `OPENTUI_IMAGE_PROTOCOL=kitty` or `=blocks` overrides the detection. `e` closes the preview and opens a markdown file in a `fileEditor` tab, `o` opens the file with the OS opener (fetching a copy from a remote host as above), and `q` or `Esc` closes it. The file is read through the daemon, so it works the same for an agent on a remote host; files over 2 MB (markdown) or 32 MB (images) are not previewed, and `o` still opens them. Inside a previewed markdown file, a markdown image of a local PNG, JPEG, WebP or GIF on its own line is drawn in place, with a relative path read next to the markdown file.

### Agents that need you

Sidebar rows show the most urgent status of their workspace (`?` question, `!` permission with a count when more than one is pending, a spinner while running, `●` for an unread finished or failed turn) and a dim line with the branch, unpushed commits, diff size and PR checks, plus `setup…`, `setup failed` or `setup blocked` while a new worktree's `paseo.json` setup needs a look. `S` regroups the sidebar into Needs input, Failed, Running, Unread and Idle (Idle lists the most recently active workspace first; a workspace you open from Unread stays there until you move to another, so the list does not shift under you); `U` walks agents waiting on you, most urgent first; the Command Center lists them under **Needs you**. `m` in the sidebar marks the workspace under the cursor read (when unread or failed) or unread (when idle and read, daemon with `workspaceMarkUnread`); the Command Center has **Mark as read** / **Mark as unread** for it and **Mark all as read**. A daemon that refuses (for example no finished agent to mark) shows its message in the status line.

### Workspace labels

With a daemon that has `workspaceLabels`, a workspace's labels show at the end of its sidebar row as colored `●name` chips, in the colors of that workspace's host (the `label*` theme colors restyle the ten label colors). `L` in the sidebar, or **Labels…** in the Command Center, lists the host's labels with a `✓` on the ones the workspace carries; `Enter` assigns or removes one and the list stays open. **New label…** asks for a name and a color (violet by default) and assigns it. **Filter by label…** shows only workspaces carrying any of the labels you check (or **Unlabelled**), across all hosts; `j` / `k`, `Alt-1`–`Alt-9` and `[` / `]` walk the filtered rows, the status line names the filter, and **Clear filter** removes it. The filter is saved in `$XDG_STATE_HOME/paseo-tui/label-filter.json` (else `~/.local/state/paseo-tui/label-filter.json`); labels deleted on every host drop out of it once every configured host is connected and has listed its labels, so a label on a host that is slow or offline stays in the filter. **Manage labels…** edits a host's catalog. When several hosts have labels it first asks which host; the request goes to that host, and fails at once when it is offline. Pick a label, then **Rename…** (one request with the new name only; an unchanged or empty name is refused with a hint, and a change of case alone is allowed), **Recolor…** (the color only; the current one is marked) or **Delete…**, which first counts the workspaces carrying it and asks "Delete label X? Removes it from N workspaces"; only `y` deletes. A rename onto a name the host already has is refused with "A label named "X" already exists on <host>"; other failures show the daemon's message. On a daemon without labels these commands say it needs updating.

When an agent starts waiting and you are not looking at it (another agent is open, or the terminal is unfocused), the TUI raises a desktop notification. OSC 9 works in iTerm2, WezTerm, Ghostty, kitty and Windows Terminal; use `--notify osc777` for foot or VTE terminals, or `bell`. Inside tmux, sequences use passthrough, which needs `set -g allow-passthrough on`. In insert mode, shortcuts such as `q` and `?` are text. Shift-Enter requires a terminal that reports modified keys; Ctrl-J also inserts a newline.

### Vim keys in lists

The subagents (`s`), background work (`b`), and heartbeats (`h`) popups and question prompt options take the same list keys as the help popup: `j` / `k` or arrows (the popup also `Ctrl-N` / `Ctrl-P`) move one row, `g g` / `G` or `Home` / `End` jump to the first / last row, `Ctrl-d` / `Ctrl-u` move half a page, `Ctrl-f` / `PgDn` and `Ctrl-b` / `PgUp` a page. Lists with a typed query (Command Center, help filter) keep letters for typing.

### Mouse

Click an agent to select it and click the selected row to open it. Click tool and reasoning headers to expand them; the mouse wheel scrolls the timeline.

Right-click a workspace row for a menu of **Rename** (`r`), **Pin** / **Unpin** (`p`, when its host has `workspacePinning`), **Mark as read** / **Mark as unread** (`m`, the same toggle as `m` in the sidebar; hidden while the workspace is running or waiting on you), **Labels…** (`l`; edits the labels of the clicked workspace) and **Archive workspace** (`a`); right-click a tab for **Rename** and **Close other tabs** (`o`). Move with `j` / `k` (or the arrow keys, `Ctrl-N` / `Ctrl-P`, `g g` / `G`), press `Enter` or a row's letter to run it, `Esc` or `q` to close.

### Timeline details

Closed `mermaid` blocks (flowchart, state, sequence, class, ER and `xychart-beta`) are drawn as text diagrams; other types show as source. A markdown image of a local PNG, JPEG, WebP or GIF file on its own line (`![chart](out/chart.png)`, relative to the agent's directory) is drawn in place, up to 4 MB and at most 80x24 cells; images by URL are never fetched and stay link text.

Opening an agent or a subagent loads the newest rows of its history: up to 200, or fewer when they are large, as the host sends at most 512 KB at a time. Scrolling to the top (`g g`, the mouse wheel or `Ctrl-u`) loads the next older rows above them while what you are reading stays in place, so you can scroll back to the first message; a history short enough to fit on screen keeps loading until it fills the pane or reaches the start. Tool details include shell output (last 200 lines), file content (first 400 lines) and edit diffs. Unknown timeline types remain visible as `[type]`.

### Prompt editor

`Ctrl-G` in a prompt (or **Edit prompt in the file editor** in the Command Center) opens the prompt in an editor inside that agent's pane. It uses only the pane's size, in the single-pane layout, in a split and in main view, so the sidebar, the tab strip and the other panes stay on screen; prefix `z` zooms the pane if you want the whole area. The editor is the `fileEditor` command (default `vim`), running in a terminal on the agent's host on a private temp file under `/tmp`, which is removed afterwards; it is never listed as a tab. Saving and quitting puts the text in the prompt, and quitting with an error (`:cq`) keeps the prompt as it was. `Ctrl-]` returns to the TUI's keys while the editor stays open, and `i` goes back into it. It needs a daemon with `fsEntryOps`; without it the status line asks you to update the daemon.

### Attachments

A prompt can carry images, files, and GitHub issues and PRs. They show on a line above the prompt with their name and size (`#12 Fix login` for an issue or PR), stay with that agent while you look at others, and go away once the host accepts the prompt; if sending fails, they stay. A prompt with attachments needs no text. They can be queued like any message, and `Ctrl-R` brings them back.

- **`Ctrl-V`** attaches the image on the clipboard. It uses `osascript` on macOS, `wl-paste` or `xclip` on Linux and PowerShell on Windows. Pasting text works as before.
- **Pasting or dropping an image file's path** attaches the image when the path is all there is. Any other paste is inserted as text.
- **Attach file…** in the Command Center finds a file by name or path, starting where `paseo-tui` was started; picking a directory opens it, and `~/` and absolute paths work.
- **Attach GitHub issue or PR…** searches the agent's repository. The host does the search with its own `gh` sign-in (or `glab` for GitLab); the TUI never contacts GitHub.
- **Remove attachment…**, or `Backspace` in an empty prompt (the last one), takes one off again.

The clipboard and the files are those of the machine running the TUI, also when the agent runs elsewhere or you are connected over SSH. Files are uploaded when you send the prompt. Images can be up to 50 MB, and so can any file when the host is reached through a relay. The timeline shows what a prompt carried, such as `[image shot.png]`; the host records only images, so the names of files, issues and PRs show just until the TUI that sent them exits (a message without text then reads `[attachment]`). As in the Paseo app, images are sent whether or not the model accepts them. Images need a daemon with `uploadedImageAttachments`, issues and PRs one with `forgeSearch`; otherwise the TUI asks you to update the daemon. New agents and workspaces start without attachments: attach to their next prompt.

## Split panes and search

`Ctrl-B` is the default pane prefix in both normal and insert mode; inside tmux, use `--prefix C-a`. Prefix mode expires after 1500 ms, and an unbound key consumes it. Repeat the prefix in insert mode to insert its literal control character.

| Context      | Key                                              | Action                                                                   |
| ------------ | ------------------------------------------------ | ------------------------------------------------------------------------ |
| Prefix       | `%` / `"`                                        | Split right / down, copying the focused pane                             |
| Prefix       | `h` / `j` / `k` / `l`, arrows                    | Focus left / down / up / right; left of the leftmost pane is the sidebar |
| Prefix       | `o`                                              | Next pane; the sidebar (when shown) follows the last pane                |
| Prefix       | `x`                                              | Close split pane; closing the last pane empties it                       |
| Prefix       | `z`                                              | Zoom / unzoom                                                            |
| Prefix       | `q`                                              | Show pane numbers for one second; digit selects                          |
| Prefix       | `0`–`9`                                          | Select pane by zero-based index                                          |
| Prefix       | `?`                                              | Help                                                                     |
| Normal       | `Ctrl-w h/j/k/l` / `Ctrl-w w` or `Ctrl-w Ctrl-w` | Focus direction / next pane, then the sidebar                            |
| Normal       | `Ctrl-w q` / `Ctrl-w c`                          | Close split pane                                                         |
| Pane, normal | `/`                                              | Search the timeline, including unloaded history                          |
| Search       | `Enter` / `Esc`                                  | Commit / cancel query                                                    |
| Pane, normal | `n` / `N`                                        | Next / previous match, wrapping                                          |

Opening an agent, subagent, terminal, editor (`g e`, `F`) or diff tool (`g d`) assigns it to the focused pane; right-click any tab or use the Command Center to open it directly in a split. Click any pane to focus it, or click the `×` button on a split pane's tab strip (or press prefix `x` / `Ctrl-w q`) to delete a split without closing its tab. Panes showing the same agent share one live timeline subscription, while selection, search and expanded details stay separate. Splits, closing and focus changes clear zoom. Layouts are saved per workspace (see [Configuration](#configuration)).

Search is a case-insensitive substring match over loaded history, including collapsed tool output and reasoning. When the daemon advertises `agentHistorySearch`, committing a query also searches the agent's whole chat on the daemon, so messages older than the loaded window count too; `n` / `N` page older history in to reach them, and a query with no loaded match jumps to the newest daemon match. Matches are ordered oldest first. A jump selects the matching block, expands its detail and scrolls it into view. The status bar shows `match i/n` (`n+` when the daemon capped the results, plus `searching history…` while it runs) or `no match`.

### Copy mode

Prefix `[` enters tmux-style copy mode over the pane's whole history, as in tmux with vi keys: `h` `j` `k` `l`, `w` `b` `e`, `0` `^` `$`, `g g` / `G`, `H` `M` `L`, `f` / `t` jumps, `/` `?` `n` `N` `*` `#` search, `Ctrl-u` / `Ctrl-d` paging, counts, and `v` / `V` / `Space` to start a selection. `y` or `Enter` copies to the system clipboard (and OSC 52, so it also works over SSH); `Esc` clears the selection, then leaves; `q` leaves at once. The mouse wheel scrolls, and selecting with the mouse copies too.

## Main view

A workspace with many tabs can pin one agent as its **main** agent. `M` (or **Toggle main view** in the Command Center) turns main view on for the open workspace: the main agent's pane takes the top of the screen, the **Others** list of every other tab sits bottom left, and the selected one runs live in the pane beside it. The sidebar is hidden while it is on. `M` again brings back the workspace's splits and the sidebar exactly as they were. Each workspace has its own main view; it is saved in `layouts.json` with the layout.

```
┌ main agent ──────────────────────────────────────┐
│ …timeline…                                       │
│ > prompt                                         │
├ Others ─────────┬ selected tab ──────────────────┤
│ ⠋ data check    │ …timeline…                     │
│ ● feasibility   │                                │
│ ? quick q       │ > prompt                       │
└─────────────────┴────────────────────────────────┘
```

| Context     | Key                                         | Action                                                        |
| ----------- | ------------------------------------------- | ------------------------------------------------------------- |
| Normal      | `M`                                         | Turn main view on / off                                       |
| Normal      | `\`                                         | Hide / show the Others list                                   |
| Normal      | `Tab`, `Esc` in a pane                      | Focus the Others list (`Tab` again returns to the pane)       |
| Others list | `j` / `k`, `g g` / `G`, `Ctrl-d` / `Ctrl-u` | Move the selection; the pane beside it follows                |
| Others list | `Enter` / `l`                               | Focus the selected tab's pane                                 |
| Normal      | `1`–`9`, `g t` / `g T`                      | Pick a row of the Others list by position / next and previous |
| Prefix      | `h` / `j` / `k` / `l`, `o`                  | Move focus between main, the other pane and the list          |
| Prefix      | `z`                                         | Expand the focused pane to the whole area / restore           |
| Prefix      | `Space`                                     | Switch between stacked and side by side                       |
| Mouse       | Drag a border between sections              | Resize main, the lower pane or the list                       |

- **Which agent is main:** the first time you turn main view on, the workspace's oldest agent. After that it changes only when you promote another one, or when it is archived or closed (then the oldest remaining agent takes over). **Make main agent** in the Command Center promotes the focused agent, or the selected row when the list has focus; right-click a tab or a list row for **Make main** (`m`). Promoting swaps: the old main becomes the selected tab below. Promoting from the normal layout also turns main view on. There is no default key; bind one with `"keys": { "main.promote": "=" }`.
- **The main pane only shows main.** Whatever opens a tab (the tab keys, the Command Center, a new agent, `U`) shows it in the lower pane. Subagents of the main agent open there too. Tab keys walk the Others list, so they never land on main.
- **Read state:** an agent is marked read only when its pane has focus, so moving through the list clears nothing, and an agent that finishes while you type to main keeps its marker.
- **Turning it on from a tab:** the tab you were on stays on screen, as main if it is the main agent, otherwise as the selected tab below. Turned on from the main agent's tab, the selection you left is kept.
- **Terminals and tools** run in the lower pane, not over the whole screen: a terminal tab, the changes view (`g d`), the workspace editor (`g e`) and a file opened from a chat (`F`). Main stays visible above. Quitting a tool closes its tab and returns focus to the pane you started it from.
- **Prompt editor (`Ctrl-G`):** opens inside the pane whose prompt you are editing (main's own pane, or the lower pane), as it does everywhere; see [Prompt editor](#prompt-editor).
- **Full screen for one pane:** prefix `z` zooms the focused pane (main, or the lower pane with whatever it shows, a terminal included) to the whole area; prefix `z` again restores the layout.
- **Close and rename** (`Z Q`, `r`) act on the selected row while the list has focus, otherwise on the focused pane's tab.
- **Splits:** splitting and closing panes are refused with a hint; leave main view first.
- **Side by side:** prefix `Space` (or **Main view: stacked / side by side** in the Command Center) puts main on the left and the selected tab on the right, and again to stack them. Side by side has no Others list, since it has no room for one: the right pane's tab strip lists every other tab instead, `Tab` switches between the two panes, and `\` only says the list needs the stacked arrangement.
- **Sizes:** drag the border between main and the rest, or the list's right border, to resize. Main starts at about 60% of the rows (half the columns side by side) and the list at 28 columns; the list takes at most a third of the width and every section keeps a usable minimum. The arrangement and sizes are saved per workspace, and each arrangement keeps its own split.

## Command Center

Press `Ctrl-K` in any mode, or `:` in normal mode (also after the prefix), to search agents, workspaces, pane actions, view actions and keyboard help.

- Search accepts multiple tokens and fuzzy subsequences. Workspaces also match their git branch, ranked below title matches.
- Use arrows or `Ctrl-N` / `Ctrl-P` to select (`PgUp` / `PgDn` jump a page; `Home` / `End` move the query caret), then `Enter` to run; clicking a result also runs it.
- `Esc` goes back a step, or closes at the root; a click outside closes the palette.
- Opening it from insert mode restores insert mode on close.
- Agent commands can open in the focused pane or in a new split on the right.
- The focused agent also has Stop (while running) and separate Expand all / Collapse all commands (`O` still toggles both).
- Additional command sources can register with the shared registry.

### Managing agents

For the focused agent, the Command Center offers **Set mode…**, **Rename…** and **Archive…** (confirm with `y` or click Confirm). **Set model…** appears when catalog access is supplied. Mode choices mark the current mode; model choices mark the current and default models.

These appear only when the daemon advertises their `server_info` features; update the daemon to get the ones that are missing:

- **Set thinking…** (`agentThinkingUpdate`, with catalog access) lists the thinking options of the agent's model, marking the current and default ones.
- **Rewind to prompt…** (`rewind` and `agentTimelinePromptIndex`) lists earlier prompts, newest first. Pick one, pick conversation, files or both (only the modes the provider supports), then confirm. The agent returns to the state before that prompt.
- **Fork from prompt…** (`agentForkContext`, `agentForkContextCursor` and `agentTimelinePromptIndex`, for agents with a known model) creates a new agent with the same provider, model, mode, thinking and directory. It gets the chat history before the chosen prompt as context. Type a new prompt, or leave it empty to resend the chosen one.

**Switch provider…** continues the focused agent's chat on another provider: pick the provider, model, mode and thinking. An idle agent switches at once (`imperativeProviderSwitch`, host 0.23 or newer). While a turn runs or messages are queued, choose between switching with your next message and interrupting to switch now. Hosts with only `providerSwitching` switch with a message. If the switch fails, the message you typed for it moves to the prompt. The chat marks the switch with a line such as `── Switched from claude/opus to codex · 12 items transferred`.

**Reload agent** reopens the provider session to pick up new skills, MCP servers or login status. It asks first when a turn is running, because the reload interrupts it.

**Import session…** lists recent provider sessions from the workspace's directory, with provider, age and folder (`importSessionSearch` and `importSessionWorkspaceTarget`). Type to search, and pick one to import it and open its tab. **Show all sessions on …** lists every directory on that host; a session from another directory opens in that directory's own workspace.

**Archive subagent** archives the subagent in the focused pane, or asks which one when its parent is focused; **Archive finished subagents** archives all that are done. Archiving a Paseo child agent asks for confirmation. A provider's own subagents can be archived once they finish (`providerSubagentArchive`); an open tab of one stays readable.

### Agent profiles

Profiles saved on a host (`agentProfiles`) are listed first in the Provider step of a new agent, tab or workspace on that host; picking one fills in the model, mode and thinking and skips to the title. **Save agent as profile…** saves the focused agent's settings under a name. **Agent profiles…** applies a profile to the focused agent (`agentConfigApply`), renames it or removes it. Applying a profile of another provider switches the chat to it, and a profile's system prompt only takes effect on new agents. Edit system prompts, notes, icons and order in the Paseo app.

### Creating agents

With catalog access, **New agent with provider…** picks a provider, model and mode, followed by an optional title and first prompt. It uses the focused agent's workspace; from an empty pane it first asks for an existing workspace. Default models and modes appear first, and an empty title lets the daemon name the agent.

Each host's provider list is loaded once when it connects and kept up to date by the daemon, so the Provider, Model and Mode steps open at once; until the first list arrives the Provider step shows `Loading providers…`. Disabled providers are hidden; an enabled provider that is not ready shows its error or status and cannot be picked. **Refresh providers** in the Command Center asks every connected host to detect its providers again (after installing or signing in to one).

The focused pane shows `Loading…` for up to ten seconds while it waits for the new agent's snapshot. Creation errors appear in the status bar for five seconds.

### Provider usage

When the daemon reports usage (`usageSources` or `providerUsageList` in `server_info.features`), the status bar ends with a compact meter per provider, such as `claude 62% · resets 3h`: the provider's summary window, or else its most-used window. It refreshes every minute, and the daemon caches reports for five minutes. Providers that report no quota are left out. When a provider has several accounts (Paseo 0.23 or newer), each gets its own meter and rows, named after the provider set up for it or its account: `claude 62%  claude (work) 30%` in the status bar, `Claude (Work) (ada@example.com) · Weekly 30%` in the list. With `usageReportUpdates`, changes the daemon notices itself show at once. **Provider usage** in the Command Center lists every window, balance and reset time, plus unavailable or failed reports. **Refresh now** bypasses the daemon cache.

### Context window

When the focused agent reports token usage, the status bar shows `ctx 42% 84k/200k`, turning to warning color from 70% and error color above 90%. **Context window** in the Command Center shows the same numbers plus the session cost.

### Schedules

**Schedules…** lists the daemon's schedules with name, cadence, target, next run and paused state. Pick one to **Inspect** it, view **Recent runs** (selecting a run opens its agent), **Edit…** it, **Pause…** / **Resume…**, **Run now…** or **Delete…**. Each action that changes a schedule waits for `y` before it runs, and its result appears in the status bar.

**Edit…** lists the schedule's name, prompt, cadence and, when it starts a new agent, its workspace and agent, each with the current value. Change any of them, then pick **Save changes**; fields you leave alone keep their value. Heartbeats, like in the app, can only change their cadence.

**New schedule…** asks for a cadence (`5m`, `2h`, `1d`, or a five-field cron such as `0 9 * * 1-5`), then a target: the focused agent, another existing agent, or a new agent in a workspace (provider, model, mode and title, as in **New agent with provider…**). It then asks for the prompt sent on each run and an optional name, and shows a summary to confirm. Intervals are sent as cron expressions, so an interval must divide evenly into an hour or a day (`7m` is rejected). Schedule requests are baseline daemon RPCs, so no feature flag gates them.

### Tab strip

Each pane has its own tab strip. Tabs share its width equally, between 12 and 32 columns; when they no longer fit at 12 the strip scrolls to keep the selected tab in view. A tab shows its status dot, a kind icon (`❯` agent, `▣` terminal, `◆` subagent), its name (truncated with `…`) and `×` to close it. The selected tab is bold with an accent bar on its left edge; strips of unfocused panes are dimmed. The `tabStripBg`, `tabBg`, `tabActiveBg` and `tabActiveFg` theme colors restyle it.

**Close other tabs** (right-click a tab, or the Command Center for the focused one) closes the workspace's other tabs. Closing an agent tab archives the agent, so it first asks, saying how many agents will be archived, how many of them are running and how many terminals will close. The main agent of the main view stays, and so does the parent of an agent that stays, because archiving a parent archives its subagents.

`g r` (or **Reopen closed tab**) brings back the last tab closed since paseo-tui started: an agent is unarchived and opened, a subagent's tab is opened again. Press it again to go further back. Closed terminals are gone and are skipped.

### Workspace scripts

**Workspace scripts…** in the Command Center lists the scripts and services of the selected workspace's `paseo.json` with their live state: running or not, the last exit code, and a service's health and address. Pick one to **Run**, **Restart** or **Stop** it, **View terminal** (its output, as a tab), **View service** in the browser or **Copy URL**. Needs a daemon with `workspaceScriptManagement`.

### Setup log

**Show setup log** in the Command Center follows a worktree's `paseo.json` setup: each command with its status and duration, then the output. When Paseo blocked the setup because the workspace comes from someone else's pull request, **Run setup…** shows the commands that would run and asks before running them. Needs a daemon with `workspaceSetupObservation` (and `workspaceSetupRun` to run a blocked setup).

### Terminal activity

Terminal tabs show the same dots as agent tabs when the daemon reports terminal activity: a spinner while the terminal's agent works, `!` while it waits for input, and `●` after it finishes, until you open the tab. The daemon reports activity only for terminal agents with Paseo hooks installed ("Enable terminal agent hooks" in the app's host settings); other terminals show no dot. Activity arrives with the terminal list, which refreshes on workspace changes and every three seconds.

## Contributing

Issues and pull requests are welcome. Before opening a pull request:

- Read [AGENTS.md](AGENTS.md); it holds the project rules (layering, strict TypeScript, testing style). They apply to human and AI-assisted changes alike.
- Write a failing behavioral test first, colocated as `*.test.ts` / `*.test.tsx`.
- Make sure `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` and `npm run test:integration` pass; CI runs the same checks.

## License

[Apache License 2.0](LICENSE). `src/connection/local-credential.ts` is copied from [Paseo](https://github.com/getpaseo/paseo) under the same license; see [NOTICE](NOTICE).

## Disclaimer

paseo-tui is a personal project that I built for my own use. It is not an official Paseo project and is not affiliated with or endorsed by the Paseo authors. Its ideas are borrowed from the [Paseo](https://github.com/getpaseo/paseo) desktop app and from terminal orchestrators for coding agents in general. Most of the code was written by Claude (Anthropic's AI model), with me directing and reviewing it. It works for my workflow, but expect rough edges; issues and pull requests are welcome.
