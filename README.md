# agentpane

A clean, modern web UI for coding agents — chat rendering, streaming tool calls, session management, and fork-from-any-past-point — with a **pluggable backend**.
It drives **Pi** (`pi --mode rpc`), **Codex** (`codex app-server`), and **Claude Code** (`claude -p` over stream-json), each sandboxed per workspace.

Spiritually: [pipane](https://github.com/mike-heunher/pipane) — same
architecture (sandboxed subprocess per session, browser as a repaintable
view), but multi-backend and with its own client stack.

## Start here

1. **`docs/DESIGN.md`** — read first: goals/non-goals, architecture, the settled decisions and their reasoning, the backend adapter contract, the Codex→`AgentMessage` mapping, and the test strategy.
2. **`docs/MANUAL_TESTING.md`** — the evidence behind those decisions, and **`docs/ENVIRONMENT.md`** — the machines agentpane runs on and their gotchas.
3. **`resources/`** — validated Codex protocol bindings, reproducible probe
   scripts, and captured protocol fixtures for offline adapter tests.

## Development

Install dependencies once:

```bash
bun install
```

For local development, run the API server and Vite client in separate
terminals. Vite proxies `/api` to the server on `127.0.0.1:4173`.

```bash
bun run dev
```

```bash
bun run dev:client
```

To run agentpane for use, start it with

```bash
bun run serve
```

which installs dependencies, builds the client and runs the server, each run's output going to a new file under `~/.local/state/agentpane/logs/` (the newest 10 are kept); it prints the file's name.
It pulls nothing: update the checkout first, by `git pull` or as below.
A client can restart a server started this way, which runs all three steps again, with a new log file: the browser with its "Restart server" button, Emacs with `M-x agentpane-restart-server`.
Every live session closes when it does.
`bun run start` runs the server alone, on a client already built by `bun run build`.

On first start the server creates its API token in `~/.ssh/agentpane-token`, readable by you alone, and it refuses to start when `~/.ssh` does not exist.
The browser asks for the token once per origin: paste the file's contents.
The Emacs client reads the file itself.

## Emacs

`emacs/agentpane.el` is agentpane-mode, a native client for Emacs 31.
It runs its helper from the checkout it was loaded from, so a package manager's clone serves as the checkout.
The helper needs the checkout's dependencies, which `bun run serve` and `M-x agentpane-start-server` install, so in a fresh clone start the server first.
With straight:

```elisp
(use-package agentpane
  :straight (agentpane :type git :host github :repo "ark3/agentpane"
                       :files ("emacs/agentpane.el"))
  :commands (agentpane-sessions agentpane-new-session agentpane-start-server
             agentpane-restart-server))
```

To use a checkout you already have instead, symlink `~/.emacs.d/straight/repos/agentpane` to it before straight first clones.
`M-x agentpane-start-server` starts the server as `bun run serve` does, ending it when Emacs exits.
`M-x agentpane-restart-server` restarts a server started either way, after asking.
After updating the checkout, restart the server and Emacs (`M-x restart-emacs`).

## Verification

Run the complete offline verification suite with:

```bash
bun run check
```

Live runs against Pi, Codex, and Claude Code are recorded in [`docs/MANUAL_TESTING.md`](docs/MANUAL_TESTING.md).
The Pi and Codex smoke runs are reproducible from `resources/probes/agentpane_{codex,pi}_smoke.ts`; they exercise the built client's reachability and the socket with a real agent subprocess: create/attach, streaming, idle, reconnect, abort, and shutdown without an orphan.

**For what is left, see the [GitHub issues](https://github.com/ark3/agentpane/issues)**; the list is deliberately not repeated here.
