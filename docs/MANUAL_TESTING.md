# Manual testing

## What this document is

**The evidence behind the live runs**, and the instructions for reproducing
them. It does not state project status; GitHub issues hold what is still outstanding.
Record a run's results here; record what the run left undone as a GitHub issue.
`OW-` ids below name the legacy cards retired on 2026-11-13 into `docs/work/closed/` (`docs/work/README.md`).

Two substantial live-backend runs are recorded below, both on 2026-08-11
(America/New_York): Codex with `codex-cli 0.147.0`, and Pi with `pi 0.84.1`,
each through the production composition. Later sections record narrower
measurements made after that: preview/listing timing, the browser-only OW-47
follow-mode reproduction, and the dispatched-worktree base probe.

Those two backend-backed runs drove the application's REST and SSE interfaces
from a deterministic local harness, against a real agent subprocess, after
fetching the production-built client from the Bun server. Neither of those two
runs was **browser automation**: they make no mouse, keyboard, or DOM
assertions. The browser-automation evidence now in this file is the later OW-47
section, and it is intentionally narrow — a synthetic backend in `e2e/`, not
the backend-backed E2E coverage OW-24 still tracks.

## Reproducible Codex setup

The durable smoke harness asserts every criterion, exits nonzero on failure,
captures its run-scoped PIDs automatically, and cleans up temporary state:

```bash
cd "$(git rev-parse --show-toplevel)"
bun resources/probes/agentpane_codex_smoke.ts \
  --workspace /home/asa0717/src/agentpane
```

It copies credential files by name without printing their contents and leaves
the real `~/.codex` untouched. Do not enable shell tracing while running it.
Its docblock's `Usage:` line names the checkout, workspace, port, model,
credential-source, and build options.

The equivalent manual setup is below for interactive inspection:

```bash
APP_ROOT="$(git rev-parse --show-toplevel)"
WORKSPACE=/home/asa0717/src/agentpane
SMOKE_PORT=44173
CODEX_SMOKE_HOME="$(mktemp -d /var/tmp/agentpane-live-codexhome-XXXXXX)"
SERVER_LOG="$(mktemp /var/tmp/agentpane-live-server-XXXXXX.log)"

for name in auth.json config.toml; do
  if test -f "$HOME/.codex/$name"; then
    install -m 600 "$HOME/.codex/$name" "$CODEX_SMOKE_HOME/$name"
  fi
done

cd "$APP_ROOT"
codex --version
bun run build
CODEX_HOME="$CODEX_SMOKE_HOME" PORT="$SMOKE_PORT" \
  bun run start >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!
```

Once the server reports that it is listening, confirm the built SPA is being
served as a browser navigation:

```bash
curl --fail --silent --show-error \
  -H 'Accept: text/html' \
  "http://127.0.0.1:$SMOKE_PORT/" \
  | grep '<div id="app"></div>'
```

The rest of the run goes over the socket, which since ark3/agentpane#55 is the only thing the server answers besides the bundle (D31).
Drive it from a Bun script through `AgentpaneSocket` in `resources/probes/agentpane_live_support.ts`, as the harness does: it says `hello` with the token from `~/.ssh/agentpane-token`, which is the server's own token only when the server runs outside `sbox`, since a server started inside it creates a throwaway token in its own tmpfs `~/.ssh`.
Create a session, prompt it by the handle the create answered, and read the events structurally rather than for wording: several `upsert`s, and a `status` whose `isStreaming` returns to `false`.
For abort, prompt with `LONG_PROMPT` from the same module, wait for `isStreaming: true`, abort by the handle, and require the next status to say `false`; for reconnect, close the socket and open another, whose opening snapshot carries the transcript.

Finally, send `SIGTERM` only to the server started for this run, wait for it,
and confirm the native Codex PID beneath it no longer exists. Use the durable
harness above when a machine-checked process assertion is required: it walks
`/proc` recursively from its own server PID and never inspects or kills
unrelated Codex processes. Then remove only this run's temporary files:

```bash
kill -TERM "$SERVER_PID"
wait "$SERVER_PID"
case "$CODEX_SMOKE_HOME" in
  /var/tmp/agentpane-live-codexhome-*) rm -rf -- "$CODEX_SMOKE_HOME" ;;
esac
rm -f -- "$SERVER_LOG"
```

## Observed Codex results

The accepted run used the checked-in harness against the fixed tree, after the
final review's shutdown-race fix and after the harness's own abort, process
scope, and cleanup criteria were tightened. It began at
`2026-08-11T16:00:55.958-04:00` and ended at `2026-08-11T16:01:14.524-04:00`.

| Check | Observed result |
|---|---|
| 1. Create a Codex session for `/home/asa0717/src/agentpane` | Passed at `16:00:57.957-04:00`. Create returned HTTP 201, attach returned HTTP 200, and the virtual id was replaced by a real Codex thread id. |
| 2. Submit text only and observe incremental transcript updates | Passed. Prompt returned HTTP 202. The assistant message at index 1 produced 18 observed upserts with 18 distinct increasing text lengths; the check returns as soon as growth is established, here at 95 characters, and the completed message reached 971. No model wording was asserted or recorded. |
| 3. Observe streaming return to idle | Passed. `isStreaming:true` arrived at `16:00:57.982-04:00`; an authoritative snapshot carried `isStreaming:false` at `16:01:03.616-04:00`. |
| 4. Refresh/reconnect repaint without a duplicate child | Passed at `16:01:12.479-04:00`. A new SSE connection immediately received a two-message snapshot containing the completed 971-character assistant message. Native Codex PID `5921` was the only worker before and after reconnect. |
| 5. Abort a deliberately long prompt | Passed. The second prompt returned HTTP 202 and streamed at `16:01:12.543-04:00`. The session was still reported streaming at the moment of the request; abort was requested at `16:01:12.932-04:00`, returned HTTP 204, and a snapshot recorded idle at `16:01:12.941-04:00` — after the request, not merely after the prompt. The transcript was 971 characters when idle was reported and unchanged 1.5s later. |
| 6. Stop the server without an orphaned app server | Passed. SIGTERM was sent at `16:01:14.491-04:00`; the server exited 0 at `16:01:14.523-04:00`, after run-scoped native Codex PID `5921` had exited. |

Built-client reachability also passed: `/` returned HTTP 200 with the expected
application mount at `16:00:57.471-04:00`.

Cleanup was verified rather than assumed: no run-scoped worker survived, and
the temporary Codex home and server log were both confirmed removed.

The stable long-lived process chain observed before and after reconnect was:

```text
bun (server) 5888
└─ bwrap 5907
   └─ bwrap 5913
      └─ node codex launcher 5914
         └─ native codex app-server 5921
```

The `Popen` wrapper this run launched was PID `5887`. The native worker also
spawned short-lived `git` and `lsb_release` children of its own during the run;
they are descendants of the server tree and disappeared with it.

Production constructs the spawn as `direnv exec <workspace> sbox -- codex
app-server`. `direnv` and the Python `sbox` wrapper exec into the long-lived
processes above, so they did not remain as separate process-tree entries. The
presence of the bwrap namespace and the injected native argument
`--sandbox danger-full-access app-server` confirmed the production sbox path.

Earlier harness-only observations were corrected before any evidence was
accepted: static navigation requires `Accept: text/html`; lifecycle state may
arrive in a `snapshot` rather than only a `status` event; an abort scanned from
the prompt rather than from the request can be satisfied by an idle the abort
did not cause; and `/proc/<pid>/stat` cannot be split on whitespace to find a
parent pid. None of those required an application source change.

Review did produce application hardening ahead of this run. The prompt route
acknowledges only after backend admission succeeds; selection ignores stale
attach completions and stale create responses; Codex disposal awaits process
close with bounded SIGTERM-to-SIGKILL escalation; an adapter still inside
`start()` is now visible to `close()`/`disposeAll()`, so shutdown can no longer
return having orphaned one; and Pi's first-prompt id probe can no longer fail a
turn the backend has already admitted. Every one of those behaviours is covered
by a regression that was observed failing before its fix.

## Observed Pi results

Run with `python3 resources/probes/agentpane_pi_smoke.py --workspace <dir>`,
on `pi 0.84.1`, 2026-08-11 America/New_York. Three of the four checks that were
deferred as manual are now automated; the fourth is partly closed.

| Check | Observed result |
|---|---|
| 1. `direnv -> sbox/bwrap -> pi` startup | Passed. Create returned HTTP 201 and attach HTTP 200, with exactly one Pi agent under the server. The chain is `bun -> bwrap -> bwrap -> pi`; `direnv` and the Python `sbox` wrapper exec into it rather than surviving beside it, the same shape Codex shows. |
| 2. Virtual-id materialization and the `renamed` event | Passed, but **not where it was expected**: Pi names its session file during `start()`, so the rename lands during attach rather than on the first prompt (HANDOFF finding 41). The adopted id is a real `.jsonl` path, the superseded `virtual:` id still resolves, and it resolves to the new ref. A prompt sent through the superseded id returned HTTP 202. |
| 3. Streaming and tool output | Passed at the transport boundary. 16 upserts with 16 distinct increasing lengths, then idle via an authoritative snapshot. With `--tool-check`, a turn produced `thinking` and `toolCall` blocks, and the run reported no approval dialog — a reading that run could not actually make, since the field it rests on was captured before the tool prompt was posted (see "The Pi smoke probe measures the tool turn's own requests" at the end of this file). **Still not verified in a browser against a real backend** — the DOM half of the original check, open as OW-24. |
| 4. Abort and shutdown with no orphan | Passed. The long turn was streaming when abort was requested; abort returned HTTP 204 and idle followed, with the transcript unchanged 1.5s later. SIGTERM to the server exited it 0 with no run-scoped Pi worker remaining. |

Cleanup was verified rather than assumed on every run: no orphaned worker, and
the temporary `PI_CODING_AGENT_DIR` and server log both confirmed removed.

## Observed preview and listing timing (OW-38, OW-23)

Recorded 2026-08-14 against a running production server (`bun run start`,
default port 4173) over a live local corpus of **1001 stored sessions**. These
are REST-only `curl` timings of two read paths that **spawn nothing** — the
on-disk listing and the OW-38 preview route; no agent subprocess was involved.
Not browser automation (OW-24).

Reproduce, with the server already listening:

```bash
curl -s -o /tmp/sessions.json \
  -H "Authorization: Bearer $(cat ~/.ssh/agentpane-token)" \
  -w '%{time_total}s %{size_download}B\n' \
  http://127.0.0.1:4173/api/sessions
jq '.sessions | length' /tmp/sessions.json
```

That route went with ark3/agentpane#55; the listing is `sessions/list` over the socket, which `resources/probes/agentpane_live_support.ts` speaks.

| Path | Observed |
|---|---|
| `GET /api/sessions` (1001 sessions) | 0.16–0.24s warm, 429 KB. Matches OW-23's whole-corpus parse (the ~0.28s/973-files figure cited there); real and roughly corpus-linear, but not the cause of any freeze. |
| `GET /…/preview` × the 10 most-recent | 6–14 ms each, size-insensitive: a 36-turn/15 KB Pi transcript previewed in 6.6 ms, a 1-turn/112 B Codex session in 11 ms. |

Two structural findings, both confirming OW-38's design holds at scale:

- The preview reads exactly one file and never walks the corpus — cost is flat
  in transcript size, so a large most-recent session does not make the *fetch*
  slow. Any startup cost from a big transcript is client-side rendering, not the
  route.
- Pi previews (~6 ms) beat Codex (~11–13 ms) consistently: Pi's ref *is* the
  JSONL path (D9, a direct read), while Codex does the `findJsonlFiles`
  readdir walk to match the thread id in the filename.

The perceived "slow session load" reported the same day was **not** either
endpoint: the browser was spinning in OW-39's startup auto-select loop
(`effect_update_depth_exceeded`, OW-41) until Svelte aborted. Neither read path
is implicated.

## Observed follow-mode decay in a real browser (OW-47)

Recorded 2026-08-15 in headless Chromium (Chrome for Testing 151), driven by
the committed harness in `e2e/` — the real `App.svelte` and the real
`controller.ts` against a synthetic `AgentpaneApi`, no backend and no
subprocess. This is the first browser automation in the repo; it is a vehicle
for this one defect and **not** the general E2E coverage OW-24 still tracks.

Reproduce:

```bash
bun run test:browser                       # green
sed -i 's/ overflow-anchor: none;//' src/client/app.css
bun run test:browser                       # red, then: git checkout src/client/app.css
```

| Condition | Observed |
|---|---|
| `.conversation` with `overflow-anchor: none` | All 10 turns of a 40-turn-deep conversation end locked flush at the pane top (≤2px). |
| Same, fix reverted | Fails on the first measured turn: the prompt stops **51px** from the top and stays stranded there. |

The cause is **CSS scroll anchoring**, which none of the item's three candidates
named. The browser repositions `scrollTop` itself to keep a visual anchor
stable as content reflows above the viewport; the agent's instrumented run
measured it under-compensating by ~10px per adjustment. That produces a
`scroll` event the application never performed, and
`handleConversationScroll` correctly cannot tell it from a reader grabbing the
scrollbar — so it clears the anchor and follow disengages mid-turn. Candidate
(a) was the right *shape* (a phantom scroll read as manual) but the wrong
source: not two programmatic scrolls racing one boolean, but the browser
scrolling on its own. A guard against the boolean race was tried and reverted
after it changed no outcome — that race remains real but unproven, now OW-48.

Two findings worth keeping:

- **The transcript has to shrink mid-turn to reproduce this.** `Thinking.svelte`
  holds its `<details>` open only while it is the streaming block, so the moment
  a `toolCall` lands the thinking block collapses and the transcript gets
  shorter. Text-only turns were driven to 200 seeded turns and never
  reproduced it. Any future follow-mode harness needs a turn shape that
  contracts, not just one that grows.
- **jsdom could not have found this**, and still cannot pin it: no layout, no
  scroll anchoring, no real scroll-event timing. `bun run check` does not run
  the browser test (OW-49).

## Observed worktree base for dispatched subagents (OW-58)

Recorded 2026-08-16 from two dispatched worktrees in the same session, each
measured before the agent had edited anything. Not an application test: what is
under test is the harness that cuts the worktree.

Reproduce, first thing in a dispatched worktree:

```bash
git rev-parse HEAD main origin/main origin/HEAD
git rev-list --count HEAD..main
git reflog show "$(git branch --show-current)" | tail -1
```

| Run | Worktree `HEAD` at start | Local `main` | Behind |
|---|---|---|---|
| 1 (landed `9b786a6`) | `9ad0a6d` | `c04f26c` | 19 |
| 2 (this record) | `9ad0a6d` | `cda74e6` | 21 |

`origin/main` and `origin/HEAD` both point at `9ad0a6d`. That is what makes the
base identifiable rather than merely old: run 2 started at the same sha as run
1, though `main` had moved on two commits in between. The branch's own reflog
says it outright — its oldest entry reads `branch: Created from origin/main`,
which is the mechanism stated rather than inferred from the shas.

The base is the **remote tracking ref** — not local `main`, and not the parent
session's HEAD. `AGENTS.md` forbids `git push` unless asked by name, so
`origin/main` is frozen at whatever was last pushed and the gap grows without
bound; it stood at 21 commits at the time of writing. Run 1 paid for it: the
line numbers its prompt cited were off by six against the tree it was given.

This accounts for the two earlier runs recorded as cut behind `main` without
needing the hypothesis that the parent session held a stale HEAD.

The fix landed alongside: `/execute`'s dispatch step now requires the prompt to
tell the subagent to fast-forward to `main` before starting and to report the
sha it started at. Keeping `origin/main` fresh by pushing was rejected — the
never-push rule forbids it.

**Correction, 2026-08-27: this no longer describes how a dispatched tree is
cut here, and the fix it names is retired.** Dispatched worktrees now come from
`card worktree <id>`, which cuts `.worktrees/<id>` on branch `card/<id>` from
the branch the main checkout is on. The base is therefore local `main`, the
staleness gap measured above does not arise, and there is nothing to
fast-forward — the `git merge --ff-only main` step went out with
`.claude/skills/execute/SKILL.md`, deleted in the same change as this note.

The measurement itself stands and is not superseded: it remains a true record
of the Claude Code harness's own worktree cutter (`EnterWorktree`,
`.claude/worktrees/`), which cut from the remote tracking ref when it was
measured; nothing has re-measured it since, and this correction does not claim
to. It is the evidence for why a tree cut that way must be checked before its
base is trusted, should this repo ever be dispatched through that path again.

## Observed manual compaction, Pi and Codex (OW-72)

Captured 2026-08-18 while landing OW-72, through `resources/probes/
capture_fixtures.py --scenario compact`, which primes a context with several
long turns and then drives each backend's manual compaction. These are live
runs against the real CLIs (Codex `codex-cli 0.147.0`, Pi `0.84.2`); the
recorded streams are committed as `resources/fixtures/{codex,pi}/compact.jsonl`.
The Pi figures below are read straight from the committed capture.
The Codex pair originally recorded here was not, and is corrected in the next paragraph.

**Codex** compacts as its own non-steerable turn, triggered by `thread/compact/start`.
Its `thread/tokenUsage/updated` events bracket the compaction: in the committed capture `last.totalTokens` stands at **16304** when the `contextCompaction` item starts and has fallen to **4844** by the time it completes, via 14692 in between.
`total.totalTokens` is cumulative for the thread, not a context size — it runs 9398 → 23009 → 37756 → 54060 → 68752, climbing straight through the compaction — so it can never supply a before/after pair.
This section previously reported that drop as **16802 → 9231 tokens**; neither number appears anywhere in the committed capture and no field reconstructs that pair, so it came from a different run of the same probe and is retired here (OW-kelomi).
The `contextCompaction` item itself carries no summary text and no token figure — only `{ type, id }` — so the marker's body stays empty.
The figure comes off the token-usage stream instead: the reducer samples `last.totalTokens` at the item's `item/started`, because the same stream fires again before the completion and by then reports the shrunk context, and carries it onto the mapped `compactionSummary` as `tokensBefore` (OW-kelomi).
That is the same quantity Pi's `tokensBefore` names, which is the point — two markers on one screen must not give one name to two different things.

**Pi** compacts in response to a `{ type: "compact" }` command. It refuses when
the whole context still fits inside `keepRecentTokens` ("Nothing to compact
(session too small)"; the default is 20000, confirmed against 0.84.2's
`prepareCompaction`), so the capture lowers that knob in the throwaway state
dir before priming. The successful `compaction_end` reported **tokensBefore
17660 → estimatedTokensAfter 4040** (a 77% estimated reduction) along with the
summary text and `firstKeptEntryId`. Pi does not re-emit that summary through
`message_start`/`message_end`, so the reducer builds the `compactionSummary`
message from `compaction_end` itself — verified by the fixture, whose only
events after `compaction_start` are `compaction_end` and the command response.

Pi and Codex therefore differ in what a compaction can show.
Pi has a summary and a real before/after figure, both on the item itself.
Codex has no summary at all, and one figure rather than two: the pre-compaction size, which the item does not carry and the adapter takes from the token-usage stream.
One `Message.svelte` renderer covers both — marker always, summary and token figure only when present.

## Observed fork-from-past, the 2×2 of {Pi, Codex} × {rewind, new session} (OW-mewiga)

Run on the work laptop 2026-08-18, **pi 0.84.2 / codex-cli 0.147.0**, by
`resources/probes/fork_probe.py`. Until this, nothing had ever run a fork on
either backend — `DESIGN.md:21` and HANDOFF finding 7 asserted support from
`rpc.md` and the Codex bindings alone. All four cells ran; the corrections to
finding 7 and `DESIGN.md:21` landed with this work (HANDOFF findings 43–48).
Every run used a throwaway workspace and a throwaway state dir
(`PI_CODING_AGENT_DIR` / `CODEX_HOME`, credentials copied in) — no corpus
session was ever forked, since Pi's on-disk fork behavior was still unproven
when the probe was first built and the throwaway setup made either outcome
safe. Codex
threads were **not** `ephemeral`, because the on-disk residue is the question.
New-session cells end with a completed assistant turn *inside* the fork; rewind
is proven against disk, not against the response (finding 30: a vetoed Pi fork
reports `success: true` with `cancelled: true`).

**Pi, rewind (RPC `fork`).** Exists: returns `{ text: "<forked-from message>",
cancelled: false }`. The surprise is on disk. The adapter docblock
(`pi/process.ts:343`) says `fork` "rewinds the active branch of the SAME
session file in place"; on 0.84.2 it is **copy-on-write** — the active file is
left byte-identical (sha unchanged, its last entry still the abandoned `BETA`
assistant reply), and the post-fork re-ask lands in a **new** file whose header
carries a `parentSession` pointer back. The abandoned tail always survives.
Corroborated by the corpus: 81 of 419 Pi files carry in-file sibling branches
under one parent id (the TUI `/fork` shape). Both routes preserve; neither
destroys. **No destructive-rewind warning is warranted** — the open question the
cell existed to settle (HANDOFF 43). That the adapter still returns an unchanged
`ref` after a fork that moved the active file is the open concern in OW-pifowo.

**Pi, new session (RPC `clone` + `switch_session`).** Exists: `{ cancelled:
false }`. The highest-value unknown answered: **`clone` takes no entry id.** Per
`rpc.md` and confirmed live, it duplicates the *whole active branch* into a new
session at the current position — no per-entry parameter — so branching into a
new session from a chosen point is a composition (`fork` then `clone`, or
`clone` then `switch_session`). The RPC process does **not** auto-switch to the
clone (`get_state` still reports the original), so the probe `switch_session`s
in and drives a real turn: assistant replied `EPSILON`, the clone grew to 9
entries, the original untouched (HANDOFF 44).

**Codex, new session (`thread/fork` with `lastTurnId`).** Exists, wired and
used by the adapter (`codex/adapter.ts:391`). `lastTurnId` (inclusive) returns
a `Thread` with a fresh `id`, `forkedFromId` set to the parent, and its own
`sessionId`; the probe drove a real turn in the fork (assistant replied
`GAMMA`). On disk the new rollout's `session_meta.payload` carries
**`forked_from_id`** (snake_case) — the on-disk mirror of the protocol's
`Thread.forkedFromId` (finding 21). The fork writes nothing to the parent
rollout — this parent was idle, and a mid-stream one keeps writing its own turn
(OW-gojado, below); 21 of 597
corpus files carry `forked_from_id` (HANDOFF 45).

**Codex, rewind (`thread/rollback`) — unavailable, by design.** The method is
still in the 0.147.0 schema, but its `ThreadRollbackParams` description reads
verbatim "DEPRECATED: `thread/rollback` will be removed soon" and its docstring
warns it edits only history without reverting file changes. The probe records
the deprecation from the live schema rather than firing a command slated for
removal, which the adapter deliberately never calls (`codex/adapter.ts:370`).
*Codex cannot rewind in place*; rewind on Codex is expressed as a new-session
fork through an earlier turn — exactly the adapter's design. This is a reported
result, not a probe failure (HANDOFF 46).

Artifacts: the re-runnable probe `resources/probes/fork_probe.py` (`--backend
pi|codex` to run one side, `--no-fixtures` to record without writing them), a
fork fixture per backend at `resources/fixtures/{pi,codex}/fork.jsonl` (both
scrubbed per `resources/fixtures/README.md`), and the two command-surface
deltas as HANDOFF findings 47 (`rpc.md` 32 commands vs `PiCommand`'s 11) and 48
(`ClientRequest.json` 133 methods vs the adapter's ~11).

### Settling the fork's returned ref (OW-pifowo, OW-22)

Run on the work laptop 2026-08-19, **pi 0.84.2 / codex-cli 0.148.0**, by the
re-runnable `resources/probes/fork_probe.py` (the same vehicle as OW-mewiga
above; the `pi_rewind` and `codex_new_session` cells now carry these checks).
This closes the open concern the OW-mewiga cell flagged — what the adapter's
`ref` should be after a fork.

**Pi: the active `sessionFile` moves AT the fork call.** `active_file_moves_at_fork:
true` — the process's active file moves F1→F2 at the `fork` call itself, before
any re-ask, while `original_file_unchanged: true` (copy-on-write, F1 byte-
identical). F2 carries header `parentSession`→F1 (`new_file_parentSession`).
So the adapter must re-adopt the moved file — returning an unchanged `ref` (the
old defect) leaves the server keyed to the abandoned pre-fork branch.

This run also read `moved_file_on_disk_at_fork: false` and concluded F2 materialises only on the next prompt.
**That half did not survive.**
The 2026-08-20 run read `true` at a moved instrument, and the 2026-09-15 home-server run on `pi 0.85.1` read `true` again with the `get_state` back where this run took it — the first round-trip after the `fork`.
F2, a fork at the second user message, was on disk when the fork returned, already carrying the rewound prefix (a fork at the first was not, on `pi 1.2.0`: OW-tigaye); see "Pi's mid-stream fork, and the forked file on disk, re-measured at the instrument (OW-gajesu)" at the end of this file, and read what follows here under that answer.

**Codex: the forked rollout is flushed to disk before any turn.**
`forked_on_disk_before_turn: true`, `thread_read_forked_before_turn_ok: true`,
`forked_from_id_before_turn` set — Codex mints a new thread the current adapter
is NOT driving and flushes its rollout immediately. The adapter therefore
correctly returns the new thread's ref while leaving its own
`currentRef`/`threadId` on the parent thread; nothing to re-key.

**The conclusion drawn here — "so a fresh attach on the returned ref finds it" —
did not survive `codex-cli` 0.154.0**, where a second app-server process cannot
open a thread the parent's process still holds. See "Forking the most recent
turn and attaching the fork, on all three backends" at the end of this file, and
OW-lajehi. The flush itself still measures true; it is the inference that is
retired.

**Correlator bug fixed in the probe.** `resources/probes/fork_probe.py`'s
`PiSession.response()` scanned `self.raw` from the start on every call, so a
*second* `get_state` returned the first cached response — the `pi_rewind` cell
had survived only because it called `get_state` once, and could not have caught
the active-file move above without this fix. Fixed to capture
`mark = len(self.raw)` before the send and scan only `self.raw[mark:]`, the same
shape `PiSession.turn` already uses.

**Resume proof (one-off, not in the automated probe).** A separate throwaway
run resumed each file with a fresh `pi --mode rpc --session <file>`: resuming F1
(the untouched original) replays the abandoned pre-fork branch — the fork is
LOST — while resuming F2 gives the forked+re-asked branch. This is what makes
re-adopting F2 load-bearing rather than cosmetic. Not folded into
`fork_probe.py` (a resume harness is more than the cell needs); recorded here as
observed.

What a fork at the second user message with no subsequent prompt costs is therefore a real file, settled against this section's own reading; on `pi 1.2.0` a fork at the first left none until its first prompt (OW-tigaye).
The 2026-09-15 run read `moved_file_on_disk_at_fork: true` and `moved_file_messages_at_fork: ALPHA -> ALPHA`, so F2 was in the sessions directory before any prompt, carrying the branch up to the fork point.
`src/server/sessions/walk.ts` readdir-walks that directory to build the picker, so a user who opens an edit on a later message, forks, and changes their mind leaves a session there to be listed.
Whether the listing should filter it is a separate question, and OW-ruyewe is where it lives (moved from OW-vezipo by D27 on 2026-10-01).

### Settling second-message semantics and mid-stream fork behavior (OW-yudoni)

Run on the work laptop 2026-08-20, **pi 0.84.2**, by the same re-runnable
`resources/probes/fork_probe.py` vehicle: `python3 resources/probes/fork_probe.py --backend pi --no-fixtures`.
The existing `pi_rewind` cell now primes three turns, forks at the **second**
user message, and then attempts a second fork while a long turn is already
streaming.

**Forking at the second user message is exclusive.** The fork response named
`Say exactly: BETA`, but the proof was read from state, not trusted from that
response: `get_messages` immediately after the fork contained only
`ALPHA -> ALPHA`, with no `BETA`; after the re-ask it contained
`ALPHA -> ALPHA -> DELTA -> DELTA`; and the new branch file on disk carried
the same four messages and no `BETA`. Pi therefore already matches the edit
contract "fork at message N, new branch ends just before it", so
`src/server/adapters/pi/process.ts` needed no index shift.

**Forking while a turn is streaming succeeds, and this run read it as killing that turn.**
The probe started a long prompt, observed `get_state.isStreaming: true`, then sent `fork`.
Pi returned `success: true` with `{ text: "Say exactly: ALPHA", cancelled: false }`, and the `get_state` after that fork reported a different active `sessionFile` and `isStreaming: false`.
`agent_settled` still arrived, but with no assistant text.
That much is what this run earned; the abandonment itself — nothing of the reply in the file the turn was streaming into — was not shown until the 2026-09-15 home-server run on `pi 0.85.1` opened that file, in the OW-gajesu section at the end of this file.

**Two things that run recorded were not evidence for that**, and the cell was changed so a later run could carry the weight this prose claims (OW-gajesu).
It forked at the **first** user message, where the exclusive semantics proven just above empty the new branch whatever became of the turn — so `messageCount: 0` and an empty `get_messages` were tautologies, not corroboration; the cell now forks at the second.
And it read the new branch rather than the file the turn was streaming into, which is where a partial reply would have landed; the cell now reads that file too.
What survives from *this* run is `isStreaming: false` plus a settle with no assistant text.
The rest is supplied by the 2026-09-15 home-server run on `pi 0.85.1`, which forked at the second entry and found the expected two messages, and read the streamed-into file and found the prompt plus an assistant entry with no text — see the OW-gajesu section at the end of this file.

**One older timing claim was contradicted, by a run that had moved the instrument — and the contradiction has since been confirmed at the original instrument.**
The 2026-08-19 OW-pifowo run observed `moved_file_on_disk_at_fork: false`; this one observed `true`, but had inserted a `get_messages` round-trip between the `fork` and the `get_state`, so the two were not measuring at the same moment and the added latency was itself a candidate explanation.
The `get_state` is now back to being the first round-trip after the `fork`, as it was in 2026-08-19, and the 2026-09-15 run at that point read `true` as well.
`false` is retired: it did not survive a run at its own instrument.
That is not a disproof of the latency hypothesis — the CLI version and the machine changed too — and one sample of a race is not an invariant.
The file move itself (`active_file_moves_at_fork: true`) held across all three runs.

### Forking a Codex thread mid-stream leaves the parent turn running (OW-gojado)

Run on the home server 2026-09-11, `codex-cli 0.154.0`, model `gpt-5.6-luna`, by a new `codex_fork_mid_stream` cell in `resources/probes/fork_probe.py`: `python3 resources/probes/fork_probe.py --backend codex --no-fixtures`.
This is the Codex half of the question the OW-yudoni section above answers for Pi, and it is the run D15 named as the one thing that would reopen its decision.
Every earlier Codex fork cell forked an idle thread, so what the parent did during a fork had never been observed at all.

The cell starts a thread the way `codex/adapter.ts` `start()` does — `sandbox: "danger-full-access"`, `approvalPolicy: "never"`, not ephemeral — primes one short turn, then starts a second turn asking for the integers 1 through 400 one per line and fires `thread/fork` into it.
It reports the **parent** thread only; no turn is driven in the fork.

**Streaming was confirmed before the fork, not assumed.**
The cell waits for two signals on the parent's `threadId` and refuses to report a result without both: a `turn/started` notification, and at least five `item/agentMessage/delta` notifications accumulating.
The run saw `turn/started` and five deltas, and no `turn/completed`, before it sent `thread/fork`.
Sleeping instead would have been unable to tell a surviving parent from a fork that landed after the turn had already finished, and that failure mode is silent, so the cell records `result: "unearned"` and the probe exits non-zero when either signal is missing.

**The fork succeeded, and the parent turn ran to completion.**
`thread/fork` returned a new thread id mid-stream without error; `thread/read` on that id succeeded, and its rollout was on disk with `forked_from_id` naming the parent.
No turn was driven in the fork — it is not this cell's subject.
After the fork call the parent emitted a further **300** `item/agentMessage/delta` notifications and then `turn/completed` with `turn.status: "completed"` and `turn.error: null`.
That delta count is a floor: the cell takes its mark after the fork *response* returns, so anything the parent streamed while the request was in flight is not counted.

**A complete reply landed in the parent's rollout on disk after the fork.**
The parent rollout was hashed immediately before the `thread/fork` request went out and again after the parent settled: `93e62f6c…` became `bfb474f6…`, and the file went from 21 lines to 26.
The same residual window applies as above and in the same direction — the seconds spent sending and answering the fork are credited to *after* it, so the disk evidence is not flattered by the gap.
Reading what those five lines contain rather than only that they changed, they are `event_msg`/`item_completed`, a `response_item` `message` with `role: "assistant"`, a `token_usage_record`, `event_msg`/`token_count`, and `event_msg`/`task_complete`.
The assistant line carries 1491 characters beginning `1\n2\n3\n…` and ending `…398\n399\n400` — the whole answer, not a truncated one.
This is the check D15 called for in place of `codex_new_session`'s `parent_untouched`, which reads only the parent header's `forked_from_id` and could not have distinguished these outcomes.

**The rollout's own shape has changed since the committed fixture, which is why one assistant line landed and not two.**
`resources/fixtures/codex/fork.jsonl`, captured on 0.147.0, writes every reply twice: an `event_msg` with `payload.type: "agent_message"` *and* a `response_item` `message` with `role: "assistant"`.
On 0.154.0 the `agent_message` event is gone, replaced by `event_msg`/`item_completed`, and a `token_usage_record` line type appears that the fixture does not have.
So a reply is one assistant-text line now, not two.
Nothing in this section's conclusion turns on that, but the census of gained lines is recorded in the probe's JSON output for every run precisely so the next reader can see a shape change rather than infer one from a count.

**Two things this run does not establish.**
It measured one thread on one model — it shows that a surviving parent is what Codex does here, not that nothing can make it behave otherwise.
And it did not drive a turn inside the fork, so it says nothing about the fork's usability beyond being readable and on disk; `codex_new_session` covers that on an idle parent.

**What it does not need to establish**: the cell forked through the turn *before* the streaming one, and that is not a gap.
`resources/codex-protocol/v2/ThreadForkParams.ts` says of `lastTurnId` that "The referenced turn cannot be in progress", so a fork whose range includes the in-flight turn is not expressible; and `codex/adapter.ts` `fork()` computes `lastTurnId` as the turn *before* the fork point, so agentpane's own mid-stream fork excludes the running turn too.
The cell measured what production does.

So on Codex the parent turn survives a mid-stream `thread/fork` and finishes normally, where on Pi (OW-yudoni) it is abandoned.
The asymmetry D15 assumed on an inference is real and now measured.
D15's abort was, at this run, still a deliberate choice on the Codex side rather than a necessity, and whether to keep it was a separate decision this run did not take.
**Taken since:** OW-ziyobe took it on 2026-09-13 and OW-bakosi landed it the same day — the abort is Pi-only now, and Codex no longer has one.

### A mid-stream fork on Claude Code loses the partial reply, but only because agentpane kills the process (OW-japuzo)

Run on the home server 2026-09-11, `claude 2.1.268`, explicit `--model haiku` resolved by the CLI as `claude-haiku-4-5-20251001`, by a probe written for this: `python3 resources/probes/claude_fork_probe.py`, whose two cells are `--cell kill` and `--cell fork`.
It is a separate file from `fork_probe.py` because that probe's cells are JSON-RPC clients where a fork is one request on a live server, and Claude Code has no RPC surface for a fork at all — a fork there is a process spawn carrying `--fork-session`.

This is the third and last backend to be asked D15's question.
D15 was headed "agentpane stops a streaming turn before forking it, on every backend" at the time of this run, and reasoned about Pi and Codex only; Claude Code did not appear in it once.
The abort was then client-side and backend-agnostic (`src/client/controller.ts` `forkAndSubmit`, the `isStreaming` check), so it had always applied to Claude too, and nothing had ever looked at what it costs there.
**Both retired since:** `aafde65` retitled D15 to "only where the backend abandons that turn anyway, which is Pi" on 2026-09-13, and OW-bakosi made `forkAndSubmit`'s check `ref.backend === "pi" && ...isStreaming` the same day, so the abort is no longer backend-agnostic and no longer reaches Claude at all.

**The command line differs from production, deliberately.**
Production spawns `direnv exec <cwd> sbox -- claude -p ...` (`claude/process.ts` `buildClaudeSpawnCommand`), but `direnv` was not on PATH on the home server at the time of this run, so the probe spawns `claude` directly and passes by hand the `--permission-mode bypassPermissions` that sbox injects — as 10 of the 11 captures under `resources/fixtures/claude/` do, the exception being `permission-request`, which needed a live prompt.
It also passes `--tools ""`, which production does not.
Neither deviation reaches what is measured here: what sbox changes is filesystem reach, and store flush timing, process lifetime and delta arrival do not go through it.
The exact line, both cells, was `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-mode bypassPermissions --tools "" --model haiku --session-id <uuid>`, in a throwaway git repository under the temp area so the probe's sessions land in their own `~/.claude/projects/` directory and never in this repo's.

`--tools ""` is there because the first run of this probe was silently unearned: asked for the integers 1 through 400, haiku called `Bash` and then streamed an 88-character "the counting is complete" coda, so the six text deltas the cell waited for were the end of the turn and the kill landed after it had finished.
Text streaming is the whole subject, so the prompt has to be answered by generating text.
What the flag does was then checked directly rather than inferred from the next run not calling `Bash`, which is also what a coincidence looks like: on 2.1.268, with `--tools ""`, `system:init` advertises no built-in tools and the model replies that it has no `Bash` tool available.
It does **not** remove MCP tools, which `init.tools` still lists, so these records are sensitive to the operator's MCP configuration; no `tool_use` line appears in any gained-line census below.

**Streaming was confirmed before each action, not assumed.**
Each cell waits for a `stream_event`/`message_start` on the parent plus forty accumulating `content_block_delta` text deltas with no `result` yet, re-reads the buffer at the instant of the action to confirm the turn still has not settled, and records `result: "unearned"` with a non-zero exit if any of that is missing.
The re-check was this probe's addition and not inherited: at the time of this run `fork_probe.py`'s `codex_fork_mid_stream` fired `thread/fork` straight off its wait's return and gated only on the wait, and the gap between the two is real there too — closed there on 2026-09-13 by OW-wifibe, which also carried this probe's disk gate across.
The threshold is forty rather than that cell's five for the reason the tool-call run showed: a low threshold cannot tell the answer streaming from the coda after it, and that failure mode is silent.
The gate also covers the **disk** read, because the headline below is an absence on disk and a store file that was never resolved produces the identical absence; an unresolved path, a missing baseline, or a store whose existing lines change under the cell all fail it.

#### 1. The store gains no assistant content at any point during the turn

The `kill` cell reproduces what `claude/adapter.ts` `fork()` did at the time of this run: `replaceProcess` sets `previous.live = false`, rejects the pending controls, and awaits `previous.proc.kill()` before respawning.
That kill is gone as of OW-razoki (2026-09-13) -- `fork()` no longer touches the parent's child -- so this cell now reproduces nothing agentpane does, and stands only as the measurement of what the kill cost.
The cell kills the same way `ChildClaudeProcess.kill()` does — stdin closed, SIGTERM, a two-second grace, SIGKILL — and SIGTERM was enough (exit code 143, no escalation).

It reads the store at four marks across the reply and kills at the last, because one sample cannot tell "the store never gains assistant text mid-turn" from "it had not gained any at the one point we looked".
All four marks landed mid-turn, and the file was **byte-identical at every one of them**:

| mark | deltas | chars streamed | store | sha256 | gained since previous |
| --- | --- | --- | --- | --- | --- |
| 1 | 41 | 230 | 24 lines | `be0b9d83…` | 2 `queue-operation`, 1 `user:text`, 1 `attachment` |
| 2 | 87 | 579 | 24 lines | `be0b9d83…` | nothing |
| 3 | 121 | 851 | 24 lines | `be0b9d83…` | nothing |
| 4 | 160 | 1163 | 24 lines | `be0b9d83…` | nothing |

The four lines gained by the first mark are the prompt going in.
**No assistant content of any kind — not a text block, not a thinking block, not a partial — appeared at any mark**, across 41 to 160 deltas and 230 to 1163 characters, the latter about 78% of the 1491-character reply this prompt eventually produces.
The file had 20 lines and `f7dc849f…` after the priming turn quiesced.
The kill added exactly one more line, a `last-prompt`, for 25 lines, and the immediate and quiesced post-kill reads agree on that, so nothing arrived late from a dying writer either.

Note where the first row's numbers come from: 41 is the first poll past the threshold of forty rather than a chosen value, and both figures are the state at the first of the four marks, three marks *before* the kill rather than at it.

The census does detect assistant text when there is any: in the contaminated first run, where the turn completed around the kill, the same code reported an `assistant:text` line of 109 characters landing in exactly that window.
So the null here is the CLI's behaviour and not an artifact of how the lines are read.

The `fork` cell closes the remaining span in one run.
It reads the parent's store twice — the instant the parent's `result` is seen, and again once the writer has quiesced:

- at the fork (40 deltas): 24 lines, `2f87b565…`
- at `result`: 24 lines, `2f87b565…` — **byte-identical, nothing gained**
- after quiescing: 26 lines, `fbff2821…`, gaining one `assistant:thinking` and one `assistant:text` of 1491 characters

So on 2.1.268 a `claude -p` session's assistant message reaches `~/.claude/projects/<munged-cwd>/<session-id>.jsonl` only at the end of the turn, and strictly *after* the wire has said the turn is over.
Between them the two cells cover the span from 40 deltas to past `result` with no assistant content on disk anywhere in it, in two independent sessions.
**The loss to a kill is therefore total, and it matches Pi's in effect while differing from it in cause.**
On Pi the CLI abandons the turn whatever the client does (OW-yudoni).
On Claude the CLI would have finished it; agentpane kills the process hosting it.

This replaces a weaker claim an earlier draft of this section made from a single mid-turn sample and a cross-run comparison of two sessions that were never measured at the same point.

#### 2. The parent turn survives a fork spawned beside it

The `fork` cell leaves the first child running and spawns the fork as a **second** child: `--resume <parent-id> --resume-session-at <entry-uuid> --fork-session --session-id <uuid>`.
Nothing in `adapter.ts` was changed; this establishes what the CLI permits before anyone decides what the adapter should do with it.

The parent finished normally with a second child alive beside it.
After the fork mark it emitted a further **160** text deltas and then `result` with `subtype: "success"` and `is_error: false`, and its store ended up with the whole 1491-character reply, `1\n2\n3…` through `…398\n399\n400`, durably, in the session agentpane lists.
That count is a floor: the mark is taken as soon as the second `Popen` returns, so deltas the parent streamed while the second process was starting fall into neither number rather than being credited to the parent's post-fork total.

The fork came up as a genuine session rather than a process that merely started.
It adopted the session id it was given — `init.session_id` equal to the uuid passed, about eight seconds after the spawn — answered its own prompt with `BETA` and `result` `subtype: "success"` while the parent was still counting, and has its own 24-line store file.
Two `claude` children with live turns overlapped on the same workspace, one resuming the other's store file mid-write, and neither reported an error.

#### What this means for D15

**Claude sits on Codex's side of the line.**
The parent turn is capable of surviving a fork; what ends it is agentpane's kill, not the CLI.
Pi is the only backend where the loss is forced.

That makes D15's uniformity argument harder rather than easier, in two ways.
Its remaining case is "Pi cannot be brought to match, so the alternative is a permanent split" — and the split is now one backend against two, not one against one.
And the cost of the abort is larger on Claude than the Codex run made it look.
D15 records that on Codex the surviving turn "wrote its whole reply durably into the parent's rollout" and so the tokens are spent either way; on Claude the killed turn writes nothing at all, so agentpane's abort destroyed a reply that would otherwise have landed.
**Spent rather than paid:** that cost is what OW-bakosi removed on 2026-09-13 by making the abort Pi-only, which is the finding of this run acted on rather than a contradiction of it.

**Where the distinction does not survive contact** is the shape of the survival.
Codex survives by construction: one app-server process hosts many threads, `thread/fork` mints a thread beside the parent, and there is nothing to kill.
Claude would survive only by running two processes at once, which is a thing the CLI allows and the adapter did not do at this run.
So "Claude is like Codex" was true of the backend and not yet true of anything agentpane could ship.
**Shippable since:** OW-razoki made the adapter do exactly that on 2026-09-13 — `ClaudeAdapter.fork()` runs nothing and returns the `StartOptions` for a second child, `replaceProcess` is gone, and `SessionManager` parks the recipe in `#pendingForks` until the attach spawns it.

This run takes no decision. `OW-ziyobe` is the card that takes D15's, and it is blocked on this one; the contradiction above is for it to retire.

#### What this run does not establish

It measured one workspace, one model, and one fork point, on two turns each.
It shows that a surviving parent is available on Claude Code, not that nothing can make it behave otherwise.
The store samples begin at 40 deltas, so the first seconds of a turn are unsampled; what they cover is everything from there to past the end.

It also did not fork *into* the streaming turn, and the reason is not the one Codex has.
On Codex `lastTurnId` is **inclusive** of the named turn and the schema forbids naming one in progress, so `codex/adapter.ts` `fork()` computes the turn before the fork point; on `codex-cli 0.156.0` a fork named that way kept history through that turn's `task_complete` (OW-buligi, below).
On Claude `--resume-session-at` is **inclusive** of the named entry (OW-mayuza), and the exclusion here is just where the probe put its fork point: the last entry of the quiesced priming turn.
Production would name the entry immediately before the long prompt's `user` line, which `listForkPoints` supplies as `previousUuid` — and the census above shows a `queue-operation` line can sit between those two.
The two backends land on the same range for opposite reasons, and the probe's range is production's approximately rather than exactly.

**Settled by OW-razoki (2026-09-13), by not needing an answer.**
`fork()` now mints the fork's session id and the `StartOptions` that spawn it and runs nothing, so the fork gets its own adapter, its own `Ownership` and its own control channel by the path that already attaches a session -- the parent's single child is never displaced and `replaceProcess` is deleted.
The paragraph below sized the alternative that was weighed and rejected, two children under one adapter, and is kept as that record.

**Open at the time of this run, and not designed around here: whether a second concurrent child is cheap in the adapter.**
The CLI permits it; the adapter is written for one child.
`Ownership` is a single nullable field on `ClaudeAdapter` and `replaceProcess` is written as a swap over it; the control channel has one `controlNamespace` and one `pendingControls` map per adapter, which `replaceProcess` rejects wholesale on a fork; and `SessionManager.fork`'s docblock records that Claude "takes Pi's path here" through `#adoptRef`, re-keying the session table because `adapter.ref` changes.
A surviving-parent fork would take Codex's path instead — the adapter's own `ref` unchanged, the returned ref naming a session this adapter is not driving — and something would then have to drive that session.
Whether that is a small change or a real refactor is a question for whoever takes the decision; this run only removes the reason to assume the backend forbids it.

### A fork through agentpane leaves the parent's turn running and answers on its own child (OW-razoki)

Run on the home server 2026-09-13, `claude 2.1.270`, `direnv 2.37.1`, every turn on `--model haiku` (the standing authorization condition), passed as the session's `model` through the API.
This is the run OW-japuzo's section could not be: that one measured a probe's kill against a probe's spawn, and this one drives the real server over the production spawn path.

**Nothing about the command line differs from production.**
`bun run start` on port 4321, driven over the HTTP API with an `/api/events` SSE reader deciding when a turn was genuinely mid-stream.
Each session's workspace was a throwaway `git init` directory under the session scratchpad, so the stores landed in their own `~/.claude/projects/` directories and never in this repo's; all of them were removed afterwards.
The fork's child, read out of `ps` while it was alive, was:

```
claude --permission-mode bypassPermissions -p --input-format stream-json --output-format stream-json \
  --verbose --include-partial-messages --model claude-haiku-4-5-20251001 \
  --resume 58cef8cf-b562-491f-b1e0-50e375bec767 \
  --resume-session-at 7c4670f1-4273-4c99-96b8-21022c32d966 \
  --fork-session --session-id 76e81bd6-d5d2-496b-a2f3-86b6e8590dd5
```

which is `buildClaudeSpawnCommand`'s fork shape with sbox's `--permission-mode bypassPermissions` injected, reached through `direnv exec <cwd> sbox --`.

#### 1. The parent finishes its reply, and the reply reaches disk

Every run forked while the parent's second or third turn was streaming, confirmed at the instant of the fork by an `isStreaming: true` status plus several hundred accumulated characters of assistant text, not by a timer.

| fork point | parent text at fork | parent's final reply | store growth after the fork | reply on disk |
|---|---|---|---|---|
| `session-start` | 470 chars | 3702 chars | 7439 bytes | yes |
| a real store entry | 490 chars | 3906 chars | 7491 bytes | yes |
| a real store entry, fork driven concurrently | 496 chars | 8536 chars | 12549 bytes | yes |

The store growth is the whole point: at the moment of the fork the parent's file did not yet carry a byte of that reply, which is OW-japuzo's finding unchanged on 2.1.270.
Under the old `replaceProcess` the kill landed exactly there and all of it was lost.
The `POST .../fork` route returned `201` in under 10ms in every run, because `fork()` now only mints an id and builds `StartOptions`.

#### 2. The fork inherits the parent's truncated history, and only that

Forking at a real store entry rather than `session-start` is what exercises `--resume --resume-session-at --fork-session`, and the two are different code paths in `ClaudeAdapter.start`, so both were run.

The parent was told a codeword on turn 1, answered `second` on turn 2, and was mid-way through a long essay on turn 3 when the fork was taken at the entry preceding turn 2's prompt.
Asked "What is the codeword, and have we discussed bicycles?", the fork answered:

> PLATYPUS, and no, we haven't discussed bicycles.

So the fork carried turn 1 across and carried neither turn 2's cut nor the turn 3 the parent was still streaming — truncation inclusive of the named entry, as OW-mayuza has it, now observed through agentpane rather than through a probe.
The fork's own `~/.claude/projects/<munged-cwd>/<fork-id>.jsonl` exists and is a different file from the parent's, and `GET /api/sessions?cwd=<workspace>` lists both sessions.

#### 3. Two children, two live turns, one workspace

The first attempt to show this counted every process named `claude` and proved nothing: the server had been kept alive across runs, so nine children from earlier sessions were still resident, and one of the things named `claude` on this machine is the Claude Code CLI driving the session doing the measuring.
Counting by the two `--session-id` values under test is the measurement that means something.

With the parent still streaming, the fork was attached and prompted without waiting:

```
parent pid 964  --session-id 58cef8cf-...   parent isStreaming = true, 496 chars in
fork   pid 1030 --session-id 76e81bd6-...   fork   isStreaming = true
```

Both children held live turns at the same instant, on the same workspace, and both turns completed: the parent with 8536 characters written durably, the fork with its answer and its own store.
That is the CLI tolerance OW-japuzo measured with two hand-spawned children, now reached through agentpane's own adapters — one adapter and one `Ownership` each, which is what made it cheap.

**Not established here.**
Nothing was measured about a fork of a fork, about two forks of one parent taken together, or about what happens when the parent's turn fails rather than succeeds.
Nothing was run on Pi or Codex: this section is Claude Code only, and Pi remains the one backend whose fork moves the live process's own file.

## Observed favicon badge across engines, and the limit of headless focus (OW-diyuwu)

Recorded 2026-08-18. Two separate things: what headless Chromium refuses to
give the badge, and a one-off check that Gecko does what Blink does. Neither is
a second Playwright project — `playwright.config.ts` stays Chromium-only,
because a second project doubles the runtime of every browser test to cover one
claim.

**Headless Chromium cannot report a page as unfocused.** Playwright drives the
`chromium-headless-shell` build, which answers `document.hasFocus() === true`
and `visibilityState === "visible"` on every page unconditionally. Four levers
were probed and all four moved neither value:

| Lever | Result |
|---|---|
| A second page in the same context, `bringToFront()` | `hasFocus` true, `visibilityState` visible, on both pages |
| `window.blur()` from page script | unchanged |
| CDP `Emulation.setFocusEmulationEnabled({enabled: false})` | accepted, no effect |
| CDP `Page.setWebLifecycleState({state: "frozen"})` | accepted, no effect |

The full `chromium` build does model focus, but does not launch on this
machine: `chrome_crashpad_handler: --database is required`, then the browser
dumps core. So `e2e/badge.spec.ts` stubs `document.hasFocus` in the harness and
carries the rest of the chain, and the focus decision itself is proven over the
pure reducer in `src/client/favicon.test.ts`.

**Firefox 153.0, one-off, headless, against the same harness.** The static
two-file swap is not a Blink-only trick:

| Claim | Observed in Gecko |
|---|---|
| The module creates the `<link rel="icon">` `harness.html` does not declare | 1 element, `href=/favicon.svg` |
| A turn ending unfocused swaps the href | `/favicon.svg` → `/favicon-badged.svg` |
| Focus returning swaps it back | `/favicon-badged.svg` → `/favicon.svg` |
| `public/favicon-badged.svg` parses in Gecko's SVG decoder | decodes 16x16 |
| Gecko acts on the swap rather than ignoring it | a network request for `/favicon-badged.svg` fires on the change |

Reproduce with `bunx playwright install firefox`, `bunx vite --port 5199`, and
a script that drives `window.harness` the way `e2e/badge.spec.ts` does.

**What is still not observed anywhere: the tab strip itself.** Every engine
above is headless and has no tab strip to repaint. The request Gecko fires on
the swap is the closest proxy available here, not the pixel. Tracked as
OW-yiduso.

## Observed streaming cost before and after `$state.raw` (OW-detepa)

Recorded 2026-08-19 on the home server (Intel i3-4010U, 4 cores), Playwright's
bundled headless Chromium 1.62.1. Both runs are a **production build** of
`e2e/perf.html` — `./node_modules/.bin/vite build --config vite.perf.config.ts`,
then `python3 -m http.server 5199 --directory dist/perf`, then
`PERF_URL=http://127.0.0.1:5199/e2e/perf.html bun e2e/perf-probe.ts`. Not under
`bun run dev`: there Svelte's `get_stack`/`get_error` tracing dominates the
profile and roughly doubles every figure.

Median wall time of one `upsert` event, 60 events per cell, before is `5af4a5e`
and after is the same tree with `view` at `src/client/App.svelte` switched from
`$state` to `$state.raw`:

| Scenario | selected before | selected after | background before | background after |
|---|---|---|---|---|
| short transcript (15 msgs), 2 sessions | 8.90ms | 1.00ms | 7.60ms | 0.20ms |
| long transcript (180 msgs), 2 sessions | 78.00ms | 7.90ms | 74.20ms | 1.70ms |
| long transcript (180 msgs), 400 sessions | 92.60ms | 7.30ms | 91.20ms | 5.50ms |
| short transcript (15 msgs), 400 sessions | 21.10ms | 1.90ms | 22.30ms | 1.60ms |

The DOM-mutation counts the harness collects are unchanged across the swap — 21
for the selected session, **0** for the background one, in every scenario both
before and after. That is the point: the work removed produced no pixels.

**The call counts the jsdom test discriminates on.**
`src/client/App.streaming-cost.test.ts` counts `renderMarkdownWithFences`
through a `vi.mock`/`importOriginal` spy, over ten deltas driven through the
real `reduceServerEvent` and a controller that publishes the way
`controller.ts`'s `publish()` does:

| Assertion | Before | After |
|---|---|---|
| ten deltas for a **non-selected** session, 8-turn selected transcript | 160 | 0 |
| ten deltas for the **selected** session, 8-turn transcript | 171 | 11 |
| ten deltas for the **selected** session, 24-turn transcript | 491 | 11 |

160 is 16 rendered markdown blocks × 10 events, all of it for a session with no
DOM on screen. The second pair is the constancy claim: after the change the
cost of a delta no longer tracks the length of the transcript behind it.

## Observed sidebar sort cost before and after memoising `summaries` (OW-jineli)

Recorded 2026-08-19 on the same machine and the same production-build recipe as
the section above, except that the static server was
`./node_modules/.bin/vite preview --config vite.perf.config.ts --port 5199
--strictPort` (it binds `localhost`, so `PERF_URL` has to say `localhost` rather
than the probe's `127.0.0.1` default). `e2e/perf-probe.ts` now carries that
recipe; it used to give the `bun run dev` one, which is the wrong instrument.

Both sides are on top of OW-detepa's `$state.raw`, so this is what is left after
it. Before is `6f65b16`, after is the same tree with `sortedSummaries` reading a
`summaries` derived instead of `view.state.summaries`. Median wall time of one
`upsert`, 60 events per cell, and because the run-to-run spread at 400 sessions
is wider than the effect in a single run, each cell is the **median of three
full probe runs**:

| Scenario | selected before | selected after | background before | background after |
|---|---|---|---|---|
| short transcript (15 msgs), 2 sessions | 1.00ms | 0.90ms | 0.30ms | 0.20ms |
| long transcript (180 msgs), 2 sessions | 5.30ms | 5.30ms | 1.10ms | 1.40ms |
| long transcript (180 msgs), 400 sessions | 7.80ms | 6.50ms | 3.40ms | 1.90ms |
| short transcript (15 msgs), 400 sessions | 1.90ms | 1.00ms | 1.70ms | 0.70ms |

The 2-session rows are the control and they do not move, which is what a sort of
two elements should cost. The saving is the whole of the corpus-size term: at
400 sessions a background event drops to what a 2-session one costs.

**The call counts the jsdom test discriminates on.**
`src/client/App.sort-cost.test.ts` counts `recency` — now exported from
`src/client/time.ts` so it can be spied on — through the same
`vi.mock`/`importOriginal` vehicle, over 22 `upsert` events (11 deltas each into
two sessions) with 8 summaries listed:

| Assertion | Before | After |
|---|---|---|
| 22 upserts, selected and background | 308 | 0 |
| one publish carrying a genuinely new `summaries` array | 14 | 14 |

308 is 22 events × the 14 calls one sort of 8 summaries costs — a full re-sort
per token, for a list that did not change. The second row is the guard: the
memo must not stop the list re-sorting when it really is re-listed.

## Observed perf-harness cost before and after answering fork points (OW-sibebe)

Recorded 2026-09-13 on the home server (4 cores), `bun 1.3.14`, `@playwright/test 1.62.1`, headless Chromium, on the production-build recipe in `e2e/perf-probe.ts`'s docblock.
Before is `3880ea7`, after is the same tree with `e2e/perf-harness.ts`'s `forkPoints` answering one point per user message of the session the ref names instead of `[]`.

The divergence the card is about, measured directly in the built page rather than inferred: with the harness at `sessions: 2, seedTurns: 5, otherTurns: 5`, `[data-edit]` controls in the selected transcript number **0** before and **5** after -- one per seeded user message, which is what the real app draws.
So every perf figure recorded against this harness since OW-roveze was taken on a transcript one button per user message short.

Median wall time of one `upsert`, 60 events per cell, two full probe runs per side (the spread between the two runs is reported where they differ):

| Scenario | selected before | selected after | background before | background after |
|---|---|---|---|---|
| short transcript (15 msgs), 2 sessions | 0.60ms | 0.70ms | 0.20ms | 0.20ms |
| long transcript (180 msgs), 2 sessions | 3.60-3.70ms | 3.80-3.90ms | 1.40-1.50ms | 1.50ms |
| long transcript (180 msgs), 400 sessions | 4.40-4.70ms | 4.90-5.20ms | 2.80-4.30ms | 3.20-3.40ms |
| short transcript (15 msgs), 400 sessions | 1.30-1.40ms | 1.20-1.30ms | 1.10-1.20ms | 1.10-1.20ms |

`rendered` is 15 and 180 on both sides, as it must be: the fix adds buttons to existing messages, not messages.
The selected-session rows move by 0.1-0.5ms, at or just outside the run-to-run spread the 400-session rows already show; the background rows do not move at all, which is the control -- a background session's events touch no transcript DOM, so its cost cannot depend on how many controls that DOM has.
The honest reading is that the missing controls were costing a streaming delta little or nothing to *update*, and that what the empty answer was really hiding was first-paint and node-count fidelity rather than per-event cost.
That is worth knowing and was not knowable before the measurement: the card assumed the reported figures were a floor, and they are, but a shallow one.

## Observed assistant footer rows before and after merging them (OW-75)

Captured 2026-08-19 from the browser vehicle, not from a backend: `page.goto`
on `e2e/harness.html` at the config's 900×700 viewport, screenshotting the
`.transcript` element. What is on screen is `App.svelte`'s auto-preview of the
harness's stored session — one user turn and one completed assistant turn, both
stamped, which is what `harness.ts`'s `preview()` now serves.

Before, the assistant turn spends two rows: copy/expand on one, the timestamp
and model on the next.

![Assistant footer before OW-75: the buttons on one row, the timestamp and model on the row below](images/OW-75-before.png)

After, one row — facts at the left, buttons at the right, the row a user turn
already had.

![Assistant footer after OW-75: timestamp, model and buttons all on a single row](images/OW-75-after.png)

The captured `.transcript` is **228px** tall before and **203px** after. That
25px is one text line and the gap above it, and it is spent once per assistant
turn, so it compounds down a long transcript.

Both captures came from a throwaway spec under `e2e/`, deleted afterwards
rather than kept: a spec that writes files would write them on every
`bun run test:browser`. To retake them:

```ts
// e2e/shot.spec.ts -- run `SHOT=before playwright test e2e/shot.spec.ts`, then delete
import { test } from "@playwright/test";

test("capture", async ({ page }) => {
	await page.goto("/e2e/harness.html");
	await page.locator("[data-role='assistant']").waitFor();
	await page.locator(".transcript").screenshot({ path: `docs/images/OW-75-${process.env.SHOT}.png` });
});
```

The layout claim itself is asserted, not just pictured: `e2e/footer-row.spec.ts`
measures both boxes and fails if the meta is not centred on the buttons' line.

## Observed Claude Code stream-json surfaces (OW-yilabe)

Run on the home server 2026-08-25, **claude 2.1.238**, every live turn on
`--model haiku` (the owner's authorization condition; every turn came back on
`claude-haiku-4-5-20251001`). Not under sbox — the sbox spawn shape was
verified separately on 2026-08-25 and the protocol is sbox-independent. Every
capture ran with cwd inside a throwaway git repo under `/tmp` (`mktemp -d`,
`git init`, one `notes.txt`), so no project CLAUDE.md loaded and the project's
own session store stayed clean. The raw NDJSON of each scenario is committed
under `resources/fixtures/claude/`; each `.meta.json` carries the exact
invocation. The base invocation for every capture below, with per-scenario
flags appended as noted:

```bash
claude -p --model haiku --input-format stream-json \
  --output-format stream-json --include-partial-messages
```

Input lines are `{"type":"user","message":{"role":"user","content":[{"type":
"text","text":"..."}]}}`; closing stdin after the last message lets the CLI
finish the turn and exit.

| Checklist line | Observed |
|---|---|
| `--verbose` still required? | **Version-dependent.** It was not required on 2.1.238 or 2.1.247, but 2.1.267 rejects the full stream-json-input shape without it (`Error: When using --print, --output-format=stream-json requires --verbose`). The adapter passes it unconditionally. |
| `init` event | First line of every session; contents below. |
| Control channel | Exists on stdin/stdout; envelope and verified subtypes below. |
| `/compact` as a user message | Works; sequence below, fixture `compact.jsonl`. |
| `--resume <id> --fork-session` | New session id, parent untouched, history **copied**, no lineage marker; fixture `fork.jsonl`. |
| Pre-tip fork headless | **Exists** — the spawn-time flag `--resume-session-at`, hidden from `--help`. This row first said "none found"; corrected 2026-08-25 (OW-mayuza), evidence in the pre-tip fork paragraph below, fixture `fork-at-message.jsonl`. |
| Headless `-p` writes the store | **Yes** — every capture left `~/.claude/projects/-tmp-<munged-cwd>/<session-id>.jsonl`, plus a `memory/` dir. OW-votasi's enumeration will see adapter-driven sessions. |
| `--session-id <uuid>` | **Caller picks the id.** A `uuidgen`-style uuid passed in came back verbatim as `init.session_id` and named the store file; fixture `session-id.jsonl`. |
| Permission request shape | Captured under `--permission-mode default --permission-prompt-tool stdio`; shape below, fixture `permission-request.jsonl`. |
| Thinking on Haiku headless | **Haiku emits real thinking blocks headless, unprompted** — even the trivial `text-turn` capture opens with a `thinking` content block (`thinking_delta` + `signature_delta` streaming, 688-char signature). There is no absent-thinking finding to carry; the reducer must handle thinking on every turn. |

**The `init` system event.** The first stream line of every session. The
scrubbed line from `text-turn.jsonl`, with the three long name arrays elided
here (the fixtures carry them verbatim):

```json
{"type":"system","subtype":"init","cwd":"/tmp/ow-yilabe-scratch-2WnWbD",
 "session_id":"919cd270-8997-400d-bc1a-ea9d663f5153",
 "tools":["Task","Bash","Edit","Read","Write","WebFetch","WebSearch",…],
 "mcp_servers":[],"model":"claude-haiku-4-5-20251001",
 "permissionMode":"bypassPermissions","slash_commands":[…],
 "terminal_slash_commands":["doctor","color"],"apiKeySource":"none",
 "claude_code_version":"2.1.238","output_style":"default",
 "agents":["claude","Explore","general-purpose","Plan","statusline-setup"],
 "skills":[…],"plugins":[],
 "capabilities":["interrupt_receipt_v1","interrupt_cancel_queued_v1",
                 "msg_lifecycle_v1"],
 "analytics_disabled":false,"product_feedback_disabled":false,
 "uuid":"…","memory_paths":{"auto":"/example-home/.claude/projects/…/memory/"},
 "fast_mode_state":"off","fast_mode_disabled_reason":"sdk_opt_in_required"}
```

So identity reporting gets session id, resolved model id, permission mode, and
the tool list from line one. What `init` does **not** carry is a model *list*
— that lives on the control channel: an `initialize` control request's
response carries `models` (each with `value`, `resolvedModel`, `displayName`,
`description`, `supportsEffort`, `supportedEffortLevels`), plus `commands`,
`agents`, `account` (operator email — a fixture hazard, which is why the
initialize probe is not committed), `current_permission_mode`, `pid`, and
`session_state`.

**The control channel.** Client-to-CLI requests are
`{"type":"control_request","request_id":"<any string>","request":{"subtype":
"...",…}}` on stdin; the CLI answers on stdout with
`{"type":"control_response","response":{"subtype":"success"|"error",
"request_id":"<echoed>",…}}`. An unknown subtype errors by name
(`"Unsupported control request subtype: …"`), which is how the surface was
probed. Verified live (fixtures `interrupt.jsonl`, `control-discovery.jsonl`):

| Subtype | Observed |
|---|---|
| `interrupt` | Stops a streaming turn. Sent after 8 `content_block_delta`s of a count-to-500 turn; reply `{"subtype":"success","request_id":…,"response":{"still_queued":[]}}`, the partial assistant text still flushed, then `result` with subtype `error_during_execution`, `is_error:true`, and process exit 1. |
| `set_model` | Exists mid-session. `{"subtype":"set_model","model":"haiku"}` → success; a bogus model name → `error` "Model \"…\" is not a recognized model id", so success is validated, not blind. The later OW-derewo browser run below selected Haiku through this control and the subsequent turn and footer both reported `claude-haiku-4-5-20251001`. |
| `set_permission_mode` | Exists. `{"subtype":"set_permission_mode","mode":"bypassPermissions"}` → success echoing `{"mode":"bypassPermissions"}`. |
| `initialize` | Exists; response contents above. |
| `rewind`, `fork`, `checkpoint`, `list_checkpoints`, `resume`, `status` | All "Unsupported control request subtype" — probed for a pre-tip fork and found nothing on the control channel. The pre-tip lever turned out to be spawn-time, not a control subtype: `--resume-session-at`, below (2026-08-25, OW-mayuza). |

**Permissions.** Three regimes observed under `--permission-mode default`
(which the `--help` choices list omits — it lists `acceptEdits, auto,
bypassPermissions, manual, dontAsk, plan` — yet the flag value is accepted and
is also what `init` reports when the flag is absent):

- `Bash(date)` **ran with no request and no denial** — surprising; the
  expectation was headless default-mode would either ask or deny. No
  allowlist exists in this operator's settings; the mechanism (presumably the
  2.x auto-approval of safe commands — `claude auto-mode` exists) was not
  identified, only the behavior recorded.
- A write **outside cwd** (`touch /tmp/<file>` from the scratch repo) was
  hard-blocked without asking: a `system`/`permission_denied` event, an
  `is_error` tool_result, and the denial listed in `result.permission_denials`.
- An **in-cwd Edit** with the undocumented `--permission-prompt-tool stdio`
  flag (accepted on 2.1.238; the SDK's lever, absent from `--help` — without
  it the request never appears) produced a real ask on the stream: a CLI-
  initiated `control_request` with subtype `can_use_tool`, `tool_name`,
  `display_name`, `input` (the full Edit input, `old_string`/`new_string`
  included), `description`, `permission_suggestions` (e.g. `{"type":
  "setMode","mode":"acceptEdits","destination":"session"}`), and
  `tool_use_id`. Answered with `{"type":"control_response","response":
  {"subtype":"success","request_id":…,"response":{"behavior":"allow",
  "updatedInput":{…}}}}` — the edit then really ran (the file changed on
  disk). Fixture `permission-request.jsonl`.

**`/compact` as a stream-json user message**, on a session with two turns of
history (fixture `compact.jsonl`): `system`/`status` with `status:
"compacting"`, then `status: null` plus `compact_result: "success"`, a fresh
`init` for the same session id, a `system`/`compact_boundary` event with
`compact_metadata` (`trigger: "manual"`, `pre_tokens: 27614`, `post_tokens:
1333`, `cumulative_dropped_tokens`, `duration_ms`, `preserved_segment`), the
summary arriving as a **user** message ("This session is being continued from
a previous conversation…"), a `<local-command-stdout>Compacted
</local-command-stdout>` user line, and a final `result` with `num_turns: 0`
and an empty `result`. The store file keeps a `system` entry with subtype
`compact_boundary` ("Conversation compacted") plus the summary user message.

**Fork.** `--resume 919cd270-… --fork-session` (fixture `fork.jsonl`) minted
session id `471873f3-…`; the assistant correctly answered what the parent
session's turn had asked ("hello there friend"), proving shared history. On
disk the parent file is untouched and the new file carries a **full copy** of
the parent's user/assistant entries re-stamped with the new `sessionId` —
`grep` finds **zero** references to the parent id in the forked file: no
`parentSession`/`forked_from_id` analogue exists. Lineage is unrecoverable
from the store.

**Pre-tip fork (2026-08-25, OW-mayuza — correcting the original finding).**
This paragraph originally ended "there is no pre-tip fork headless", from
accurate probes that looked in the wrong places: `--resume` takes only a
session id, the control subtypes above all came back unsupported, and
`claude project --help` offers only `purge`. The lever is a spawn-time flag
`.hideHelp()`'d out of `--help` (the `--permission-prompt-tool` pattern),
found by grepping the 2.1.238 bundle after the owner pointed out the VS Code
extension forks at arbitrary points: `--resume-session-at <message id>`.
Verified live on the home server, 2026-08-25, claude 2.1.238, Haiku (fixture
`fork-at-message.jsonl`):

```bash
claude -p --model haiku --input-format stream-json \
  --output-format stream-json --include-partial-messages \
  --permission-mode bypassPermissions \
  --resume 471873f3-… --resume-session-at b56e3a52-… --fork-session
```

- **It works headless**, and the identifier is the store line's `uuid` field
  — the first candidate tried, accepted outright; both a `user` and an
  `assistant` entry uuid were accepted as the cut point.
- **Truncation is inclusive** of the named entry and positional: every entry
  after it in the file is dropped, including the named user message's own
  assistant reply. Pi's fork-at-user-message is **exclusive** (OW-yudoni), so
  the adapter must state both semantics: to fork "before user message X"
  here, name the entry *preceding* X. Cutting at X itself leaves X pending,
  and the fork's first turn answers X together with the new prompt (observed:
  the forked turn re-obeyed the retained "Reply with exactly: hello there
  friend" before answering the new question).
- **The drop is semantic, not cosmetic**: cut at the first user message of a
  two-turn parent and asked to quote every earlier instruction, the forked
  turn saw none — the dropped turn was out of context, not just out of the
  new file.
- **Store**: new session id, new file holding the truncated copy plus the new
  turn, parent file byte-identical across every run (sha256 compared), and
  still no lineage marker in the forked file.
- **`--resume-drops-turn <prompt uuid>`** is the print-mode guard the bundled
  SDK pairs with it. It demands that the discarded range be exactly the
  declared turn, *starting with that turn's user prompt entry*: a mismatched
  uuid — and even the cut turn's own prompt uuid, when cutting at a user
  message, since the range then starts with the assistant reply — refuses
  the resume before any model call (`total_cost_usd: 0`, no store file
  written, exit 1, `result` subtype `error_during_execution` with the error
  "Resume rejected by --resume-drops-turn: resuming at … would discard
  entries not attributable to turn …: range does not start with the declared
  turn prompt; first discarded entry 4 [type=assistant, uuid=…]"). The shape
  it fits is cut-at-previous-assistant: `--resume-session-at <last assistant
  entry of turn N-1> --resume-drops-turn <user prompt uuid of turn N>`
  succeeded and dropped exactly turn N.

**Reducer-relevant stream shape**, from `text-turn.jsonl`/`tool-use.jsonl`:
`assistant` events arrive **once per completed content block**, not once per
message — two `assistant` events in the text turn carried `["thinking"]` then
`["text"]` under the **same** API `message.id`, so the reducer must merge
blocks by `message.id` rather than treat each event as a full message.
Within one logical turn the stream restarts `message_start`/`message_stop`
per API round-trip (three in `tool-use.jsonl`: Bash, then Read+Edit, then the
reply). Tool results come back as `user` events wrapping `tool_result`
blocks correlated by `tool_use_id`; tool inputs stream as `input_json_delta`.
Observed tool inputs: Bash `{command, description}`, Read `{file_path}`, Edit
`{replace_all, file_path, old_string, new_string}` — matching what
`render/tools/args.ts` expects. Also on the stream, new relative to the
mapping-table world: `system`/`thinking_tokens` (estimated-token ticks),
`system`/`status` (`requesting`, `compacting`, null), `rate_limit_event`, and
a terminal `result` event carrying `total_cost_usd`, `usage` (with
`thinking_tokens` detail), `modelUsage`, `num_turns`, `permission_denials`,
and `stop_reason`.

## Claude adapter live run (OW-beripo)

Run on the home server 2026-08-25, **claude 2.1.238**, every live turn on
`--model haiku` (the standing authorization condition). Two spawn-time facts
were settled by zero-/one-turn probes before the adapter's design was frozen,
then a full turn was driven through the running app.

**Spawn-time probes.**

- **`init` does not arrive at spawn.** A spawned `claude -p` stream-json
  process sits silent for 20+ seconds with stdin open and nothing sent; the
  `init` event arrives with the **first turn** (2.6s after the first user
  message in the probe). The control channel, by contrast, is live
  immediately: an `initialize` control_request sent with no turn ever run is
  answered at once. Its response carries `models`, `commands`, `account`,
  `pid`, `session_state` — and **no session id**, so a forked session's id
  cannot be learned without running a turn.
- **`--session-id` combines with `--resume --fork-session`.** One Haiku turn:
  resuming the OW-yilabe text-turn session with `--fork-session --session-id
  <fresh uuid>` came back with `init.session_id` and `result.session_id` both
  equal to the chosen uuid, and the answer ("hello there friend") proved the
  parent's history was carried. This is what lets the adapter mint every
  session id — fresh and forked — at spawn, waiting on nothing.

**The adapter-driven turn**, through the real server (`bun run start`, port
4173): `POST /api/sessions {cwd, backend: "claude", model: "haiku"}` created a
virtual session; `POST .../prompt` ("Use the Read tool to read notes.txt …
then reply with exactly: done") attached and drove it. Observed over the real
`/api/events` SSE stream (35 events, captured):

- a `renamed` event re-keying the virtual id to the adapter-minted uuid
  (`#adoptRef` taking Pi's path), then snapshots for the new ref;
- the local user message as an upsert, then **23 assistant upserts** whose
  joined content grew monotonically — live thinking and text deltas, not a
  single end-of-turn repaint;
- a `toolCall` (Read, `{file_path}`) and its correlated `toolResult` pair,
  the call's `stopReason` mapped `toolUse`, the final message `stop`;
- `isStreaming` true for the duration and false after the `result`;
- the store file written at
  `~/.claude/projects/-tmp-ow-beripo-probe/<minted-uuid>.jsonl`, so the
  adapter-driven session is enumerable (OW-votasi) under the id the adapter
  chose.

**UI level too:** the built client (`bun run build`) served by the same
process was driven in headless Chromium (playwright's chromium, a throwaway
script — deliberately not a committed e2e scenario; OW-24 stands). Selecting
the session rendered the full turn: user bubble, both thinking blocks, the
Read call on the bespoke ReadTool card (the case-insensitive registry match
working against Claude's `Read`), the tool result, the final `done` text, and
the model/token footer.

**Honest scope.** The home server had no `direnv` at the time of this run, so the spawn ran with a
pass-through shim on PATH (`direnv exec <dir> <cmd…>` → `<cmd…>`); everything
downstream was real — sbox ran, jailed the workspace, and injected
`--permission-mode bypassPermissions` itself. Not driven live through the
app: `abort`, `/compact`, and fork — fork mechanics rest on the probes
above, OW-mayuza's live evidence, and the fixture-driven unit tests.

## `--verbose` across Claude Code versions (OW-misoru, OW-bumota, OW-jihete)

Probed live on the home server 2026-08-26 (Haiku, per the OW-yilabe /
OW-beripo authorization), against the home server's installed **claude
2.1.238**. The real invocation shape was run twice over the same one-line
stream-json input, once with `--verbose` and once without. Both exited 0,
both wrote pure JSONL to stdout (every line parses; no human-readable logging
leaked into the stream, which was the failure mode worth fearing), both left
stderr empty, and both produced an identical event sequence — `system/init`,
`system/status`, `rate_limit_event`, `message_start`, a thinking block with
`signature_delta`, `assistant`, a text block, `assistant`, `message_delta`,
`message_stop`, `result/success` — with identical key sets on the `init` and
`result` events. The runs differed only by one `thinking_delta` pair, which
is model variance.

So on 2.1.238 the flag is accepted and inert. That was the whole basis for
the owner's decision (2026-08-26) to pass `--verbose` unconditionally rather
than gate on a detected version: the owner separately reported that on
**2.1.246** the flag is required again under `-p --output-format
stream-json`. That report was unreproduced at the time, because the home
server was pinned at 2.1.238.

### The 2.1.246 requirement does not reproduce on 2.1.247 (2026-08-27, home server, claude 2.1.247, Haiku, OW-bumota)

The home server is no longer pinned: `claude --version` reports `2.1.247
(Claude Code)`, from `~/.local/share/claude/versions/2.1.247`. Every probe
below ran there on Haiku. **Honest scope:** the home server still had no
`direnv` at the time of these runs, and they invoked `claude` directly rather than through
`direnv exec <cwd> sbox --`, so the sandbox layer was not in the path. Where
the adapter relies on sbox to inject `--permission-mode bypassPermissions`,
the probes passed that flag by hand. cwd was `/tmp/ow-bumota` throughout.

**Without `--verbose`, both shapes stream normally.** Plain shape:

```bash
echo hi | claude -p --model haiku --output-format stream-json
```

Exit **0**, stderr **empty** (0 bytes), 12 lines of clean JSONL:
`system/init`, seven `system/thinking_tokens`, `assistant`, `assistant`,
`rate_limit_event`, `result/success` — verbatim result line, keys elided:

```json
{"type":"result","subtype":"success","is_error":false,"num_turns":1,"result":"Hi Abhay! Ready to help. What are you working on?","session_id":"4713b81e-2bcd-47f7-86fa-c61a879c4639"}
```

The adapter's full shape, same treatment:

```bash
claude -p --model haiku --input-format stream-json \
  --output-format stream-json --include-partial-messages \
  --permission-mode bypassPermissions < in.jsonl
```

Exit **0**, stderr **empty**, 27 lines of clean JSONL:
`system/init`, `system/status`, `rate_limit_event`,
`stream_event/message_start`, a `thinking` block
(`content_block_start` + five `thinking_delta` + `signature_delta`,
interleaved with `system/thinking_tokens`), `assistant`,
`content_block_stop`, a `text` block, `assistant`, `content_block_stop`,
`message_delta`, `message_stop`, `rate_limit_event`, `result/success` with
`"result":"hello there friend"`. Adding `--verbose` back as the control
changed nothing but thinking-delta count and one stray trailing
`rate_limit_event`; both control runs also exited 0 with empty stderr.

**There is no refusal to observe, because the check is not in the binary.**
`claude --help` on 2.1.247 documents `--verbose` as "Override verbose mode
setting from config" — a config override, not a mode gate. The CLI's
flag-validation table is greppable out of the executable, and it carries
entries such as

```
Error: --input-format=stream-json requires output-format=stream-json.
Error: --input-format=stream-json requires --print.
Error: --include-partial-messages requires --print and --output-format=stream-json.
Error: --forward-subagent-text requires --print and --output-format=stream-json.
```

`strings -n 8 ~/.local/share/claude/versions/2.1.247 | grep '^Error: --' |
grep -ci verbose` returns **0**, as it does for 2.1.238. Nothing in either
build refuses a stream-json print-mode invocation for want of `--verbose`.

**`--verbose` composes with resume, fork, and `--session-id`.** A two-turn
parent was minted with `--session-id`, then forked inclusive of the store
line whose `uuid` is the first turn's final `assistant` entry (the cut-point
identification is OW-mayuza's, above). The forked invocation, run once with
`--verbose` and once without:

```bash
claude -p --model haiku --input-format stream-json \
  --output-format stream-json --verbose --include-partial-messages \
  --permission-mode bypassPermissions \
  --resume 50f3adcf-… --resume-session-at 6bed0c2a-… --fork-session \
  --session-id 3c093256-…
```

Both exited **0** with **empty stderr** and 20 stdout lines, and the two
event sequences are **identical, event for event**: `system/init`,
`system/status`, `message_start`, `content_block_start(thinking)`, three
`thinking_delta`/`thinking_tokens` pairs, `signature_delta`, `assistant`,
`content_block_stop`, `content_block_start(text)`, `text_delta`,
`assistant`, `content_block_stop`, `message_delta`, `message_stop`,
`rate_limit_event`, `result/success`. Every semantic property held in both:
`init.session_id` came back as the caller's `--session-id` uuid verbatim,
`result` was `success` / `is_error: false` / `num_turns: 1`, the fork's store
file held the truncated parent (the second turn's "second turn ok" gone) plus
the new turn, `grep` found **zero** references to the parent id in it, and
the parent store file was byte-identical before and after both runs
(sha256 `deaf393a…` unchanged). `--verbose` is an independent boolean; it
neither perturbs the stream nor interacts with the resume/fork flags.

**Conclusion.** The reported 2.1.246 requirement does not hold on 2.1.247:
a current CLI streams stream-json under `-p` with no `--verbose` at all, in
both the plain and the full adapter shape, and the requirement is narrower
than "`-p --output-format stream-json` needs `--verbose`" — on the evidence
here it is not present in that shape on 2.1.247 at all. This does **not**
falsify the owner's 2.1.246 report; 2.1.246 is not installed on the home
server and was not probed, so the honest reading is that the requirement, if
it existed, was transient and is gone by 2.1.247. No version boundary is
claimed in either direction beyond the two versions actually run here
(2.1.238 and 2.1.247), and neither of those requires the flag.

Those conclusions are historical for 2.1.238 and 2.1.247 rather than a promise about later builds.
The 2.1.267 observation under OW-jihete below confirms that the requirement returned, while the always-present flag kept the adapter compatible without a version branch.

## Observed `updatedAt` freshness at a turn's two boundaries (OW-furinu)

**2026-08-28, home server, `claude --model haiku` (2.1.247), `-p
--output-format stream-json --verbose`.**

OW-furinu fixes the session list's order by emitting `sessions-changed` where
`streamingChanged` is already computed in `SessionManager.#onUpdate` — at both
ends of every turn. The card asked, before that was built, whether the
start-side re-list can actually see a moved `updatedAt`: the field is the
session file's mtime (`src/server/sessions/{pi,codex,claude}.ts` each take it
from `stat.mtime`), and the backend writes that file itself, so a re-list fired
at turn start may read a timestamp from before the turn.

**Method.** A watcher polled the session JSONL's mtime and size while the CLI's
own stream-json events were timestamped on the same clock, so the file's writes
and the turn's announcements could be interleaved. Run against a *resumed*
session, which is the second-and-later turn the defect is about — a first turn
already relists via `markPrompted`.

    [turn2] 4.46s FILE ...jsonl size=15338   (touched, size unchanged -- resume)
    [turn2] 4.72s FILE ...jsonl size=15683   (+345 B: the user message)
    [turn2] 4.77s EVENT system/init
    [turn2] 4.90s FILE ...jsonl size=16883
    [turn2] 6.39s EVENT result/success
    [turn2] 6.41s FILE ...jsonl size=20399   (last write)

**Result: usually yes, but not owed.** The backend appends the user message
about 50 ms *before* it announces the turn, so by the time a start-side re-list
reads the file, mtime has typically already moved. But these are concurrent
writes by two processes with no ordering guarantee between them, and the margin
is tens of milliseconds — a start-side re-list that loses that race reads the
previous turn's timestamp and the row does not rise until the turn ends. A
brand-new session shows the same fact in its starkest form: the file does not
exist at all until roughly 2 s in.

**Which is why the emit is at both boundaries and not only at the start.** The
end-side re-list always reads the turn's last write, so the reorder is
*guaranteed* by the turn's end and merely *likely* at its start. Anyone
tempted to halve the emit should halve it the other way, or reorder on
something other than the backend's mtime.

## Observed the CI browser job gating what `check` cannot (OW-bafeja)

`.github/workflows/ci.yml` gained a `browser` job running `bun run test:browser`
as a sibling of `check`. Proved on PR #2 with a deliberate regression, because a
Playwright job that cannot find its browser fails only on the runner and reading
the YAML settles nothing.

The sabotage inverted OW-56's shrink-correlation clause in
`handleConversationScroll` (`src/client/App.svelte`), so a Chromium bottom clamp
reads as a reader scroll again. It never reached `main`; it lived on
`card/OW-bafeja` and was reverted there.

| run | head | `check` | `browser` |
| --- | --- | --- | --- |
| [33522979724](https://github.com/ark3/agentpane/actions/runs/33522979724) | `1c51bde`, sabotaged | success, 42 s | **failure**, at `Run bun run test:browser` |
| [33524663956](https://github.com/ark3/agentpane/actions/runs/33524663956) | `fcc7c53`, reverted | success, 42 s | success, 95 s |

**The gate is real.** One commit, one runner, `check` green while `browser` went
red. That is the whole claim the job exists to make, and no arrangement of unit
tests can make it.

**The runner reproduced the local run test-for-test.** Four failures — the three
follow-mode specs plus the nav-rail spec — and seven passes, identical to
`bun run test:browser` on the home server, with the same `turn 0 stopped
247.8px from the top` deviation OW-56 recorded when it first found the defect.

**Font metrics did not flake, though they were the thing to watch.**
`e2e/composer-shortcut.spec.ts` and `e2e/footer-row.spec.ts` assert on
glyph-driven layout at 900x700, and `ui-sans-serif` resolves through fontconfig
differently on a bare `ubuntu-latest` than on Manjaro. Both passed on the
runner, red run and green. `--with-deps` installs Playwright's font packages,
which is apparently enough; anyone adding a layout assertion should still treat
this as observed-once, not guaranteed.

**Chromium is downloaded per run and that is fine.** The whole `browser` job is
95 s including `bunx playwright install --with-deps chromium`, against 42 s for
`check`. No `actions/cache` was added; at 11 tests it would buy nothing worth
the staleness.

Reading CI from an agent session needs no credentials: run and per-step
conclusions come from `https://api.github.com/repos/ark3/agentpane/actions/runs`
and `.../runs/<id>/jobs` unauthenticated, because the repo is public. Job *logs*
do not — `/runs/<id>/logs` returns 403 without a token — so a surprising red
still needs a human to paste the output. Unauthenticated calls are capped at 60
per hour per IP, so check on a beat rather than polling.

## Observed browser-owned controls under the dark palette (OW-pofeto)

**2026-09-02, home server, Playwright's headless Chromium 151.0.7922.34, emulated dark system palette.**

The harness was opened before the fix with its real `App.svelte` and stylesheet, then the Workspace and Backend selectors were opened and the attached composer's textarea and overflowing conversation were inspected.

The visible mismatch was in both native select menus: their selected rows used Chromium's saturated light-palette blue with white text against the app's dark popup surface.

The textarea resize handle did not show a visible mismatch, and this Chromium build used overlay scrollbars that were not painted in the captured state.

After `:root` declared the palette in force, both select menus used Chromium's dark-palette selected-row treatment, a pale system blue with dark text, while the app's own token colors were unchanged.

The browser spec emulates light and dark separately and reads `getComputedStyle(document.documentElement).colorScheme`; before the declaration both cases returned `normal`, and afterwards they returned `light` and `dark` respectively.

## Observed the theme control's dark cold load (OW-hilufa)

**2026-09-02, home server, Playwright's headless Chromium 151.0.7922.34, emulated dark system palette.**

The production build was served by `vite preview`, and a CDP screencast captured every painted frame across five fresh browser contexts while ImageMagick read the centre pixel of each frame.

With only the two `data-theme` palette blocks, every run painted a white `rgb(255,255,255)` frame before the dark `--ap-bg-sunken` frame appeared 156–180 ms later.
That is a visible light-theme flash, so the card's fallback applies.

The stylesheet now carries a dark `prefers-color-scheme` block restricted to `:root:not([data-theme])`, duplicating the dark palette only for the interval before `main.ts` resolves system to a concrete attribute.
After that fallback, the same five-run capture contained no white frame: the first application frame was `rgb(16,18,22)`, with some runs preceded only by Chromium's own dark navigation canvas at `rgb(18,18,18)`.

The control itself remains non-persistent.
A fresh page starts at System, `main.ts` writes the resolved `data-theme` before mounting, and the component follows later system changes only while System remains selected.

## Observed the collapsed thinking preview clipped to one line (OW-55)

**2026-10-14, home server, `@playwright/test 1.62.1`, `chromium_headless_shell-1234` (Chrome for Testing 151.0.7922.34), 900x700 viewport.**

`e2e/thinking-preview.spec.ts` seeds one completed turn whose thinking block carries thirty filler words through `harness.seedThinking()`, and reads the collapsed `<summary>` and its `.preview` span with the `.preview` rule in `Thinking.svelte` exactly as `main` has it.
It was green as-is, so `Thinking.svelte` did not change.

`oneLine` caps the preview at 80 characters, so the fixture's length alone could not make it overflow; ordinary filler words did: the span's `scrollWidth` was 593 against a `clientWidth` of 395, beside a 480px summary in a 512px `.conversation`.
The summary measured 20.14px tall against the preview's 20.15px line-height, the span lay inside the summary on all four sides, the pane's `scrollWidth` equalled its `clientWidth` at 512, computed `text-overflow` read `ellipsis`, and clicking the summary opened the `<details>` and showed its body.

Each regression below removed one declaration from `.preview`, ran the spec alone, and was restored without being committed.

- Without `white-space: nowrap` the preview wrapped and the summary measured 40.28px, red at "the collapsed summary is not one line" (expected under 30.225).
- Without `overflow: hidden` the summary stayed one line and the span's box stayed inside it, but its text spilled out and `.conversation` scrolled sideways, `scrollWidth` 695 against 512, red at "the transcript scrolls sideways to reach the preview".
- Without `text-overflow: ellipsis` the computed value read `clip`, red at "the preview is cut off without an ellipsis".
- Without `min-width: 0` the spec stayed green with every measurement identical to the unregressed run.
  `overflow: hidden` already makes the span a scroll container, whose automatic minimum size in a flex row is zero, so on this build the declaration is redundant beside it and its removal is not a layout change the spec could catch.

## Observed model selection through real backend turns (OW-derewo)

**2026-09-08, home server, Claude Code 2.1.265 on Haiku and Codex CLI 0.153.4 on `gpt-5.6-luna`.**

The production client was built with `bun run build` and served on port 4197 with `PATH=/tmp/ow-derewo-bin:$PATH PORT=4197 bun run start`.
The home server still had no `direnv` at the time of this run, so `/tmp/ow-derewo-bin/direnv` was the same pass-through shim used by the earlier adapter run: it consumed `exec <cwd>` and executed the remaining real `sbox -- <agent>` command unchanged.
The owner installed the real `direnv` on 2026-09-13, so this substitution applies to runs before that date only; see `docs/ENVIRONMENT.md`, "Home server".

A throwaway Playwright script created and attached one empty conversation per backend over the real HTTP server, opened the built UI, clicked each conversation row, selected the required model through the visible `Conversation model` picker, sent one prompt, waited for the real turn to settle, and read both the locked composer label and assistant footer from the rendered DOM.

For Claude, the empty conversation initially reported `null`, so the picker truthfully showed its transient loading option rather than claiming a backend default.
Selecting the `haiku` alias through the picker admitted the next turn; after Claude's init resolved that alias, the locked label and assistant footer both named `claude-haiku-4-5-20251001`.

For Codex, `thread/start` reported `gpt-5.6-luna` before the turn.
Selecting `gpt-5.6-luna` through the picker admitted the next turn; the locked label rendered the model list's `GPT-5.6-Luna` display name and the assistant footer named the exact backend id `gpt-5.6-luna` with medium effort.

Both prompts received their requested exact reply, so these were complete backend turns rather than model-list or control-channel probes.
The observations retire the earlier `set_model` qualification and its Honest scope copy: Claude's successful control request now has a subsequent-turn observation through agentpane itself.

## Observed Claude Code mid-turn prompt handling (OW-jihete)

**2026-09-10, home server, Claude Code 2.1.267 on explicit `--model haiku`, resolved as `claude-haiku-4-5-20251001`.**

One `claude -p` process ran with stream-json in both directions, partial messages, `--verbose`, and `--replay-user-messages` in a throwaway git repository under `/tmp`.
The first attempt omitted `--verbose`; before reading the prompt or starting a turn, 2.1.267 exited with `Error: When using --print, --output-format=stream-json requires --verbose`, so the successful capture includes the flag the adapter already passes.
The first prompt asked for the integers 1 through 600, one per line, to keep the response streaming long enough for a deterministic mid-turn write.
After the first text delta arrived at 3,484 ms, the harness wrote a second user message and a `control_request` with subtype `steer` on the same stdin stream.

The `steer` request returned `Unsupported control request subtype: steer` one millisecond later, while the first turn remained active.
The first answer continued through all 600 integers and its `result` arrived at 11,516 ms, 8,032 ms after the second user line was written.
The CLI did not replay or otherwise acknowledge the second user message until 12,228 ms, 712 ms after that first `result`.
It then answered the marker prompt as a separate second turn, whose `result` arrived at 12,700 ms.

This proves both halves needed by D16: ordinary stdin queues a mid-turn prompt for a subsequent turn, and the control channel has no subtype named `steer` on 2.1.267.
The adapter must therefore reject a mid-turn `submit()` rather than writing it, and `/compact` uses the same active-turn gate so it cannot reopen a queue window.
The scrubbed 340-line stream and its invocation, timing, and event census are `resources/fixtures/claude/mid-turn.jsonl` and `mid-turn.meta.json`.

## Observed Fetch Metadata on cross-site loopback requests (OW-fumegi)

**2026-09-09, headless Chromium.**

A page at `http://localhost:4798` targeted `http://127.0.0.1:4799`.
A cross-site image/no-cors GET omitted `Origin` and carried `Sec-Fetch-Site: cross-site`.
A cross-site POST carried `Origin: http://localhost:4798`.
A typed navigation omitted `Origin` and carried `Sec-Fetch-Site: none`.

## Observed Codex approval policy, and what a fork carries (OW-18)

**2026-09-11, home server, `codex-cli 0.154.0`, `resources/probes/approval_policy_probe.py`.**

Eight cells over stdio, each a fresh `codex app-server` in its own throwaway git workspace holding a one-line `notes.txt`, all sharing one temporary writable `CODEX_HOME`.
The probe records each server-initiated request's method and params before answering it, so a cell reports *which* requests arrived rather than only that some did.
Four cells drove the same prompt: edit `notes.txt` so its only line reads `beta`.

The model was whatever the copied `~/.codex/config.toml` selected; re-running the fork cell against the same config read it back off the `thread/start` response as `gpt-5.6-luna`, and the probe now records `reported_model` so a future run carries its own answer.
That config's key and table names are `model`, `model_reasoning_effort`, a `[projects."…"]` trust entry for a path none of these temp workspaces match, a `[notice.model_migrations]` block, and two `[plugins."…"]` toggles.
It sets no `approval_policy` and no sandbox key, which is what licenses calling the values below app-server's own defaults rather than this operator's configuration.

**Under `sandbox: "danger-full-access"`, no approval request arrived either way.**
The cell with no `approvalPolicy` reported `approvalPolicy: "on-request"` on the `thread/start` response and `sandbox: {"type":"dangerFullAccess"}`; `notes.txt` read `beta` afterwards, and the wire carried no `ServerRequest` at all.
The cell with `approvalPolicy: "never"` reported `"never"`, also ended with `beta`, and likewise carried none.
So under agentpane's own sandbox setting the two policies are indistinguishable on this prompt: the sandbox already grants the write, and `on-request` has nothing to ask about.
That is an absence of occasion, not a demonstration that either lever suppresses anything.

**Under `sandbox: "read-only"`, the policies separate.**
With no `approvalPolicy` the thread reported `"on-request"` and the wire carried one `item/fileChange/requestApproval` — params `threadId`, `turnId`, `itemId`, `startedAtMs`, and null `reason` and `grantRoot`.
The probe accepted it and `notes.txt` read `beta`.
With `approvalPolicy: "never"` the thread reported `"never"`, no `ServerRequest` reached the wire, and `notes.txt` still read `alpha`.
That is the control the read-only `never` cell needed: the same prompt provokes an approval without the policy and none with it, so there `"never"` suppresses the request rather than the prompt failing to provoke one.
It licenses nothing about the `danger-full-access` pair, where no approval arose to be suppressed.

`item/fileChange/requestApproval` is the only approval kind any cell provoked.
Nothing here was measured about `item/commandExecution/requestApproval` or the other approval methods.

What the `read-only` cells show about the effect on the work itself is narrower than "the edit was refused".
In the `never` cell a `commandExecution` item completed, no `fileChange` item did, `notes.txt` was unchanged, and the assistant's text said "I’ll update `notes.txt` so it contains exactly the requested line."
The probe reads final file bytes, completed item types, and the absence of a request; it cannot distinguish the sandbox refusing a tool call from the model never issuing one, and it saw no rollback.
Both `read-only` cells reached `turn/completed`, but that notification's `turn.status` was not read on this run — the probe reported the method's arrival and called it completion.
The probe now reads `turn.status`; a re-run of the fork cell reported `"completed"`, and the four approval cells have no such value on record.

**A fork inherits `approvalPolicy` but not `sandbox`.**
A non-ephemeral parent started as the adapter starts one (`sandbox: "danger-full-access"`, no `approvalPolicy`) reported `dangerFullAccess` and `on-request`.
`thread/fork` against it with only `threadId` and `cwd` returned a different thread id, `approvalPolicy: "on-request"`, and `sandbox: {"type":"workspaceWrite","writableRoots":[],"networkAccess":false,…}`.
Repeating the fork from a parent started with `approvalPolicy: "never"` returned `"never"` on the fork response, so the approval policy is genuinely inherited and the `on-request` in the first fork was the parent's, not a fallback.
The sandbox has no such inheritance: both parents reported `dangerFullAccess` and both bare forks came back `workspaceWrite`, a silent downgrade from what the parent thread was running under.
A fork issued with `sandbox: "danger-full-access"` and `approvalPolicy: "never"` passed explicitly reported exactly those.

**`item/tool/requestUserInput` was not provoked, on either of two attempts.**
Both ran on a `"never"`, `danger-full-access` thread.
The first asked the model to use its tool for asking the user a question before doing anything, and to not proceed without an answer; it replied "I can’t ask that question because the user-input tool is unavailable in the current mode. I won’t proceed or modify `notes.txt`." and stopped without editing the file.
The second named the tool (`request_user_input` / `ask-user`), asked for a two-option question, and declared `experimentalApi: true` in `initialize`; it replied "The question tool is unavailable in the current mode." and again stopped.
Neither turn emitted a tool call of any kind — only `userMessage`, `reasoning`, and `agentMessage` items.
So the question is unsettled rather than answered: the tool is gated by something these runs did not find, and whether `"never"` would suppress it if it were available was never reached.
Nothing here is evidence that `"never"` suppresses it, and nothing here is evidence that it does not.

What this means for agentpane.
Setting `approvalPolicy: "never"` was shown to suppress a `fileChange` approval on a `read-only` thread, against a control.
Under the `danger-full-access` sandbox agentpane actually uses, no approval arose in either policy, so on this prompt the policy changed nothing observable — its value is that it stays correct if that sandbox setting ever narrows, and it was not shown to be doing work today.
The fork finding is the one that changes code: carrying `sandbox` on `thread/fork` is not symmetry for its own sake, it repairs a downgrade to `workspaceWrite` that a fork was silently taking.
See D7a.

## Observed Codex `turn/steer` against a live turn (OW-tifuha)

**2026-09-12, home server, `codex-cli 0.154.0`, `codex app-server` over stdio, model pinned to `gpt-5.6-luna` on the `turn/start` params.**

`resources/probes/codex_turn_probe.py` was extended for this and carries the run: after its original short turn it starts a second turn asking for the integers 1 through 200 one per line, waits until that turn is visibly streaming — it takes the turn id from the first notification that names one, and counts every `*/delta` notification, not agent-message deltas alone — and then sends `turn/steer` with `{ threadId, expectedTurnId, input }`.
Re-run it with `python3 resources/probes/codex_turn_probe.py`; it needs `codex` on PATH and copies `~/.codex/{auth.json,config.toml}` into a writable temp `CODEX_HOME` the way it already did.

**`turn/steer` succeeded.**
Fired after 29 deltas against turn `01a093cb-a92b-7ef3-8ac2-02cadd2bb65e`, the response was a result, not an error, and it named that same turn:

```json
{"id": 5, "result": {"turnId": "01a093cb-a92b-7ef3-8ac2-02cadd2bb65e"}}
```

**The steered text lands inside the running turn; no second turn opens.**
Every notification after the steer carried `turnId` `01a093cb-a92b-7ef3-8ac2-02cadd2bb65e`: an `item/started`/`item/completed` pair for the steered `userMessage`, then a `reasoning` item, then a second `agentMessage` whose completed text was exactly the steer's marker `steered-marker-ow-tifuha`.
Exactly one `turn/completed` arrived for that turn, and its `turn.items` summary held the *steered* answer rather than the enumeration.
Over the whole run the census was two `turn/started` and two `turn/completed` for the two `turn/start` calls — the steer added none.

One caveat on what was *not* shown: the model had already emitted its complete 1-to-200 enumeration and that first `agentMessage` completed before the steered `userMessage` item appeared, so this run does not show a steer cutting an in-flight assistant message short.
It shows the request being accepted mid-turn and its content answered within the same turn, which is what D16 needs.

This is the opposite of Claude Code 2.1.267's answer two sections up, where `steer` is an unsupported control subtype.
Codex's rejection of a mid-turn `submit()` was therefore the adapter's own choice and not a protocol limit; `submit` now sends `turn/steer` when a turn is active.
`compact` keeps its rejection for an unrelated reason: `compact` is one of the two `NonSteerableTurnKind`s (`resources/codex-protocol/v2/NonSteerableTurnKind.ts`), so steering a compaction is protocol-impossible.

## Still unverified

Tracked as legacy cards in `docs/work/closed/`, not restated here (OW-24 became ark3/agentpane#29, and OW-25 closed moot):
**OW-24** (no browser automation yet of a real backend-backed turn — the `e2e/`
browser UI suite drives the real client against a synthetic `AgentpaneApi` port,
with no server in the loop) and **OW-25** (whether Pi raises approval dialogs
without a trusting `trust.json`).

The application has since been opened by hand in a browser, on 2026-08-12. What
that found is OW-26 through OW-31. A further hand-open on 2026-08-14, after
OW-39 landed, hit the startup freeze recorded as OW-41.

## Observed Codex app-server sandbox default on a bare `thread/start` (OW-pibivi)

**2026-09-12, home server, `codex-cli 0.154.0`, `resources/probes/approval_policy_probe.py`.**

Two cells, added to the probe as its `(d)` question and re-runnable on their own with `python3 resources/probes/approval_policy_probe.py --only d`.
Both start one thread with `{"ephemeral": true, "cwd": <fresh git workspace>}` and **no `sandbox` key and no `approvalPolicy` key**, and read the `thread/start` response.
Neither drives a model turn: the whole answer is on that response, so the pair costs no tokens.
They differ only in how `app-server` itself was spawned — one bare, one carrying the flag sbox injects.

The copied `~/.codex/config.toml`'s key and table names on this run were `model`, `model_reasoning_effort`, a `[projects."…"]` trust entry, a `[notice.model_migrations]` block and two `[plugins."…"]` toggles.
It sets no sandbox key and no `approval_policy`, which is what licenses reading the values below as app-server's own defaults rather than as this operator's configuration.
The model read back off both responses was `gpt-5.6-luna`, from that `model` key.

**A bare `thread/start` reports `readOnly`, and the injected CLI flag does not move it.**
Under `codex app-server` the response reported `sandbox: {"type":"readOnly","networkAccess":false}` and `approvalPolicy: "on-request"`.
Under `codex --sandbox danger-full-access app-server` — the exact invocation sbox produces — the response reported the same two values, byte for byte.
So on 0.154.0 the flag is confirmed ignored by `app-server`, and `read-only` is still that path's default.
The OW-37 measurement on 0.147.0 survives its two version bumps unchanged; the repo was not holding a stale fact here.

**Bare-start and bare-fork defaults genuinely differ, and both were measured on 0.154.0.**
A bare `thread/start` reports `readOnly` (above); a bare `thread/fork` off a `dangerFullAccess` parent reports `workspaceWrite` (OW-18, same CLI version, section above).
These are two per-path defaults, not one fact contradicting itself, and reading them side by side is the only way to see that.
A fork is not falling back to app-server's start default — it is falling back to something else again, and to something *wider* than the start default while still being narrower than its own parent.
Nothing here was measured about `thread/resume`.

What this means for agentpane.
Nothing changes in the code: the adapter already passes `sandbox` explicitly on all three thread-creation paths (D7a), which is correct against either default and against both at once.
What the run buys is that the stated reason for doing so is now true on the installed CLI rather than two versions behind it, and that the `read-only` and `workspaceWrite` numbers standing near each other in `docs/DESIGN.md` are no longer an unacknowledged puzzle.

## Pi arrives on the home server, and what its settings file is worth there (no card)

Run on the home server 2026-09-13, **`pi 0.85.1`** at `~/.local/bin/pi`, installed by the owner that day.
Until this, the repo recorded that the home server had no `pi` at all, and the `work-laptop` label existed mainly to send live Pi evidence to the other machine.
Both runs below were ad-hoc: a short Python driver over `pi --mode rpc --session-dir <throwaway>`, speaking the same LF-framed JSON the `PiSession` class in `resources/probes/fork_probe.py` speaks, not a committed probe.
Nothing was written to the session corpus; both runs used throwaway workspaces under `/var/tmp`, since removed.

**Pi runs here, through the documented throwaway state directory.**
With `PI_CODING_AGENT_DIR` pointed at a fresh directory holding copies of `auth.json`, `models-store.json` and `settings.json` — the workaround `capture_fixtures.py` implements, and the same one the read-only `~/.pi/agent` still forces — one turn ran end to end.
`get_state` answered with a resolved model, the prompt `Say exactly: PONG` reached `agent_settled`, and the assistant message carried `stopReason: "stop"` with the text `PONG` and real usage: 1565 input, 4 output, $0.00024.
That is the positive form of the failure this environment produces when the state directory is wrong, which "succeeds" in under a second with `stopReason: "error"` and empty content.
A session file materialised carrying the version-3 header `{"type":"session","version":3,"id":…,"timestamp":…,"cwd":…}`, which is D9's shape.

**Without that redirection Pi resolves no model at all.**
Driven against the real `~/.pi/agent`, with no `PI_CODING_AGENT_DIR`, the process starts and answers `get_state` — but reports `model: {"id": "unknown", "name": "unknown", "provider": "unknown", "contextWindow": 0}` and `thinkingLevel: "off"`.
`pi --help` names the cause on stderr: `Invalid settings file /home/ark3/.pi/agent/settings.json: EROFS: read-only file system, mkdir '/home/ark3/.pi/agent/settings.json.lock'`.
Pi takes a lock merely to *read* its settings, exactly as `docs/ENVIRONMENT.md` records it doing for the credential store, and the sandbox mounts that directory read-only.
No turn was driven from that state, so what such a turn does is unmeasured; the model resolution is the finding.
This is why `AGENTS.md` pins Pi with a flag rather than by pointing at `settings.json`: on this machine, today, that file reaches Pi only when it has been copied somewhere writable first.

**The model the pin names was read off a live turn, not off the file.**
The owner set `defaultProvider: "openrouter"` and `defaultModel: "deepseek/deepseek-v4.1-flash"` in `~/.pi/agent/settings.json` at 22:43 local, with `modelThinkingLevels` mapping `openrouter/deepseek/deepseek-v4.1-flash` to `high`.
The turn above, run after that edit with the file copied in, reported `deepseek/deepseek-v4.1-flash` on the `message_end` and `thinkingLevel: "high"` on `get_state` — so the thinking-level entry does apply to the selected model.
The catalogue entry for it gives a 1048576-token context window, `maxTokens` 384000, and $0.15/$0.60 per Mtok in/out against Kimi K2.6's $0.95/$4.00.
Its `thinkingLevelMap` is sparse: only `off`, `high` and `xhigh` map to real values, while `minimal`, `low`, `medium` and `max` are `null`, so `high` is the bottom of this model's usable reasoning range and `medium` does not exist on it.
That was the catalogue as it stood that day; read again on 2026-09-23 under `pi 0.87.1`, the same entry maps `off`, `low`, `high` and `max`, so `low` is the bottom of the range there and `xhigh` is gone (OW-ruzuhu's section, below).

An earlier turn the same evening, at 22:40 — three minutes before that settings edit — reported `moonshotai/kimi-k2.6` and was billed at Kimi's rates.
Both readings are correct for their moment, which is the only reason this paragraph is here: a model read off `get_state` is a reading of a mutable file, and it goes stale as soon as the owner edits it.

What this leaves open.
`resources/probes/agentpane_pi_smoke.py` drives Pi through the built server and had not been run on this machine when this section was written; nothing here exercised the server, the adapter, or a fork.
It has since — see "The Pi smoke probe runs on the home server, end to end through the built server" (OW-moradi), run later the same evening.
Whether the read-only `~/.pi/agent` survives the next sandbox restart is unmeasured and expected to change — the owner intends to grant write access, and when that lands the `docs/ENVIRONMENT.md` gotcha and the `AGENTS.md` note above both want re-measuring rather than editing from memory.

## The sandbox restart makes the backend state directories writable (OW-vowire)

Run on the home server 2026-09-13, later the same evening as the section above, after the owner restarted the sandbox.
That section measured the opposite condition hours earlier, and both readings stand for their moment.

**The sandbox is still on; three directories inside it are not read-only any more.**
`$HOME` itself still refuses a write, which is the test `docs/ENVIRONMENT.md` gives for whether the sandbox is running at all, so it is.
Writable now: `~/.pi/agent`, `~/.codex`, `~/.claude`, alongside `/tmp` and the repo tree.
`~/src` does not exist on this machine.

**Pi resolves its configured model with no redirection, and runs a turn.**
`pi --mode rpc` against the real `~/.pi/agent`, with `--session-dir` pointed at a throwaway so the corpus stays clean, answered `get_state` with `deepseek/deepseek-v4.1-flash`, provider `openrouter`, `thinkingLevel: "high"` — the values in `settings.json`, which Pi could not read at all a few hours earlier.
The prompt `Say exactly: PONG` settled with `stopReason: "stop"`, text `PONG`, 1563 in / 4 out, $0.00024, and stderr was empty: the `Invalid settings file ... EROFS` warning is gone.
`pi --version` no longer prints it either.

**The same holds through `sbox`, which is the shape a real spawn takes.**
`sbox -- pi --mode rpc`, run from the repo root so sbox can find its workspace, reported the same model and thinking level.
Only `get_state` was asked there; no turn was driven through sbox.
sbox requires a workspace it can identify — from `/tmp` it refuses with a marker-file and git-root diagnostic — so a probe that spawns it must set `cwd` to the repo.

**Codex's sqlite failure no longer reproduces.**
`codex app-server` with `/dev/null` on stdin exits 0 with empty stdout and empty stderr on `codex-cli 0.154.0`.
Before the restart this path printed `failed to initialize sqlite state runtime`.
That is the whole of what was checked: no thread was started and no turn was driven, so this says the state runtime initializes, and nothing more.

What this closes and what it leaves.
The three passages OW-vowire named — the `docs/ENVIRONMENT.md` state-directory gotcha, its neighbouring sbox-profiles sentence, and the Pi sentence in `AGENTS.md`'s model pin — are reconciled with these readings in the same change, each keeping the date it was measured on.
The model pin stays a flag on all three CLIs: the pre-restart reading is exactly the failure the flag exists to survive, and a readable settings file is still a mutable one.
The throwaway `PI_CODING_AGENT_DIR` and `CODEX_HOME` keep their other purpose — keeping a probe off the real session corpus and credentials — which is why `fork_probe.py` should not drop them.

## The Pi smoke probe runs on the home server, end to end through the built server (OW-moradi)

Run on the home server 2026-09-13, **`pi 0.85.1`**, at commit `967b319`, by `python3 resources/probes/agentpane_pi_smoke.py` — the committed harness, unmodified, twice: once bare and once with `--tool-check`.
Both runs reported `"result": "pass"` with every check inside them passing, and both exited 0.
The client was rebuilt rather than reused (`build.returncode: 0`, no `--skip-build`), so the commit named above is the code that served the run, and `built_client` answered HTTP 200 with `has_app_mount: true` in both.
The bare run took 16 seconds wall clock (23:12:24.002 to 23:12:39.917 local, `-04:00`), the `--tool-check` run 19 seconds.

This is the first time anything has driven Pi through agentpane's own server **on this machine**.
It is not the first time anywhere: HANDOFF findings 39–42 came out of the first execution of the production chain, on the work laptop, against `pi 0.84.1`.
What the two ad-hoc runs in "Pi arrives on the home server" above did, earlier the same evening, was drive `pi --mode rpc` directly; the OW-vowire section between them added a `sbox -- pi --mode rpc` invocation, which is most of the spawn chain but still no `direnv`, no server, no adapter and no abort.

**The production spawn chain starts an agent, and `bwrap` is in it — finding 39 reproduces here on 0.85.1.**
`buildPiSpawnCommand` asks for `direnv exec <cwd> sbox -- pi --mode rpc` (`src/server/adapters/pi/spawn.ts`), and the process tree under the server was `bun → bwrap → bwrap → pi` in both runs.
`direnv` and `sbox` leave no process of their own — they `exec` away, which is precisely the property the "whether killing the spawned process actually stops the agent" answer in `docs/DESIGN.md` rests on — and the probe walks every descendant of the server, so a survivor would have shown.
Neither `direnv` nor `sbox` carries a version here; `sbox` is a local script the owner edits, so this is a reading of whatever it was that evening.
Exactly one Pi descendant was found each time, reporting `comm=pi` with a command line of exactly `pi`: finding 40's `process.title` overwrite still holds on 0.85.1, so the `node` fallback matcher was again not exercised.

**The rename lands during attach, as finding 41 recorded on 0.84.1.**
`renamed_during: "attach"` in both runs, with `still_virtual_after_attach: false`.
D9 says a `virtual` session has no JSONL path until its first prompt writes one, and the rename beating the first prompt is the thing finding 41 is about; what permits either ordering is the adapter's own contract, which promises `ref` is unstable at two points rather than that it moves at exactly one.
Create and attach returned `[201, 200]`; the adopted id was a `.jsonl` path; the superseded `virtual:` id kept resolving (HTTP 200) and resolved to the new ref; a prompt posted through the superseded id was accepted with 202.

**Streaming, idle and abort all behave, far faster than the probe's timeouts assume.**
The bare run's first turn streamed in 3 incremental updates (27 → 67 characters) and returned to idle 5.0s after `streaming=true`.
The abort was issued against a confirmed-streaming turn at 23:12:38.366 and the turn reported idle at 23:12:38.382 — **16 ms**, the one genuine request-to-event measurement in the run — with the longest assistant message at 472 characters both when idle and 1.5s later, so nothing kept arriving after the abort.
That 472 was a session maximum, `max_assistant_length`, not the aborted turn's own length, and a check on it could not see a shorter message arriving after the abort; see "The smoke probes abort the long turn's own text, twenty thousand characters in (OW-sofige)" at the end of this file.
SIGTERM to the server was answered in 32 ms with `returncode: 0`, `launched_pi_worker_pids: [295]` and `remaining_worker_pids: []`; cleanup removed the temporary state home and the server log and reported no orphan.
Waits budgeted at 60, 90, 120 and 180 seconds all resolved within seconds.

**A shell tool call reaches the wire with no dialog request beside it — but this run cannot add to finding 42.**
The `--tool-check` run saw a `toolCall` block at 23:13:06.302, in a message whose blocks were `["thinking", "toolCall"]`.
That is a tool call reaching the client, not an executed command: no `toolResult` and no completion of that turn is recorded either here or in the probe's evidence.
`agent_requests_seen` was the empty list in both runs, and in the `--tool-check` run that field was worthless: the probe as it stood assigned it once, immediately after the *first* turn went idle and before the tool prompt was ever posted, so it was captured before the tool turn existed.
Finding 42 rested on the same field with the same ordering; OW-lapuye scoped the field to each turn's window and measured it, and the finding now cites that run instead (see "The Pi smoke probe measures the tool turn's own requests" at the end of this file).
Two limits held whichever way that was repaired, and both survive the repair.
`agent_requests_seen` can only ever see an `extension_ui_request` carrying a dialog method — that is the Pi adapter's sole source of a `request` event (`src/server/adapters/pi/reducer.ts`) — so an approval delivered by any other mechanism is invisible to it by construction.
And the probe's own comment beside that field, not `docs/DESIGN.md`, is what frames this as "whether these fire at all under the sandbox is an open question (D2a)"; D2a itself is written about Codex's `ServerRequest`, and that phrase is not in it.

**Two of the five files the probe copies do not exist here, including `trust.json`.**
`copied_credential_files` was `["auth.json", "models-store.json", "settings.json"]`; `models.json` and `trust.json` are simply absent from `~/.pi/agent` on this machine.
The `PI_STATE_FILES` comment calls that tuple "enough for a turn", and three of the five were.
This matters for finding 42, which qualifies itself on that file either way — it said "the harness copies `trust.json` into its temporary state dir" when these runs were made, and after OW-lapuye's rewrite says "the home server has no `trust.json` for the harness to copy": here it copied none, and both runs' first turns — the window `agent_requests_seen` does validly cover — still raised no dialog.
The throwaway `PI_CODING_AGENT_DIR` is no longer forced by a read-only `~/.pi/agent` (see the section above), but the probe still sets one, and out of band after both runs `~/.pi/agent/sessions/` held only a JSONL predating them.

What this leaves open.
The evidence blob for *these two runs* records `pi --version` and never records which model answered: the probe sent no `--model`, so Pi resolved its own default out of the `settings.json` copied into the throwaway state home.
That file was measured one section above, twice that same evening, selecting `deepseek/deepseek-v4.1-flash` at `thinkingLevel: "high"`, and it was not edited between those readings and these runs — so the model is knowable with confidence for them, by inference rather than from the blob.
The probe has since been taught to read it off the wire (see "The Pi smoke probe names the model that answered" below, OW-guvojo), so a run at `1c749a8` or later does record it and this gap is closed for future runs, not retroactively for these.
It is also the reason these runs sit outside `AGENTS.md`'s model pin without violating it: nothing passed `--model`, and the settings file happened to name the pinned model anyway.
Since OW-yehisa the probe passes the pin and records it beside the model and level read back; see "The Pi smoke probe passes the pinned model, and runs again since OW-letevu" at the end of this file, which also says why, on this machine, the read-back alone still cannot tell the flag from the file.
The `--tool-check` run's abort phase is not clean evidence either: the probe as it stood at `967b319` posted the long prompt immediately after the `toolCall` block arrived, without waiting for that turn to reach idle, so what it aborted there may have been the tool turn — the bare run's abort is the one to cite from these two runs.
OW-hahohi fixed that and the probe now asserts the session is idle before posting; see "The Pi smoke probe's abort is now provably aimed at the long turn" at the end of this file.
The other half of that card stood as a limit rather than a fix: the long prompt asked for the integers 1 through 10000 and the bare run's transcript stood at 472 characters when the abort landed, so the check exercised far less buffered output than its prompt implied.
OW-sofige replaced the prompt and made the probe wait for the turn to fill; see "The smoke probes abort the long turn's own text, twenty thousand characters in (OW-sofige)" at the end of this file.

## The Pi smoke probe names the model that answered (OW-guvojo)

Run on the home server 2026-09-13, **`pi 0.85.1`**, at commit `1c749a8` — the probe as committed by that change, bare, no `--tool-check`.
`"result": "pass"`, exit 0, 41 seconds wall clock (23:37:00.236 to 23:37:41.650 local, `-04:00`), client rebuilt rather than reused (`build.returncode: 0`) and `built_client` answering HTTP 200 with `has_app_mount: true`, so the commit named above is the code that served the run.

**The model is on the SSE stream, and the evidence now carries it: `openrouter/deepseek/deepseek-v4.1-flash`.**
`checks.model` reported `{"result": "pass", "at": "2026-09-13T23:37:39.672-04:00", "model": "openrouter/deepseek/deepseek-v4.1-flash", "event_type": "snapshot"}` — read off a `snapshot` event at the instant the first turn returned to idle, the same timestamp `checks.idle` reports, which is the settled point the run was already asserting on.
No second `get_state` beside the server and no extra request: `SseReader` had already buffered the event, and both the `snapshot` and the `status` arms of `ServerEvent` carry `model` (`src/shared/protocol.ts`), filled from `PiProcess`'s own field (`src/server/adapters/pi/process.ts`).
The `GET /api/sessions/:backend/:id` body the probe also holds would not have served: `SessionSummary` has no model field.

**The string the server reports is not the string `settings.json` names.**
`~/.pi/agent/settings.json` was measured earlier that evening selecting `deepseek/deepseek-v4.1-flash` (see "Pi arrives on the home server"); what came back through `get_state` and out over SSE is `openrouter/deepseek/deepseek-v4.1-flash`, provider prefix included.
The two agree on the model, but a reader matching them literally would conclude they disagree — so cite the wire string when quoting a run's evidence and the settings string when quoting the file.

**The check fails loudly rather than recording an empty field.**
`model` is `null` until `start()`'s `get_state` answers, so an early `status` event can legitimately carry nothing.
Deliberately broken first, by reading a field name that does not exist: the run reported `"result": "fail"` with `RuntimeError: no settled snapshot or status event named the model Pi resolved`, exit 1, and `checks` stopping at `idle` — so the check has been seen red, and a future Pi that stops reporting a model will stop this probe instead of quietly dropping the field.

**Reproduced once more from `main`, by a second hand.**
The run above was made by the agent that wrote the change, on its own branch; the same probe was then run again from the main checkout at `9b0bfc1`, bare, and reported `"result": "pass"` with `checks.model` reading `{"result": "pass", "at": "2026-09-13T23:40:29.435-04:00", "model": "openrouter/deepseek/deepseek-v4.1-flash", "event_type": "snapshot"}`.
Same model string, same event type, same settle point — so the field is not an artifact of one run's timing.

## The Pi smoke probe's abort is now provably aimed at the long turn (OW-hahohi)

Run on the home server 2026-09-13, **`pi 0.85.1`**, from the `card/OW-hahohi` worktree at the commit that landed here as `787e2dd` — the probe as that change committed it, twice: once with `--tool-check` and once bare.
Both reported `"result": "pass"` with every check inside them passing, and both exited 0: the `--tool-check` run took 19 seconds (23:45:23.382 to 23:45:42.128 local, `-04:00`), the bare run 10 seconds (23:45:49.793 to 23:45:59.803).
The client was rebuilt rather than reused in both (`build.returncode: 0`, no `--skip-build`) and `built_client` answered HTTP 200 with `has_app_mount: true`, so the commit named above is the code that served the runs.
Each run's own `checks.model` reported `{"result": "pass", "model": "openrouter/deepseek/deepseek-v4.1-flash", "event_type": "snapshot"}` — the wire spelling, provider prefix included, as OW-guvojo's section above explains.
Nothing passed `--model`; Pi resolved that from the `settings.json` copied into the throwaway state home.

**The tool turn and the aborted turn are now separated by a recorded idle point, not by a reader subtracting timestamps.**
`checks.tool_output` gained the tool turn's own settle: `{"at": "2026-09-13T23:45:39.606-04:00", "blocks": ["thinking", "toolCall"], "turn_streaming_at": "2026-09-13T23:45:39.006-04:00", "turn_idle_at": "2026-09-13T23:45:40.138-04:00", "turn_idle_event_type": "snapshot"}`.
`checks.abort` then carries `"streaming_before_long_prompt": false`, read immediately before the long prompt was posted, with the long turn's own `"streaming_at": "2026-09-13T23:45:40.166-04:00"` — 28 ms after the tool turn went idle.
The bare run reports the same `"streaming_before_long_prompt": false`, where it is structurally guaranteed rather than corroborating: `checks.idle` has just waited for `streaming=false` and no prompt intervenes.
The field's whole force is as a tripwire — remove either idle wait and it fails, which is what the red run below shows.
That field, not the interval, is the assertion: the previous `streaming_at_abort: true` guard answers `true` whichever turn is running, which is exactly how the OW-moradi run passed while aborting an unknown turn.

**The new guard was seen red before it was believed.**
With the fix in place except for the tool turn's idle wait — that is, with the old behaviour of posting the long prompt the moment the `toolCall` block arrived — the `--tool-check` run reported `"result": "fail"`, exit 1, with `RuntimeError: a turn was still active when the long prompt was posted, so the aborted turn would not be the long one (last reported state: True)`.
`checks` stopped after `tool_output`, whose `toolCall` block had arrived at 23:45:18.236, and no `abort` check was written at all.
So the guard fails on precisely the condition the OW-moradi `--tool-check` run met silently.

**The abort itself still behaves, and is still answered in milliseconds.**
`--tool-check`: requested at 23:45:40.567 against a confirmed-streaming turn, idle at 23:45:40.591 — 24 ms — HTTP 204, `assistant_length_at_abort: 449` and unchanged at 449 both when idle and 1.5s later.
Bare: requested at 23:45:58.251, idle at 23:45:58.268 — 17 ms — 467 characters, likewise unchanged through settling.
Those two intervals are genuine request-to-event measurements because `abort_requested_at` is stamped immediately before the request is sent; no other pair of timestamps in the blob may be read as a duration, since the rest are SSE arrival stamps against waits whose events were often already buffered.
The bare run's tree was `bun → bwrap → bwrap → pi`, one Pi descendant reporting `comm=pi`, and SIGTERM left `remaining_worker_pids: []`.
What these runs do not close is the hole the probe's own comment at the `pre_abort` cut names: the cut is taken immediately before the request, so a turn that ended of its own accord during the abort's round trip satisfies every check in this phase.
Here that is a live alternative reading rather than a theoretical one — the declined turn produced a few hundred characters and the abort was issued about 400 ms after `streaming=true` — and closing it needs a causal signal from the backend that the SSE stream does not carry.

**These runs' lengths are upper bounds, and their prompt was declined; OW-sofige retired both limits.**
The `assistant_length_at_abort` figures in this section came from `max_assistant_length`, the longest assistant message in the session rather than the aborted turn's own, so under `--tool-check` an earlier reply could have stood in for it; and the integers prompt was declined in every run here, so the phase established that `/abort` stops a streaming turn and nothing about tearing down a large one.
See "The smoke probes abort the long turn's own text, twenty thousand characters in (OW-sofige)" at the end of this file for the helper that reads the aborted turn's own messages, the prompt that replaced this one, and the runs that measured both.

**Reproduced from `main` after review, at `d628076`.**
The two runs above were made by the agent that wrote the change, on its own branch, and review then corrected the comments and this section's prose; the probe was run again from the main checkout at `d628076`, once with `--tool-check` and once bare, and both reported `"result": "pass"` and exited 0.
`--tool-check` carried `tool_output.turn_idle_at: "2026-09-13T23:54:39.461-04:00"` with `abort.streaming_before_long_prompt: false` and `streaming_at: "2026-09-13T23:54:39.511-04:00"`, and its abort was requested at 23:54:39.911 and idle at 23:54:39.931; bare reported the same `false`, requested at 23:54:55.783 and idle at 23:54:55.801.
So the separation holds across two hands and four runs rather than one pair.
The declined transcript came to 414 characters under `--tool-check` and 427 bare, against 449 and 467 in the pair above and 472 and 467 in the OW-moradi pair — six runs on `pi 0.85.1` that day, none above 472, which is the spread the comment at the prompt now cites instead of a single pair's numbers.
That run also saw the `toolCall` block arrive alone, in a message whose blocks were `["toolCall"]` with no `thinking` beside it, where both runs above and OW-moradi's saw `["thinking", "toolCall"]` — the check asserts the `toolCall` block and not the shape of the message around it, which is why that variation passed unremarked.
Both limits were retired by OW-sofige; see the paragraph above.

## The Pi smoke probe measures the tool turn's own requests (OW-lapuye)

Run on the home server, **`pi 0.85.1`**, from the `card/OW-lapuye` worktree at the commit that landed here as `2760e01` — the probe as that change committed it, twice: once with `--tool-check` and once bare.
Both reported `"result": "pass"` with every check inside them passing, and both exited 0: the `--tool-check` run took 11.7 seconds (2026-09-13 23:59:32.105 to 23:59:43.829 local, `-04:00`), the bare run 10.1 seconds (23:59:51.798 to 2026-09-14 00:00:01.910).
The client was rebuilt rather than reused in both (`build.returncode: 0`, no `--skip-build`) and each run's `checks.model` reported `openrouter/deepseek/deepseek-v4.1-flash` off a `snapshot` event, the wire spelling as OW-guvojo's section above explains.
Nothing passed `--model`.
`copied_credential_files` was again `["auth.json", "models-store.json", "settings.json"]`: this machine still has no `models.json` and no `trust.json`, which is the qualification finding 42 turns on.

**The tool turn's requests are now inside a window that exists, and that window is empty.**
The old `agent_requests_seen` was one whole-stream list assigned at the first turn's idle, before the `--tool-check` prompt was ever posted; it is now a dict of per-turn windows built by `requests_in`, each carrying the stream cuts it was taken between.
The `--tool-check` run reported `{"first_turn": {"window": {"from_index": 6, "to_index": 54}, "requests": []}, "tool_turn": {"window": {"from_index": 54, "to_index": 81}, "requests": []}}`, and the bare run reported `first_turn` alone at `7`–`57` with no `tool_turn` key at all.
The tool window opens where the tool prompt was posted and closes at the first cut after that turn reported idle — `checks.tool_output` carried `{"at": "2026-09-13T23:59:41.150-04:00", "blocks": ["thinking", "toolCall"], "turn_streaming_at": "2026-09-13T23:59:40.663-04:00", "turn_idle_at": "2026-09-13T23:59:41.833-04:00"}`, the idle wait OW-hahohi added being what gives the window an end.
So this is the first run of anything that could have observed a dialog request raised by a Pi tool turn.
The two windows are contiguous — 54 to 54 — so nothing between them fell outside both.
Read that as a property of the run and not of the probe: `first_turn`'s end and `tool_start` are two separate `len(stream.snapshot())` calls, so an event arriving between them would land in neither window.

**The empty window was shown to be a real slice rather than a slice of nothing.**
An empty list is the same output whether the window is measuring correctly or is simply misaddressed, so the predicate was temporarily relaxed to `event.get("type") in ("request", "upsert")` for one throwaway run, which is not in the committed change.
That run's two windows — `7`–`55` and `55`–`83` — carried 42 and 23 entries respectively, so both slices do cover live traffic and the tool window in particular is not an empty range.
The throwaway also added a `_type` key to each entry so the relaxed matches were distinguishable, which `requests_in` does not emit; neither edit is in the committed change.
That establishes the windowing, not the extraction: nothing here has ever seen a live `type: "request"` event from Pi, and the `kind` field's shape is believed from `src/server/adapters/pi/reducer.test.ts`, which asserts `result.request` for a `select` dialog method and its absence for a fire-and-forget `notify`.

**Three limits stand on the repaired field.**
The field can only ever see an `extension_ui_request` carrying a dialog method — the Pi adapter's sole source of a `request` event — so "empty" will never mean "Pi asked nothing", only "no dialog request reached the wire"; the docstring at `requests_in` now says so at the site.
The abort and shutdown phases are still outside every window, exactly as they were before this change, because the card asked for the tool turn and nothing wider.
And the `tool_turn` key is written only after `tool_turn_idle` resolves, so it exists only on the happy path: a dialog request that actually *blocked* the turn is precisely what would stop that turn reaching idle, the 180-second wait would raise, and the blob would carry no `tool_turn` key at all — shape-identical to a bare run, though the run would report `"result": "fail"` naming that wait.
So this window can witness a non-blocking `request` event during the tool turn, and cannot witness a blocking one; OW-johano carries that.
Since OW-yosuzo (2026-09-24) agentpane cancels a Pi dialog at arrival instead of holding it, so a dialog no longer blocks the tool turn, and this window would witness one as a `request` event.

**What this does to finding 42.**
HANDOFF finding 42 was rewritten in the same change to say what was measured rather than what the old field appeared to say.
Its claim survives in narrowed form — a shell tool *call* reached the wire with no dialog request beside it — and is now dated to `pi 0.85.1` on this machine, where no `trust.json` was copied, rather than resting on the `pi 0.84.1` laptop run whose evidence column could not carry it.
The headline previously read "Pi ran a shell tool", which nothing has ever measured: the probe's `tool_called` predicate matches a `toolCall` block and no run has recorded a `toolResult`, exactly as the OW-moradi section above already noted about the same predicate.
That is now stated as a limit on the finding rather than left in its headline.

**Reproduced from `main` after review, at `719a1b4`.**
The two runs above were made by the agent that wrote the probe change, on its own branch; review then corrected finding 42's headline and this section's prose, and the probe was run again from the main checkout, once with `--tool-check` and once bare.
Both reported `"result": "pass"` and exited 0, on `pi 0.85.1`, each naming `openrouter/deepseek/deepseek-v4.1-flash` and copying the same three credential files.
The `--tool-check` run (2026-09-14 00:03:31.927 to 00:03:43.215 local, `-04:00`) reported `first_turn` at `7`–`63` and `tool_turn` at `63`–`95`, both with `"requests": []`, around a `checks.tool_output` of `{"at": "2026-09-14T00:03:40.655-04:00", "blocks": ["thinking", "toolCall"], "turn_streaming_at": "2026-09-14T00:03:40.206-04:00", "turn_idle_at": "2026-09-14T00:03:41.174-04:00"}`.
The bare run (00:03:43.403 to 00:03:54.034) reported `first_turn` at `7`–`56` and again no `tool_turn` key.
The windows are wider here than in the pair above and their boundaries fall at different indices, which is what a window pinned to stream position rather than to a fixed count should do; the two windows were again contiguous, at 63.
So the tool window holds across two hands and four runs, and it has been empty in all of them.

## A prompt posted mid-turn is steered into Pi's running turn (OW-yuyofu)

**2026-09-14, home server, `pi 0.85.1`, through agentpane's own built server on the production `direnv exec <workspace> sbox -- pi --mode rpc` chain.**

`resources/probes/agentpane_pi_steer_probe.py` carries the run.
The first four runs were made from the `card/OW-yuyofu` worktree cut at `891d487`, at the probe's content as it landed here in `0b39003`; the probe has since been corrected twice by review, as the closing paragraphs of this section record, and the current file is the one to re-run.
Re-run it with `bun resources/probes/agentpane_pi_steer_probe.ts`, its port to the socket since ark3/agentpane#54.
It passes `--model openrouter/deepseek/deepseek-v4.1-flash:high` through the create-session route rather than relying on `~/.pi/agent/settings.json` the way `agentpane_pi_smoke.py` does, and every run below read back `openrouter/deepseek/deepseek-v4.1-flash` off a `snapshot` event — the wire spelling, carrying the provider prefix the settings file's string does not, as OW-guvojo's section explains.
`copied_credential_files` was `["auth.json", "models-store.json", "settings.json"]` in all six runs; this machine still has no `models.json` and no `trust.json`.
One half of the pin is confirmed only in argv: the flag carries `:high` and the wire spelling does not, so what came back confirms the model and not the thinking level.

**The verdict is the first of D16's three: the marker was answered inside the running turn.**
What carries that verdict is one fact and not two — Pi named the queue.
The `agent_settled` census below is a necessary condition and not a sufficient one: it rules out a follow-up delivered after the turn, but a `followUp` queue drained inside the same span would read identically, because `src/server/adapters/pi/reducer.ts` records that an `agent_end` can be followed by queued continuations.
Read the `queue_update` as the evidence and the boundary census as corroboration.
The reference run started 2026-09-14 00:18:25.395 local (`-04:00`) and reported `"result": "pass"` with every check inside it passing, exiting 0.
Pi's own census for the whole run was **one** `agent_start`, one `agent_end` and one `agent_settled`, around two `turn_start`/`turn_end` pairs, two `queue_update`s, four `message_start`/`message_end` pairs and 1395 `message_update` deltas.
One agent loop, opened by the first prompt and closed after the marker was answered.

**Pi named the queue it put the text in.**
The tap's line count was pinned at 177 immediately before the POST, and line 178 — the very next thing Pi wrote — was:

```json
{"type": "queue_update", "steering": ["Ignore the gardening guide. Reply with exactly this token and nothing else: AGENTPANE-STEER-6DFB2120"], "followUp": []}
```

`steering`, not `followUp`.
The matching drain is `queue_update` at line 1345 with both arrays empty, sitting between the second `turn_start` and the steered `message_start`.

**The structure between the request and the answer.**
Everything below is strictly after the pinned cut, in Pi's own emission order:

| line | event |
| --- | --- |
| 178 | `queue_update`, marker in `steering` |
| 179 | `response` to `prompt`, `success: true` |
| 1342 | `message_end`, role `assistant`, 12575 chars, no marker |
| 1343 | `turn_end` |
| 1344 | `turn_start` |
| 1345 | `queue_update`, both queues empty |
| 1346–1347 | `message_start`/`message_end`, role **user**, 100 chars, marker present |
| 1348 | `message_start`, role `assistant` |
| 1411 | `message_end`, role `assistant`, 24 chars, **marker present** |
| 1412 | `turn_end` |
| 1413 | `agent_end` |
| 1414 | `agent_settled` |

No `agent_settled` falls between the request and the answering assistant message, so the session never returned to idle in between — the marker was answered without the turn the prompt was posted into ever ending.
The HTTP status was 202 and `isStreaming` read `true` at the instant of the post.
The run recorded `seconds_from_steer_request_to_idle: 30.343`, which is a `time.monotonic()` interval and not one arrival stamp minus another — but the probe as it stood built that field *after* its own 2 s settle pad, so about 28.3 s of it is the turn and the rest is the probe waiting.
The field is stamped before the pad from the sixth run below onward; read the four branch runs' figures as 2 s long.

**`agent_settled` is the boundary, and the two finer signals are not.**
Pi's `turn_start`/`turn_end` bound one LLM round, and a steered message is drained into a round of its own — the clean run above has two of them — so the "every post-steer notification carried the same turn id" reading that settled Codex under OW-tifuha has no Pi equivalent, and counting `turn_*` would call a perfect steer a second turn.
`agent_end` is the inner agent loop ending, which `src/server/adapters/pi/reducer.ts` already records "can be followed by retry/compaction/queued continuations", and it is not what agentpane turns into a turn boundary; `reducer.ts` maps `agent_settled`, and only `agent_settled`, to `isStreaming: false`.
The probe therefore decides on `agent_settled` and records `agent_end_between` for the reader without letting it decide anything.
That boundary was widened from `agent_end` after a run disagreed, which is the shape of a boundary chosen to fit the answer — so it is worth saying that the repo already held the independent proof, captured long before this probe existed and with no steer involved.
`resources/fixtures/pi/tool-read.jsonl` and `tool-edit.jsonl` each hold **two** `turn_start`/`turn_end` pairs inside a single `agent_start`…`agent_settled` span, against one pair in `text.jsonl`; and `src/server/adapters/pi/protocol.ts` types `turn_start` as `{ type: "turn_start" }`, with no id, so OW-tifuha's "same turn id" test is not merely inapplicable to Pi but impossible.
An agentpane turn already demonstrably spanned several of Pi's.

**That distinction was not theoretical: `agent_end` came out both ways.**
Four runs were made between 00:16 and 00:20, all four with the marker queued as `steering` and answered, and all four with zero `agent_settled` in between.
Three had zero `agent_end` in between.
The run at 00:17:06 had one: its first reply finished at 3618 characters rather than the 9922–12575 the others produced, Pi closed the loop with `agent_end`, and then opened a **second** `agent_start` to drain the same `steering` queue — census two `agent_start`, two `agent_end`, one `agent_settled`.
So whether the steer is drained inside the first agent loop or into a fresh one is a race against how much the model had left to say, while whether the session leaves the turn is not: it did not, in any of the four.

**What the runs did not show.**
No run cut an in-flight assistant message short.
In every one the first reply ran to its own `message_end` before the steered user message appeared, so this measures the request being accepted mid-turn and answered without the turn ending, not a steer truncating generation — the same caveat OW-tifuha's Codex section carries.
Neither did any turn here call a tool.
Pi's steering is documented to deliver after the current *tool batch*, and every run was a pure text turn on an explicit "do not use tools" prompt, so these runs left the tool-batch case untested; "Pi's steer waits for the whole tool batch (OW-nufitu)" measured it on `pi 0.87.1`.
And this is the `submit()` path only: nothing here exercised `streamingBehavior: "followUp"`, which the adapter never sends, so "Pi would have queued it for a following turn had we asked" is inference and not measurement.

**The discriminating check was broken on purpose first.**
A temporary `if verdict["verdict"] != "dropped": raise` was added after the classifier and the probe re-run live at 00:19:19, asserting the outcome the evidence contradicts.
It went red and exited 1, with `"result": "fail"` and `"error": "RuntimeError: DELIBERATE BREAK: expected dropped, got steered_into_running_turn"`, on a run whose own `checks.verdict` still read `steered_into_running_turn`.
An earlier break at 00:17:06, against a first draft of the classifier that decided on `agent_end` rather than `agent_settled`, is the run described above: it reported `"got indeterminate"` because the queue said steering and the `agent_end` count said following turn.
That disagreement is what moved the boundary to `agent_settled` and is why the classifier reports `indeterminate` as a failure rather than picking a side.
Neither edit is in the committed probe, and the reference run's file is byte-identical to the probe as `4f1c83a` committed it, which landed here as `0b39003`.

**Run five: reproduced from `main`, by a second hand.**
Started 2026-09-14 00:23:16.803 local (`-04:00`), from the main checkout, `"result": "pass"`, exit 0, the same `pi 0.85.1` and the same `openrouter/deepseek/deepseek-v4.1-flash` read off a `snapshot`.
The probe file it ran was byte-identical to what was committed 50 seconds later as `9a50201` — the docstring correction below was in the working tree, uncommitted, when it ran.
Verdict `steered_into_running_turn` again, the marker queued as `steering` with `followUp` empty, `agent_settled_between: 0` and — this run's first reply running to 11476 characters — `agent_end_between: 0` as well.
The structure between the cut and the answer repeated exactly: `queue_update` naming `steering`, the `prompt` `response`, the first reply's `message_end`, `turn_end`, `turn_start`, a drained `queue_update`, the steered **user** message, and the 24-character assistant `message_end` carrying the marker.

**Three defects review then found in the probe, and run six on the corrected one.**
None of them changes any verdict above — every run had the marker in `steering` and an answer carrying it — but two of them meant the probe was weaker than the write-up implied.

*It could not go red on the outcome that matters.* `checks.verdict` passed on anything that was not `indeterminate`, so a `dropped` run — the outcome this card said would be a divergence from D16 — reported `"result": "pass"` and exit 0.
That is why the deliberate break below had to be hand-written as `if verdict["verdict"] != "dropped": raise`.
Only `steered_into_running_turn` is a pass now, and `dropped` and `following_turn` each raise.

*The one discriminating reading was optional.* A run with no `queue_update` naming the marker fell back to the `agent_settled` boundary alone and still passed, on a reading that cannot tell a steer from a drained follow-up.
The queue reading and the boundary reading must now agree, so that case is `indeterminate` and raises.
Exercised offline against synthetic timelines, the classifier now returns `steered_into_running_turn` only for the steer shape, and `indeterminate` for a `followUp` queue, a `followUp` queue drained with no `agent_settled`, an answer arriving after an `agent_settled`, and a timeline with no `queue_update` at all — five shapes, every one of them red.

*The shim does not pass Pi's exit status through.* It was described as transparent in "stdin, stdout and exit status", but `exec pi "$@" | tee` reports the pipeline's last stage, so the server sees `tee`'s status and never Pi's.
Nothing in the probe reads the agent's exit code, so no run is affected; the docstring now says so, for whoever copies this shim next.

Run six, on the corrected probe, started 00:34:24.804 local, `"result": "pass"`, exit 0, `pi 0.85.1`, `openrouter/deepseek/deepseek-v4.1-flash` off a `snapshot`, verdict `steered_into_running_turn` with `by_queue` and `by_turn_boundary` agreeing, `queued_as: "steering"`, `agent_end_between: 0`, `agent_settled_between: 0`, `seconds_from_steer_request_to_idle: 19.642` — the first of these figures to exclude the settle pad — and `cleanup.result: "pass"` with no orphans.
Six runs now, on two checkouts, none of which left the turn.

**Cleanup held.** All six runs reported `cleanup.result: "pass"` with no orphaned worker pids, so the `sh` and `tee` the stdout tap adds to the sandbox tree are reaped with the agent.
The orphan check is not vacuous here: `agentpane_live_support.py` enumerates the server's descendants through the probe's own `worker_filter` *before* killing the server and then polls those recorded pids for liveness, so reparenting at teardown cannot hide one, and the filter matches `tee` by `comm` and the shim's `sh` by the `--mode rpc` in its argv.

## Forking the most recent turn and attaching the fork, on all three backends (OW-lajehi)

Run on the home server 2026-09-15 by `resources/probes/fork_attach_probe.py`, against `pi 0.85.1` on `openrouter/deepseek/deepseek-v4.1-flash:high`, `codex-cli 0.154.0` on `gpt-5.6-luna`, and `claude 2.1.270` on `haiku` -- each model named to the create route rather than inherited from a settings file.
The owner's report is what it was built for: editing the last message sometimes fails to attach to the fork, on a backend nobody could name.

The probe is the missing middle between the two vehicles that already existed.
`fork_probe.py` drives the CLIs directly and never sees agentpane's session manager; the browser suite in `e2e/` runs the real client against a synthetic backend and has no server at all (OW-24).
This one drives the production HTTP server: two real turns, `GET fork-points`, `POST fork` at the **last** point, `GET` the fork -- which is `controller.ts` `forkAndSubmit`'s sequence -- then a turn inside the fork, a re-attach, a fork of the fork, and a second fork of the parent at the same point.
It reports rather than asserts, so a failing attach is recorded with its status and body and the run continues.

**Codex failed at the attach, every time, and now passes.**
Measured before the fix: `POST .../fork` answered 201 and the forked rollout was on disk within a millisecond, but the attach answered `500 internal_error`, `thread <forkId> already has an active writer` -- and still did five seconds later.
The holder was the parent session's own app-server process: `DELETE` the parent, and the identical attach on the same fork ref answered 200.
In the browser that was the whole of "edit the last message" on Codex -- `forkAndSubmit` threw at `api.attach` and published the app-server's sentence into the error banner -- and it is what OW-lajehi was filed for.

The same probe was re-run on the home server later that day, against the same `codex-cli 0.154.0`, once the fix had landed on `main`, and **every step passes**: `fork_http` 201, `attach_http` 200, a turn landing in the fork, the re-attach, the fork of the fork, and a second fork of the parent, with the parent still attachable after all of it.
The fork's transcript is correctly truncated -- the parent answered ONE and TWO, the fork keeps ONE, replaces TWO's turn, and answers THREE -- and the run left no orphaned worker processes.
The fix is that the fork's adapter borrows the parent's app-server instead of spawning its own: `src/server/adapters/codex/connection.ts` holds one child for N adapters and kills it only when the last one lets go.
It did **not** then cover re-attaching one side of a fork pair after closing it while the other still lives, which was refused exactly as above; that is OW-voyezi, fixed later the same day, and the two sections at the end of this file are its evidence.

**This retires half of OW-22.** That card settled on `codex-cli 0.148.0` that Codex "flushes the forked rollout to disk before any turn, so a fresh attach on the returned ref finds it", and the disk half still measures true; what stopped being true on 0.154.0 is the inference, because a second app-server process may not open a thread the first still holds. The three code comments that carried that inference -- `codex/adapter.ts` `fork`, the `fork` route in `http/app.ts`, and `ForkResult` in `adapters/types.ts` -- were corrected first to record the defect and then again, by the fix, to describe the borrow.

**Two harness defects, both worth the words, because both look exactly like the product failing.**
The probe first relocated each backend's state with `CODEX_HOME`, `PI_CODING_AGENT_DIR` and `CLAUDE_CONFIG_DIR`, the way the two smoke harnesses do.
That moves the CLI and not the server: agentpane derives its session roots from `homedir()` and reads none of those variables (`src/server/sessions/index.ts`, `claude/adapter.ts`'s `DEFAULT_CLAUDE_ROOT`), and the attach this probe measures is exactly the request that consults that index.
Relocated, Claude reported **no fork points at all** and Codex's fork attach answered **404 `no such session`** on a rollout demonstrably on disk -- a plausible, entirely false, second defect.
The run therefore uses the real stores, which OW-vowire made writable; the cost is that it leaves its small sessions in them.

## The app-server that mints a fork can also drive it, and keep the parent (OW-lajehi)

Run on the home server 2026-09-15, `codex-cli 0.154.0` on `gpt-5.6-luna`, by `resources/probes/codex_fork_same_process_probe.py`, against `codex app-server` directly with no agentpane in the picture.
The section above establishes that a second process is refused; this one asks whether the first process can do the work instead, which is what decides OW-lajehi's fix.

One process, one JSON-RPC client, two turns on a parent thread, then `thread/fork` keeping the first turn.

**The control reproduces the refusal away from agentpane.** A second `codex app-server`, started while the first still lives, answering `thread/resume` on the forked thread with JSON-RPC `-32600`, `thread <id> already has an active writer`. The error code is worth recording: it is `InvalidRequest`, not a transport failure, so it is a decision the server is making.

**A. `thread/resume` on the fork succeeds in the process that minted it**, returning the forked thread with its own `sessionId`.

**B. `turn/start` against that forked thread completes there**, `status: "completed"`, the reply being the word the prompt asked for.

**C. The parent is still drivable afterwards.** A further `turn/start` on the parent thread id, after the fork had been resumed and driven in the same process, completed with its own reply. So one app-server holds both threads at once and visiting the fork costs nothing on the parent -- previously an inference from the reducer's `threadId` filtering (`codex/reducer.ts`, the notification arm that drops a foreign `threadId`), now measured.

What this settles for OW-lajehi: the fork is drivable, by exactly one process, and that process is the parent's.
The fix is therefore to let the fork's adapter borrow the parent's client rather than spawn its own, and the cheap alternative that card carried -- disposing the parent at fork time -- is declined on this evidence rather than on taste, since nothing needs the parent's process to go away.

## `thread/unsubscribe` does not release a Codex thread's writer lock (OW-voyezi)

Run on the home server 2026-09-15, `codex-cli 0.154.0` on `gpt-5.6-luna`, by `resources/probes/codex_unsubscribe_probe.py`, against `codex app-server` directly.
This is the question OW-voyezi turned on: once a fork borrows its parent's app-server (OW-lajehi), closing one side of the pair no longer kills the child, so something else has to let go of the closed side's thread -- and `thread/unsubscribe` was the only candidate in the protocol.

The vehicle is `codex_fork_same_process_probe.py`'s: one owner process with a parent thread and a fork of it, one intruder process, and every question answered by which of `result` and `error` comes back.

**The control holds.**
With the owner holding both threads, the intruder's `thread/resume` on the parent is refused with `-32600`, `thread <id> already has an active writer`.

**`thread/unsubscribe` answers `{"status": "unsubscribed"}` and changes nothing the lock cares about.**
The intruder's next `thread/resume` on that same parent thread is refused with the identical `-32600`.
The symmetric half is the same: the fork -- the thread the owner *minted* rather than resumed -- is refused to the intruder before the unsubscribe and refused again after it.

**The owner can resume a thread it already holds, and drive it.**
`thread/resume` on the parent a second time, with no unsubscribe in between, returns the thread; a `turn/start` on it then completes and answers.
It also succeeds after the owner has unsubscribed that thread itself.
And unsubscribing the parent costs the owner nothing on the fork: a turn on the fork completes afterwards, so unsubscribe is per-thread, not per-process.

What this settles: of the two fixes OW-voyezi named, the `thread/unsubscribe` one does not exist.
Nothing short of the child dying releases a Codex thread as of 0.154.0, so a re-attach on a thread a live app-server still holds has to come back to *that* app-server -- which the second measurement above says is allowed.
`src/server/adapters/codex/connection.ts` now carries a `CodexConnectionRegistry` of live connections by thread id, `CodexAdapter.start` borrows from it instead of spawning when a resume names a held thread, and the entry is dropped by the connection itself on the last release and on the child's exit.

## Closing one side of a Codex fork pair and re-attaching it (OW-voyezi)

Run on the home server 2026-09-15, `codex-cli 0.154.0` on `gpt-5.6-luna`, by `resources/probes/fork_attach_probe.py --backend codex`, which grew a step for this: close one side of the fork pair and attach it again while the other side is still live, in both orientations.
Both orientations were run against the same tree with the fix held back and again with it applied, so the step is known to discriminate.

**Without the fix, both fail with the defect's own sentence.**
Closing the parent and re-attaching it answered `500 internal_error`, `thread <parentId> already has an active writer`; closing the fork and re-attaching it answered the same on the fork's id.
`second_fork_of_parent` failed with them, as collateral -- the parent could not be attached, so nothing could be forked out of it.

**With the fix, every step passes**, including the two new ones and the whole of the sequence OW-lajehi established: `fork_http` 201, `attach_http` 200, a turn in the fork, the re-attach, the fork of the fork, the second fork of the parent, and no orphaned workers.

The step is Codex's alone, and the probe guards it on the backend for that reason: Pi and Claude Code spawn a child per session and have no shared app-server to re-borrow.

## Pi's mid-stream fork, and the forked file on disk, re-measured at the instrument (OW-gajesu)

Run on the home server 2026-09-15, `pi 0.85.1`, by the same re-runnable vehicle as the OW-mewiga and OW-yudoni sections above: `python3 resources/probes/fork_probe.py --backend pi --no-fixtures`, which exited 0.
Re-measured on `pi 1.2.0` on 2026-10-14, and it held: see "Pi's fork, resume and model-restore facts re-measured on `pi 1.2.0` (OW-vijine)", at the end of this file.
The probe copies `~/.pi/agent/settings.json` into a throwaway state home and launches `pi --mode rpc` with no `--model` flag, so the model is whatever that file resolves to; `get_state` reported `deepseek/deepseek-v4.1-flash` ("DeepSeek: DeepSeek V4.1 Flash", provider `openrouter`) at `thinkingLevel: "high"` in every state read the record carries.
This run exists because the OW-yudoni section had already recorded that two of the three things its mid-stream cell observed were not evidence for the claim the repo went on to state flatly, and because the disk-timing flag had been read both ways at two different instruments.
The cell has since been changed on both counts — it forks at the second entry and it reads the file the turn was streaming into — and this is the first run of it.

**The mid-stream fork's message count is now a result rather than a tautology.**
The cell forked at entry `52938741`, `Say exactly: DELTA`, the **second** user message of the branch, and recorded what exclusive semantics predict for that point before reading anything: `midstream_expected_message_count: 2`.
The `get_state` taken immediately after the fork reported `messageCount: 2`, and `midstream_messages_tail` was `ALPHA -> ALPHA` — the first turn, intact.
The streaming turn's own absence from that branch says nothing either way, since it is downstream of the fork point and exclusivity excludes it regardless.
What the second-entry fork newly excludes is that a mid-stream fork empties the branch it produces: on the 2026-08-20 run, which forked at the first user message, `messageCount: 0` was what exclusivity alone guaranteed, and there was no way to tell it from a branch the fork had emptied.

**The abandoned turn left no reply in the file it was streaming into.**
`midstream_state_before_fork` confirmed the turn was live — `isStreaming: true`, `messageCount: 7`, `sessionFile` ending `…01a0a74b-0685….jsonl` — and the fork returned `success: true` with `{ "text": "Say exactly: DELTA", "cancelled": false }` (`midstream_fork_return`).
`midstream_state_after_fork` reported a different `sessionFile` (`…01a0a74b-0f21….jsonl`) and `isStreaming: false`, `midstream_turn_settled: true`, and `midstream_assistant_reply_preview: ""`.
Reading `midstream_abandoned_file_messages` — the pre-fork file, which the 2026-08-20 run never opened — it holds eight messages: `ALPHA -> ALPHA -> DELTA -> DELTA -> EPSILON -> EPSILON`, then the streaming turn's user message `Write the numbers 1 through 400, one per line, with no prose.` and an assistant entry whose text is `""`.
So what is proven is that the streamed-into file ends with the turn's own user message and an assistant entry carrying no text.
That is stronger than the 0.84.2 run's settle alone, and it was short of proving that streamed text was *discarded*.
The instrument was why: this cell gated only on `agent_start` before it fired the fork, with no accumulating-delta threshold and no count of what had streamed, unlike its Codex sibling `codex_fork_mid_stream`.
The session files' own timestamps put the fork about 2.2s after the prompt, on a reasoning model at `thinkingLevel: "high"`, so "the fork threw away text that had been produced" and "no text had been produced yet" were both consistent with this record.
OW-sededi then put the delta gate in and re-ran it, and the answer is the second one: with 47 text deltas confirmed on the wire at the instant of the fork, the streamed-into file holds the reply's first 447 characters rather than an empty entry, so the empty entry read here was a fork that landed before any text existed (see "Pi's mid-stream fork, measured against text known to have streamed" at the end of this file).
Two smaller bounds: `pi_file_messages` projects text blocks only, so a reasoning-only entry would read empty here too, and nothing was read from that file before the fork.

**`moved_file_on_disk_at_fork: true`, measured where the 2026-08-19 run measured it.**
That run read `false` and the 2026-08-20 run read `true`, but the second had put a `get_messages` round-trip between the `fork` and the `get_state`; the cell now takes the `get_state` as the first round-trip after the `fork`, where 2026-08-19 took it, and reads `true` there.
So the `false` did not survive a run at its own instrument, which is what retires it.
It does not follow that the added latency was never the difference: `pi` went 0.84.2 → 0.85.1 and the machine went work laptop → home server between those two runs, and the flag is a race sampled once per run, so one `true` at that instrument is a sample and not an invariant.
`moved_file_messages_at_fork` says what that file holds before any prompt: `ALPHA -> ALPHA`, the rewound prefix, already written.
A fork the user then discards therefore costs a real session file carrying the branch up to the fork point, not nothing — which is the reading the OW-pifowo section above left open, and the session-picker consequence it named is the live one.
That is a fork at the second user message, which is where this cell forks; one at the first keeps no user or assistant message, and on `pi 1.2.0` its file was not on disk when `fork` returned, so discarding it before a turn costs nothing (OW-tigaye, at the end of this file).
`active_file_moves_at_fork: true` again, unchanged across all three runs.

The rest of the cell reproduced 0.84.2's findings on 0.85.1 unchanged: `copy_on_write: true`, `original_file_unchanged: true`, the original's tail still the abandoned `GAMMA`, `new_file_parentSession` pointing back at the pre-fork file, and `forked_message_present_in_get_messages: false` with `ALPHA -> ALPHA -> DELTA -> DELTA` on disk after the re-ask — the exclusive fork contract.

## Fork points on sessions agentpane did not write

Run on the home server 2026-09-15, `claude 2.1.270` and `pi 0.85.1`, through a throwaway `bun run src/server/index.ts` on port 4199 against the real stores, with no card behind it.
The owner reported no Edit control on any message in Claude and Pi sessions while Codex sessions had them; the cause was that the sessions were detached and a detached preview draws no control at all (`src/client/render/Transcript.svelte`, `onedit`), so nothing here is a defect.
What the detour measured is worth keeping because the symptom has a second, real cause that nothing had ruled out.

Under D20 the Edit control appears only on a user message some `GET fork-points` answer names, and the Pi and Claude derivations both answer **nothing at all** when their two views of the transcript disagree -- Pi on a length mismatch between `get_fork_messages` and the user messages in its state (`pi/process.ts` `listForkPoints`), Claude when a replayed store prompt does not land on a user message in the live reducer (`claude/adapter.ts` `listForkPoints`).
An empty answer hides every pencil in the session, which is exactly what the owner saw.
Until this run the only evidence those checks pass was their unit tests and `fork_attach_probe.py`'s two-turn sessions, every one of which the server itself had authored through the stream-json path.
Neither had met a store written by the interactive CLI.

**Attached from the index, one real session per backend, every human prompt got a point.**
The Claude session was `ed4e69f4-bebd-4187-ba0f-d5c557e11504`, a Claude Code terminal session that executed OW-voyezi: tool calls, tool results, hook and meta lines in its store, 73 transcript messages before its second prompt.
`GET .../fork-points` answered two points, at indices 0 and 73.
The Pi session was `2026-09-14T02-20-43-164Z_01a09db7-7d1a-7685-a8d2-e44b0e902efc.jsonl`, driven from Pi's own TUI; it answered two points, at indices 0 and 2.
Both store files were then read directly and each holds exactly two human prompts -- the Claude count taken over `type: "user"` lines that are not `isMeta` or `isCompactSummary` and carry text rather than only `tool_result` blocks, the Pi count over `type: "message"` entries with `role: "user"` -- so neither strict check dropped a point.
The two probe-authored sessions from the OW-lajehi run were attached alongside as controls and answered as that run recorded.

**On fresh sessions the points arrive when the client asks for them.**
`controller.ts` `refreshForkPoints` runs at attach, at each turn boundary and on any snapshot.
A fresh Claude session on `haiku` and a fresh Pi session on `openrouter/deepseek/deepseek-v4.1-flash:high` each took two prompts through the server while a poll read `fork-points` every quarter second.
Claude answered `[]` at 0.9 s after the first prompt -- its store file did not exist yet -- and `[0]` from 2.7 s on, while the reply was still streaming; Pi answered `[0]` at the first poll.
After the second turn both answered `[0, 2]`.
That is consistent with OW-japuzo above, where the prompt's own lines were in the store by the first mark and only the assistant content waited for the turn to end: the point for the newest prompt is derivable before the turn boundary the client refreshes at.
The poll's own end-of-turn detection was broken by the `virtual:` rename, so the run does not carry a number for how far ahead of the boundary the point lands, only that it did.

What this leaves open: no session with a compaction summary, a steered turn or an image prompt has been attached this way, and those are the shapes most likely to make the two views disagree.
A reader who sees no pencils on an *attached* Claude or Pi session should read the `fork-points` response in the Network tab before anything else -- `{"points":[]}` is the strict check refusing, and the session id is the evidence to keep.

## Pi's mid-stream fork, measured against text known to have streamed (OW-sededi)

Run on the home server 2026-09-15, `pi 0.85.1`, by `python3 resources/probes/fork_probe.py --backend pi --no-fixtures`, which exited 0.
Re-measured on `pi 1.2.0` on 2026-10-14, and it held: see "Pi's fork, resume and model-restore facts re-measured on `pi 1.2.0` (OW-vijine)", at the end of this file.
As in the OW-gajesu section above, the probe copies `~/.pi/agent/settings.json` into a throwaway state home and launches `pi --mode rpc` with no `--model` flag; every state read in this record reports `deepseek/deepseek-v4.1-flash` ("DeepSeek: DeepSeek V4.1 Flash", provider `openrouter`) at `thinkingLevel: "high"`.
This run exists because that section could not tell a discarded reply from one not yet begun: its cell gated on `agent_start` alone, forked about 2.2s into a reasoning turn, and read an assistant entry whose text was `""`.
The cell now carries the streaming discipline of its Codex sibling — `agent_start` plus forty accumulated `message_update` events whose `assistantMessageEvent.type` is `text_delta`, re-read at the instant the `fork` request goes out — and reports `midstream_result`, which the probe's exit status reads the way it already read the Codex cell's `result`.

**The event the adapter counts is the event on the wire.**
`midstream_delta_census_before_fork` is recorded rather than assumed, and it reads `{"thinking_start": 1, "thinking_delta": 52, "text_start": 1, "text_delta": 40}`.
So `pi 0.85.1` does stream assistant text as `message_update`/`text_delta`, which is what `src/server/adapters/pi/reducer.ts` accumulates, and it emits its reasoning on the same notification under `thinking_delta` — which is why only `text_delta` is counted, and why forty of them is a threshold a reasoning model's preamble cannot satisfy on its own.

**The fork landed on a turn that had already streamed 47 lines of reply.**
`midstream_streaming_confirmed_before_fork: true` at `midstream_deltas_before_fork: 40`, the threshold; re-read at the request itself, `midstream_deltas_at_the_fork_itself: 47` with `midstream_still_streaming_at_the_fork_itself: true` and `midstream_turn_settled_before_fork: false`.
`midstream_state_before_fork` reported `isStreaming: true`, and the fork returned `success: true` with `{ "text": "Say exactly: DELTA", "cancelled": false }`.
`midstream_result: "measured"`.

**The streamed text is on disk in the abandoned file, not discarded.**
`midstream_abandoned_file_messages` ends with the turn's own user message `Write the numbers 1 through 400, one per line, with no prose.` and an assistant entry that holds the reply's beginning — `1\n2\n3\n…` — where the OW-gajesu run read `""`.
`midstream_abandoned_tail_chars`, the unprojected length of that entry, is 447, against 47 text deltas seen on the wire at the fork.
So on this model and this version the fork ends the turn without destroying what the turn had already produced: the partial reply survives in the file the turn was streaming into, which is the pre-fork session file the fork moved off (`midstream_abandoned_file`, `…01a0a75f-1a2c….jsonl`).
The turn does stop — `midstream_state_after_fork` reads `isStreaming: false` with `messageCount: 2`, `midstream_turn_settled: true`, and `midstream_messages_tail` is `ALPHA -> ALPHA`, the rewound branch with the streaming turn excluded — so what the fork costs is the rest of the reply and the branch it was on, not the bytes already written.
A run of the same code about a minute earlier, lacking only the `midstream_abandoned_tail_chars` field, agreed on every other field — 75 deltas at the threshold, 147 at the fork, still streaming, and the same partial count on disk — but its output was not kept: this run's `tee` overwrote that log, so those figures are quoted from the session transcript and not from a file anyone can re-read.
Read it as a note that the run above was not a one-off, and the run above as the measurement.

**The gate was watched failing before it was believed.**
The same run with the threshold raised to an unreachable 100000 — the only edit, made on a copy — let the turn finish before the fork: `midstream_min_deltas_required: 100000`, `midstream_streaming_confirmed_before_fork: false` at 134 deltas, `midstream_turn_settled_before_fork: true`, `midstream_still_streaming_at_the_fork_itself: false`, `midstream_result: "unearned"`, and the probe exited 1.
So the refusal and the exit-status wiring both fire, and the fork in that run landed on a turn that had already settled — exactly the silent failure the gate exists to catch.

Two bounds this run does not clear.
Nothing was read from the streamed-into file *before* the fork, so whether that prefix was already on disk while the turn ran or was flushed when the fork cut it is not shown here — only that it is there afterwards.
And the count is one model's: a turn that streams nothing before the fork still leaves the empty entry OW-gajesu read, so "no text on disk" and "no text produced" remain distinguishable only by the delta count this cell now carries.

## All three backends rename an attached session over the wire

Run on the home server 2026-09-15, one backend per invocation of `python3 resources/probes/session_name_probe.py --backend <b>`, each exiting 0: `pi 0.85.1` on `openrouter/deepseek/deepseek-v4.1-flash:high`, `claude 2.1.270` on `--model haiku`, `codex-cli 0.154.0` on `gpt-5.6-luna`.
Each cell ran one real turn first, so every rename below landed on a session that already existed in the backend's store, which is the case agentpane's attached sessions are in.
The question was whether a name can be set and then changed on such a session without a restart, and where the backend puts it; the owner's decision that names are written through rather than kept in the D13 file (`docs/DESIGN.md`, D13, "Names are not marks") rests on the first half, and the cards for reading names back rest on the second.

**Pi appends a `session_info` entry per rename, and the latest wins.**
`set_session_name` answered `success: true` twice, `get_state` read `sessionName: null` before and `"probe name two"` after, and the session file gained lines 6 and 7, each `{"type": "session_info", "name": ...}` chained by `parentId` after the turn's messages.
`pi`'s own reader takes the last such entry, and an empty name clears (`dist/core/session-manager.js`, `appendSessionInfo` and `getSessionName`, read at the source on 0.85.1).
This is a file `src/server/sessions/pi.ts` already opens, but past the first user message where its enumeration read stops.

**Claude Code accepts both a control request and a slash command in print mode.**
A `control_request` of subtype `rename_session` with a `title` field answered a `control_response` of subtype `success`.
The binary carries the string `rename_session is not supported in this context (onRenameSession callback not registered)`, so this could have failed the way `steer` does (OW-jihete); it did not.
A user message reading `/rename probe name two` then ran as a turn and returned a `result` whose text was `Session renamed to: probe name two`, so the slash path works too and costs a turn cycle.
Each rename appended a `custom-title` line to the store file (lines 20 and 22), and the file then repeated the last title at line 33 beside a fresh `ai-title`, so titles are re-emitted rather than written once.
Nothing here was tried before the first turn or during one; OW-kametu's section below tried both.

**Codex keeps the name beside the rollout, never in it.**
The method is `thread/name/set`: a `thread/setName` request, the name the vendored `ThreadSetNameParams.ts` suggests, was rejected with `-32600 unknown variant` and a list of every method the server knows, in a hand run preceding the probe.
Two `thread/name/set` calls each answered `{}`; a `thread/name/updated` notification carried each name in the hand run, and the probe run caught the first before its read loop moved on.
`thread/read` and `thread/list` both reported `"probe name two"` afterwards, and the list row also carried `"model": "gpt-5.6-luna"`, a field the vendored `Thread.ts` does not declare.
On disk, `~/.codex/session_index.jsonl` gained one `{"id", "thread_name", "updated_at"}` line per rename, and `threads.name` in `state_5.sqlite` held the second name; the rollout file under `~/.codex/sessions/` contained neither string.
So the D9 walk, which reads rollouts, cannot see a Codex name, and only a running app-server or Codex's own sqlite can.

**Read alongside, from the same day's source reading rather than a run.**
The `threads` table on 0.154.0 also carries `is_pinned` and `archived`, and the protocol has `thread/archive` and `thread/unarchive`; on this machine both columns were zero across 101 threads.
That is recorded in D13, where it belongs, since it bears on a decision rather than on a card.

## A rename before the first turn and during one, on Claude Code and Codex (OW-kametu)

Run on the home server 2026-10-02 by `python3 resources/probes/session_name_probe.py --backend <b> --when pre-turn|mid-turn`, every invocation exiting 0: `claude 2.1.287` on `--model haiku`, and `codex-cli 0.160.0` under `codex -m gpt-5.6-luna app-server` with `gpt-5.6-luna` also named on `thread/start` and `turn/start`.
The rename route takes a name for any attached session, and two attached states had never been tried: one created here and not yet prompted, and one mid-turn.
What rests on it is D9's promise that opening a session never leaves an empty one in the backend's store, and whether the clients' refusal of Rename mid-turn was needed.
Pi was not run: as of `pi 1.0.0`, `_persist` returns until `_hasConversation()`, so a pre-prompt name is held in memory, read at the source.

Each cell puts the CLI where agentpane's adapter leaves it before the first prompt, read from `start()`: `ClaudeAdapter` has already spawned `claude -p` with `--session-id`, `--verbose` and `--include-partial-messages` and had `get_settings` answered, and `CodexAdapter` has already sent `initialize` and `thread/start` with `sandbox: "danger-full-access"` and `approvalPolicy: "never"`.
So `setName` reaches the CLI in that state on both backends; neither `requireProc` nor `requireThread` throws, and before the change below the route answered 204.
The probe sends exactly what `setName` sends: a `rename_session` control request, or `thread/name/set`.
Claude ran directly under a fresh cwd in `/tmp`, against the real `~/.claude/projects/` store; Codex ran in a temporary `CODEX_HOME` holding copies of `auth.json` and `config.toml`, because this session's sandbox mounts `~/.codex` read-only.
The mid-turn prompt asked for the numbers 1 to 400, one per line, and the rename went out once 40 text deltas had arrived.
Times below are seconds from the spawn.

**Claude Code holds a pre-turn name in memory and writes it with the first turn.**
`rename_session` answered `success` 148ms after it went out in one run and 14ms in another, and the store directory for the scratch cwd did not exist before the rename, three seconds after it, or after the process exited with no prompt sent.
In the run that then sent one prompt, the store file appeared with the turn and opened with the name: `custom-title` at line 1 and an `agent-name` line carrying the same name at line 2, with the title re-emitted at lines 21 and 29.
The 2026-09-15 probe read only `custom-title` and `ai-title` lines, so whether `claude 2.1.270` also wrote `agent-name` is unknown.
So a rename before the first turn leaves nothing on disk, and is not lost.

**Codex writes a thread with no conversation into its store when it is renamed.**
`thread/name/set` answered `{}` 486ms after it went out, and the `thread/name/updated` notification followed.
Three seconds later there was still no rollout, but `session_index.jsonl` had gained `{"id", "thread_name": "probe name one", "updated_at"}` and `state_5.sqlite` held a `threads` row with that `name`, an empty `title` and `first_user_message`, and a `rollout_path` naming a file that did not exist.
Both were still there after the app-server exited.
The control, the same run with the rename skipped (`--skip-rename`), left no index line and no `threads` row, then or after exit, so the rename alone wrote them.
A second app-server started afterwards did not list the thread in `thread/list` and refused `thread/resume` with `-32600 no rollout found for thread id`, but answered `thread/read` with the name, where the control's thread answered `-32600 thread not loaded`.
agentpane's own walk reads rollouts only, so it would not show the thread either; what is left is a record in Codex's store of a session nobody prompted, which is what D9 promises opening a session never leaves.
In the run that then sent one prompt, the rollout appeared at the path the row already named, 13 lines with no trace of the name, and the name survived the turn.

**Both answer a mid-turn rename at once, and the turn runs on.**
On Claude Code the turn first called the `Write` tool, so 40 text deltas took until 16.372s; `rename_session` went out then and answered `success` at 16.375s, and the `result` came at 20.449s, 4.07s and 161 deltas later, with subtype `success`.
The store file gained `custom-title` and `agent-name` at lines 29 and 30 before the reply's closing assistant lines, and a sidecar `<session-id>/custom-title.json` holding `{"customTitle": "probe name one"}` appeared beside it, which the pre-turn run with a prompt did not write.
On Codex, `thread/name/set` went out at 4.958s and answered `{}` at 4.961s, one delta later; `thread/name/updated` followed at 4.967s, and `turn/completed` came at 19.077s with status `completed`, 14.1s and 272 deltas after the answer.
The rollout and the `threads` row already existed from the turn's start, and the rename filled `threads.name` and appended the index line while the rollout again carried no name.
So neither CLI queues a rename behind the turn the way Claude Code queues a stream-json user message (OW-jihete), and neither disturbs the turn.
The clients still withhold Rename mid-turn, as they withhold Detach; lifting that is a choice this card did not make.

**What changed.**
`CodexAdapter.setName` refuses while the transcript is empty, with a `BackendRefusedError` the route answers as 400 `backend_refused`.
An empty transcript stands in for a thread not yet prompted rather than being one: a first turn whose user message has not yet reached the reducer is empty too, and is refused with it, a window both clients already close by withholding Rename mid-turn.
The browser's `renamable` withholds Rename on a Codex session with an empty transcript, and agentpane-mode's `agentpane--check-renamable` on a Codex buffer with no indexed node, since its notices and errors carry no index.
Claude Code and Pi keep a pre-turn rename, since neither writes one before the first turn.

The store files the runs left: Claude's under `~/.claude/projects/-tmp-agentpane-kametu-claude-pre-turn-xm637bdh/` and `~/.claude/projects/-tmp-agentpane-kametu-claude-mid-turn-habjyr1j/`, and the four temporary Codex homes `/tmp/agentpane-kametu-codexhome-*`, until something cleans `/tmp`.

## `DELETE` then attach resumes a real Pi session, and the resumed spawn carries no `--model` (OW-jamoyi)

Run on the home server 2026-09-16 against `pi 0.85.1`, driven at the HTTP routes with `curl` against `bun run start` on port 4173, with `/api/events` captured throughout.
The capture and the server log were scratch files under `/tmp` and **did not survive the run**, so what is below is the whole of the record; the session file it wrote is still at `~/.pi/agent/sessions/--tmp-ow-resume-probe--/2026-09-16T23-33-27-765Z_01a0ac91-*.jsonl` unless something has since cleaned `/tmp`.
No browser was open at any point.
The two gestures in the old heading were a `DELETE` and a `GET`: the Attach button was never pressed, so every claim about the pane below is derived from the observed events and none of it is a UI observation.
The sequence was create, attach, one prompt planting two facts, `DELETE`, attach again, and a second prompt asking for those facts back.
Nobody had watched this; OW-tewave asked for it, observed nothing, and OW-jamoyi corrected and re-asked.
What rests on it is OW-35, D12's transparent re-attach, which assumes a resume it had never seen work.

**The resume is clean, and the backend itself has the context.**
The re-attach's first snapshot carried both of turn 1's messages, identical to the pre-`DELETE` snapshot in `timestamp`, `usage` and `responseId`.
That those fields match does not by itself exclude an agentpane cache -- a cache would reproduce them exactly -- but the code does: `close()` deletes the record from `#sessions`, unsubscribes it and disposes the adapter that held the reducer state, so by the re-attach there is nothing left in the server to replay from and the messages can only have come back off Pi's JSONL.
The claim that matters is the other one, since `--session <resumeId>` exists for it: the second turn, on a process spawned after the kill, answered both planted facts, and a process handed only turn 2's prompt over RPC could have read them nowhere but the resumed file.
Its usage corroborates rather than proves -- `input: 89`, `cacheRead: 1536`, `cacheWrite: 0` -- and `input: 89` is far too small to have carried turn 1, so read those numbers as consistent with a rehydrated prefix, not as the proof.
Both turns appended to one session file, 8 lines, parent-linked across the detach as `10a9228f` -> `c16442a7` -> `4e5e067d` -> `aa85de1c`.
The `DELETE` returned 204 in 0.028s and the kill was synchronous with it: `kill -0` and `/proc` both reported pids 206475, 206481 and 206482 -- the whole `bwrap`->`bwrap`->`pi` chain -- already gone when the response landed.

**The resumed spawn carries `--session` and no `--model`.**
The first spawn's argv ended `pi --mode rpc --model openrouter/deepseek/deepseek-v4.1-flash:high`; the second ended `pi --mode rpc --session <path>`, with no model flag at all.
This is structural rather than a fluke of the run: `close()` drops the session from the manager's table, so the re-attach takes `#start`'s `!session` branch, which rebuilds the record from the index with `fromStore: true` and no `model` key, and the spawn's `...(bound.model ? { model: bound.model } : {})` then contributes nothing.
Nothing on the store path could have passed one: `SessionSummary` carries no `model` field.
What the resumed process actually ran on is **not** established by this run, and could not have been: `~/.pi/agent/settings.json` held the same model *and* the same `thinkingLevel: high` the flag had asked for, so neither axis could have shown a difference.
Both axes were settled later, on `pi 0.87.1`: a resume with `--session` alone keeps the level the session file last recorded over both settings defaults (OW-ruzuhu's section, below), and runs the model it last recorded over a settings default naming another (OW-pubulu's section, below).
So the missing `--model` is what D23 asks of a Pi resume, not a model lost: Pi restores both itself, and a suffixed `--model` would override the level.
Filed as OW-pubulu, which settled it.
Also found on the way, on this version: `POST /api/sessions/:backend/:id/model` accepted `provider/modelId` but rejected the `:thinkingLevel` suffix that `--model` takes, answering 500 with `Model not found: openrouter/deepseek/deepseek-v4.1-flash:high` -- a 400 case surfacing as a 500.
Filed as OW-pizaki.

**Finding 41 re-confirmed on 0.85.1, and through the resume path.**
The `renamed` event replacing the minted `virtual:` id with Pi's own file path arrived on the first attach, before any prompt existed.
This is not new: HANDOFF finding 41 measured it on `pi 0.84.1` -- "Pi names its session file during `start()`, not on the first prompt" -- and warned that code written for only the prompt-time rename will miss it.
What this run adds is the same behaviour on 0.85.1 and the resume half finding 41 could not see: no second `renamed` ever appeared, because the re-attach used the already-final id, so a re-attach is not a rename point at all.
`createdAt` did change source across the detach, from the virtual mint time `2026-09-16T23:33:23.898Z` to the file header's `2026-09-16T23:33:27.765Z`, about 3.9s later.
What changed on 2026-09-16 is not the fact but its cost: D9's first-prompt contract is restated in roughly 23 non-test places, `src/server/http/session-manager.ts`'s `markPrompted` docblock and four copies in D9 among them, and OW-tewave's Detach item with D12's reaper behind it make re-attach a routine user-reachable path -- so this stops being trivia about dead code and starts licensing the resume logic.
Filed as OW-bohodu.
Note finding 41's own caution, which still stands: do not read this as licence to delete the first-prompt path, since a `virtual` session whose backend has not written a file is exactly what D9 describes.

**What a client would have to render, in the order the events arrived.**
The *first* attach delivered `sessions-changed`, `sessions-changed`, `renamed`, a `snapshot` with empty `messages`, `sessions-changed`, then the real `snapshot` -- so a pane painting the first snapshot flashes an empty transcript one frame before the populated one, and one attach cost three `sessions-changed` fanouts, two of them back to back before anything had happened.
That last part bears on D21's re-list cost, since each fanout is a listing at every connected client.
`DELETE` emitted one `sessions-changed` and nothing else, which is D21's already-recorded shape rather than a new hazard: there is no per-session closed event in the `ServerEvent` union, so a pane infers removal from the re-list and goes on showing turn 1 until it re-lists.
The re-attach then delivered `status` *before* the `snapshot`, so a pane painting a model badge or a running indicator off `status` paints it against whatever transcript it still held, and the authoritative repaint is the snapshot one frame later.
That snapshot carried `seq: 0`, which `broadcastSnapshot` sets unconditionally -- not, as this section first said, something `broadcaster.forget()` did at close; the run cannot distinguish the two, and the reset is the documented contract either way.
The re-attach took 1.138s, one sample on this machine's four cores, with no intermediate event.
Turn 2 streamed as roughly six `upsert`s at one index and then a `snapshot`, with no `status` event marking either streaming transition, so a spinner has to come off the snapshot's `isStreaming`.

## What an `EventSource` error says about itself (OW-dekuri)

Measured on the home server 2026-09-16, in Chromium 151.0.7922.34 driven by Playwright 1.62.1.
The first four cases come from a standalone probe that served the endpoints from `node:http`, run against both the vehicle's `chromium-headless-shell` build and Playwright's default `chrome-linux64` build, which agreed on every value; the two load-bearing ones were then re-measured in the vehicle itself, where they are pinned as `e2e/event-stream.spec.ts`, and the middle two were re-measured the same way with `page.route` standing in for the probe server.
What rests on this is the OW-dekuri repair: the client heals a dropped stream at the re-open D21 put in `onOpen`, which reaches only the drops the browser retries by itself, and a stream the browser has given up on had nothing moving it at all.

**`readyState`, read inside `onerror`, separates the fatal close from the retried drop.**
An endpoint answering 404 fired exactly one `error`, at `readyState === 2` (`CLOSED`), and never opened.
So did a 200 whose `Content-Type` was `text/plain`: one `error` at 2, nothing after it in the two seconds the probe waited.
A stream that opened as `text/event-stream` and was then cut by the server fired `error` at `readyState === 0` (`CONNECTING`) and opened again, indefinitely, which is the browser's own retry and the case D21 already covers.
The card this came from had claimed `onerror` cannot tell the two apart; that is what measured false, and the repair is built on the distinction instead.

**Fatality is sometimes only knowable on a later error.**
A stream opened, cut, and then answered 503 on the retry fired its first `error` at 0 and its second at 2.
The client therefore cannot decide at the first error and does not try to: every error reports its own `readyState`, and the rebuild is armed by whichever one arrives at `CLOSED`.

**A server that vanishes is a case `readyState` does not name.**
With the probe's process gone entirely, `error` fired at 0 forever: the browser is still retrying, against nothing.
Telling that apart from a healthy retry needs an attempt count or a deadline, neither of which this repair carries, and it is deliberately out of its scope.

## A Codex shell run is `commandExecution` live and `exec` or `exec_command` on disk (OW-jakahe)

Measured on the home server 2026-09-22, `codex-cli 0.155.1`, `gpt-5.6-luna`, by a throwaway `codex app-server` driver modelled on `resources/probes/codex_turn_probe.py`: a temporary `CODEX_HOME` carrying the real `auth.json` and `config.toml`, one `thread/start` with default params in an empty git repo, one `turn/start` asking for `echo probe-ow-jakahe` then `pwd` through the shell tool, then a dump of every `response_item` the rollout under that home had written.
What rests on this is where OW-jakahe's fix goes: the card had left open whether the live path names the same run `commandExecution` or a raw `exec_command`.

**Live, the run is `commandExecution`, and nothing else.**
`item/started` and `item/completed` each carried one item of that type, with `command: "/bin/bash -lc 'echo probe-ow-jakahe\npwd'"`, `cwd`, `source: "unifiedExecStartup"`, `commandActions: [{type: "unknown", command: "echo probe-ow-jakahe\npwd"}]`, and on completion `aggregatedOutput` and `exitCode: 0`.
No `dynamicToolCall` and no `mcpToolCall` arrived; the turn's item types were `userMessage`, `reasoning`, `commandExecution`, `reasoning`, `agentMessage`.
`CODEX_TOOL_NAMES` in `src/server/adapters/codex/mapping.ts` already renames that to `bash`, so the live transcript shows the command.

**On disk, the same run is a `custom_tool_call` named `exec`.**
The rollout held `{"type":"custom_tool_call","name":"exec","input":"const r = await tools.exec_command({cmd:\"echo probe-ow-jakahe\\npwd\",workdir:\"/var/tmp/...\",yield_time_ms:10000,max_output_tokens:1000}); text(r.output);\n"}` followed by a `custom_tool_call_output` whose `output` is two `input_text` blocks, the first reading `Script completed\nWall time 0.2 seconds\nOutput:\n` and the second the command's output.
A scan of every rollout under this machine's `~/.codex/sessions` found 2280 items of that shape and no `function_call` named `exec_command` or `local_shell_call` at all; the oldest carry `cli_version` 0.150.1 from 2026-08-31, and in some of those the object's keys are quoted, `{"cmd":"...","workdir":...}`, where the 0.155.1 run wrote them bare.
The `function_call` named `exec_command` with JSON `arguments` that OW-jakahe was filed from, on the work laptop's 0.155.1 session of 2026-09-21, is therefore a second stored shape of the same tool, not the only one, and a preview fix that reads only it leaves every session on the home server showing `exec value`.

## The native Emacs picker and transcript spawn nothing (OW-wavone)

Measured on the home server 2026-09-22, Emacs 31.1 in `--batch`, `bun 1.4.0`, agentpane at 4cf9947 with the server started by `bun run src/server/index.ts` on its default port and left logging to a file.
`emacs/agentpane.el` was loaded with `agentpane-project-directory` pointed at the checkout, `agentpane-sessions` called with `default-directory` inside the agentpane project, the first Codex row carrying a preview opened with `agentpane-sessions-open`, and the process table read while the transcript buffer was open.

**The picker lists what the browser lists.**
The buffer held 211 rows, and `GET /api/sessions?cwd=/home/ark3/projects/agentpane` answered 211 summaries at the same moment; the rows read backend, status, the streaming mark, the local updated time and the preview, newest first.

**`RET` on a stored Codex session draws its transcript from the store.**
The buffer `*agentpane codex: Reply with exactly the word THREE and nothing else.*` opened read-only in `agentpane-transcript-mode`, headed by the ref and cwd, holding two nodes: the user turn's text, then the assistant's `THREE` closed by its meta line.
`n` twice from the top left `agentpane-index-at-point` at 1.

**Nothing was spawned.**
With the transcript open, `ps` showed exactly two agentpane processes beside the sandbox: `bun run src/server/index.ts` and `bun run src/emacs/main.ts`, the helper Emacs started, and no `codex` process at all.
The server logs no spawn (nothing under `src/server/adapters/` writes to the console), so the process table is the whole of the evidence, read once while the buffer was open.

## The Emacs helper connection: a nested request stalls, and the helper exits on stdin close (OW-bonode)

Measured on the home server 2026-09-22, Emacs 31.1 in `--batch` with its bundled `jsonrpc.el` 1.0.29, `bun 1.4.0`, the helper's source as of 7b35eab.

**A synchronous request nested in another is not dropped; it stalls the outer one.**
OW-bonode was filed on a reading of `jsonrpc.el` that a picker refetch, started by `sessions/changed` while a transcript refetch waited in `jsonrpc-request`, would be dropped when the outer reply unwound it.
`emacs/fake-helper.ts` provokes exactly that nesting: `sessions/preview` pushes `sessions/changed` and holds its reply until the refetch's `sessions/list` arrives, then answers both, in either order.
Against the synchronous code of 7b35eab the picker did draw the second listing, because 1.0.29 parks an outer reply that arrives during an inner request as an "anxious continuation" and runs it after the inner one (bug#67945); the events buffer read `anxious continuation to 2 can't run, held up by ((:local 3) (:local 2))` and then `anxious continuation to 2 running now`.
The outer call, though, returned at 10.07s with both replies in by 0.3s, preview first or listing first alike, and with `jsonrpc-default-request-timeout` set to 3 it returned at 3.07s: it waits out its own timeout's deadline before its continuation runs.
The mode's requests are asynchronous since 11fe27d, and the ert tests `agentpane-test-nested-refetch-*` hold the pair to two seconds.
Both fail against the synchronous code.
7b35eab has no `agentpane-shutdown`, which the tests' cleanup calls, so the red run loads 7b35eab's `emacs/agentpane.el` and defines one that only deletes the helper's process:

```
mkdir -p /tmp/old && git show 7b35eab:emacs/agentpane.el > /tmp/old/agentpane.el
emacs --batch -L /tmp/old -L emacs -l ert -l agentpane \
  --eval '(defun agentpane-shutdown () (when agentpane--connection (delete-process (jsonrpc--process agentpane--connection))))' \
  -l emacs/agentpane-test.el --eval '(ert-run-tests-batch-and-exit "nested")'
```

It ended `Ran 2 tests, 0 results as expected, 2 unexpected`, each failing `(should (< (- (float-time) start) 2))`, at 10.01s and 9.82s.

**The helper exits on stdin close, event stream open or not.**
Driven from a Python 3.14 script that started `bun run src/emacs/main.ts` on a pipe, slept, closed its stdin and timed the exit: after sleeping 2s or 3s it exited with code 0 in 0.016s; after 0s or 0.5s it exited with code 0 in 1.216s and 0.715s, since it reads nothing until its markdown renderer has loaded, about 1.2s after start.
`bun run` started no child process; `pgrep -P` on its pid was empty.
With the helper pointed at a stand-in server that holds `GET /api/events` open and answers anything else 404, a `sessions/attach` opened the stream and failed its REST call, and closing stdin one second later aborted the stream and exited the helper with code 0 in 0.034s.
The ert test `agentpane-test-shutdown-ends-the-helper` covers the no-stream case through `agentpane-shutdown`, against the real helper.

**Until OW-kofuda, an HTTP request that never completed held the helper alive.**
In the first run of that stand-in, every `GET` was held open, the attach's `GET /api/sessions/pi/nope` included; closing stdin aborted the event stream but the helper was still running 30s later.
`runHelper` as of 7b35eab aborted its event stream when its input ended but not a request still in flight, so a server that never answered kept the helper up past stdin close.
`agentpane-shutdown` still ended it, by the kill `jsonrpc-shutdown` falls back to: run in `--batch` against the same stand-in with that attach in flight, it printed `Sentinel for agentpane helper still hasn't run, deleting it!` and returned after 0.332s with the process at status `signal`, code 9, and `process-attributes` finding no such pid.

**Since OW-kofuda, the helper aborts a request still in flight when stdin closes, and exits.**
Rerun on the home server 2026-09-22, `bun 1.4.0`, Python 3.14.7, Emacs 31.1, comparing the helper at 1b9cb66 with the OW-kofuda fix on top of it.
The stand-in was a Python `ThreadingHTTPServer` that answered `GET /api/events` with a 200 `text/event-stream` head and no body, and held every other `GET` open with no response at all, each on a thread that never returned.
A Python driver started `bun run src/emacs/main.ts http://127.0.0.1:<port>` against it on pipes, slept 2.5s so the renderer had loaded, sent one `sessions/attach` for `{"backend": "pi", "id": "nope"}`, slept 1s, closed the helper's stdin and timed its exit; the server logged `GET /api/events` and `GET /api/sessions/pi/nope` both times.
At 1b9cb66 the helper was still running 30s after the close, as in the first run, and the driver killed it by its pid.
With the fix it exited with code 0, in 0.033s, 0.065s and 0.034s over three runs.
The aborted request is still answered, since closing stdin leaves stdout open: the one frame on the helper's stdout was `{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"The operation was aborted."}}`.
That reply was retired on 2026-09-29: the helper now writes none for a request its teardown aborts, since agentpane-mode read it as a refusal (see "A request the helper's teardown aborts gets no reply, and only a refusal abandons a prompt's watch (OW-hiliti)" below).
Through `agentpane-shutdown`, with the same stand-in on port 4173 and the same attach sent by `jsonrpc-async-request` from `--batch` 2.5s after the helper started, `agentpane-shutdown` was called 1s later.
At 1b9cb66 it printed the sentinel warning, the attach's error callback got `(:code -1 :message "Server died")`, and the process ended at status `signal`, code 9, after 0.607s.
With the fix there was no warning, the error callback got `(:code -32603 :message "The operation was aborted.")`, and the process ended at status `exit`, code 0; `agentpane-shutdown` returned after 0.303s, which is `jsonrpc-shutdown`'s own 0.3s `accept-process-output` wait rather than the helper's exit.
As of 2026-09-29 (`bun 1.4.0`, jsonrpc.el 1.0.29), the helper writing no reply for a request its teardown aborts (OW-hiliti), that callback gets `(:code -1 :message "Server died")` instead, as measured by the OW-hiliti review.
In both, `process-attributes` found no such pid afterwards.
The vitest case `aborts a request still waiting on the server when the input ends` in `src/emacs/helper.test.ts` holds the abort; it failed against 1b9cb66, the fetch's signal reading `undefined`.

## The native Emacs mode drives a Codex session live (OW-gunuke)

Measured on the home server 2026-09-22, Emacs 31.1 in `--batch`, `codex-cli 0.156.0`, `bun 1.4.0`, agentpane at 74ca1d8, with `~/.codex` mounted read-write.
The server was started from the checkout with `bun run src/server/index.ts` on its default port, logging to a file under `/tmp`, and stopped afterwards by its pid.
The driver was an elisp script run as `emacs --batch -L emacs -l agentpane -l <script>`, which set `agentpane-project-directory` to the checkout and then, in order:

- called `agentpane-new-session` with `"codex"` and `default-directory` at the checkout, with `completing-read` bound to a function that logged the candidates it was offered and answered `gpt-5.6-luna`;
- inserted a short prompt at the end of the transcript buffer and called `agentpane-send`, the command `C-RET` runs in the prompt region;
- opened the composer with `agentpane-prompt`, inserted a prompt asking for a count to 300 in words, one per line, and called `agentpane-composer-send`;
- called `agentpane-abort` from the composer once at least 400 more characters had been drawn above the separator;
- read the server's summary of the session through `GET /api/sessions?cwd=`, and called `agentpane-shutdown`.

Throughout, it pumped `accept-process-output` in 0.05s steps, logged every notification the helper sent through `:before` advice on `agentpane--on-notification`, and every 0.3s or 0.4s sampled the length of the text above the prompt separator, the last line of that text, and `mode-line-process`.
The process table was read after the create, mid-turn and at the end.
The run recorded here is the second of two; the first had a driver defect that waited out a 120s deadline after the first turn, and showed the same things.

**The session was created with the chosen model.**
`sessions/create` answered a `virtual:` id, and the attach renamed it: a `session/renamed` notification carried the Codex thread id, and the buffer came up as `*agentpane codex: <thread id>*` headed by the ref and the checkout path.
Only then was the model read: the picker offered four ids, `gpt-6-luna`, `gpt-5.6-terra`, `gpt-5.6-luna` and `gpt-5.5`, and `sessions/setModel` sent the chosen `gpt-5.6-luna`.
From the first snapshot on, the mode line read ` [gpt-5.6-luna]`.
That by itself does not show the pick took, since this machine's `~/.codex/config.toml` names the same model as its default and the first snapshot, sent before the pick, already carried it.
The Codex adapter keeps the model and sends it on `turn/start`, and the thread's rollout recorded `gpt-5.6-luna` in the `turn_context` of both turns and in a `thread_settings_applied` event written between them.

**The attach spawned one app-server, before any prompt.**
Right after the create, `ps` showed the helper `bun run src/emacs/main.ts` and, under the server, two nested `bwrap` layers and `codex --sandbox danger-full-access app-server` with the checkout as its working directory.
The first run's app-server was still running beside it: after its helper exited, the server's summary of that session still read `status: "attached"`.
Killing the server's pid ended every one of them.

**The first reply streamed into the buffer.**
Sent from the prompt region, which was empty again when the turn ended, it brought a snapshot with `isStreaming: true` 0.06s later, turning the mode line to ` [streaming · gpt-5.6-luna]`.
The user turn was drawn 0.44s after the send; the assistant node's text then grew from 266 to 292 characters of buffer between samples 0.44s apart, with a meta line reading `#1 · gpt-5.6-luna · effort medium · 0 tokens`.
The helper sent 62 `session/node` notifications for that one node.
2.9s after the send a snapshot with `isStreaming: false` redrew the buffer, the mode line went back to ` [gpt-5.6-luna]`, and the meta line's token count went from 0 to 15694.

**The second prompt was aborted mid-turn.**
Sent from the composer, which was empty by the time of the abort, it drew its user turn 0.3s later and the first assistant text 1.9s after the send; five samples 0.3s apart then read 513, 557, 607, 655 and 711 characters of buffer, and the helper sent 94 `session/node` notifications for the node in all.
The abort went out 3.2s after the send.
0.03s later a snapshot of four nodes arrived with `isStreaming: false`, the mode line dropped `streaming`, and nothing more arrived; the buffer ended at 715 characters, the partial reply's 30 lines still drawn.

**The aborted turn carries no aborted mark.**
The partial reply's meta line read `#3 · gpt-5.6-luna · effort medium · 15694 tokens · $0.0000`: no `aborted` field, and the face `agentpane-meta`, not the warning face the mode gives a turn whose `stopReason` is `aborted`.
The mode draws the mark when the node carries it; the node never did, because the Codex adapter builds assistant messages with `stopReason` `pending`, `stop` or `toolUse` only (`src/server/adapters/codex/mapping.ts`), and nothing on `turn/completed` marks an interrupted turn.
The browser renders from the same adapter's messages, so, read from the code rather than observed, it has none to show either.
The token count, too, was the first turn's figure exactly.

**Codex does not keep the partial reply.**
The rollout, as `codex-cli 0.156.0` wrote it, held a `turn_aborted` event with `reason: "interrupted"` and no assistant message for the second turn at all; after the second user prompt it held a user-role message wrapping a `<turn_aborted>` notice instead.
`bun run src/emacs/dump-nodes.ts codex/<thread id>`, the stored transcript as a preview projects it, answered four nodes: the two prompts, the first reply, and at index 3 a `user` node carrying that notice, where the live buffer had drawn the partial reply.
That same projection gave the first reply a meta of model `codex` and 0 tokens, where the live one had `gpt-5.6-luna` and 15694.

**Smaller things.**
The helper's stderr buffer was empty.
A markdown numbered list came through shr with its markers as bare numbers, a number and a space before each item with no period after it.

## The native Emacs mode forks a Codex session live (OW-fojike)

Measured on the home server 2026-09-22, Emacs 31.1 in `--batch`, `codex-cli 0.156.0`, `bun 1.4.0`, agentpane at 096c6d9.
The server was started from the worktree with `bun run src/server/index.ts` on its default port, logging to a file under `/tmp`, and stopped afterwards by its pid; the process table afterwards held none of the run's processes.
The driver was an elisp script run as `emacs --batch -L emacs -l agentpane -l <script>`, adapted from OW-gunuke's, which set `agentpane-project-directory` to the worktree and then, in order:

- called `agentpane-new-session` with `"codex"`, with `completing-read` answering `gpt-5.6-luna`;
- sent two one-word prompts from the prompt region with `agentpane-send`, waiting for each turn's snapshot to report `isStreaming: false`;
- read the session's fork points with a `sessions/forkPoints` request of its own, for the record;
- moved point to the first assistant node and called `agentpane-fork`;
- moved point to the second user node and called `agentpane-fork`, then waited for a second transcript buffer to report itself attached;
- sent a one-word prompt from the fork's buffer, then another from the original's;
- read both sessions' summaries through `GET /api/sessions?cwd=`, and called `agentpane-shutdown`.

`:before` advice logged every request the mode sent with its params, every notification the helper sent, and every `message`, and each step logged each buffer's drawn nodes as index, role and first text, whether it counted itself attached, and `mode-line-process`.
The run recorded here is the second of two; the first stopped on a driver defect after its two turns, before forking anything.

**The session had one fork point per user message.**
`sessions/forkPoints` answered two points, at indices 0 and 2, the two user nodes; neither assistant node was named.

**A fork at a message no point names forks nothing.**
With point on the assistant node at index 1, `agentpane-fork` sent `sessions/forkPoints` and nothing else, the echo area read `agentpane: the message at point is not forkable`, and three seconds later the only transcript buffer was still the original.

**A fork at the second user message held only the first exchange.**
With point on the user node at index 2, `agentpane-fork` sent `sessions/forkPoints`, then `sessions/fork` with the index-2 point's id 0.02s later, and 0.18s after that the new buffer `*agentpane codex: <fork id>*` sent `sessions/attach` for the ref the fork answered.
The snapshot that followed carried two nodes, the first prompt at index 0 and its reply at index 1, and the new buffer was the one the window showed.
The original buffer kept its four nodes and still counted itself attached; the only notifications for it were two unchanged snapshots, one each from the `fork-points` and `fork` routes, which attach the session they are asked about first.

**The fork ran on the parent's app-server.**
The process table after the fork held one `codex app-server` for this run's sessions, the one the create had spawned, as OW-lajehi has the fork's adapter borrow the parent's connection.
Beside it was the first run's, still attached until the server stopped.

**Both buffers answered afterwards.**
A prompt from the fork's buffer streamed there and left it with four nodes, the first exchange and then the new one, while the original's four were untouched.
A prompt from the original's buffer then streamed there and left it with six, the fork's four untouched.
The fork's turn took 1.78s from send to the idle snapshot and the original's 1.24s, and each buffer's prompt region was empty afterwards.
The server's listing then read both sessions `status: "attached"`, `isStreaming: false`.

**The fork's stored transcript lacks what it inherited.**
`bun run src/emacs/dump-nodes.ts codex/<fork id>`, the stored transcript as a preview projects it, answered two nodes, the fork's own prompt and reply, where the live buffer had drawn four; the parent's answered all six.
The fork's rollout, as `codex-cli 0.156.0` wrote it, opens with a `session_meta` whose `forked_from_id` names the parent and holds only the turn sent after the fork, and the listing's preview for the fork was that turn's prompt rather than the first prompt it inherited.
So a Codex fork reopened from the picker, which previews without attaching, would draw only its own turns; this run did not open one that way.
OW-buligi has since made the preview follow the fork's `history_base` to the parent's rollout, and this fork now previews with the four turns the live buffer drew; see "A Codex fork's rollout names where its inherited history ends (OW-buligi)" below.
The listing's preview for a fork is unchanged by it.

**Smaller things.**
The helper's stderr buffer was empty.
The fork buffer is named after its id: its summary carries no preview, the fork having none the mode knows of.

## A Codex fork's rollout names where its inherited history ends (OW-buligi)

Read on the home server 2026-09-22, `codex-cli 0.156.0`, from the rollouts under `~/.codex/sessions/`, and settled for a fork of a fork by one live run.
The question was OW-fojike's: a fork's rollout holds none of the history it inherited, so the stored preview needs to know where in the parent that history ends, and whether any rollout says.

**The fork's header names the fork point, twice.**
The OW-fojike fork's `session_meta` carries, beside `forked_from_id`, `forked_from_ordinal_exclusive: 13` and `history_base: {thread_id: <parent>, end_ordinal_exclusive: 13, end_byte_offset: 70014}`, and `history_mode: "paginated"`.
The parent's first 13 lines are its header and its first turn through that turn's `event_msg`/`task_complete`, and the 13th ends at byte 70014 exactly.
The parent kept going after the fork, to 33 lines and a third exchange, and the base is unmoved by it: the cut is a line count and a byte offset, not "whatever the parent held when the fork was read".
So no timestamp heuristic is needed; the adapter's `thread/fork` passes `lastTurnId`, the turn before the fork point (`codex/adapter.ts` `fork`), and the base records where that turn ended.

**Every `history_base` in the store agrees.**
A census of the store's headers found 19 rollouts carrying one, 18 written by 0.154.0 (one on 2026-09-11, the rest on 2026-09-15) and the OW-fojike fork on 0.156.0.
In all 19 the byte offset falls exactly at a line end in the named thread's rollout, at the line the ordinal counts, and the record there is a `task_complete` or, in the 2026-09-11 one, the `thread_settings_applied` that follows one.
Four of the 0.154.0 rollouts are forks of forks whose base names not the fork they were taken from but its parent: each was cut inside what that fork had inherited, so its whole history lies in the grandparent.

**For a fork of a fork cut past its own turn, the ordinal counts the whole ancestry and the byte offset the named file.**
No rollout on the store had that shape, and it is the one where the two fields could part, so `resources/probes/codex_fork_history_probe.py` built it in a temporary `CODEX_HOME`: a parent with two turns, a fork keeping the first and taking two of its own, and a fork of that fork keeping the fork's first own turn, every turn on `gpt-5.6-luna`.
It was run twice; the second run added the records either side of each cut to the report, and both runs measured the same numbers.
The first fork's base named the parent at ordinal 13, the parent's first turn, as above.
The fork of a fork's base named the first fork, at `end_ordinal_exclusive: 27` with an `end_byte_offset` that ended the first fork's 14th line, that fork's own turn's `task_complete`.
27 is the 13 records the first fork inherited plus those 14 lines, so the ordinal is a position in the named thread's whole history, its inherited records first, while the byte offset is local to the named file.
`thread/read` on the fork of a fork answered two turns, the parent's first prompt and the first fork's first, which is what reading the chain that way yields.
The `session_meta` also carried `forked_from_ordinal_exclusive` equal to the base's ordinal in every case measured.

**A subagent's rollout inherits inline, not by base.**
The 43 subagent rollouts on the store that carry `forked_from_id`, written by 0.150.1 through 0.154.0, carry no `history_base`; each holds its parent's records inline, the parent's first real prompt among them.
42 open that copy with the parent's `session_meta` on their second line; the other, on 0.154.0, opens it with the parent's first prompt.
The 0.147.0 fork in `resources/fixtures/codex/fork.jsonl` is built the same way.
Such a file already projects its inherited history, and following its `forked_from_id` would draw that history twice, so the stored preview follows `history_base` only.
No 0.156.0 subagent rollout exists on the store yet.

**The stored preview now draws what the fork inherited.**
`src/server/sessions/codex.ts` reads a fork's `history_base` and projects the named rollout's records below the ordinal, that rollout's own base first, ahead of the fork's own; a fork whose base's rollout is not in the store draws only its own turns, as before.
Run against the store through `readSessionPreview` in a one-off `bun` script, the OW-fojike fork drew the parent's first exchange and then its own, four turns where it had drawn two, and the parent drew its six unchanged.

**Not established.**
No agentpane fork on the store was written by a version between 0.147.0 and 0.154.0, so when forks stopped copying their history is unknown.
Whether the attached view of a fork survives a server restart, which reads through `thread/resume` rather than the rollout, was not tried.

## A Codex turn at a chosen reasoning effort, and what a resume keeps of it (OW-kokalo)

Run on the home server 2026-09-23, `codex-cli 0.156.0`, every turn on `gpt-5.6-luna`, in two parts: one turn driven through agentpane at a non-default effort, and a bare `codex app-server` probe for what `thread/resume` reports afterwards.
Both used a temporary `CODEX_HOME` under `/var/tmp` holding copies of `auth.json` and `config.toml`, because `~/.codex` refused a write in this session's sandbox that day.
The copied `config.toml` sets `model = "gpt-5.6-luna"` and `model_reasoning_effort = "medium"`, which matters below.
Neither driver was kept; each was a throwaway Python script, and what follows is how they ran.

**Through agentpane, the chosen effort reaches `turn/start`, the rollout and the wire.**
The driver started `bun run start` on port 44191 with that `CODEX_HOME` and a `codex` shim first on `PATH` that `tee`d the app-server's stdin to a file and passed stdout through untouched, the tap shape `agentpane_pi_steer_probe.py` uses for Pi's stdout.
It created a Codex session with the worktree as `cwd`, attached it, and read `GET /api/models?backend=codex`.
That listed `gpt-5.6-luna` with `efforts` `low`, `medium`, `high`, `xhigh` and `max`, and `defaultEffort: "medium"`; the other three models the bare probe's `model/list` returned were `gpt-6-luna` (same five, default `medium`), `gpt-5.6-terra` (those five plus `ultra`, default `medium`) and `gpt-5.5` (`low` through `xhigh`, default `medium`).
Before any choice the attach snapshot carried `effort: "medium"`, which is `thread/start`'s `reasoningEffort`.
`POST .../model` with `gpt-5.6-luna` and `POST .../effort` with `low` each answered 204, and the `status` event that followed carried `model: "gpt-5.6-luna"` and `effort: "low"`.
The prompt `Do not use any tools. Reply with exactly: ok` answered `ok`, and the tap shows the one `turn/start` that ran it carried `model: "gpt-5.6-luna"` and `effort: "low"`.
The effort was read back from three places: the assistant message on the SSE wire carried `effort: "low"`, the settled snapshot carried `effort: "low"`, and the rollout's `turn_context` record for that turn carried `model: "gpt-5.6-luna"` and `effort: "low"`.
The driver ran twice, on threads `01a0d045-f945-...` and `01a0d046-65c1-...`, with the same readings.
No `thread/settings/updated` notification arrived after the overriding `turn/start` in the bare probe below, whose notifications were all listed, so as of this version the notification the generated types offer did not report a `turn/start` override to a connection sending the adapter's request shapes, and the rollout's `turn_context` is where the effort a turn ran at is written down.
On `codex-cli 0.170.0` it did report one, ahead of the reply, to a connection whose `initialize` set `experimentalApi`, and none to one that did not (below, "`thread/settings/updated` reaches only an experimental connection", ark3/agentpane#83).

**A resume in a fresh app-server that names the model reports the default, not the override.**
The second driver's attempt to measure this through agentpane failed for a reason of the run's own making: after `DELETE`, the re-attach answered 404, because the session index walks `~/.codex/sessions` and the thread's rollout was under the temporary `CODEX_HOME`.
So it was measured on `codex app-server` directly, with the adapter's own request shapes, over two app-server processes on one temporary `CODEX_HOME`.
The first run read the resume's answer; a second added the `thread/read` and the third turn below, and agreed with the first on everything both read.
In the first process, `thread/start` with `model: "gpt-5.6-luna"` answered `reasoningEffort: "medium"`; a `turn/start` with `effort: "low"` ran at `low` by its `turn_context`; a second `turn/start` with no effort also ran at `low`; and `thread/read` then answered `reasoningEffort: "low"`.
That process was terminated, and in a fresh one `thread/resume` with the same `model` and no effort -- `ThreadResumeParams` has no effort field -- answered `reasoningEffort: "medium"`.
The rollout recorded a `thread_settings_applied` event with `reasoning_effort: "medium"` at the resume, and a third turn sent with no effort ran at `medium` by its `turn_context`.
This run read that as an override lasting only as long as the app-server that received it, and OW-sayaju's run overturned it: a fresh resume that names no model restores the override, and it is naming the model on the resume, as this one did, that resets the effort (below, "What model and effort a Codex resume and fork run at").
That default was named by both the model's `defaultReasoningEffort` and the config's `model_reasoning_effort`, so this run could not say which of the two the reset lands on; OW-sayaju's, whose config named a different one, found it is the config's.
The adapter no longer leaves the effort to the resume: it re-asserts the one the rollout's last turn ran at (`private effort` in `src/server/adapters/codex/adapter.ts`).

**Not established.**
A resume on the app-server that still holds the thread, which is what a fork's borrower and a re-attach through the connection registry do, was not tried here; OW-sayaju's run found it keeps the override.
Nor was a model change mid-conversation without a chosen effort, where the thread's reported effort may not be one the new model lists.

## A Pi turn at a chosen thinking level, what `set_model` does to it, and what a resume keeps (OW-ruzuhu)

Run on the home server 2026-09-23, **`pi 0.87.1`**, from the `card/OW-ruzuhu` worktree cut at `d3f6fe5` with this card's adapter change in its working tree.
Every Pi process ran with `PI_CODING_AGENT_DIR` pointed at a throwaway directory under `/var/tmp` holding copies of `auth.json`, `models-store.json` and `settings.json`, so the owner's `~/.pi/agent/settings.json` was never written; its sha256 was the same before and after every run, and the throwaway directories were removed.
Both drivers were throwaway Python scripts, not kept: one spoke LF-framed JSON to `pi --mode rpc` directly, the other drove agentpane's own server.

**Through agentpane, the chosen level reaches Pi before the prompt, and the turn names it.**
The driver started `bun run start` on port 44291 with a `pi` shim first on `PATH` that `tee`d Pi's stdin and stdout to files, the shape `agentpane_pi_steer_probe.py` uses for stdout alone.
The process chain under the server was `bun`, `bwrap`, `bwrap`, then the shim's `pi`, `tee` and the real `pi`, so the spawn went through `sbox` as production does.
It created a Pi session with `model: "openrouter/deepseek/deepseek-v4.1-flash:high"`, the pin, and attached it.
`GET /api/models?backend=pi` listed 386 models, 302 of them with efforts; the pinned one listed `off`, `low`, `high` and `max` with empty descriptions and `defaultEffort: null`.
Before any choice the session's effort read `high`, which is what the adapter's startup `get_state` answered.
`POST .../effort` with `off` answered 204, and the status that followed carried `effort: "off"`.
The prompt `Do not use any tools. Reply with exactly: ok` answered `ok` with `stopReason: "stop"`, 6189 tokens in and 2 out, $0.00093, and no thinking block.
The stdin tap reads, in order, `get_state`, `get_available_models`, `set_thinking_level` with `level: "off"`, then `prompt`; the stdout tap carries one `thinking_level_changed` with `level: "off"`.
The assistant message on the SSE wire carried `model: "deepseek/deepseek-v4.1-flash"`, `provider: "openrouter"` and `effort: "off"`, and the settled status carried `effort: "off"`.
The session file reads `session`, `model_change`, `thinking_level_change` `high`, `thinking_level_change` `off`, then a `system` message, the user message and the assistant message, so Pi recorded the choice ahead of the turn.

**A resume keeps the level the session file recorded, not the settings default.**
After `DELETE` stopped agentpane's process, the throwaway `settings.json` was rewritten so that each source named a different level: `modelThinkingLevels` naming `max` for the pinned model and `defaultThinkingLevel: "low"`, against the session's recorded `off`.
`pi --mode rpc --session <file>`, which is the shape agentpane's resume spawn took as of `685a612` (OW-pubulu's section, below), answered `get_state` with the pinned model at `thinkingLevel: "off"`, and `get_messages` returned all three messages.
Adding `--model openrouter/deepseek/deepseek-v4.1-flash` without a suffix still read `off`.
Adding `--model openrouter/deepseek/deepseek-v4.1-flash:high` read `high`: the suffix overrides the level the session recorded, so a resume spawn that carries the pin as written would silently undo a chosen level.
A fresh session with no flags read `max`, the per-model setting, which shows the rewritten settings file was read at all.
This agrees with the source: `createAgentSession` in `dist/core/sdk.js` prefers an explicit `thinkingLevel`, then a resumed session's `thinking_level_change`, then `modelThinkingLevels`, then `defaultThinkingLevel`.

**`set_model` puts the level back to the settings default when one exists.**
This part used the direct driver and drove no turn.
With the owner's settings copied as they were — `modelThinkingLevels` naming `high` for the pinned model, no `defaultThinkingLevel` — `set_thinking_level` `off` read back `off`, and a `set_model` to the same model then read `high`.
With `modelThinkingLevels` removed from the copy, the same sequence kept `off` across the `set_model`.
A `set_model` to `openrouter/anthropic/claude-fable-5`, whose map has no `off`, read `low` in both conditions, and switching back read `high` with the per-model setting and `low` without it.
Each change arrived as a `thinking_level_changed` event before the command's own response.
That is `_getThinkingLevelForModelSwitch` in `dist/core/agent-session.js`: the per-model setting, else `defaultThinkingLevel`, else the level in force, then clamped to the new model.
So the adapter re-sends a chosen level after a model change when the new model lists it (`chosenEffort` in `src/server/adapters/pi/process.ts`).

**What Pi offers per model agrees with what the adapter derives.**
`get_available_thinking_levels` answered `["off", "low", "high", "max"]` for the pinned model and `["low", "medium", "high", "xhigh", "max"]` for `claude-fable-5`, each equal to what `thinkingLevels` in `src/server/adapters/pi/protocol.ts` derives from the catalogue entry's `reasoning` and `thinkingLevelMap`.
The pinned model's map is `off: "none"`, `low: "low"`, `high: "high"`, `max: "max"`, with `minimal`, `medium` and `xhigh` null, which differs from the map "Pi arrives on the home server" read on 2026-09-13.
`set_thinking_level` with `medium`, which that model lacks, answered success and read back `high`: Pi clamps rather than refusing.
Of the 386 catalogue entries, 84 do not reason; one of those, `openrouter/openai/gpt-5.2-chat`, carries a `thinkingLevelMap` anyway, which Pi ignores for a model that does not reason and so does the adapter.

**Not established.**
Two commands in flight at once — a `set_thinking_level` written while a `set_model` awaits its auth check — was read at the source and not run.
Neither run went through the browser or Emacs; both clients read the same listing and status the driver read.

## A Claude Code turn at a chosen effort, what `set_model` does to it, and what a resume keeps (OW-hokaye)

Run on the home server 2026-09-23, **`claude 2.1.280`**, from the `card/OW-hokaye` worktree cut at `3b62559`.
Every child was spawned the way agentpane spawns it, `direnv exec <cwd> sbox -- claude -p ...` with the worktree as `cwd`, and with every `CLAUDE*` variable and `AI_AGENT` removed from its environment, because the session driving the probes exported `CLAUDE_EFFORT=high` and a child's Bash tool could otherwise have echoed that back.
All drivers were throwaway scripts, not kept: a Python one speaking stream-json control requests to the CLI directly, and a Bun one driving `ClaudeAdapter` itself.
The `initialize` response carries the operator's account details; nothing below records them, and no response was saved.
The owner's `~/.claude/settings.json` names no `effortLevel`, and its `modelSettings` names `medium` for `claude-opus-5` and `high` for `claude-opus-5-5`; its sha256 was the same after the control-request runs as before.

**What `initialize` offers.**
Spawned with `--model sonnet` and sent `initialize` with no turn, the model entries `default` and `opus[1m]` (both resolving to `claude-opus-5-5[1m]`), `claude-fable-5-1[1m]` and `sonnet` (resolving to `claude-sonnet-5`) each carried `supportsEffort: true` and `supportedEffortLevels` of `low`, `medium`, `high`, `xhigh` and `max`.
`haiku`, resolving to `claude-haiku-4-5-20251001`, carried neither field.
No entry names a default level, so the adapter lists `defaultEffort: null`; the same measurement was made earlier that day spawned with `--model haiku`, with the same entries.

**Control requests, no turn.**
`get_settings` answered with `effective`, `sources` and `applied`, and `applied.effort` read `high` on `sonnet` before anything was chosen, which is the CLI's own pick, since no settings source names one for that model.
`apply_flag_settings` with `settings: { effortLevel: "low" }` answered success with no payload, and `applied.effort` then read `low`, with `effortLevel: "low"` appearing in `effective` and in a flag-settings entry of `sources`.
`set_model` to `haiku` then read `applied.effort: null` with the flag entry still holding `low`, and `set_model` back to `sonnet` read `low` again.
`apply_flag_settings` with `max` read `max`, and `max` did not appear in `effective` or `sources`, consistent with the SDK's typing of `max` as session-scoped (`@anthropic-ai/claude-agent-sdk` 0.3.246).
`apply_flag_settings` with `effortLevel: "bogus"` answered success and changed nothing: `applied.effort` still read `max`.
`apply_flag_settings` with `effortLevel: null` cleared the choice and `applied.effort` read `high` again.
Spawned instead with `--effort low`, `applied.effort` read `low` at once.
Spawned with `--model haiku`, `applied.effort` read `null`; `apply_flag_settings` with `low` answered success and still read `null`, and a `set_model` to `sonnet` then read `low`.
So the control channel works on the process the picker already needs, and the adapter uses it: `setEffort` sends `apply_flag_settings`, and the effort in force is always what `get_settings` reads back, never the request echoed (`src/server/adapters/claude/adapter.ts`, module doc).

**What a resume and a fork run at, no turn.**
The owner's own session `00a72d03-...`, whose 172 assistant store lines all record `effort: "max"` on `claude-opus-5-5`, was copied into the worktree's project directory and resumed from the worktree, so the original was never opened for writing.
`--resume` with `--model claude-opus-5-5` read `applied.effort: high`, as did `--resume` without `--model`, `--resume` with `--model sonnet`, a `--resume ... --fork-session --session-id <new>` spawn, and a fresh spawn on `claude-opus-5-5` for comparison.
`get_context_usage` on the resumed process reported 246379 tokens in context, so the resume had loaded the conversation.
Even with no turn, a plain `--resume` appended a `mode` line and a `cost-state` line to the store file on exit, which is why the copy, not the original, was resumed; the copy was deleted afterwards.

**Through agentpane, one turn on Sonnet at `low`.**
This is the one Sonnet turn the owner granted for this card; every other spawn above drove no turn.
The Bun driver constructed `ClaudeAdapter` with a spawner that wrapped the production `spawnClaude` and kept a copy of every stdout line, and started it with `model: "sonnet"`.
After `start()`, `getState().effort` read `high`, from the adapter's own `get_settings`.
`listModels()` listed `sonnet` with the five levels, empty descriptions and `defaultEffort: null`.
`setEffort("low")` sent `apply_flag_settings`, and the adapter's read-back `get_settings` answered `applied.effort: "low"`, which `getState().effort` then reported.
The prompt asked the model to run `echo "CLAUDE_EFFORT=$CLAUDE_EFFORT"` with the Bash tool and reply with the line it printed.
The turn made one Bash call, whose tool result read `CLAUDE_EFFORT=low`, and replied `CLAUDE_EFFORT=low`; the `result` was `success` at $0.11, with `claude-sonnet-5` the only model in its `modelUsage`.
Both assistant messages in the adapter's state carried `model: "claude-sonnet-5"` and `effort: "low"`, the second with `stopReason: "stop"`.
The store file's two assistant lines each recorded `version: "2.1.280"`, `model: "claude-sonnet-5"`, `effort: "low"` and `perTurnEffort: null`.
So `low` was read back from three places the adapter does not write: `get_settings`'s `applied.effort`, the `CLAUDE_EFFORT` the CLI exported to its own Bash tool, and the store's `effort` field.
Neither the `system` `init` event nor the `assistant` events on the stream carried any effort field, which is why the adapter names a live turn with the effort in force at submit rather than reading it off the wire.

**A resume of that session runs at the default.**
After the adapter was disposed, a second `ClaudeAdapter` started on the same session with `resumeId` and `model: "sonnet"`, no turn.
Its `get_settings` read `applied.effort: "high"`, so the chosen `low` did not survive the process, while the two hydrated assistant messages carried `effort: "low"` from their store lines.
Agentpane no longer resumes at that default: it now spawns a resume with `--effort` at the level the store records, as the OW-nabano section below records.

**Not established.**
Whether `perTurnEffort` ever differs from `effort` on a store line: the owner's sessions carry both equal, and this run's carried `null` beside `low`.
Neither run went through the browser or Emacs; both clients read the same listing and status the driver read.

## What model a Claude Code session is on before its first turn, and what `--model default` runs (OW-kakide)

Run on the home server 2026-09-23, **`claude 2.1.280`**, from the `card/OW-kakide` worktree cut at `6adc0c0`.
No user message was written to any child: every spawn was driven by control requests alone and exited when its stdin closed.
Each child was spawned the way agentpane spawns it, `direnv exec <cwd> sbox -- claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages ... --session-id <fresh uuid>`, with the worktree as `cwd` and every `CLAUDE*` variable and `AI_AGENT` removed from its environment.
The driver was a throwaway Python script that printed only the model fields of each response, never `initialize`'s account block; nothing was saved.
The owner's `~/.claude/settings.json` named `model: "opus[1m]"` and its sha256 was the same after the runs as before, and no store file appeared under `~/.claude` for any of the six session ids.

**Spawned with no `--model`.**
`get_settings` read `applied.model: "claude-opus-5-5[1m]"`, `applied.effort: "high"` and `effective.model: "opus[1m]"`.
`initialize` listed `default` and `opus[1m]` both resolving to `claude-opus-5-5[1m]`, `claude-fable-5-1[1m]` resolving to `claude-fable-5-1`, and `sonnet` resolving to `claude-sonnet-5`, each with the five levels `low` to `max`, and `haiku` resolving to `claude-haiku-4-5-20251001` with no levels.
A second `initialize` on the same process answered the same list, and a `get_settings` after it read the same, so the start-time `initialize` the adapter now sends does not spoil the one `listModels` sends later.

**Spawned with `--model default`.**
`get_settings` read `applied.model: "claude-opus-5-5[1m]"` and `applied.effort: "high"`, the same as no `--model` at all.
Spawned with `--model haiku`, `applied.model` read `claude-haiku-4-5-20251001`; `set_model` to `default` then read `claude-opus-5-5[1m]` at `high`, and `set_model` back to `haiku` read `claude-haiku-4-5-20251001` with effort `null`.

**With a settings `model` that is not the default.**
Each of these spawns also passed `--settings '{"model":"sonnet"}'`, which leaves the settings file untouched.
With no `--model`, `get_settings` read `applied.model: "claude-sonnet-5"` and `effective.model: "sonnet"`, while `initialize` still listed `default` resolving to `claude-opus-5-5[1m]`.
With `--model default`, `applied.model` read `claude-opus-5-5[1m]`, and a `set_model` to `default` from `haiku` read the same.
So `default` names the account's recommended model, not whatever the settings select, and a session left on no model runs the settings' model when there is one.

**What the adapter makes of it.**
`ClaudeAdapter` maps `applied.model` back to a listed id through `initialize`'s `resolvedModel`, preferring `default` when it shares the resolved id, so a session nobody chose a model on is named `default` here and `sonnet` under the override (`src/server/adapters/claude/adapter.ts`, module doc).
Because `default` is only named when it resolves to the model in force, a fork spawned with `--model default` runs the model its parent ran.

**Not established.**
Nothing here went through the browser or Emacs; both read the session's `model` from the same status the adapter's state feeds.
Whether `default`'s resolved id follows a change to the account's recommended model on a process already running was not measured.

## What model and effort a Claude Code resume and fork run at, and how the effort is put back (OW-nabano)

Run on the home server 2026-09-23, **`claude 2.1.280`**, from the `card/OW-nabano` worktree cut at `d427c35`.
No user message was written to any child: every spawn was driven by control requests alone and exited when its stdin closed.
Each child was spawned the way agentpane spawns it, `direnv exec <cwd> sbox -- claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages ...`, with the worktree as `cwd` and every `CLAUDE*` variable and `AI_AGENT` removed from its environment.
The driver was a throwaway Python script that printed only the model and effort fields of `get_settings` and the token counts of `get_context_usage`; nothing was saved.
The owner's `~/.claude/settings.json` named `model: "opus[1m]"` and no `effortLevel`, and its sha256 was the same after the runs as before.

Two store files were copied into the worktree's project directory and resumed from the worktree, so neither original was opened for writing, and both originals' sha256 matched afterwards:
`ea370c4e-...`, the OW-hokaye session whose two assistant lines record `model: "claude-sonnet-5"` and `effort: "low"`, and the owner's `00a72d03-...`, whose 172 assistant lines record `claude-opus-5-5` at `max`.
The resumes appended lines to the copies, as OW-hokaye found; the copies were deleted afterwards, and no store file appeared for any of the fork or fresh session ids.

**The model comes back on its own.**
`--resume ea370c4e-...` with no `--model` read `applied.model: "claude-sonnet-5"`, while `effective.model` still read the settings' `opus[1m]` and a fresh spawn with no `--model` read `claude-opus-5-5[1m]`.
A `--resume ... --resume-session-at <last assistant uuid> --fork-session --session-id <new>` spawn with no `--model` read `claude-sonnet-5` too.
`--resume` with `--model claude-sonnet-5`, the id as the store line writes it, read the same.
The owner's copy, resumed with no `--model`, read `claude-opus-5-5[1m]`, which the settings would have named anyway; with `--model claude-opus-5-5` it read `claude-opus-5-5`, and `get_context_usage` reported 246379 of `maxTokens: 1000000` both ways.

**The effort does not, and both ways back hold it, `max` included.**
Every spawn without an effort read `applied.effort: "high"`: the sonnet copy resumed with and without `--model`, its fork, and the owner's copy resumed with no `--model`.
`--effort low` on a `--resume` read `low`, and on the `--fork-session` spawn read `low`.
`--effort max` on a `--resume` read `max`, on the sonnet copy and on the owner's copy with `--model claude-opus-5-5`, though `max` appeared in no entry of `sources` and not in `effective`.
`apply_flag_settings` with `low` or `max` on a resumed process read the same, under a `flagSettings` source that named `low` and, for `max`, named no level.
The spawn flag lands in no settings layer at all: after `--effort low`, `effective.effortLevel` read `null` and no `flagSettings` source existed.
`--effort bogus` did not fail the spawn: `applied.effort` read `high`, the same accept-and-ignore OW-hokaye found for `apply_flag_settings`.
After `--effort low`, `set_model` to `haiku` read `null` and `set_model` back to `claude-sonnet-5` read `low` again; after `apply_flag_settings` with `max`, the same round trip read `max` again.
After `--effort low`, `apply_flag_settings` with `high` read `high`, so a later choice still overrides the spawn flag.

**What the adapter makes of it.**
`ClaudeAdapter` spawns a resume, and a fork at a real entry, with `--effort` at the level the last hydrated assistant message a model ran records -- for a fork, the kept prefix's, and never a `<synthetic>` notice the CLI wrote itself -- and, since OW-tebibo, passes no `--model` on either, since the CLI restores the stored model itself (`src/server/adapters/claude/adapter.ts`, module doc).
The start read of `get_settings` stays the report of what is in force.

**Not established.**
Whether the model the CLI restores on its own is the store line's id or something it records elsewhere: on the owner's copy the settings' model and the stored one differ only by `[1m]`, so that resume could not tell them apart.
OW-tebibo's run settled it below: the last model-run assistant line's `message.model`, widened to the settings' `[1m]` variant of the same model, and OW-lizupu's found the store's own `model` attachment line widens it too.
No turn ran at a restored effort, so nothing here reads `CLAUDE_EFFORT` or a new store line after a resume; OW-hokaye's run is what ties `applied.effort` to the effort a turn runs at.

## What a Claude Code `set_model` writes to stdout and to the store (OW-hiligu)

Run on the home server 2026-09-23, **`claude 2.1.280`**, from the `card/OW-hiligu` worktree cut at `f86eaf1`.
An earlier run that day had seen a `set_model` on a `--resume`d session put an event with `type: "user"` on stdout, and had kept only its `type`.
Each child was spawned the way agentpane spawns it, `direnv exec <cwd> sbox -- claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --model haiku ...`, with the worktree as `cwd` and every `CLAUDE*` variable and `AI_AGENT` removed from its environment.
Every `set_model` went to `sonnet` and then back to `haiku`, and the two turns that ran were on `haiku`, each asking for the single word `ok`.
The driver was a throwaway Python script, not kept, that recorded every stdout line whole and re-read the store file after each step; the `initialize` response's account block was not recorded.
The one store file involved was created by these runs, under the worktree's own project directory, and no other store was opened.

**A fresh session before its first turn: nothing.**
Spawned with `--session-id` and sent `initialize`, `get_settings`, `set_model` to `sonnet` and `set_model` to `haiku`, the child wrote the four `control_response`s and nothing else, and no store file existed for the session id after it exited.
A second fresh spawn sent the same four requests and then one turn: the pre-turn `set_model`s again wrote no event, and the store's first message line was the prompt, with `parentUuid: null`, so they left nothing there either.
The `control-discovery` fixture, a `set_model` before the first turn on `claude 2.1.238`, has no `user` event either.

**After a turn, and on a resume: one `user` event per `set_model`, ahead of its response.**
On that second process, after its turn's `result`, each `set_model` wrote exactly one event before its `control_response`:

```json
{"type":"user","message":{"role":"user","content":"<local-command-stdout>Set model to `sonnet (claude-sonnet-5)`</local-command-stdout>"},"session_id":"bfe6341d-5ffb-4dc7-a07e-5b61c65c88f1","parent_tool_use_id":null,"uuid":"d3e968dd-165a-4f90-9a8a-0f0281d3890a","timestamp":"2026-09-24T01:17:31.324Z","isReplay":true}
```

The switch back wrote the same shape with ``Set model to `haiku (claude-haiku-4-5-20251001)` ``.
Those seven keys are the whole event: `message.content` is a bare string, not a block array, and there is no `subtype`, `isSynthetic` or `isMeta`.
A `--resume` of that session with no turn wrote the same event for each `set_model`, and so did a `--resume` sent the two `set_model`s alone, with no `initialize` or `get_settings` first; that last capture is `resources/fixtures/claude/set-model.jsonl`.

**The store: nothing until a turn runs on the same process, then three lines each.**
No `set_model` added a store line while its process ran, and on exit the file gained only a `cost-state` line and at most a `mode` line, the bookkeeping OW-hokaye found a resume leaves.
So the second process's two post-turn `set_model`s, the no-turn resume's two and the fixture capture's two never reached the store at all: none of their six `uuid`s is in the file, and the turn a later process ran on it wrote only that process's own two.
A `--resume` that sent the two `set_model`s and then a turn did write them, with that turn, ahead of its prompt line, three `user` lines per `set_model` sharing the turn's `promptId`:
an `isMeta: true` line whose content is a `<local-command-caveat>` telling the model to ignore what follows, a line whose content is `<command-name>/model</command-name>` with `<command-args>sonnet</command-args>`, and a line carrying the same `<local-command-stdout>` text under the live event's own `uuid`, with no `isReplay`.
Each content is a bare string, and the six lines carry the store's usual keys (`parentUuid`, `cwd`, `version`, `gitBranch` and the rest).

**What the adapter makes of it.**
Nothing, on either path, and that is now pinned by two tests in `src/server/adapters/claude/adapter.test.ts`.
Live, `handleUser` in `src/server/adapters/claude/reducer.ts` drops the event twice over: once for `isReplay: true`, and again because `<local-command-stdout>` is one of the prefixes `isSyntheticClaudeUserText` treats as wrapper text.
From the store, the reducer reads no `isMeta`, but all three lines open with a prefix that function names, so hydration and `listForkPoints`, which replays the store through the same reducer, drop them too.
Run through `readClaudeMessageEntries` and `ClaudeReducer.hydrate` by a one-off `bun` script, the real store file's 12 message entries, 8 of them `user`, hydrated to `user`, `assistant`, `user`, `assistant`, and `parseClaudeSession`'s preview read the prompt.
The fork point for the prompt after the `/model` lines names the `<local-command-stdout>` line as its cut, so a fork there keeps those lines, and they hydrate to nothing on the fork as well.
With both guards removed the two tests failed, the live one on two extra `user` messages and the store one on three; with either guard alone the live test passed, and with the prefix filter alone the store test passed.

**Not established.**
Whether any path other than a turn on the same process writes a `set_model`'s lines, such as `/compact`, was not tried.
Neither client offers a model choice once a transcript has a message in it, as of `f86eaf1` (`App.svelte`'s picker and `agentpane-set-model`), so a live event reaches the adapter only through a direct call to the `model` route, which does not check; nothing here went through either client.

## What model and effort a Codex resume and fork run at (OW-sayaju)

Run on the home server 2026-09-23, **`codex-cli 0.156.0`**, from the `card/OW-sayaju` worktree cut at `0386840`.
It was measured on bare `codex app-server` processes driven with the adapter's own request shapes by a throwaway Python script that was not kept, and two turns ran in all, each naming `model: "gpt-5.6-luna"`.
The processes shared a temporary `CODEX_HOME` under `/var/tmp` holding copies of `auth.json` and `config.toml`, removed afterwards.
The copy's `model` was changed to `gpt-5.6-terra` and its `model_reasoning_effort` to `high`, so that the thread's pair, the config's pair, and the model's `defaultReasoningEffort` of `medium` were three different answers.
`model/list` listed the four models OW-kokalo's run found, each with `defaultReasoningEffort: "medium"`.

**The thread.**
In app-server A, `thread/start` with `model: "gpt-5.6-luna"` answered `gpt-5.6-luna` at `reasoningEffort: "high"`, the config's effort rather than the model's.
One `turn/start` with `effort: "low"` ran, and its `turn_context` recorded `gpt-5.6-luna` at `low`.

**A resume on the app-server that still holds the thread keeps the override.**
`thread/resume` of that thread on A, naming no model, answered `gpt-5.6-luna` at `low`.
That is the request a re-attach through the connection registry makes.

**`thread/fork` carries neither the model nor the effort.**
`thread/fork` on A, with no `lastTurnId` and no `model`, answered `gpt-5.6-terra` at `high`, the config's pair.
The fork's rollout was on disk when the request returned, holding its header, whose `history_base` named the parent at ordinal 13, the end of its one turn, and a `thread_settings_applied` naming `gpt-5.6-terra` at `high`.
`thread/resume` of the fork on A, the request a fork's borrower makes, answered the same.
A `turn/start` on the fork naming `model: "gpt-5.6-luna"` and no effort ran at `gpt-5.6-luna` and `high` by its `turn_context`.
So until OW-sayaju a fork ran on the config's model and effort, invisibly on the home server, whose `config.toml` names `gpt-5.6-luna` at `medium`.

**A fresh resume naming no model restores both.**
A was terminated, and in a fresh app-server B `thread/resume` of the parent naming no model answered `gpt-5.6-luna` at `low`, neither of the config's, and wrote a `thread_settings_applied` naming the same.
The fork, resumed the same way in B, answered `gpt-5.6-luna` at `high`, the pair its own turn ran at.
No turn ran in B, so the evidence for the restored pair is the answer and the settings record, not a turn.

**Naming the model on a resume is what resets the effort.**
In a fresh app-server C, `thread/resume` of the parent with `model: "gpt-5.6-luna"`, the shape OW-kokalo's run sent, answered `high` and wrote a `thread_settings_applied` at `high`.
In a fresh D after it, a resume naming no model answered `high` too, though the thread's last `turn_context` still recorded `low`.
So a resume restores the thread's latest settings record, not its last turn, and OW-kokalo's `medium` was the reset landing on that run's config.

**What the adapter makes of it.**
`CodexAdapter` reads the rollout's last `turn_context` on every resume, following a fork's `history_base` to the prefix it kept (`readCodexLastTurnSettings` in `src/server/sessions/codex.ts`).
It sends that effort on every `turn/start`, and puts that model in place of the one the resume answered unless a model was given at start (`private effort` in `src/server/adapters/codex/adapter.ts`).
The model rides `turn/start` and never `thread/resume`, since naming one there resets the effort.
Run through that function by a one-off `bun` script, the parent's rollout answered `gpt-5.6-luna` at `low`, and a copy of the fork's rollout cut to the two lines it held when `thread/fork` returned answered the same through its base.

**Not established.**
Whether a `turn/start` naming the thread's own model with no effort resets the effort, as a resume naming it does, was not isolated; the adapter sends the stored effort beside the model whenever the store names one.
No fork was cut at an earlier turn, so the kept-prefix bound rests on OW-buligi's reading of `history_base`.
Whether `model` or `config` on `thread/fork` would carry the pair was not tried.

## What model a Pi resume runs on (OW-pubulu)

Run on the home server 2026-09-23, **`pi 0.87.1`**, from the `card/OW-pubulu` worktree cut at `685a612`.
Every Pi process ran with `PI_CODING_AGENT_DIR` pointed at a throwaway directory under `/var/tmp` holding copies of `auth.json`, `models-store.json` and `settings.json`, and in a throwaway workspace beside it, so the session file landed in the throwaway directory and the owner's `~/.pi/agent/settings.json` was never written; its sha256 read `ec0098ff...` before and after, and both directories were removed.
The driver was a throwaway Python script, not kept, that spoke LF-framed JSON to `pi --mode rpc` directly, not through `sbox` or agentpane's server.
One turn ran in all.

**The session.**
Spawned with `--model openrouter/deepseek/deepseek-v4.1-flash:high`, the pin as written, `get_state` read that model at `thinkingLevel: "high"`.
The prompt `Do not use any tools. Reply with exactly: ok` answered `ok` for $0.00026.
The session file reads `session`, a `model_change` naming `openrouter` and `deepseek/deepseek-v4.1-flash`, a `thinking_level_change` naming `high`, then the system, user and assistant messages, the assistant one naming the same provider and model.

**A resume runs the model the file recorded, not the settings default.**
The throwaway `settings.json` was then rewritten so that nothing in it named what the file recorded: `defaultModel` `google/gemini-2.5-flash-lite` under the same `defaultProvider` `openrouter`, `defaultThinkingLevel` `max`, and `modelThinkingLevels` naming `low` for both models.
A fresh `pi --mode rpc` with no flags read `openrouter/google/gemini-2.5-flash-lite` at `low`, so the rewritten file was read.
`pi --mode rpc --session <file>`, the shape agentpane's resume spawn takes, read `openrouter/deepseek/deepseek-v4.1-flash` at `high`, and `get_messages` returned the three messages.
Adding `--model openrouter/deepseek/deepseek-v4.1-flash` with no suffix read the same.
Adding `--model openrouter/google/gemini-2.5-flash-lite` with no suffix read that model at `high`: an unsuffixed `--model` replaces the recorded model and keeps the recorded level.
No resume drove a turn, and the session file still held its six lines afterwards, so none of them wrote a `model_change` of its own.

**The source agrees.**
`createAgentSession` in `dist/core/sdk.js`, given no model and a session that has messages, takes the model the session context names, and keeps it if the catalogue has it and its provider has auth; only otherwise does it fall to `findInitialModel`, which reads the settings default.
`getSessionContextSettings` in `dist/core/session-manager.js` names whichever of a `model_change` entry or an assistant message comes last on the branch.

**What agentpane makes of it.**
The resume spawn carries no `--model`, which is D23 being met rather than a model lost: Pi restores the pair the file recorded, a `--model` naming another model would replace the recorded one, and a suffixed `--model` would override the recorded level.
`src/server/http/session-manager.test.ts` pins that a Pi session created on a suffixed model, prompted, closed and re-attached resumes with `resumeId` and no model, and the note at `#start`'s spawn in `src/server/http/session-manager.ts` says why.

**Not established.**
A resume whose recorded model has left the catalogue or lost its auth was read at the source only here; OW-zujofa's section, below, ran both on 2026-09-24 and found the fallback said nothing over RPC.
Nothing here went through `sbox`, agentpane's server, the browser or Emacs; the adapter reads the model in force from the same `get_state` the driver read.

## Which stored model a Claude Code resume and fork restore with no `--model` (OW-tebibo)

Run on the home server 2026-09-23, **`claude 2.1.280`**, from the `card/OW-tebibo` worktree cut at `06f4204`.
Each child was spawned the way agentpane spawns it, `direnv exec <cwd> sbox -- claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages ...`, with the worktree as `cwd` and every `CLAUDE*` variable and `AI_AGENT` removed from its environment.
The driver was a throwaway Python script, not kept, that printed only `get_settings`'s `applied.model`, `applied.effort` and `effective.model`.
The owner's `~/.claude/settings.json` named `model: "opus[1m]"`, and its sha256 was the same after the runs as before.

One store was made for the run: a spawn with `--model haiku` and `--session-id` ran two turns, each asking for the single word `ok`, under the worktree's own project directory.
Its four assistant lines, two per turn, recorded `message.model: "claude-haiku-4-5-20251001"`, as did the file's `model` attachment line and its `cost-state` line's `modelUsage`.
No other turn ran, and every later spawn was driven by `get_settings` alone.
Six copies of that file were then written under fresh session ids, with every `sessionId` rewritten, and **four of them hand-edited**, only in the `message.model` of assistant lines:

- B: the second turn's two assistant lines set to `claude-sonnet-5`, the first turn's left haiku.
- C: the first turn's two set to `claude-sonnet-5`, the second turn's left haiku.
- D: the second turn's two set to `claude-opus-5-5`, the id the owner's opus store lines record.
- E: the second turn's two set to `<synthetic>`, the marker of a notice the CLI writes itself.
- F: the second turn's thinking line set to `claude-sonnet-5` and its last line to `<synthetic>`.

Nothing else in the copies was changed, so in every one the attachment and `cost-state` lines still named haiku.
The forks cut at the first turn's last assistant line, the fork point `listForkPoints` gives the second prompt.
All store files, the original included, were deleted afterwards, and no store file appeared for any of the four fork session ids.

**What each spawn read, with no `--model` unless named.**

| Spawn | `applied.model` | `applied.effort` |
|---|---|---|
| fresh, no store | `claude-opus-5-5[1m]` | `high` |
| `--resume` of the unedited store | `claude-haiku-4-5-20251001` | `null` |
| `--resume` of an unedited copy | `claude-haiku-4-5-20251001` | `null` |
| `--resume` of B | `claude-sonnet-5` | `high` |
| B, `--fork-session` cut at the first turn | `claude-haiku-4-5-20251001` | `null` |
| B, `--fork-session` cut at its last assistant line | `claude-sonnet-5` | `high` |
| `--resume` of C | `claude-haiku-4-5-20251001` | `null` |
| C, `--fork-session` cut at the first turn | `claude-sonnet-5` | `high` |
| `--resume` of D | `claude-opus-5-5[1m]` | `high` |
| `--resume` of D with `--settings '{"model":"sonnet"}'` | `claude-opus-5-5` | `high` |
| `--settings '{"model":"sonnet"}'`, no store | `claude-sonnet-5` | `high` |
| `--resume` of E | `claude-haiku-4-5-20251001` | `null` |
| `--resume` of F | `claude-sonnet-5` | `high` |
| B, cut at the first turn, with `--model claude-sonnet-5` | `claude-sonnet-5` | `high` |

`effective.model` read the settings' `opus[1m]` on every spawn but the two passed `--settings`, where it read `sonnet`.

**The model a resume restores is the last model-run assistant line's.**
B and C separate the line from everything else in the file: a resume followed the hand-edited `message.model` of the last assistant line against the attachment and `cost-state` lines, and against the settings' family.
E and F show a `<synthetic>` line skipped for the line before it, the same rule `lastHydratedAssistant` in `src/server/adapters/claude/adapter.ts` applies.

**A fork restores its kept prefix's, not the file's.**
Cut at the first turn, B's fork ran the haiku the prefix ended on though the file's last line named sonnet, and C's ran the prefix's sonnet though the file ended on haiku.
The last row is what agentpane spawned until this card, the parent's latest model passed as `--model`, and it put sonnet in force over the prefix's haiku.

**The `[1m]` variant here came from the settings, not the store.**
D's stored `claude-opus-5-5` came back as `claude-opus-5-5[1m]` under the owner's `opus[1m]`, and as `claude-opus-5-5` under a settings model of `sonnet`.
So the owner's opus copy in OW-nabano, which read `claude-opus-5-5[1m]` resumed with no `--model` and `claude-opus-5-5` with `--model claude-opus-5-5`, was the CLI restoring the store line's id and widening it to the settings' variant of the same model, which the flag then overrode.
Every copy here kept the original's `model` attachment line, which named haiku, so none could show a store widening its own model; OW-lizupu, below, found one that does, a `model` attachment naming the `[1m]` id.

**What the adapter makes of it.**
`ClaudeAdapter` now spawns a resume, and a fork at a real entry, with no `--model`, and names the model the last hydrated assistant message a model ran records -- for a fork, the kept prefix's, over the parent's -- in `getState().model` (`src/server/adapters/claude/adapter.ts`, module doc).
The parent's model, which `fork()` still hands over, rides a fork's spawn only when the kept prefix names none, and a fork before the first message is a fresh spawn that carries it as before.
Since OW-faledu, below, that stored id is only the first name: the start read of `get_settings` renames it by the model in force, so what `fork()` hands over carries the `[1m]` variant.
`src/server/adapters/claude/adapter.test.ts` pins the resume and the fork spawns, and failed against the old code on both.

**Not established.**
What the CLI restores for a fork whose kept prefix holds no assistant line a model ran was not tried; the adapter passes the parent's model there, as it did for every fork before.
The settings' `[1m]` widening was seen for `opus[1m]` only; whether another model with a `[1m]` variant widens the same way was not tried.
No turn ran on a resumed or forked process, so the evidence is `applied.model`, not a new store line, and nothing here went through agentpane's server, the browser or Emacs.

## What `--model` puts a resumed Claude Code session's `[1m]` variant back in force (OW-faledu)

Run on the home server 2026-09-23, **`claude 2.1.280`**, from the `card/OW-faledu` worktree cut at `fadb732`.
No user message was written to any child: every spawn was driven by `get_settings`, and some by `initialize`, and exited when its stdin closed.
Each child was spawned the way agentpane spawns it, `direnv exec <cwd> sbox -- claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages ...`, with the worktree as `cwd` and every `CLAUDE*` variable and `AI_AGENT` removed from its environment.
The driver was a throwaway Python script, not kept, that printed only `get_settings`'s `applied.model`, `applied.effort` and `effective.model`, and each `initialize` entry's `value` and `resolvedModel`, never the account block.
The owner's `~/.claude/settings.json` named `model: "opus[1m]"`, and its sha256 was the same after the runs as before.

The fresh spawns each carried a new `--session-id`, and no store file appeared for any of them.
The resumes used two copies of the OW-hokaye store `ea370c4e-...`, whose two assistant lines record `claude-sonnet-5`, written under fresh session ids into the worktree's own project directory with every session id rewritten: S left as it was, and D with both assistant lines' `message.model` set to `claude-opus-5-5`, the id the owner's opus store lines record.
The original was only read, and its sha256 matched afterwards; the resumes appended bookkeeping lines to the copies, and the copies and the project directory were deleted afterwards.

**What a fresh spawn puts in force, which is what a fork before the first message is.**

| `--model` | settings `opus[1m]` | `--settings '{"model":"sonnet"}'` |
|---|---|---|
| none | `claude-opus-5-5[1m]` | `claude-sonnet-5` |
| `opus[1m]` | `claude-opus-5-5[1m]` | `claude-opus-5-5[1m]` |
| `claude-opus-5-5[1m]` | `claude-opus-5-5[1m]` | `claude-opus-5-5[1m]` |
| `claude-opus-5-5` | `claude-opus-5-5` | `claude-opus-5-5` |
| `default` | `claude-opus-5-5[1m]` | |
| `sonnet` | `claude-sonnet-5` | |
| `haiku` | `claude-haiku-4-5-20251001` | |
| `claude-sonnet-5[1m]` | `claude-sonnet-5[1m]` | |
| `claude-fable-5-1[1m]` | `claude-fable-5-1` | |
| `claude-fable-5-1` | `claude-fable-5-1` | |

`applied.effort` read `high` on every row but `haiku`'s, where it read `null`, and `effective.model` read the settings' model on every row.
So `--model claude-opus-5-5`, what agentpane handed a session-start fork of a resumed opus session until this card, dropped the variant, and each of `opus[1m]` and the resolved id `claude-opus-5-5[1m]` kept it whatever the settings named.
Every id passed put in force the `resolvedModel` `initialize` lists for it, `claude-fable-5-1[1m]`'s suffixless one included, and every resolved id passed put itself back.

**What a resume reads, and what `initialize` lists beside it.**

| Spawn | `applied.model` |
|---|---|
| `--resume` D | `claude-opus-5-5[1m]` |
| `--resume` D, `--settings '{"model":"sonnet"}'` | `claude-opus-5-5` |
| `--resume` S | `claude-sonnet-5` |
| `--resume` S, `--settings '{"model":"sonnet"}'` | `claude-sonnet-5` |

Every `initialize` in this run, fresh or resumed and under either settings model, listed the same five entries: `default` and `opus[1m]` resolving to `claude-opus-5-5[1m]`, `claude-fable-5-1[1m]` to `claude-fable-5-1`, `sonnet` to `claude-sonnet-5`, and `haiku` to `claude-haiku-4-5-20251001`.
So a resumed process names its model in force with the variant, and the listed ids map it back, except for D under `sonnet`'s settings, whose `claude-opus-5-5` no entry resolves to.

**What the adapter makes of it.**
`ClaudeAdapter` still names the stored model first on a resume and on a fork at a real entry, and its start read of `get_settings` now renames it by `applied.model`: the listed id whose `resolvedModel` that is, never `default`, or `applied.model` itself where no listed id resolves to it (`readSettings` and `listedModelFor` in `src/server/adapters/claude/adapter.ts`, module doc).
`default` is left out because it names the account's recommended model (OW-kakide), which need not stay the one the conversation ran.
So D resumed is named `opus[1m]`, S `sonnet`, and D under `sonnet`'s settings `claude-opus-5-5`, and `fork()` hands that name to a fork before the first message, whose fresh spawn then puts the parent's model back in force by the table above.
`src/server/adapters/claude/adapter.test.ts` pins that and failed against the old code, which named `claude-opus-5-5` and spawned the fork with it.

**Not established.**
Whether a listed id's `resolvedModel` follows a change to the account's recommended model on a process already running was not measured, as in OW-kakide.
Nothing here went through agentpane's server, the browser or Emacs.

## What model a Claude Code turn's `init` names on a `[1m]` session (OW-lizupu)

Run on the home server 2026-09-23, **`claude 2.1.280`**, from the `card/OW-lizupu` worktree cut at `c98ec6f`.
Two turns ran, each asking for the single word `ok`, both on `claude-sonnet-5[1m]`: `AGENTS.md` pins agent-driven turns to Haiku, and these two ran on sonnet under the owner's explicit leave for this card, given 2026-09-23, because a Haiku turn has no `[1m]` variant to keep.
Each child was spawned the way agentpane spawns it, `direnv exec <cwd> sbox -- claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages ...`, with the worktree as `cwd` and every `CLAUDE*` variable and `AI_AGENT` removed from its environment.
The driver was a throwaway Python script, not kept, that printed `get_settings`'s `applied.model`, `applied.effort` and `effective.model`, each `initialize` entry's `value` and `resolvedModel`, the `init` event's keys other than its tool, MCP, command, agent, skill and plugin lists, the `message.model` of `message_start` and of the `assistant` event, and the `result`'s `modelUsage` keys.
The owner's `~/.claude/settings.json` named `model: "opus[1m]"`, and its sha256 was the same after the runs as before.
The turns' store was written under the worktree's own project directory, and it, the copies below and the directory were deleted afterwards.

**The turns.**

| Spawn | `applied.model` before | `init` `model` | `message.model` | `modelUsage` key | `applied.model` after |
|---|---|---|---|---|---|
| fresh, `--model claude-sonnet-5[1m]` | `claude-sonnet-5[1m]` | `claude-sonnet-5[1m]` | `claude-sonnet-5` | `claude-sonnet-5[1m]` | `claude-sonnet-5[1m]` |
| `--resume` of that store, no `--model` | `claude-sonnet-5[1m]` | `claude-sonnet-5[1m]` | `claude-sonnet-5` | `claude-sonnet-5[1m]` | `claude-sonnet-5[1m]` |

`applied.effort` read `high` and `effective.model` the settings' `opus[1m]` throughout, and `initialize` listed the same five entries OW-faledu records, none resolving to `claude-sonnet-5[1m]`.
`message_start` and the `assistant` event named the same `message.model`.
No other key of `init` names a model: beside `model` it carried `session_id`, `cwd`, `permissionMode: "bypassPermissions"`, `apiKeySource: "none"`, `claude_code_version: "2.1.280"`, `output_style`, `capabilities`, `memory_paths`, `fast_mode_state: "off"` and `fast_mode_disabled_reason`.
In the store, the first turn's assistant line recorded `message.model: "claude-sonnet-5"` at `effort: "high"`, while the `model` attachment line named `modelId: "claude-sonnet-5[1m]"` and the `cost-state` line's `modelUsage` was keyed `claude-sonnet-5[1m]`.

So `init` names the model in force, `[1m]` included, the same id `get_settings` reports as `applied.model`, while the stream's and the store line's `message.model` drop the variant.

**Where the resume's `[1m]` came from.**
Before the second turn, three resumes of the store, driven by `get_settings` alone, all read `applied.model: "claude-sonnet-5[1m]"`: with no `--settings`, where the settings named `opus[1m]`, and with `--settings '{"model":"sonnet[1m]"}'` and `--settings '{"model":"claude-sonnet-5[1m]"}'`, where `effective.model` read what was passed.
The settings' `opus[1m]` names another model, so it could not have widened sonnet, and four copies of the store, written under fresh session ids with every session id rewritten and resumed with no turn, found what did:

| Copy | Edit | `applied.model` |
|---|---|---|
| A | none | `claude-sonnet-5[1m]` |
| B | `cost-state` `modelUsage` keys set to `claude-sonnet-5` | `claude-sonnet-5[1m]` |
| C | the `model` attachment's `modelId` and text set to `claude-sonnet-5` | `claude-sonnet-5` |
| D | both | `claude-sonnet-5` |

So a resume widens the restored model by the store's `model` attachment line as well as by the settings, a source OW-tebibo's copies, all carrying a haiku attachment, could not see.

**What the adapter makes of it.**
Nothing changed in the code.
`handleLine` in `src/server/adapters/claude/adapter.ts` still lets a turn's `init` replace the model's name with the id it reports, and since that id carries the variant, `fork()` hands a fork before the first message a name that puts it back in force: `claude-sonnet-5[1m]` and `claude-opus-5-5[1m]` each put themselves back in a fresh spawn (OW-faledu).
On the sonnet session the replacement is a no-op: the model given at start, and on the resume the start read, had already named `claude-sonnet-5[1m]`, which no listed id resolves to.
`src/server/adapters/claude/adapter.test.ts` pins the fork after a turn on the owner's `opus[1m]`, where `init` does replace a listed name, and it failed with the variant stripped from `init`'s id.

**Not established.**
No turn ran on opus, so that `init` names `claude-opus-5-5[1m]` on an `opus[1m]` session is the sonnet relation applied to it, not a measurement.
Nothing here went through agentpane's server, the browser or Emacs.

## What a Codex fork at the first user message keeps, and what could keep nothing (OW-hojefo)

Run on the home server 2026-09-23, **`codex-cli 0.156.0`**, from the `card/OW-hojefo` worktree cut at `f48224f`.
It was measured on one bare `codex app-server` driven with the adapter's own request shapes, `sandbox: "danger-full-access"` and `approvalPolicy: "never"` on every thread-creation request, by a throwaway Python script that was not kept; it reused `AppServer` from `resources/probes/codex_fork_same_process_probe.py` and read the rollouts the way `resources/probes/codex_fork_history_probe.py` does.
Three turns ran in all, each naming `model: "gpt-5.6-luna"` and `effort: "low"`, each a one-word reply.
The process ran in a temporary `CODEX_HOME` under `/var/tmp` holding copies of `auth.json` and `config.toml`, with the copy's `model` changed to `gpt-5.6-terra` and its `model_reasoning_effort` to `high` as OW-sayaju's was, in a throwaway workspace beside it; both were removed afterwards.
The question was OW-sayaju's open one: its one-turn parent could not tell "a fork with no `lastTurnId` keeps everything" from "keeps the first turn".

**The parent.**
`thread/start` naming `gpt-5.6-luna` answered it at `high`, and two turns ran, replying `ONE` and `TWO`.
Its rollout held 25 lines and 45382 bytes, the first turn ending at line 13 with its `task_complete` and the second at line 25 with its own.

**A `thread/fork` with no `lastTurnId` keeps the whole parent.**
`thread/fork` naming only `threadId`, `cwd` and the two policies, the request the adapter sent at the first fork point, answered a thread whose `turns` held both of the parent's, `ONE` and `TWO`, and `thread/read` of the fork answered the same two.
The fork's rollout held two lines, its `session_meta` and a `thread_settings_applied` naming `gpt-5.6-terra` at `high`.
Its `session_meta` carried `forked_from_ordinal_exclusive: 25` and `history_base: {end_ordinal_exclusive: 25, end_byte_offset: 45382}` naming the parent: the base is the parent's whole file, 25 lines and its every byte.
The control, `thread/fork` with `lastTurnId` naming the first turn, answered one turn and a base at ordinal 13, byte 33569, as OW-buligi's reading says.
So the adapter's fork at the first user message carried that message and everything after it, where the other backends' forks at a message are exclusive of it.

**No `thread/fork` keeps nothing.**
`lastTurnId: ""` was refused with `-32600 turn not found: ` and a well-formed UUID naming no turn with `-32600 turn not found: <uuid>`.
`codex app-server generate-ts` from this build names no other field that cuts history: its `ThreadForkParams` differs from the bindings under `resources/codex-protocol/` only by an `excludeTurns` flag, which leaves the response's `thread.turns` unpopulated, not the fork.

**A fresh thread is the fork that keeps nothing, and it has to be spawned, not borrowed.**
On the same app-server, `thread/start` naming `gpt-5.6-luna` answered it at the config's `high`, and no rollout existed for it.
`thread/resume` of that thread, the request a fork's borrower starts with, was refused with `-32600 no rollout found for thread id <id>` on the app-server that had just started it, with and without `model`.
A turn on it naming `gpt-5.6-luna` at `low` replied `THREE`, and only then did its rollout appear, 13 lines with no `forked_from_id` or `history_base` and one `turn_context` recording `gpt-5.6-luna` at `low`; `thread/read` answered that one turn.

**What the adapter makes of it.**
`CodexAdapter.fork` at the first fork point now sends no request: it hands back a recipe, `{ cwd, model, forkOf: { parentId, entryId, effort } }` under a `virtual:` placeholder ref, which the fork's own adapter starts as a `thread/start` in its own app-server, the way Claude Code's session-start fork is spawned.
The attach renames the placeholder to the thread `thread/start` names, as a D9 virtual session's is.
The model rides `thread/start` and every `turn/start`, and the effort, which `thread/start` would have answered from the config, rides every `turn/start` from `forkOf.effort` (D23).
`src/server/adapters/codex/adapter.test.ts` pins the recipe and the start, and `src/server/http/session-manager.test.ts` pins the attach spawning a second app-server and renaming the fork; all three were red before the change.

**Not established.**
Nothing here went through `sbox`, agentpane's server, the browser or Emacs, and no no-turn fork was driven end to end through agentpane.
Whether a fresh thread closed before its first turn leaves anything behind was not read: it has no rollout to leave.

## When a new Claude Code or Pi session first reaches disk (OW-bohodu)

Run on the home server 2026-09-23, **`claude 2.1.280`** and **`pi 0.87.1`**, from the `card/OW-bohodu` worktree cut at `cce059b`.
Pi's half moved by `pi 1.2.0`: the file is still named at start, but is written at the first user message's `message_end`, not when the reply ends; see "A Pi session's file appears at its first user message, and a fork at that message has none when `fork` returns (OW-tigaye)", at the end of this file.
The question was D9's: whether a new session's store file exists once it is attached, or only once it is prompted.
Codex was not re-run; OW-hojefo's section above measured it on `codex-cli 0.156.0`, where `thread/start` named a thread that had no rollout until its first turn.
Each child was driven by a throwaway Python script that was not kept, from a scratch workspace at `/tmp/bohodu-probe/ws` made a git repository so `sbox` would accept it, and removed afterwards with everything the runs wrote.

**Claude Code writes nothing before the first user message.**
The child was spawned the way `ClaudeAdapter.start()` spawns a fresh session, `direnv exec <cwd> sbox -- claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --model haiku --session-id <fresh uuid>`, with every `CLAUDE*` variable and `AI_AGENT` removed from its environment.
It was sent the `get_settings` control request the adapter sends at start, answered in 1.25 s, and then nothing for 15 s.
A walk of all of `~/.claude` for any path naming the session id found none at 1, 3, 6, 10 and 15 s.
The user message `Reply with the single word OK.` was written at 15.06 s; `init` arrived at 15.16 s, and `~/.claude/projects/-tmp-bohodu-probe-ws/<id>.jsonl` existed at 15.34 s, 85388 bytes, opening with two `queue-operation` lines and the user line, before either assistant event.
The `result` arrived at 16.49 s.
A second child, spawned the same way and sent only `get_settings`, had its stdin closed at 10 s and exited 0; neither the session id nor the workspace's `-tmp-bohodu-probe-ws` project directory existed anywhere under `~/.claude` before or after the exit.
So an attach names a Claude Code session, since agentpane mints its `--session-id`, but writes nothing, and a session closed unprompted leaves nothing behind.

**Pi names its file at start and writes it when the first turn's reply ends.**
Pi was run as `pi --mode rpc --model openrouter/deepseek/deepseek-v4.1-flash:high`, not through `sbox`: this session's sandbox mounts `~/.pi/agent` read-only, so `PI_CODING_AGENT_DIR` pointed at a throwaway directory holding copies of `auth.json`, `models-store.json` and `settings.json`, the workaround the "Pi arrives on the home server" section above records.
`get_state` at 0.81 s answered `deepseek/deepseek-v4.1-flash` at `high` and a `sessionFile` under that directory's `sessions/--tmp-bohodu-probe-ws--/`.
That file did not exist at 0.8, 2, 5 or 10 s, and the `sessions` directory held nothing at all.
The prompt `Reply with the single word OK.` was sent at 10.04 s; with the path polled every 50 ms, the file was absent through the user and assistant `message_end`s and first seen at 10.97 s, just after `agent_end` and `agent_settled` at 10.95 s, 7099 bytes holding `session`, `model_change`, `thinking_level_change` and the system, user and assistant messages.
A second process, asked only `get_state` and closed after 3 s, exited 0 having written nothing: the named file never existed and the `sessions` directory stayed empty.
HANDOFF finding 41 says the file already existed when `start()`'s probe answered on `pi 0.84.1`, but the evidence it names is a live `renamed` event, which shows the name and not the write; on 0.87.1 the name came at start and the write only with the first turn.

**What this means for D9.**
On all three backends as measured, attach replaces the `virtual:` id and nothing reaches disk until the first turn, so an id that no longer starts with `virtual:` does not mean the session has a store file.
`ManagedSession.virtual`, which `markPrompted` clears, is set only while nothing is on disk, but it clears at the prompt, before the write: about 0.3 s before it on Claude Code, and on Pi `0.87.1` not until the reply ends (on `1.2.0` the write followed the prompt by 16 to 22 ms at the RPC, at the user message's `message_end`, OW-tigaye).

**Not established.**
Nothing here went through agentpane's server, the browser or Emacs.
Pi was not run through `sbox`, and whether a Pi turn stopped before its reply ends leaves a file was not measured.
On `pi 1.2.0` it did: a first turn stopped by a fork left a file holding the user message and the reply's first few hundred characters (OW-tigaye).

## What a Codex turn on a model that does not exist does, and whether `model/list` bounds what Codex accepts (OW-wawuzu)

Run on the home server 2026-09-24, **`codex-cli 0.156.0`**, logged in with a ChatGPT account, from the main checkout at `89e6f1a`.
The question was OW-pizaki's leftover: whether `CodexAdapter.setModel` could refuse an unknown model up front as `BackendRefusedError` (400), as Pi and Claude Code do, which is safe only if Codex refuses every id `model/list` does not name.
The owner licensed, for this card alone, turns naming the made-up id `agentpane-no-such-model`; two such turns were sent, one per harness, and the only other turn named `gpt-5.6-luna`.
Both harnesses were throwaway Python scripts, not kept, on a temporary `CODEX_HOME` under `/var/tmp` holding copies of `auth.json` and `config.toml`, removed afterwards with their `git init` work directories.

**`model/list` answers from a catalogue cached per account, and `includeHidden` adds two ids.**
Without `includeHidden` it answered `gpt-6-luna` (`isDefault: true`), `gpt-5.6-terra`, `gpt-5.6-luna` and `gpt-5.5`; with `includeHidden: true` it answered those four, field for field identical, plus `gpt-reserve` and `codex-auto-review`, both `hidden: true`.
Each answer was one page, `nextCursor: null`.
The app-server wrote `models_cache.json` into the temporary home at startup, carrying an `etag`, an account `identity` hash and a `visibility` of `list` or `hide` per model, which appears to be where `hidden` comes from.

**Codex did not refuse a made-up id itself; the upstream API refused it.**
On a bare `codex app-server`, `thread/start` naming `agentpane-no-such-model` answered a result echoing that `model`, with no error and no warning.
On a second thread started on `gpt-5.6-luna`, a `turn/start` naming the made-up id drew, 8 ms later, a `warning` notification -- ``Model metadata for `agentpane-no-such-model` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.`` -- and then a **result, not an error**: a turn at `status: "inProgress"`.
`turn/started` and the user message's items followed.
1.6 s after the request `thread/status/changed` went to `systemError`, and after it an `error` notification arrived with `willRetry: false`, `codexErrorInfo: "other"` and this `message`:

```
{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The 'agentpane-no-such-model' model is not supported when using Codex with a ChatGPT account."}}
```

`turn/completed` followed with `status: "failed"`, the same error and `durationMs: 1618`.
The rollout recorded `task_started`, a `<model_switch>` developer message, a `turn_context` naming the made-up id, the user message and a `task_complete` carrying the error.
There was one attempt and no retry notice.

**No tokens or cost were reported for either made-up-model turn.**
Neither harness saw a `thread/tokenUsage/updated` notification for them, and the rollout held no `token_count` event; the `gpt-5.6-luna` control turn below reported usage and wrote a `token_count`.

**Through agentpane, the failure arrives after a 202, twice on the SSE stream, as raw JSON.**
The second harness ran `bun run start` on port 44191 with that `CODEX_HOME`, which spawned the app-server through `direnv exec <cwd> sbox -- codex app-server`, and created and attached a Codex session on a temporary work directory.
`POST .../model` with the made-up id answered 204 and `POST .../prompt` answered 202.
The SSE stream carried a snapshot at `isStreaming: true`, the user message, a snapshot at `isStreaming: false` and then two identical `error` events whose `message` was the raw JSON string above.
Read from the code: the `isStreaming: false` snapshot is the `systemError` status change, since the reducer ends streaming on any status other than `active`, and the two errors are the `error` notification and the failed `turn/completed`, both cases in `src/server/adapters/codex/reducer.ts`.
The `warning` notification did not reach the SSE stream; that reducer has no case for it and its `default` branch drops it.
Since OW-tujiya it does, as a `notice` event rather than an `error`: the reducer has a case for it and for Codex's three other warning notifications.
The server logged nothing for the turn.
The session stayed usable over the HTTP API: `POST .../model` with `gpt-5.6-luna` answered 204 and the next prompt streamed `ok`.
The failed turn's user message stays in the transcript with no reply, so the clients' D23 gate (`setModel` in `src/client/controller.ts`) would refuse that switch.

**Why `setModel` still does not validate.**
Codex did not refuse the made-up id locally: its warning says it ran the id on fallback metadata, and the refusal came from the upstream API, worded for a ChatGPT-account login.
Whether that upstream refuses every real id this account's `model/list` omits, and whether an API-key login or another `model_provider` (selectable in `config.toml`; `resources/codex-protocol/v2/Config.ts`, read, not run) would, cannot be read from a made-up id, and the pin forbids naming a real one.
So a refusal against `listModels()` could reject a model Codex would run, and the reason sits in the docblock of `CodexAdapter.setModel` in `src/server/adapters/codex/adapter.ts`.
As `listModels()` stands it sends no `includeHidden`, so such a refusal would also reject the two hidden ids `model/list` does name.
Both clients offer only listed ids -- the browser's model control is a `<select>` and Emacs's `agentpane--read-model` requires a match -- so an unlisted id reaches `setModel` only from a direct HTTP or JSON-RPC caller.

**Not established.**
Whether a real model that `model/list` omits, or one of the two hidden ones, would run, and how an API-key login answers a made-up id.
Nothing here went through a browser or Emacs.
Read from the code, the browser's banner (`view.error` in `src/client/session-state.ts`) shows the raw JSON once, the second event overwriting the first, while Emacs appends an `(:error MESSAGE)` node per event and shows it twice.

## A Pi resume that clamps the recorded level, or overrides it, records no level (OW-lehita)

Run on the home server 2026-09-24, **`pi 0.87.1`**, from the `card/OW-lehita` worktree cut at `f09f7fd`.
Re-measured on `pi 1.2.0` on 2026-10-14, and it held: see "Pi's fork, resume and model-restore facts re-measured on `pi 1.2.0` (OW-vijine)", at the end of this file.
Every Pi process ran with `PI_CODING_AGENT_DIR` pointed at a throwaway directory under `/var/tmp` holding copies of `auth.json`, `models-store.json` and `settings.json`, and in a throwaway workspace beside it, so the owner's `~/.pi/agent/settings.json` was never written; its sha256 read `ec0098ff...` before and after, and both directories were removed.
The driver was a throwaway Python script, not kept, that spoke LF-framed JSON to `pi --mode rpc` directly, not through `sbox` or agentpane's server.
Four turns ran in all, each `Do not use any tools. Reply with exactly: ok` on `openrouter/deepseek/deepseek-v4.1-flash`, each answering `ok` for $0.0003 or less.
The question was whether either way a resume can put a level in force without choosing it appends a `thinking_level_change`, since the labels on loaded turns are read from those entries (`withLoadedEfforts` in `src/server/adapters/pi/reducer.ts`, OW-helumu).

**The session.**
Spawned with `--model openrouter/deepseek/deepseek-v4.1-flash:high`, it ran one turn, which carried a thinking block and 10 reasoning tokens.
The file read `session`, `model_change`, `thinking_level_change` `high`, then the system, user and assistant messages: six lines.
It was copied three times, one copy per resume below, so each started from the same six lines.

**A resume that clamps the recorded level appends nothing.**
In one copy the `thinking_level_change` entry's `thinkingLevel` was hand-edited from `high` to `minimal`, which that model lacks, and nothing else in the file was touched.
`pi --mode rpc --session <copy>`, the shape agentpane's resume spawn takes, answered `get_state` with the same model at `low`: `clampThinkingLevel` in `pi-ai` moves a missing level up to the nearest the model has, and this model has `off`, `low`, `high` and `max`.
`get_entries` still held the one entry naming `minimal`, and the file still held six lines.
A turn then ran, with no thinking block and 0 reasoning tokens, and after it `get_entries` held the six entries plus the new user and assistant messages and nothing else.
A second bare resume read `low` again, and its `get_entries` named `minimal` as the only level: the turn that ran at `low` would load labelled `minimal`.

**A resume given a level on the command line appends nothing either, and the next resume forgets it.**
Resuming a second copy with `--model openrouter/deepseek/deepseek-v4.1-flash:low` answered `get_state` at `low`, with the one `high` entry still the only level on the branch; the turn that followed carried no thinking block, and the file grew by its user and assistant messages alone.
Resuming the third copy with `--thinking off` did the same at `off`.
A bare resume of each read `high`, the level recorded before the override, so the override governed only the process it was given to and is on no record once that process ends.

**The source agrees.**
`createAgentSession` in `dist/core/sdk.js` restores the branch's last recorded level (line 119), clamps it to the model it resolved (line 138), and appends a `thinking_level_change` only when the branch has none (line 262); given `options.thinkingLevel`, which `dist/main.js` sets from a `--model` suffix (line 377) or from `--thinking` (line 405), it takes that level instead and appends nothing either.
`dist/main.js` then calls `setThinkingLevel` with the level already in force (lines 670 to 672), and `setThinkingLevel` in `dist/core/agent-session.js` appends only when the level changes (line 1761), which it does not.

**What agentpane makes of it.**
A clamp is recoverable, because Pi clamps a recorded level to a model the same way on every resume, and a level Pi does record is already clamped to the model then in force.
Both hold only while the model's catalogue entry is unchanged: this model's levels changed between `pi 0.85.1` and `0.87.1` ("Pi arrives on the home server" and OW-ruzuhu's section), so a turn recorded at a level its model has since dropped, such as `xhigh` on this one, now reloads labelled with the level that clamps to, `max`.
So `withLoadedEfforts` now clamps each recorded level to its turn's model, found in the `get_available_models` catalogue that `hydrateMessages` in `src/server/adapters/pi/process.ts` fetches alongside `get_messages` and `get_entries`, with `clampThinkingLevel` in `src/server/adapters/pi/protocol.ts` transcribing `pi-ai`'s.
A turn whose model has left the catalogue keeps the level recorded.
The override is not recoverable: the level lives only in the command line of a process that is gone, and agentpane's resume spawn carries no `--model` (OW-pubulu), so the exposure is a turn driven from the `pi` CLI under an override, which reloads in agentpane labelled with the level recorded before it.
OW-zarine has since named a turn whose message records its level by that record, unclamped, as `pi 1.2.0` stamps every reply its agent loop builds, so the dropped-level mislabel and the override's exposure are left only to turns without the stamp; see "Pi stamps each reply with its level, and `get_messages` carries it (OW-zarine)", at the end of this file.

**Not established.**
Only a hand-edited level was clamped here; a clamp that arose because the recorded model left the catalogue and the resume fell back to another was run in OW-zujofa's section, below, and appended nothing either.
Whether the turns after the resumes ran at `low` and `off` rests on `get_state`; their missing thinking blocks agree but do not prove it.
A resume that clamps followed by a `set_model` that leaves the level unchanged would record nothing either, so a turn on the new model is labelled by clamping the unclamped recorded level to that model, which can differ from the level in force; this was read at the source, in `_getThinkingLevelForModelSwitch`, and not run.

## A Pi resume that cannot restore its recorded model falls back without a word over RPC (OW-zujofa)

Run on the home server 2026-09-24, **`pi 0.87.1`**, from the `card/OW-zujofa` worktree cut at `86b7696`.
Every Pi process ran with `PI_CODING_AGENT_DIR` pointed at a throwaway directory under `/var/tmp` holding copies of `auth.json`, `models-store.json` and `settings.json`, and in a throwaway workspace beside it, so the owner's `~/.pi/agent/settings.json` was never written; its sha256 read `ec0098ff...` before and after, and both directories were removed.
The driver was a throwaway Python script, not kept, that spoke LF-framed JSON to `pi --mode rpc` and logged every stdout line and every stderr line, with its time, from spawn to exit.
Every spawn but one was direct; the last went through `direnv exec <workspace> sbox --`, the chain `buildPiSpawnCommand` in `src/server/adapters/pi/spawn.ts` builds.
One turn ran in all.
The question was whether Pi says anything over RPC, on stdout or stderr, when a `--session` resume cannot restore the model the file recorded, since D23 promises a conversation runs at its recorded model or says why not.

**The session.**
Spawned with `--model openrouter/deepseek/deepseek-v4.1-flash:high`, `get_state` read that model at `thinkingLevel: "high"`, and `Do not use any tools. Reply with exactly: ok` answered `ok` for $0.00022.
The file read `session`, `model_change`, `thinking_level_change` `high`, then the system, user and assistant messages: six lines, as in OW-pubulu's run.
The throwaway `settings.json` was then rewritten to `defaultModel` `google/gemini-2.5-flash-lite` under the same `defaultProvider` `openrouter`, with `modelThinkingLevels` emptied, and a fresh `pi --mode rpc` read that model at `medium`.
A bare resume of an unedited copy of the file read `openrouter/deepseek/deepseek-v4.1-flash` at `high`, OW-pubulu's result again.

**Left the catalogue: the settings default, at the recorded level, and nothing said.**
The model was taken out of the catalogue by rewriting a copy of the session file, the `model_change` entry's `modelId` and the assistant message's `model` both set to `deepseek/deepseek-v0-nonexistent`.
Editing the catalogue did not work: with the entry deleted from the throwaway `models-store.json`, a resume of the unedited copy still read `deepseek/deepseek-v4.1-flash` at `high`, and `get_available_models` still listed it among 395 models, because the `dist/bundle/` build that `pi` runs carries a built-in catalogue naming it.
`pi --mode rpc --session <copy>`, the shape agentpane's resume spawn takes, read `openrouter/google/gemini-2.5-flash-lite` at `high`: the settings default, at the level the file recorded.
`get_messages` still named the made-up model on the assistant message, `get_entries` still named it in the `model_change`, and the file still held six lines, so the fallback recorded nothing.
A further copy whose `thinking_level_change` also named `max`, which that model lacks, read the same model at `high`, with the entries and the six lines unchanged: the clamp OW-lehita's section left to the source happens on a fallback too, and appends nothing either.

**Lost its auth: the first keyed provider's default, or no model at all.**
With the throwaway `auth.json` reduced to `{}`, which removed the only provider the file held credentials for, a bare resume of an unedited copy answered `get_state` with a model whose `provider` and `id` both read `"unknown"`, at `thinkingLevel: "off"`; `get_available_models` returned an empty list and `get_available_thinking_levels` only `off`.
With `DEEPSEEK_API_KEY` set to a dummy string and `PI_OFFLINE=1`, so that the background catalogue refresh never sent it anywhere, the same resume read `deepseek/deepseek-v4-pro` at `high`: the `deepseek` entry in `defaultModelPerProvider`, since the settings default's provider had no auth, and `get_available_models` listed two `deepseek` models and nothing else.

**What Pi emitted: nothing about it.**
In every resume stdout held only the responses to the commands sent, with no event and no `extension_ui_request` before the first response or after the last, and stderr held nothing at all.
The commands tried were `get_state`, `get_session_stats`, `get_messages`, `get_entries`, `get_available_models`, `get_commands` and `get_available_thinking_levels`; `get_state`'s keys were `model`, `thinkingLevel`, `isStreaming`, `isCompacting`, `steeringMode`, `followUpMode`, `sessionFile`, `sessionId`, `autoCompactionEnabled`, `messageCount` and `pendingMessageCount`, and no answer carried the fallback.
Through `sbox`, the workspace needing a `.sandbox-workspace` marker because it was no git repository, the made-up-model copy read the same `gemini-2.5-flash-lite` at `high`, and stderr held only sbox's own lines: six `Warning: Common mount path not found, skipping: ...` and `sbox [pi]: <workspace>`.

**The source agrees.**
`pi` runs `dist/bundle/cli.js`, whose `createAgentSession` matches `dist/core/sdk.js`: it builds `Could not restore model <provider>/<id>. Using <provider>/<id>`, or Pi's no-models message when nothing resolves, and returns it as `modelFallbackMessage`.
`dist/main.js` hands that only to `InteractiveMode`, which shows it with `showWarning`; `runRpcMode` never reads it, `get_state` builds its answer from fields that exclude it, and `switch_session` answers only `{ cancelled }`.
`restoreModelFromSession` in `dist/core/model-resolver.js`, the path that writes `Warning: Could not restore model ...` to stderr, is called nowhere in the package and is absent from the bundle.

**What agentpane makes of it.**
Pi emits nothing the adapter could relay, so no code changed.
The adapter names the model `get_state` reports, so a session whose recorded model was lost is labelled with the fallback as if it had been chosen, and one that resolved nothing is labelled `unknown/unknown` (`modelToInfo` in `src/server/adapters/pi/protocol.ts`, read at the source).
The mismatch stays readable from what `hydrateMessages` in `src/server/adapters/pi/process.ts` already fetches on a resume: `get_messages` and `get_entries` name the recorded model while `get_state` names another.
Noticing it would be agentpane's own inference, not a message from Pi, and nothing here built it.
OW-jitoni later built that inference: the adapter reports the recorded model as `unrestoredModel`, shown by unit tests over a fake Pi, not by a live run.

**Not established.**
No turn ran on a fallback; by `getSessionContextSettings`, read at the source in OW-pubulu's section, that turn's assistant message would name the fallback model, and every later resume would restore it as the recorded one.
The lost-auth fallback to another provider rested on a dummy key and was read from `get_state` alone.
Nothing here went through agentpane's server, the browser or Emacs.

## A Pi fork in a process spawned with a suffixed `--model` puts the suffix's level back, unrecorded (OW-dojebo)

Run on the home server 2026-09-24, **`pi 0.87.1`**, from the `card/OW-dojebo` worktree cut at `d49aa65`.
Re-measured on `pi 1.2.0` on 2026-10-14, and it held: see "Pi's fork, resume and model-restore facts re-measured on `pi 1.2.0` (OW-vijine)", at the end of this file.
Every Pi process ran with `PI_CODING_AGENT_DIR` pointed at a throwaway directory under `/var/tmp` holding copies of `auth.json` and `models-store.json` and a rewritten `settings.json`, and in a throwaway workspace beside it, so the owner's `~/.pi/agent/settings.json` was never written; its sha256 read `ec0098ff...` before and after, and the directories were removed.
The rewritten `settings.json` named `max` in `modelThinkingLevels` for `openrouter/deepseek/deepseek-v4.1-flash`, so that the suffix, the chosen level and the settings default were three different levels.
The driver was a throwaway Python script, not kept, that spoke LF-framed JSON to `pi --mode rpc` directly, not through `sbox` or agentpane's server.
The question was whether a fork, which Pi carries out inside the process that holds the parent, keeps a level chosen by `set_thinking_level` when that process was spawned with a `--model` whose suffix names another, since agentpane spawns a fresh Pi session with its model string whole ("Model refs" in `src/server/adapters/pi/protocol.ts`).

**How a turn's level was read.**
Every spawn also passed `--extension` naming a throwaway extension, also not kept, whose `before_provider_request` handler appended the request payload's `model` and `reasoning` fields to a file and returned nothing, leaving the request unchanged.
On this model `reasoning.effort` read `none` for `off`, and `low` or `high` for those levels.
The payload is the evidence; the thinking blocks are not, since a turn at `low` carried one and a turn at `high` did not.

**The sequence.**
Each run spawned `pi --mode rpc --model <model>`, sent `set_thinking_level`, prompted `Do not use any tools. Reply with exactly: ok` twice, forked with `fork` at one of the two entries `get_fork_messages` named, read `get_state` and `get_entries`, prompted once more, and exited; a bare `pi --mode rpc --session <forked file>` then read `get_state` once.
Every turn answered `ok`, for $0.00025 or less each.

**Suffixed, set to `off`, forked at the second prompt.**
Spawned with `--model openrouter/deepseek/deepseek-v4.1-flash:high`, `get_state` read `high`, and after `set_thinking_level` `off`, with one `thinking_level_changed` naming `off`, it read `off`.
Both turns asked for `reasoning.effort` `none`.
The `fork` response came with no events at all, and `get_state` then read the same model at `thinkingLevel: "high"`, on the moved-to session file.
`get_entries` read `model_change`, `thinking_level_change` `high`, `thinking_level_change` `off`, then the system message and the first turn's user and assistant messages: the branch still named `off` as its last level.
The turn after the fork asked for `reasoning.effort` `high`, carried a thinking block and 8 reasoning tokens, and after it `get_state` still read `high` while the forked file had grown by that turn's user and assistant messages alone.
The bare resume of the forked file read `off`: the turn that ran at `high` reloads labelled `off`.

**The same, set to `low`.**
With `low` chosen instead, the turns before the fork asked for `low`, `get_state` after the fork read `high`, the turn after it asked for `high`, the forked file's last level entry still named `low`, and the bare resume read `low`.

**Suffixed, forked at the first prompt.**
Forking at the first user message kept the `model_change`, both `thinking_level_change` entries and the system message, and nothing else; it behaved as the fork at the second did: `get_state` read `high`, the next turn asked for `high`, and the file's last level stayed `off`.

**Unsuffixed, the control.**
Spawned with `--model openrouter/deepseek/deepseek-v4.1-flash`, `get_state` read `max`, the rewritten per-model setting, which shows that file was read.
After `set_thinking_level` `off`, a fork at either prompt left `get_state` at `off`, the next turn asked for `none`, and a bare resume read `off`.
So it is the suffix that comes back, not the settings default.

**The source agrees.**
`fork` in `dist/core/agent-session-runtime.js` replaces the session through `createRuntime` (line 225 for a persisted session), and `createRuntime` in `dist/main.js` hands `createAgentSessionFromServices` the options `buildSessionOptions` parsed from the process's command line (lines 662 and 663), which take a `--model` suffix as `thinkingLevel` (line 377).
`createAgentSession` in `dist/core/sdk.js` takes an explicit `thinkingLevel` over the branch's recorded one (line 116) and, for a session with messages, appends a `thinking_level_change` only when the branch has none (line 263).
`createRuntime` then calls `setThinkingLevel` with the level already in force (line 672), which appends nothing, as in OW-lehita's section above.
The same `createRuntime` takes `options.model` over the branch's model (`sdk.js` line 85), so by that reading a fork also puts the spawn's `--model` back over a model `set_model` chose; OW-sinoha's section, below, ran that and found it so.

**What agentpane makes of it.**
The adapter re-sends the chosen level after a fork whenever `get_state` answers another (`fork` in `src/server/adapters/pi/process.ts`), as it already did after `set_model`, and `src/server/adapters/pi/process.test.ts` pins it: a session spawned with the suffix and set to `off` sends `set_thinking_level` `off` again when the fork's `get_state` reads `high`.
Pi records that re-sent level, since it changes the level in force, so the file names what the next turn runs at.
A session whose level was never chosen runs at the suffix's level, which is also the level its file recorded first, so it has nothing to re-send.

**Not established.**
The adapter's re-send was not run live; it rests on the unit test and on `set_thinking_level` having been measured to take effect and be recorded (OW-ruzuhu's section).
Nothing here went through `sbox`, agentpane's server, the browser or Emacs.

## A Pi fork puts the spawn's `--model` back over a model `set_model` chose, unrecorded (OW-sinoha)

Run on the home server 2026-09-24, **`pi 0.87.1`**, from the `card/OW-sinoha` worktree cut at `7e46543`.
Re-measured on `pi 1.2.0` on 2026-10-14, and it held: see "Pi's fork, resume and model-restore facts re-measured on `pi 1.2.0` (OW-vijine)", at the end of this file.
The method was OW-dojebo's, above: `PI_CODING_AGENT_DIR` pointed at a throwaway directory under `/var/tmp` holding copies of `auth.json`, `models-store.json` and `settings.json`, a throwaway workspace beside it, a throwaway Python driver speaking LF-framed JSON to `pi --mode rpc` directly, and on every spawn `--extension` naming a throwaway `before_provider_request` handler that appended the request payload's `model` and `reasoning` fields to a file; none of them kept.
`settings.json` was copied unchanged, so it named `openrouter/deepseek/deepseek-v4.1-flash` as the default and `high` in `modelThinkingLevels` for it.
The owner's `~/.pi/agent/settings.json` read `ec0098ff...` before and after, and the directories were removed.
The question was whether a fork, which Pi carries out inside the process that holds the parent, keeps a model chosen by `set_model` when that process was spawned with a `--model` naming another, since agentpane spawns a fresh Pi session with `--model` and D23's gate lets its model change before the first prompt.
OW-dojebo's section read the answer at the source, `options.model` taken over the branch's model, and did not run it.

**The roles, reversed to keep every turn on the pin.**
AGENTS.md pins every Pi turn to `openrouter/deepseek/deepseek-v4.1-flash`, so the pinned model was the one chosen, and the spawn named another: `--model openrouter/google/gemini-2.5-flash-lite`, which `get_state` resolved right after spawn at `thinkingLevel: "medium"`, `reasoning: true`.
No turn ran on it.
Five turns ran in all, every one on the pinned model, each answering `ok` for $0.00026 or less, and no process wrote anything to stderr.

**Chosen, then forked: the spawn's model is back, and the file does not say so.**
Spawned as above, `set_model` to the pinned model left `get_state` naming it at `high`, the settings entry, and `set_thinking_level` `low` left it at `low`.
Two prompts of `Do not use any tools. Reply with exactly: ok` each asked for `model` `deepseek/deepseek-v4.1-flash` at `reasoning.effort` `low`.
`get_fork_messages` named both user entries, and `fork` at the second answered `cancelled: false` with no events at all.
`get_state` then read `openrouter/google/gemini-2.5-flash-lite`, the spawn's model, at `thinkingLevel: "low"`, on the moved-to session file, with `messageCount` 3.
`get_entries` read `model_change` naming the spawn's model, `thinking_level_change` `medium`, `model_change` naming the pinned model, `thinking_level_change` `high` and then `low`, the system message, and the first turn's user and assistant messages, the assistant naming the pinned model; the leaf was that assistant message.
So the forked file's last model is the chosen one, and nothing recorded the model now in force.
The turn after the fork was not sent, since it would have run off the pin.
A bare `pi --mode rpc --session <forked file>` read `get_state` once, with no prompt: the pinned model at `low`.
The chosen level survived the fork, as in OW-dojebo's unsuffixed control: it is only a suffix that comes back.

**The remedy's commands, run by hand.**
A second run took the same steps up to the fork, forked at the second prompt again, and read the same `get_state`: the spawn's model at `low`.
It then sent what the adapter now sends.
`set_model` back to the pinned model announced `thinking_level_changed` `high` and left `get_state` at the pinned model at `high`, so the settings entry reset the level, as in OW-ruzuhu's section.
`set_thinking_level` `low` announced `low` and left `get_state` at the pinned model at `low`.
`get_entries` read the kept branch followed by `model_change` naming the pinned model, `thinking_level_change` `high` and `thinking_level_change` `low`, with the leaf on the last.
The turn after that asked for `model` `deepseek/deepseek-v4.1-flash` at `reasoning.effort` `low`, and the forked file grew by its user and assistant messages, the assistant naming the pinned model.
A bare resume of that file read the pinned model at `low`, with the same entries plus that turn.

**What agentpane makes of it.**
The adapter remembers the model a `setModel` put in force, and after a fork whose `get_state` names another it sends that model again through `setModel`, which re-sends the chosen level itself because `set_model` resets it, and clears `unrestoredModel` (`fork` and `chosenModel` in `src/server/adapters/pi/process.ts`).
`src/server/adapters/pi/process.test.ts` pins it: a session spawned on one model, moved to the pinned one and set to `low`, sends `set_model` and then `set_thinking_level` `low` when the fork's `get_state` names the spawn's model, and ends on the pinned model at `low` with no `unrestoredModel`.
Before that change the adapter took the fork's `get_state` at its word, so a session header would have named the spawn's model while `unrestoredModel`, comparing it with the recorded one, named the chosen model; that was read from the code, not run.

**Not established.**
No turn ran on a snapped-back fork, so that it would have run on the spawn's model rests on `get_state`, and what its assistant message would record was not run.
Only the fork at the second user message was run, and only with an unsuffixed spawn; a suffixed spawn moved by `set_model` would by OW-dojebo's result put both the model and the suffix's level back, and that was not run.
The remedy was run as commands sent by hand, not through the adapter, and nothing here went through `sbox`, agentpane's server, the browser or Emacs.

## A Pi fork at the first message of a resumed session runs at the settings default when it keeps no message (OW-riyeku)

Run on the home server 2026-09-24, **`pi 0.87.1`**, from the `card/OW-riyeku` worktree cut at `fd329e6`.
Re-measured on `pi 1.2.0` on 2026-10-14, and it held: see "Pi's fork, resume and model-restore facts re-measured on `pi 1.2.0` (OW-vijine)", at the end of this file.
The method was OW-dojebo's, above: `PI_CODING_AGENT_DIR` pointed at a throwaway directory under `/var/tmp` holding copies of `auth.json`, `models-store.json` and `settings.json`, a throwaway workspace beside it, a throwaway Python driver speaking LF-framed JSON to `pi --mode rpc` directly and logging every stdout and stderr line, and on every spawn `--extension` naming a throwaway `before_provider_request` handler that appended the request payload's `model` and `reasoning` fields to a file.
They were left under `/var/tmp/ow-riyeku` and not committed.
The owner's `~/.pi/agent/settings.json` read `ec0098ff...` before and after.
The question was what model and level a fork at the first user message runs at in a process spawned `--session <file>` with no `--model`, the shape agentpane's resume spawn takes (OW-jamoyi), where the adapter has no model or level chosen in that process to re-send (OW-sinoha).
Read at the source, `createAgentSession` in `dist/core/sdk.js` restores the branch's model and level only when `buildSessionContext()` returns messages (lines 83 to 121), and otherwise takes the settings default through `findInitialModel`, then the per-model level or `defaultThinkingLevel`; whether the system message such a fork keeps (OW-dojebo's section) counts was left open.
Four turns ran in all, every one on `openrouter/deepseek/deepseek-v4.1-flash` at `reasoning.effort` `high`, each answering `ok` for $0.00025 or less, and no process wrote anything to stderr.

**The session.**
Spawned with `--model openrouter/deepseek/deepseek-v4.1-flash:high` under the unchanged settings copy, it ran two turns of `Do not use any tools. Reply with exactly: ok`.
The file read `session`, `model_change`, `thinking_level_change` `high`, a message with role `system`, then the two turns' user and assistant messages: eight lines.
The throwaway `settings.json` was then rewritten to `defaultModel` `google/gemini-2.5-flash-lite` under the same `defaultProvider` `openrouter`, with `defaultThinkingLevel` `low` and `modelThinkingLevels` emptied, and a fresh `pi --mode rpc` read that model at `low`.

**Written by `0.87.1`: the kept system message counts, and the fork restores both.**
A bare `pi --mode rpc --session <file>` read `get_state` as `openrouter/deepseek/deepseek-v4.1-flash` at `thinkingLevel: "high"`, `messageCount` 5.
`fork` at the first of the two entries `get_fork_messages` named answered `cancelled: false` with no events, and `get_state` then read the same model at `high`, `messageCount` 1, on the moved-to session file.
`get_entries` read `model_change`, `thinking_level_change` `high` and the system message, with the leaf on the system message, so that message is what `buildSessionContext` counted.
A second run on a copy took the same steps and sent one turn after the fork: it asked for `model` `deepseek/deepseek-v4.1-flash` at `reasoning.effort` `high`, and the forked file read the three kept entries followed by that turn's user and assistant messages, with no model or level entry added.

**Written without a system message: the settings default, and recorded.**
Pi records that system message only since `0.86.0`, whose CHANGELOG adds "transcript-backed mid-conversation system prompt and tool changes" (read, not run), and none of the nine session files in the owner's `~/.pi/agent/sessions`, all written 2026-09-14 to 2026-09-16, before that release, holds one.
A copy of the session with the system message removed and the first user message reparented onto the `thinking_level_change` resumed bare at the recorded model at `high`, `messageCount` 4.
`fork` at its first user message answered `cancelled: false` with no events, and `get_state` then read `openrouter/google/gemini-2.5-flash-lite` at `thinkingLevel: "low"`, `messageCount` 0: the settings default at the settings default level.
Unlike OW-sinoha's snap-back, this one is recorded: `get_entries` read the kept `model_change` and `thinking_level_change` `high`, then a new `model_change` naming the settings default and a `thinking_level_change` `low`, the leaf on the last, which are the entries `createAgentSession` appends for a session with no messages (line 269).
A copy of one of the owner's own session files, its branch holding a `thinking_level_change` `off` and two `model_change` entries ahead of its first user message, resumed at `openrouter/deepseek/deepseek-v4.1-flash` at `high`, `messageCount` 34, and forked at that message the same way: `gemini-2.5-flash-lite` at `low`, `messageCount` 0, and the same two entries appended.
No turn ran after either fork, since it would have run off the pin.
Neither forked file was on disk when its process exited, and nor was the one forked from the `0.87.1` file with no turn after it: as for a fresh session on `0.87.1` (OW-bohodu), nothing reached the disk before a reply, where on `1.2.0` the first user message writes it (OW-tigaye).

**The remedy's commands, run by hand.**
A third copy took the system-less steps up to the fork and read the same `get_state`.
`set_model` back to the recorded model succeeded and left `get_state` at that model at `low`, since no `modelThinkingLevels` entry named it, and `set_thinking_level` `high` announced `thinking_level_changed` `high` and left it at `high`.
`get_entries` read the four entries above followed by a `model_change` naming the recorded model and a `thinking_level_change` `high`.
The turn after that asked for `model` `deepseek/deepseek-v4.1-flash` at `reasoning.effort` `high`, and the forked file, now on disk, held those six entries, then a system message, then that turn's user and assistant messages.

**What agentpane makes of it.**
Before this change the adapter re-sent a model and level after a fork only when `setModel` or `setEffort` had chosen them in the same process, and a resume spawn chooses neither.
So a fork at the first message of a session written before `0.86.0` would have run at the settings default, labelled with it as if it were the parent's, with `unrestoredModel` null because the kept branch holds no message to compare; that was read from the code, not run.
Now `fork` in `src/server/adapters/pi/process.ts` notes the model and level in force before the fork, and when the fork's `get_state` answers `messageCount` 0, Pi's own condition for restoring nothing, it re-sends that model through `setModel` and then that level, the commands run by hand above.
`src/server/adapters/pi/process.test.ts` pins it: a resumed session at the pinned model at `high`, forked at its first user message to a `get_state` naming the settings default at `low` with `messageCount` 0, sends `set_model` for the pinned model and then `set_thinking_level` `high`, and ends on the pinned model at `high` with no `unrestoredModel`.
A fork that keeps a message still re-sends only what was chosen, since Pi restores the kept branch's own model and level.

**Not established.**
The system-less file was made by hand from one `0.87.1` wrote, and the owner's was copied, not driven through agentpane; which Pi version wrote the owner's files was not checked beyond their dates.
No turn ran on the fallback, so that it would run on the settings default rests on `get_state`.
The adapter's re-send was not run live; it rests on the unit test and on the same commands sent by hand above.
A fork at the first message through a spawn with `--model` was not run; by the source, that model and any suffix's level are taken there, which are the parent's unless `set_model` or `set_thinking_level` chose others, the cases OW-sinoha's and OW-dojebo's sections ran.
Nothing here went through `sbox`, agentpane's server, the browser or Emacs.

## Which Codex history loads draw the full-history deprecation, and what replaces them (OW-kelene)

Run on the home server 2026-09-24, **`codex-cli 0.156.0`**, from the `card/OW-kelene` worktree cut at `27e871c`.
The CLI half was measured by `resources/probes/codex_history_paging_probe.py`, which runs every call under test in a fresh `codex app-server` so that a notice sent once per process could not hide behind an earlier call.
It ran in a temporary `CODEX_HOME` holding copies of `auth.json` and `config.toml`, removed on exit, with two turns on `gpt-5.6-luna`: one reply, and one that ran `echo two` so a `commandExecution` item was in the comparison.
Four stored rollouts were copied in from the home server's `~/.codex/sessions`, read-only: two written by `codex-cli 0.150.1` with `history_mode: "legacy"` (6 and 3 turns), and two with `history_mode: "paginated"`, one written by 0.147.0 holding a `contextCompaction` and one by 0.156.0 (2 and 3 turns).
Of the home server's 119 rollouts that day, the 32 `legacy` ones were all written by 0.150.1; every other version, 0.147.0 included, wrote `paginated`.

**The notice.**
It arrived as a notification naming no thread, `{"method": "deprecationNotice", "params": {"summary": "...", "details": null}}`, just before the response to the call that drew it.
The summary read "Full-history hydration is deprecated for paginated threads; omit `includeTurns` or set it to `false`, then page with `thread/turns/list` and `thread/items/list`." for `thread/read`, and "...; use `excludeTurns: true`, then page with ..." for `thread/resume` and `thread/fork`.
Two `thread/read {includeTurns: true}` calls in one process drew two notices: it is sent per call, not once per process.

**Which calls drew it.**
For each `paginated` thread, exactly three: `thread/read` with `includeTurns: true`, `thread/resume` without `excludeTurns`, and `thread/fork` without `excludeTurns`.
`thread/read` with `includeTurns` absent or `false`, `thread/resume` and `thread/fork` with `excludeTurns: true`, `thread/turns/list` and `thread/items/list` drew nothing.
No call on either `legacy` thread drew it, full-history loads included.
So agentpane drew it three ways: `listForkPoints()`'s `thread/read`, every reattach's `thread/resume` including a fork's borrower's, and `fork()`'s `thread/fork`.

**History modes.**
`thread/start` answered `historyMode: "paginated"`, and so did both forks of that thread.
The two 0.150.1 rollouts read as `legacy`, and their forks were `legacy` too.
The five recorded fixtures under `resources/fixtures/codex/` that carry a thread, all started `ephemeral: true` by `codex-cli` 0.147.0 to 0.153.4, answered `legacy`.

**What pages the same turns.**
`thread/turns/list` with `sortDirection: "asc"`, paged at `limit: 2` so that every thread took more than one page but the two-turn ones, answered the same turn ids in the same order as `thread/read {includeTurns: true}` for all five threads, both modes.
At `itemsView: "full"` every turn's items and every other field of the turn were identical to the full-history read's.
At the default `summary` they were not: the two-turn fresh thread's tool turn, `userMessage, reasoning, agentMessage, commandExecution, reasoning, agentMessage`, came back as `userMessage, agentMessage`, and the compacted turn lost its `contextCompaction`; at `notLoaded` every turn came back with no items.
`thread/items/list` regrouped by `turnId` matched for the `paginated` threads, but answered a `legacy` one with `-32601 thread/items/list is not supported yet`.
`thread/resume {excludeTurns: true}` answered `turnsBackwardsCursor` and `itemsBackwardsCursor` for a `paginated` thread and null for both on a `legacy` one.
So one path serves both modes: `thread/turns/list` at `itemsView: "full"`, and no branch on `historyMode`.

**A copying artifact, not a CLI fact.**
The two copied `paginated` rollouts answered `thread/read {includeTurns: true}`, `thread/turns/list` and `thread/items/list` with zero turns in the processes that ran before any `thread/resume` of them, and with all their turns once one had.
Their history evidently needs an index a resume builds, which the copy did not carry, and the thread `thread/start` created in the same home, never copied, answered every call in full from the first.
agentpane always resumes before it reads, so nothing depends on this.

**`initialTurnsPage` is experimental.**
`ThreadResumeInitialTurnsPageParams` and `TurnsPage` sit in the vendored bindings with nothing referencing them; `codex app-server generate-ts --experimental` puts them on `ThreadResumeParams.initialTurnsPage` and `ThreadResumeResponse.initialTurnsPage`.
A `thread/resume` naming it after an `initialize` with `capabilities: null` was refused with `-32600 thread/resume.initialTurnsPage requires experimentalApi capability`, and after one with `experimentalApi: true` answered the page.
agentpane does not opt into the experimental API, so it pages with a separate `thread/turns/list`.

**What the adapter makes of it.**
`CodexAdapter` sends `excludeTurns: true` on every `thread/resume` and `thread/fork`, and reads a thread's turns with `thread/turns/list`, oldest first at `itemsView: "full"`, following `nextCursor` to the last page, for a reattach's repaint, a borrower's repaint and `listForkPoints()` alike (`readTurns` in `src/server/adapters/codex/adapter.ts`).
`src/server/adapters/codex/adapter.test.ts` pins, for a `paginated` and a `legacy` thread each, that nothing the adapter writes asks for a whole history, that no notice arrives from a fake that sends this one when 0.156.0 did, and that the reattach paints the transcript a whole-history hydrate painted, with the same fork points at the same indices.
Against the adapter before the change those cases failed on the `thread/resume` without `excludeTurns` and the `thread/read` with `includeTurns`; with the change, cutting `readTurns` to one page or asking for `summary` failed them again, and dropping `excludeTurns` from the borrower's resume failed its own case.

**Through agentpane, before and after.**
`resources/probes/agentpane_codex_history_live.ts` drives the real `CodexAdapterFactory` with its production spawner, `direnv exec <workspace> sbox -- codex app-server`, from the checkout its `--root` names, in a temporary `CODEX_HOME` under `/tmp` with copies of `auth.json` and `config.toml` and a throwaway git workspace, both removed afterwards.
It started a thread from the worktree and drove two turns on `gpt-5.6-luna`, then reattached it in a fresh adapter, listed its fork points, forked at the second and started the fork's borrower.
A first attempt spent one more turn on a thread of its own before the driver submitted into it too early; that thread was not used.
From the worktree, after the change: the reattach painted `user, assistant, user, assistant`, the fork points were the two turns at indices 0 and 2, the fork painted `user, assistant`, and no adapter heard any notice.
The same thread, reattached and forked from the main checkout at `27e871c`, before the change: the same roles, the same two fork points at the same indices, the same fork transcript, and five `deprecationNotice`s — the reattach heard its own resume's, `listForkPoints`' `thread/read`'s, `fork()`'s `thread/fork`'s and the borrower's resume's, and the borrower heard its own.
A copied 0.150.1 `legacy` rollout, three turns, reattached and forked with no model turn from each checkout, painted the same twelve messages and the same three fork points at indices 0, 4 and 6 from both, and neither heard a notice.

**Not established.**
Nothing here went through agentpane's HTTP server, the browser or Emacs; the session layer between them and the adapter was not changed.
The comparison through agentpane is of roles and fork points, not of message content; content equality is what the unit tests assert.
A reattach to a thread whose turn is still running, which only the borrowed re-attach of OW-voyezi reaches, now has a window between the resume's answer and the last page in which live notifications apply to a reducer that the hydrate then resets; it was not exercised.
`thread/turns/list`'s default page size was not read, since the adapter names none and follows every cursor.

## A Codex turn started with `toolOutput` opens with a `functionCallOutput` item (OW-vevizo)

Run on the home server 2026-09-24, **`codex-cli 0.156.0`**, on `gpt-5.6-luna`, from the `card/OW-vevizo` worktree cut at `e380fb4`.
The question was whether the `functionCallOutput` variant the 0.156.0 bindings added to `ThreadItem` ever arrives on the wire, and in what shape.
The bindings name one way in: `TurnStartParams.toolOutput`, a `TurnToolOutput` of `{name, namespace, output}` whose `output` is the same `FunctionCallOutputBody` the item carries.
The harness was a throwaway Python script, not kept, driving a bare `codex app-server` in a temporary `CODEX_HOME` under `/var/tmp` holding copies of `auth.json` and `config.toml`, with a `git init` work directory, both removed afterwards.
It sent `initialize`, a `thread/start` naming the model, and two `turn/start`s naming it again.

**`toolOutput` must come without input.**
A first run sent each `toolOutput` alongside a one-line text `input` and was refused, `-32600` with the message `` `toolOutput` cannot be combined with nonempty `input` ``, so no turn ran; a `thread/turns/list` afterwards was refused too, because the thread was "not materialized yet".

**With `input: []`, the turn's first item is the output.**
A second run sent `toolOutput: {name: "probe_tool", namespace: null, output: "<text>"}` and then `{name: "probe_tool", namespace: "probe_ns", output: [{type: "input_text", ...}, {type: "input_image", image_url: "data:image/png;base64,..."}]}`, each with an empty `input`.
Each `turn/start` answered a turn at `inProgress`, and after `turn/started` the turn's first items were an `item/started` and an `item/completed` for `functionCallOutput`, stamped the same millisecond and each carrying the whole item: `{type, id, name, namespace, output}`, the `output` exactly as sent, string or list, and the `id` prefixed `fco_`.
By `emittedAtMs` it arrived 1655 ms after `turn/started` on the first turn and 37 ms after it on the second.
There were no deltas for it and no call item in front of it.
Each turn then ran as an ordinary reply: an empty `reasoning` item, an `agentMessage`, `thread/tokenUsage/updated` and `turn/completed` at `status: "completed"`.
`turn/completed`'s `summary` view listed the `agentMessage` alone; `thread/turns/list` at `itemsView: "full"` listed `functionCallOutput, reasoning, agentMessage` for both turns, the item as it had streamed.

**On disk.**
The rollout stored each as a `response_item` of `type: "function_call_output"` carrying `id`, `name`, `namespace` (absent when null) and `output`, and **no `call_id`**, followed by an `event_msg` `item_completed` whose item is `type: "FunctionCallOutput"`.

**What the adapter makes of it.**
`mapItem` in `src/server/adapters/codex/mapping.ts` draws it as a tool pair named `namespace__name` or `name`, with empty arguments and a result that is never an error; `src/server/adapters/codex/reducer.test.ts` drives both captured shapes through `item/started` and `item/completed`.

**Not established.**
Nothing here went through agentpane's server, the browser or Emacs, and agentpane itself never sends `toolOutput`, so the item reaches a session only from a thread another client drove.
Whether Codex emits the item any other way -- for a function call the model makes, say -- was not probed; the turns that ran here made none.
Read from the code, not run: the session preview's reader in `src/server/sessions/codex.ts` returns nothing for a `function_call_output` without a `call_id`, so the preview drops this record.

## What each backend says while a live session's history is read back (OW-dutute)

Run on the home server 2026-09-24 by `python3 resources/probes/hydrate_window_probe.py --backend codex` and `--backend pi`, one invocation each, both exiting 0: `codex-cli 0.156.0` on `gpt-5.6-luna`, and `pi 0.87.1` spawned with `--model openrouter/deepseek/deepseek-v4.1-flash:high`, whose `get_state` named provider `openrouter`, model `deepseek/deepseek-v4.1-flash`, at `thinkingLevel: "high"`.
Re-measured on `pi 1.2.0` on 2026-10-14, and its Pi half held, three times: see "Pi's fork, resume and model-restore facts re-measured on `pi 1.2.0` (OW-vijine)", at the end of this file.
Neither went through agentpane: each drives its CLI directly, in a throwaway state home and workspace, and records every line in wire order.
D24's "Hydrate" paragraph makes every hydrate of a live session a merge, and what the backend sends between the request for the history and its answer decides that merge's shape, so the window was measured before either merge was written.
The JSON each run printed was kept only in `/tmp`, so what is below is the whole of the record.

**Codex: a turn listed mid-stream leaves out the item still streaming.**
The probe started a turn asking for the numbers 1 through 400 and waited for its `agentMessage`'s `item/started` and forty `item/agentMessage/delta`s.
It then sent, on the same connection, what `CodexAdapter.startBorrowed` sends on a re-attach: `thread/resume` with `excludeTurns: true`, then `thread/turns/list` at `itemsView: "full"`, `sortDirection: "asc"`.
The resume went out at 41 deltas and was answered at 43; the only lines between request and answer were those two deltas, so the resume replayed no `turn/started` and no `item/started`.
The listing went out and was answered with no line between, at 43 deltas and 56 streamed characters.
It named one turn, `status: "inProgress"`, with two items: the `userMessage` and a completed `reasoning` item.
The `agentMessage` those 43 deltas belonged to was not listed at all, so no partial text of it was either.
After `turn/completed` (`status: "completed"`) the same listing named the same turn with that `agentMessage` as its third item, 1491 characters, equal to all the deltas the wire carried.
So for an item that started before an attach, as of this version, nothing but its deltas carries its text until `item/completed`, and the listing held none of that item's deltas, so opening a slot at the first delta applied nothing twice here.
That was one sample of one item kind, an `agentMessage`; OW-dirazu's section below took the other kinds.
That is the fix `CodexReducer.applyDelta` made (OW-zudase), the head of the text streamed before the attach showing only once `item/completed` replaced the slot, until ark3/agentpane#78 refused such a re-attach instead (D34).

**Pi: the abandoned turn ends before the `fork` response, and nothing follows it.**
The probe ran two short turns, then a third asking for the numbers 1 through 400, gated on forty `text_delta`s as OW-sededi's cell in `fork_probe.py` is, and forked at that third turn's own user message with the turn still streaming: 75 text deltas on the wire at the instant the request went out, `agent_settled` not yet seen.
It then sent `get_state` and `get_messages`, as `PiAdapter.fork` does.
Every line from the `fork` request to its response, in order: `message_update` `thinking_end`, `message_update` `text_end`, `message_end` for the assistant, `turn_end`, `agent_end`, `agent_settled`, then the `fork` response.
Between the `fork` response and the `get_messages` answer there was nothing but the `get_state` response, and nothing arrived in the three seconds after.
`get_messages` answered the rewound branch, a `system` message and the two short turns, with nothing of the third.
A second process then resumed the abandoned file with `--session`, and sent `get_state` then `get_messages`, as `PiAdapter.start` does on a resume: no line arrived before, between or in the three seconds after their responses, and `get_messages` answered 7 messages, the third turn's partial reply among them.
The Pi source read at 0.87.1 agrees: the RPC `fork` awaits `teardownCurrent`, which awaits `session.abort()` and its `waitForIdle`, and the rebind that follows drops the old session's event subscription before the response is written (`modes/rpc/rpc-mode.js` and `core/agent-session-runtime.js` in `@earendil-works/pi-coding-agent`).
So on Pi the window a merge would have to reconcile is empty on both paths, and `hydrateMessages`'s replace is already the truncating merge D24 asks for.
The test `process.test.ts` carries for it scripts `message_update`s into the window anyway and could not be shown red against the replace, since the replace drops them by construction; it was shown red instead against a union that kept the transcript's messages past Pi's answer, which let the parent's partial reply into the fork.

## What a Codex listing holds of a running turn, by item kind (OW-dirazu)

Run on the home server 2026-09-25 by `python3 resources/probes/hydrate_window_probe.py --backend codex --item <kind>`, one invocation per kind and a second for `reasoning` and `fileChange`, every one exiting 0: `codex-cli 0.156.0`, with `gpt-5.6-luna` named on `thread/start` and every `turn/start`, and the `sandbox: "danger-full-access"` and `approvalPolicy: "never"` `CodexAdapter` sends.
As in OW-dutute's run, each gated on the item kind streaming, then sent on the same connection what `CodexAdapter.startBorrowed` sends on a re-attach, `thread/resume` with `excludeTurns: true` and then `thread/turns/list` at `itemsView: "full"`, and compared what the listing held of the item with what its deltas had carried.
The JSON each run printed was kept only in `/tmp`, so what is below is the whole of the record.

**Every item still streaming was left out of the listing.**

- `agentMessage`, the OW-dutute sample again: listed at 42 deltas, 54 characters; the running turn was `inProgress` with its `userMessage` and a completed `reasoning`, and the `agentMessage` was not listed.
  After `turn/completed` it was, at 1491 characters, all 312 deltas.
- `reasoning`, on a `turn/start` carrying `effort: "high"` and `summary: "detailed"`, which agentpane does not send: its summary arrived one whole part per `item/reasoning/summaryTextDelta`, 44 and then 61 characters.
  Listed at the first part, with the item not yet completed, the running turn held only its `userMessage` and the `reasoning` was not listed.
  In the first run the item completed between the gate and the listing, and was listed with both its parts exactly as they had streamed.
  In the runs that sent no `summary`, no reasoning delta arrived and every listed `reasoning` had empty `summary` and `content`, as in every fixture.
- `commandExecution`, a shell loop echoing sixty lines a quarter-second apart: listed at 5 `item/commandExecution/outputDelta`s, 35 characters, it was not listed; the turn held its `userMessage`, a `reasoning` and an empty completed `agentMessage`.
  After the turn it was listed `completed` with 464 characters of output, all 59 deltas.
- `plan`, only on a connection that set `initialize`'s `capabilities.experimentalApi` and a `turn/start` naming `collaborationMode` `plan`, neither of which agentpane sends: listed at 42 `item/plan/delta`s, 177 characters, it was not listed, while two completed `commandExecution`s the same turn ran were.
  After the turn it was listed at 13977 characters, all 3072 deltas.
- `fileChange` could not be caught streaming.
  In both runs, the second gated on `item/started` alone at a 20ms poll, the item's `item/completed` was already on the wire when the probe first looked, and neither run sent an `item/fileChange/patchUpdated`; the listing held it `completed`.
- A compaction, started with `thread/compact/start` after a turn: gated on the `contextCompaction` `item/started`, the listing named the earlier turn `completed` and the compaction's turn `inProgress` with no items at all.
  After it finished, that turn was listed with the `contextCompaction` item alone, and no `userMessage`.

So, in these eight samples, an item was listed only once it was complete, and a listed item that had streamed held exactly what its deltas had carried.
No listing held a partial item, so whether a page and the stream could both carry one delta was not observed either way.
No line arrived between a listing's request and its answer in any run.
Between the `thread/resume` request and its answer nothing arrived either, save once a `thread/tokenUsage/updated`, an `account/rateLimits/updated` and a `turn/diff/updated`, so the resume replayed no `turn/started` or `item/started`.
Every user turn listed `inProgress` held its `userMessage`; only the compaction's turn held none.

**`thread/resume` on the live app-server read the thread `active`.**
In all eight, `thread.status` in the resume's answer was `{"type": "active", "activeFlags": []}`, compaction included.
It named no turn; the listing's `inProgress` turn is the only place the running turn's id was given.

**A turn whose app-server died is listed `interrupted`.**
`--item orphan` killed the app-server at 41 deltas and had a fresh one, on the same `CODEX_HOME`, `initialize`, `thread/resume` and list the thread, as `CodexAdapter.start` does on a cold resume.
The resume read `thread.status` `{"type": "idle"}`, and the listing named the turn `interrupted` with its `userMessage` and a `reasoning`; nothing named it `inProgress`.

## jsonrpc.el runs an async reply after later notifications (OW-mofuho)

Measured on the home server 2026-09-25, Emacs 31.1 in `--batch` with its bundled `jsonrpc.el` 1.0.29, Python 3.14.7.

**A reply to an asynchronous request that arrives while a synchronous request is outstanding runs after notifications written after it.**
This is the same "anxious continuation" OW-bonode met on the same version (the section above, "The Emacs helper connection: a nested request stalls"), seen from the other side: there the parked reply belonged to the outer synchronous call, here it belongs to an asynchronous one.
`jsonrpc-connection-receive` finds `jsonrpc--scontrol` headed by the synchronous request's id and pushes the asynchronous reply onto that entry, and `jsonrpc--continue` runs it with `run-at-time 0` only once the synchronous request has returned, while a notification that arrives meanwhile is dispatched at once.
A fake helper answered an asynchronous `sessions/attach`, then sent a `session/snapshot` notification, then after 0.2s answered a synchronous `models/list` that Emacs had sent after the attach.
The notification dispatcher and the attach's `:success-fn` each pushed onto one log, and the synchronous call pushed `sync-returned` when it returned.
The log read, in order:

```
((notification session/snapshot) sync-returned (attach-reply "h1"))
```

So the snapshot was handled before the attach's reply though the helper wrote it after, and agentpane-mode cannot take a handle from an attach reply in time for the notifications that follow it whenever one of its synchronous requests (`agentpane--read-model`'s `models/list`, `agentpane-new-session`'s `sessions/create`, `agentpane--attach-now`) is outstanding.
That is why the first snapshot of an attach answered under another ref carries `askedFor`, the ref the attach asked for, and `agentpane--notified-buffer` binds the buffer that asked by it (`sessions/attach` in `src/emacs/helper.ts`); since OW-rebawa every snapshot that answers an attach carries it, whatever ref it names and whatever else holds the handle, where until then only one answered under another ref did, and only for the first attachment of the session's handle, and no attach reply binds a buffer at all; the ert tests `agentpane-test-attach-answered-under-a-new-ref-*` and `agentpane-test-attach-under-a-new-ref-*` cover both orders and a reply that never succeeds.
Since OW-wukako the tag is the attach's `token`, which agentpane-mode mints for each attach, in place of the ref it asked for, which two attaches of one ref shared.

To re-run, write the two files below to `/tmp/jsonrpc-order/` and run `emacs --batch -l /tmp/jsonrpc-order/drive.el`.

`/tmp/jsonrpc-order/fake.py`:

```python
import sys, json, time
def read():
    h = b""
    while not h.endswith(b"\r\n\r\n"):
        c = sys.stdin.buffer.read(1)
        if not c: sys.exit(0)
        h += c
    n = int([l for l in h.split(b"\r\n") if l.startswith(b"Content-Length")][0].split(b":")[1])
    return json.loads(sys.stdin.buffer.read(n))
def send(m):
    b = json.dumps(m).encode()
    sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(b) + b); sys.stdout.buffer.flush()
a = read(); b = read()  # async attach, then sync models/list
send({"jsonrpc":"2.0","id":a["id"],"result":{"handle":"h1"}})
send({"jsonrpc":"2.0","method":"session/snapshot","params":{"handle":"h1"}})
time.sleep(0.2)
send({"jsonrpc":"2.0","id":b["id"],"result":[]})
time.sleep(1)
```

`/tmp/jsonrpc-order/drive.el`:

```elisp
(require 'jsonrpc)
(defvar log nil)
(let* ((proc (make-process :name "fake" :command '("python3" "/tmp/jsonrpc-order/fake.py") :connection-type 'pipe :coding 'utf-8-emacs-unix :noquery t :stderr (get-buffer-create "*err*")))
       (conn (jsonrpc-process-connection :process proc
               :notification-dispatcher (lambda (_c m _p) (push (list 'notification m) log)))))
  (jsonrpc-async-request conn 'sessions/attach '(:session 1)
                         :success-fn (lambda (r) (push (list 'attach-reply (plist-get r :handle)) log)))
  (jsonrpc-request conn 'models/list '(:backend "pi"))
  (push 'sync-returned log)
  (sit-for 0.5)
  (princ (format "%S\n" (reverse log))))
```

## The Emacs helper's timer sends a streaming node at most once per 250 ms (OW-jeruye)

Measured on the home server 2026-09-25, `claude 2.1.280` with the session created at model `haiku`, `bun 1.4.0`, Python 3.14.7, the helper at cf064e1.
A Python driver started the server from the worktree with `PORT=4291 bun run src/server/index.ts`, since the default port was taken, and `bun run src/emacs/main.ts http://127.0.0.1:4291` on pipes beside it, and timestamped every frame the helper wrote as it read it.
Beside the helper it held its own `GET /api/events` open, to count the upserts the server broadcast for the same turn.
It slept 2.5s for the helper's renderer to load, then sent `sessions/create` with `{ "backend": "claude", "model": "haiku" }` and a scratch directory under `/tmp` as `cwd`, `sessions/attach` for the ref that answered, and, a second later, `sessions/prompt` asking for about 400 words of plain prose.
Once a `session/status` or `session/snapshot` under the handle had reported streaming and then not, it waited 1.5s, sent `sessions/close`, closed the helper's stdin and terminated the server by its pid; the helper exited with code 0 and the process table held none of the run's processes afterwards.
The scratch directory held a `.sandbox-workspace` marker: without one, the Claude process the server spawns through `sbox` exited with `Could not detect workspace` and the attach failed with a 500.

**The server broadcast 267 upserts for the turn; the helper sent 29 `session/node`s.**
266 of those upserts were for the reply at index 1, over 7.75s, a median of 26.2ms apart.
The helper sent that node 28 times, over 7.5s, about 3.7 a second, and the user turn at index 0 once.
The reply's last node carried 440 words of text.

**No two timer-driven sends of the node were closer than 250ms.**
Between the 28 sends of index 1, measured where the driver read them, the smallest gap was 228.0ms, the median 263.9ms and the largest 554.1ms.
Any other write the helper makes sends what it holds first, so a node can go out less than 250ms after its last send.
The 228.0ms gap is the last send, forced out by the `session/snapshot` that ended streaming and read at the same millisecond as it; every other gap was at least 256.9ms.
Nothing else the helper wrote came between the first and last of those sends.

## A timer a jsonrpc.el notification handler starts runs after the rest of its chunk (OW-tujezi)

Measured on the home server 2026-09-25, Emacs 31.1 in `--batch` with its bundled `jsonrpc.el` 1.0.29.

**A `run-at-time 0` timer started from the handler of the first of six notifications written at once ran after all six had been handled.**
That is what lets agentpane-mode record each `session/node` and draw the recorded nodes once, from a timer the first of a backlog starts, rather than drawing every node as it arrives (`agentpane--record` in `emacs/agentpane.el`).
Two things make that order, each confirmed by a batch run of its own beside the source.
First, `jsonrpc--process-filter` pushes each message it parses onto `jsonrpc-mqueue`, newest first, then pops them in that order and activates one timer for each, all set to one `current-time`; `timer--activate` puts a timer ahead of the timers whose time equals its own, so the last activated, the oldest message's, runs first and the handlers run in message order.
Four numbers pushed and popped that way activated as `(4 3 2 1)` and ran as `(1 2 3 4)`.
Second, the draw timer runs after the chunk's handlers not because its time is later: a timer activated during a pass of ripe timers waits for the next pass, whatever its time, as it would if each pass ran over a copy of `timer-list`; the C source is not on the home server, so that is inferred from this run, not read.
Of two ripe timers `a` and `b`, `a` activated one timer set 15s before `b`'s time and started one with `run-at-time 0`, and the log read `(a b c-earlier d-run-at-time-0)` (`/tmp/jsonrpc-timers/pass.el` below).
Between the passes redisplay and a pending input event can run, so a command can find a chunk's trailing nodes not yet drawn, the state it would find had they arrived a moment later; that is read, not measured.
The whole of it ran as one: a `sh -c` process wrote six framed notifications from one file with `cat`, and advice on `jsonrpc--process-filter` counted one call for the 432 bytes.
The notification dispatcher pushed each one's number onto a log, and the first one's also started a `run-at-time 0` timer that pushed `flush`.
The log read, in order:

```
(1 2 3 4 5 6 flush)
```

This run did not cover a backlog that reaches Emacs across several process-filter calls, as one larger than a read of the pipe does.
From the source, a draw timer started under one read is ripe before the handlers of any later read, whose timers take a later time, so such a backlog is drawn once for each read that holds a node, not once for the whole backlog.

To re-run, write the file below to `/tmp/jsonrpc-timers/drive.el` and run `emacs --batch -l /tmp/jsonrpc-timers/drive.el`.

```elisp
(require 'jsonrpc)
(defvar filter-calls 0)
(advice-add 'jsonrpc--process-filter :before (lambda (&rest _) (setq filter-calls (1+ filter-calls))))
(defvar log nil)
(defvar scheduled nil)
(defun frame (n)
  (let ((body (format "{\"jsonrpc\":\"2.0\",\"method\":\"note\",\"params\":{\"n\":%d}}" n)))
    (format "Content-Length: %d\r\n\r\n%s" (length body) body)))
(let* ((payload (mapconcat #'frame (number-sequence 1 6) ""))
       (file (make-temp-file "burst" nil nil payload))
       (proc (make-process :name "burst" :command (list "sh" "-c" (format "cat %s; sleep 3" file))
                           :connection-type 'pipe :noquery t))
       (conn (make-instance 'jsonrpc-process-connection :name "burst" :process proc
                            :notification-dispatcher
                            (lambda (_c _m params)
                              (push (plist-get params :n) log)
                              (unless scheduled
                                (setq scheduled t)
                                (run-at-time 0 nil (lambda () (push 'flush log))))))))
  (ignore conn)
  (let ((deadline (+ (float-time) 2)))
    (while (and (< (length log) 7) (< (float-time) deadline))
      (accept-process-output nil 0.05)))
  (message "order: %S" (reverse log))
  (message "filter calls: %d for %d bytes" filter-calls (length payload))
  (delete-process proc))
```

`/tmp/jsonrpc-timers/pass.el`, run with `emacs --batch -l /tmp/jsonrpc-timers/pass.el`:

```elisp
;;; -*- lexical-binding: t; -*-
(defvar log nil)
(let* ((past (time-subtract (current-time) 10))
       (earlier (time-subtract past 5))
       (mk (lambda (time fn) (let ((timer (timer-create)))
                               (timer-set-time timer time)
                               (timer-set-function timer fn)
                               (timer-activate timer)))))
  (funcall mk past (lambda ()
                     (push 'a log)
                     (funcall mk earlier (lambda () (push 'c-earlier log)))
                     (run-at-time 0 nil (lambda () (push 'd-run-at-time-0 log)))))
  (funcall mk (time-add past 1) (lambda () (push 'b log)))
  (dotimes (_ 5) (accept-process-output nil 0.02))
  (message "order: %S" (reverse log)))
```

## A prompt to an attached Claude Code session draws no snapshot (OW-yirosu)

Measured on the home server 2026-09-25, `claude --version` answering `2.1.280 (Claude Code)`, with the session created at model `haiku`, `bun 1.4.0`.
`resources/probes/agentpane_prompt_events_live.ts` ran twice: once with `--root` at a `git archive` of `1d964cf`, the base the change was cut from, and once at the `card/OW-yirosu` worktree holding 1c9f41b.
Each run started that checkout's server with `PORT=<free port> bun run src/server/index.ts`, read `/api/events` as raw SSE, created a Claude session in a `git init`ed scratch directory under `/var/tmp`, attached it with `GET`, waited for the attach's snapshot, and sent two one-word prompts 20s apart, each once the turn before had ended.
It then closed the session with `DELETE` and sent the server `SIGTERM` by its pid; no process of either run was left afterwards.

**Before, each prompt drew three snapshots.**
The second prompt, seconds from the probe's start, one line per event, the reply's eight upserts collapsed:

```
 21.47  prompt sent: "Reply with exactly one word: two"
 21.47  prompt answered 202
 21.47  snapshot  messages=2 isStreaming=false error=null
 21.47  upsert    index=2 role=user
 21.47  status    isStreaming=true compaction=null
 21.47  sessions-changed
 21.47  snapshot  messages=3 isStreaming=true error=null
 22.65  upsert    index=3 role=assistant  (x8)
 23.09  snapshot  messages=4 isStreaming=false error=null
 23.09  sessions-changed
```

The first snapshot is the prompt route's attach of a session already attached, the second the Claude adapter's streaming flip after the user message's upsert, and the third the streaming flip at the turn's `result`.
The first prompt drew the same three, with `messages` 0, 1 and 2.
The `prompt answered 202` line lands anywhere among the events before the turn's reply, since the POST's answer and the stream are unordered (D2).

**After, none.**

```
 21.40  prompt sent: "Reply with exactly one word: two"
 21.40  upsert    index=2 role=user
 21.40  status    isStreaming=true compaction=null
 21.40  sessions-changed
 21.40  prompt answered 202
 21.99  upsert    index=3 role=assistant  (x8)
 22.41  status    isStreaming=false compaction=null
 22.41  sessions-changed
```

The first prompt read the same, with one more `sessions-changed` ahead of its upsert, the virtual session's first prompt (D9), and a second `status isStreaming=true` 0.26s after its first, the model the CLI's `init` named; the before run had both too.
The `sessions-changed` at each turn boundary, which keeps the list's `updatedAt` order moving (OW-furinu), fired at both ends in both runs.
The only snapshot either run of the change sent was the attach's.

## What the picker's unfiltered listing costs (OW-wazipa)

Measured on the home server 2026-09-27, Emacs 31.1 with its bundled `jsonrpc.el` 1.0.29, `bun 1.4.0`, the server and helper at 12ca32f, against the machine's real session stores with `claude 2.1.283`, `codex-cli 0.157.1` and `pi 0.87.1` installed.
The server was started from the worktree with `PORT=4999 bun run src/server/index.ts`, since nothing was listening there, and stopped afterwards with `SIGTERM` to its pid; nothing was attached, prompted or created, so the listing only read the stores.

**`GET /api/sessions` with no `cwd` answered 369 sessions in 115,948 bytes: 241 Claude Code, 119 Codex, 9 Pi, across 21 working directories.**
`curl` timed it at 0.336s cold and 0.205s to 0.222s over the next five.
Filtered with `?cwd=` to the main checkout, which held 300 of the 369, it answered 93,016 bytes in 0.194s to 0.229s: the server walks every session's file whatever the filter, so filtering saves the bytes and not the walk.

**Through the helper, Emacs spent about 0.8ms parsing the reply.**
A batch Emacs started the helper as `bun run src/emacs/main.ts http://127.0.0.1:4999` on a `jsonrpc-process-connection` and sent `sessions/list` with no params six times, with `:around` advice on `json-parse-buffer`, which `jsonrpc--json-read` calls with `:object-type 'plist :null-object nil :false-object :json-false`.
Over two such runs the first round trip, which started the helper, took 1450ms and 1545ms, of which parsing took 21.7ms in one and 0.76ms in the other; the next five of each took 207ms to 277ms, 0.78ms to 0.94ms of it parsing the 115,969-character message.
What `agentpane--refetch-sessions` does with the reply after, folding it into the finished-turn marks and filtering it to a picker's one row, took 0.24ms more, byte-compiled, with no session held.
So an unfiltered listing costs Emacs about a millisecond per picker per `sessions/changed`, two of which each turn sends, and the picker keeps asking for every session.

To re-run, start a server as above, then from the checkout root run `emacs --batch -l /tmp/listing-size/e2e.el` on the file below, and `curl -s -o /dev/null -H "Authorization: Bearer $(cat ~/.ssh/agentpane-token)" -w '%{size_download} %{time_total}\n' http://127.0.0.1:4999/api/sessions` for the server alone.
That route went with ark3/agentpane#55; the listing is `sessions/list` over the socket, which `resources/probes/agentpane_live_support.ts` speaks.

```elisp
;;; -*- lexical-binding: t; -*-
(require 'jsonrpc)
(defvar parse-time 0.0)
(advice-add 'json-parse-buffer :around
            (lambda (f &rest args)
              (let ((start (float-time)))
                (prog1 (apply f args)
                  (setq parse-time (+ parse-time (- (float-time) start)))))))
(let ((conn (make-instance 'jsonrpc-process-connection
                           :name "listing"
                           :process (lambda ()
                                      (make-process :name "listing helper"
                                                    :command '("bun" "run" "src/emacs/main.ts" "http://127.0.0.1:4999")
                                                    :connection-type 'pipe :noquery t
                                                    :stderr (get-buffer-create "*listing stderr*")))
                           :notification-dispatcher #'ignore)))
  (dotimes (i 6)
    (setq parse-time 0.0)
    (let* ((start (float-time))
           (result (jsonrpc-request conn 'sessions/list :jsonrpc-omit :timeout 30)))
      (message "round trip %d: %d sessions, %.0f ms, parsing %.2f ms"
               i (length result) (* 1e3 (- (float-time) start)) (* 1e3 parse-time))))
  (process-send-eof (jsonrpc--process conn))
  (jsonrpc-shutdown conn))
```

## A refused Claude Code `can_use_tool`, by deny and by error reply, reaches the model and the turn ends (OW-kihubu)

Measured on the home server 2026-09-29, `claude --version` answering `2.1.283 (Claude Code)`, on explicit `--model haiku`, which `init` resolved as `claude-haiku-4-5-20251001`.
The question was which reply the adapter may write to a `control_request` it did not send, since the only capture of one, `permission-request.jsonl` under `claude 2.1.238`, answered with an allow.

Each cell was a throwaway Python harness in a fresh `git init`ed directory under `/tmp` holding a one-line `notes.txt` reading `hello fixture`, spawning this, directly rather than through `sbox`, whose injected `bypassPermissions` would suppress the ask:

```
claude -p --model haiku --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-mode default --permission-prompt-tool stdio
```

It wrote one user message asking for an Edit of that line to `hello permission`, and, if refused, for no retry and the reason given.
Each cell answered the one `can_use_tool` that arrived, in the same shape the 2.1.238 capture shows, at once and with the request's own `request_id`, then read stdout until `result` and closed stdin.
The error cell ran twice, the second time only to log the `result` fields the first run's output cut off; both read the same.

**(a) The error reply**, `{"type":"control_response","response":{"subtype":"error","request_id":…,"error":"agentpane declined this request (probe)"}}`, was taken.
Within 20ms the CLI wrote a user line whose `tool_result` had `is_error: true` and content `Tool permission request failed: Error: agentpane declined this request (probe)`, with `tool_result_meta` `[{"id":…,"non_execution_kind":"permission-rule"}]`.
The model's next message quoted the reason, and `result` followed with `subtype: "success"`, `is_error: false`, `num_turns: 3`, and the Edit listed in `permission_denials`.

**(b) The deny**, `{"type":"control_response","response":{"subtype":"success","request_id":…,"response":{"behavior":"deny","message":"agentpane declined this request (probe)"}}}`, was taken the same way.
The `tool_result` had `is_error: true` and content exactly the `message`, with no `Tool permission request failed: Error:` prefix, and the same `tool_result_meta`; the model quoted the reason, and `result` read as in (a), with the Edit in `permission_denials`.

In every run `notes.txt` still read `hello fixture`, exactly one `can_use_tool` arrived, the CLI wrote no `control_response` of its own, and the process exited 0 once stdin closed.
So both shapes are a "no" the model reads and the turn carries on from, and the deny reads more cleanly.
No other CLI-initiated subtype could be provoked, so the error reply was measured on `can_use_tool` alone.

## A request the helper's teardown aborts gets no reply, and only a refusal abandons a prompt's watch (OW-hiliti)

Measured on the home server 2026-09-29, Emacs 31.1 in `--batch` with jsonrpc.el 1.0.29, `bun 1.4.0`, on `card/OW-hiliti`.
Two probes, checked in under `resources/probes/` with how to run them in its `README.md`, send a prompt from a buffer attached under the handle `h1`, have a `session/status` under `h1` read streaming, so the prompt's turn-done watch reads `streamed`, and count the runs in which the helper's teardown then raised the turn-done indicator, which OW-zedawo says it must.

`emacs_helper_drop_probe.el` drives the real `runHelper` through a stand-in whose `fetch` holds every `POST` open until its signal fires and whose event stream drops 500 ms after it opens.
Its `busy` case waits without yielding until the helper has exited, so the helper's last messages, its sentinel and its teardown are all handled afterwards; its `idle` case lets Emacs handle each as it comes.
In the OW-hiliti review's runs of the same scenario, busy was raised 3 of 3 at 637eada and lost 3 of 3 at 18020e0, which read the helper's -32603 abort reply as a refusal; idle was lost 3 of 3 at both, 637eada having always read a live helper's error reply so, and raised 3 of 3 at b845288, where the helper stopped writing that reply.
With the checked-in probe after the fix both cases were raised 3 of 3, twice over; with the fix's Emacs half reverted to b845288 and the helper's no-reply disabled, both were lost 3 of 3, and with only the no-reply disabled both were still raised, the echo area reading `sessions/prompt failed: The operation was aborted.` where it otherwise reads `the helper exited`.

`emacs_helper_server_death_probe.el` drives the real helper, `bun run src/emacs/main.ts`, over a stand-in Bun server that holds the prompt's `POST` open and is SIGKILLed 0.3 s after the prompt goes out.
There the socket's error reaches the helper before the stream's drop has aborted anything, and the helper writes it back as `-32603` "The socket connection was closed unexpectedly. ..." with no `data`.
In the review's runs the indicator was raised 0 of 8 on `main` and 1 of 8 at b845288; the checked-in probe at b845288 raised it 2 of 8, every lost run showing that socket error.
After the fix, which runs a prompt's reached-no-backend path only for an error whose `data` carries the server's HTTP status, it was raised 32 of 32 over four runs of eight, the echo area showing the socket error in every one.

The vitest cases `aborts a request still waiting on the server when the input ends, and writes no reply for it` and `... when the stream drops, ...` in `src/emacs/helper.test.ts` hold the helper's half; both failed against 18020e0 with the `AbortError` reply they now forbid.
The ert cases `agentpane-test-transport-error-before-a-death-keeps-the-watch` and `agentpane-test-error-reply-before-a-death-abandons-the-watch` hold the reading, the first with a `-32603` carrying no `data` and the second with a 409 carrying `status`.
With a prompt in flight against the server stand-in, the helper exited 0.029 s to 0.030 s after its stdin closed, in three runs, writing no reply for the prompt.

## With no server listening, the helper answers the requests waiting on its first open before it exits (OW-pezelo)

Measured on the home server 2026-09-29, `bun 1.4.0`, Emacs 31.1 in `--batch` with jsonrpc.el 1.0.29, on `card/OW-pezelo`.
`resources/probes/emacs_helper_no_server_probe.py` runs `bun run src/emacs/main.ts http://127.0.0.1:1` with stdin held open and sends a `sessions/list` and a `sessions/attach`.
At b9d50e0, before the fix, the helper exited 0 within 0.03 s writing no reply, 3 runs of 3, and agentpane-mode answered each request as the death, "the helper exited".
With the fix both replies were `-32603` "could not reach the agentpane server" with no `data`, and the helper exited 0 within 0.02 s, 3 of 3.
With the fix's `setTimeout` around the input's `reader.cancel()` replaced by an immediate cancel, neither reply was written, 3 of 3; the adversarial read reproduced that with a plain JS `ReadableStream` as input too, while under node both replies were written, which is why the vitest case cannot see the timer.
That timer was retired on 2026-09-30 by OW-nuzoto, which keeps the replies written by what silences a reply rather than by when the input is cancelled; see the section below.

What Emacs shows, from the adversarial read's batch probe driving `agentpane--request 'sessions/list` through the real helper at that URL, 6 runs of 6.
When Emacs handles each message as it comes, as an interactive session does, the reply is handled first, "agentpane: sessions/list failed: could not reach the agentpane server", and jsonrpc's sentinel then writes "[jsonrpc] Server exited with status 0" over it, so the reason survives only in `*Messages*`.
When both arrive together the sentinel runs first and the reason is left showing.
Before the fix both cases ended on agentpane's "the helper exited", which `agentpane--answer-deaths` writes two zero-delay timers after the sentinel.
The synchronous `agentpane--attach-now` now signals `jsonrpc-error` -32603 with the reason, where it signalled -1 "Server died".

## Without the timer, the helper still answers the requests waiting on its first open (OW-nuzoto)

Measured on the home server 2026-09-30, `bun 1.4.0`, Emacs 31.1 in `--batch` with jsonrpc.el 1.0.29, on `card/OW-nuzoto`.
OW-nuzoto made `respond` in `src/emacs/helper.ts` silent only for a failure the teardown's abort caused -- the signal's own reason, or an `AbortError` once it has fired -- where until then it was silent for any failure once the abort had run, and it made `onDisconnect` cancel the input at once on both paths, dropping OW-pezelo's `setTimeout`.
With both changes, `resources/probes/emacs_helper_no_server_probe.py` answered both requests, `-32603` "could not reach the agentpane server" with no `data`, and the helper exited 0 within 0.02 s, 3 of 3.
With the immediate cancel kept and only `respond`'s old test restored, `if (inFlight.signal.aborted) return;`, neither reply was written, 3 of 3, as OW-pezelo measured of the immediate cancel: under Bun the input's end still reaches the abort before the replies fail, and it is the silence's test, not the order, that now lets them through.
The two OW-hiliti probes still pass after the change: `emacs_helper_drop_probe.el` raised 3 of 3 in both its `busy` and `idle` cases, the echo area reading `[jsonrpc] Server exited with status 0` then `agentpane: sessions/prompt failed: the helper exited`, as before; `emacs_helper_server_death_probe.el` raised 8 of 8, each run's prompt failing with the socket's error.

## The Pi smoke probe passes the pinned model, and runs again since OW-letevu (OW-yehisa)

Run on the home server 2026-09-30, **`pi 0.87.1`**, from the `card/OW-yehisa` worktree cut from `main` at `5d6eddd`, by `python3 resources/probes/agentpane_pi_smoke.py` as this change commits it — once bare and once with `--tool-check` — and by `python3 resources/probes/agentpane_codex_smoke.py` once, on **`codex-cli 0.157.1`**.
All three reported `"result": "pass"` with every check inside them passing, and all three exited 0, with the client rebuilt in each (`build.returncode: 0`): the bare Pi run took 10.7 seconds (20:39:47.561 to 20:39:58.245 local, `-04:00`), the `--tool-check` run 10.0 seconds (20:41:07.185 to 20:41:17.218), and the Codex run 25.7 seconds (20:39:05.902 to 20:39:31.602).
The runs were made on the uncommitted working tree, so no commit hash served them.

**The Pi run now passes the pinned model, and the blob says so beside what came back.**
The probe creates its session with `"model": "openrouter/deepseek/deepseek-v4.1-flash:high"`, which reaches `buildPiSpawnCommand`'s `--model` (`src/server/adapters/pi/spawn.ts`), and records it twice: `model_flag` at the top of the blob and `flag_passed` in `checks.model`.
The bare run's `checks.model` read `{"result": "pass", "flag_passed": "openrouter/deepseek/deepseek-v4.1-flash:high", "at": "2026-09-30T20:39:56.209-04:00", "model": "openrouter/deepseek/deepseek-v4.1-flash", "effort": "high", "event_type": "status"}`, and the `--tool-check` run's was the same at `20:41:14.557`.
Three spellings are in play and they are not the same string: the flag carries a provider prefix and a `:high` level suffix; the wire carries the prefix and reports the level separately, as `effort`, which this change added to the read-back; and `~/.pi/agent/settings.json` names `defaultProvider: "openrouter"` and `defaultModel: "deepseek/deepseek-v4.1-flash"` in two fields, with `defaultThinkingLevel: null` as read that evening.

**On this machine today the read-back cannot tell the flag from the settings file.**
Measured beside the runs with an ad-hoc driver, no prompt and no tokens: `pi --mode rpc --no-session` over a throwaway `PI_CODING_AGENT_DIR` holding copies of the same files the probe copies, one `get_state` each.
With no `--model` it reported provider `openrouter`, id `deepseek/deepseek-v4.1-flash`, `thinkingLevel: "high"` — exactly what the flag asks for — and with `--model openrouter/deepseek/deepseek-v4.1-flash:low` it reported the same model at `thinkingLevel: "low"`.
So Pi honours the flag over the settings file, level included, but the settings file happens to resolve to the pin, and the smoke runs' `checks.model` would have read the same without the flag.
What makes the flag the choice is the flag reaching the spawn, which rests on `buildPiSpawnCommand` and `src/server/adapters/pi/spawn.test.ts`; the blob cannot show it, because Pi overwrites its own argv (the `pi_workers` docstring) and `compact_tree` keeps no command line of the `bwrap` wrappers that still carry it.
So against the OW-moradi section's "knowable with confidence for them, by inference rather than from the blob", the blob now answers directly which model and level ran and which flag was passed — but not, on this machine that evening, whether the flag rather than the file chose them.

**This is the first live run since OW-letevu changed what the dialog field counts, and the observation held.**
Under OW-letevu the server stopped emitting `request` SSE events, and the probe's per-turn dialog windows were rewritten without a live run: `requests_in` became `dialogs_in`, which counts `error` events whose message begins with `DIALOG_CANCELLED` ("Pi sent a dialog agentpane cannot answer", the text `PiProcess` emits for each dialog it cancels at arrival in `src/server/adapters/pi/process.ts`, forwarded unchanged by `SessionManager`'s `onError` subscription), and the evidence key `agent_requests_seen` became `agent_dialogs_cancelled`.
The bare run reported `{"first_turn": {"window": {"from_index": 4, "to_index": 50}, "dialogs": []}}`; the `--tool-check` run reported `{"first_turn": {"window": {"from_index": 3, "to_index": 56}, "dialogs": []}, "tool_turn": {"window": {"from_index": 56, "to_index": 84}, "dialogs": []}}`, around a tool turn whose `toolCall` block arrived at 20:41:14.827 in a message of `["thinking", "toolCall"]` blocks.
The windows are non-empty ranges of live traffic, as OW-lapuye showed of the same windowing, but no run has yet seen a dialog, so the new predicate has matched nothing live; that it would match rests on reading the two sites named above.

**The probe could not have passed since OW-mofuho, and now waits for the snapshot that replaced `renamed`.**
The first run from this worktree, with only the model change in, failed at the rename check after a minute: `TimeoutError: timed out waiting for the virtual id to be replaced by Pi's own (D9); saw 3 events` (20:35:49.292 to 20:36:56.073).
OW-mofuho retired the `renamed` event from both wires on 2026-09-25 (`e8c9253`), so a rename is said only by a snapshot under the session's handle carrying the new ref, and the probe was still waiting for the event.
This change made it take the handle from the attach reply and wait for a snapshot under it naming a non-virtual ref, and record the handle in `checks.rename`; both runs reported `renamed_during: "attach"`, with the superseded `virtual:` id still resolving to the new ref and a prompt through it answered 202.
`agentpane_pi_steer_probe.py` still waits for `renamed` and will time out the same way; `fork_attach_probe.py` takes its ref from the attach reply and only scans for `renamed` in `follow_renames`, which now never matches, so it would miss a later move rather than hang.
Neither was changed here; OW-niwusi moved both to the handle, retired this probe's wait for that snapshot before the first prompt, which made a rename on the first prompt a timeout, and moved its later waits too, which this change left keyed by the adopted ref ("The live Pi probes follow a session by its handle (OW-niwusi)" at the end of this file).

**The rest of each Pi run behaved as the earlier sections recorded.**
The tree was `bun → bwrap → bwrap → pi` with one Pi descendant, and `copied_credential_files` was still `["auth.json", "models-store.json", "settings.json"]`.
Bare: abort requested at 20:39:56.624 against a streaming long turn, idle at 20:39:56.662, 437 characters unchanged through settling.
`--tool-check`: `streaming_before_long_prompt: false`, abort requested at 20:41:15.509, idle at 20:41:15.550, 399 characters unchanged.
Both lengths are `max_assistant_length` session maxima, not the aborted turn's own; see "The smoke probes abort the long turn's own text, twenty thousand characters in (OW-sofige)" below.
SIGTERM left `remaining_worker_pids: []` in both, and cleanup removed the state home and the server log.

**`agentpane_codex_smoke.py` had the same defect against `~/.codex/config.toml`, and is fixed the same way.**
Read in the source rather than assumed: `codexCommand` (`src/server/adapters/codex/process.ts`) spawns a bare `direnv exec <cwd> sbox -- codex app-server` with no `-m`, and `CodexAdapter.start` (`src/server/adapters/codex/adapter.ts`) sends `model` on `thread/start` only when `this.model` is set, which on a fresh session only `StartOptions.model` sets — the `model` the create route hands `SessionManager.createVirtual`.
With none, the app-server resolves the model from the `config.toml` copied into the throwaway `CODEX_HOME`, `start` adopts `ThreadStartResponse.model` as `this.model`, and every `turn/start` then sends that back; `DEFAULT_MODEL = "unknown"` in `src/server/adapters/codex/reducer.ts` is only the reducer's identity placeholder until `setIdentity` runs, not a pin.
So the probe now posts `"model": "gpt-5.6-luna"` (its `--model` flag's default), records `model_flag`, and gained a `checks.model` read off the settled `snapshot` or `status`, which it had never recorded: `{"result": "pass", "flag_passed": "gpt-5.6-luna", "at": "2026-09-30T20:39:23.672-04:00", "model": "gpt-5.6-luna", "event_type": "status"}`.
That model is Codex's word, since `ThreadStartResponse.model` is a required field and `start` prefers it over the flag; but the home server's `config.toml` also named `gpt-5.6-luna` that evening, so here too the read-back cannot tell the flag from the file.

`resources/probes/capture_fixtures.py` now spawns Pi with `--model` as well, defaulting to the same pin and overridable with `--pi-model`, and records `model_flag` and `models_seen` in a Pi capture's `.meta.json`; it was compiled, not run, since capturing is another card's pass.

## The smoke probes abort the long turn's own text, twenty thousand characters in (OW-sofige)

Run on the home server 2026-09-30, **`pi 0.87.1`** and **`codex-cli 0.157.1`**, from the `card/OW-sofige` worktree at `8ec16a8`, the probe change as committed, with the client rebuilt in each (`build.returncode: 0`, `built_client` HTTP 200 with `has_app_mount: true`).
`python3 resources/probes/agentpane_codex_smoke.py`, `python3 resources/probes/agentpane_pi_smoke.py` and `python3 resources/probes/agentpane_pi_smoke.py --tool-check`, one after another, each on its pinned model (`gpt-5.6-luna`; `openrouter/deepseek/deepseek-v4.1-flash:high`, read back as that model at `effort: "high"`).
All three reported `"result": "pass"` with every check inside them passing, and all three exited 0: Codex in 101.2 seconds (21:01:36.404 to 21:03:17.603 local, `-04:00`), Pi bare in 36.8 (21:03:17.826 to 21:03:54.652), Pi `--tool-check` in 78.3 (21:03:54.934 to 21:05:13.212).

**`assistant_length_at_abort` is now the aborted turn's own text.**
Until this change both probes read it, and the post-abort growth check, with `max_assistant_length`, the longest assistant message in the session, so an earlier and longer reply could stand in for the aborted turn and a shorter message arriving after idle could not move it.
The wire names a message only by its position -- `upsert.index` addresses the same array `snapshot.messages` carries, and `PaneMessage` has no id -- so `resources/probes/agentpane_live_support.py` now replays the transcript the way a client holds it (`transcript`: a snapshot replaces it, an upsert writes at `index`) and `turn_messages` returns every position past the transcript's length at the cut taken immediately before the long prompt.
The Pi probe asserts the session is idle at that cut; the Codex probe infers it, from the first stream's idle and the reconnect's opening snapshot with nothing prompted since, and does not assert it there.
Each row is the position, the role and the assistant text length, and the reported length is their sum: a turn that splits into several assistant messages (Pi opens one per model call; Codex one per `ThreadItem`, so a commentary `agentMessage` and a final answer are two) counts all of them, and the floor alone keeps every earlier turn out.
The growth check compares those rows position by position at idle and 1.5 s later, so a message whose text grows or shrinks after idle fails it, and so does a message that appears.
It compares assistant text length only, so a change after idle to a message's thinking, its `stopReason`, or Codex reasoning-summary text on an existing message would pass; comparing whole messages would instead go red on the usage upsert a late Codex `thread/tokenUsage/updated` produces.
In all three runs the turn was one user message and one assistant message; under `--tool-check` they sat at positions 7 and 8, so the seven messages of the two turns before it were excluded by the floor rather than by luck.

**The long prompt is new, because neither pinned model wrote the integers.**
Codex was measured first, as the card asked: on the integers prompt, with the new helper and the fill wait below, Luna's turn ended on its own holding 76 characters, and the run failed at the abort cut with `RuntimeError: long turn was not streaming when the abort was issued (last reported state: False; the turn held 76 assistant characters)` (20:54:00.377 to 20:54:26.593).
Pi had declined the same prompt in all six runs OW-hahohi recorded on `pi 0.85.1`, whose lengths are `max_assistant_length` session maxima no higher than 472, three of them under `--tool-check`; the two OW-yehisa runs on `pi 0.87.1` read 437 bare and 399 under `--tool-check`, session maxima too; and a run of the unchanged probe from the main checkout at `d04448b`, launched by mistake from a shell line whose `cd` into the worktree reached only the job before it, read 467 characters on `pi 0.87.1` -- a session maximum, but as short as every earlier one.
So no backend kept the old string and nothing diverges: both probes import one `LONG_PROMPT`, a twenty-chapter vegetable-growing handbook of at least 400 words a chapter, which `agentpane_pi_steer_probe.py`'s shorter version of it had already shown Pi complies with.

**The abort now waits for twenty thousand characters of the turn's own text, and asserts none.**
`wait_for_turn_to_fill` replaces the 0.35 s sleep: it returns `"filled"` once the turn holds `ABORT_AT_CHARS` (20000) assistant characters, `"ended"` if the turn goes idle by itself, or `"timed out"` after `ABORT_WAIT_SECONDS` (150), and the abort is sent in every case except that the existing streaming-at-the-cut check fails an ended turn, as it did in the Codex integers run above.
All three runs reported `abort_wait: "filled"`.

| Run | Streaming to abort request | `assistant_length_at_abort` | Request to idle | When idle, and 1.5 s later |
| --- | --- | --- | --- | --- |
| Codex | 79.6 s (21:01:56.333 to 21:03:15.958) | 20005 | 15 ms | 20005, 20005 |
| Pi bare | 27.9 s (21:03:25.208 to 21:03:53.101) | 20054 | 10 ms | 20054, 20054 |
| Pi `--tool-check` | 63.0 s (21:04:08.593 to 21:05:11.577) | 20021 | 36 ms | 20021, 20021 |

Each abort was answered HTTP 204 and reached idle on a `status` event.
Two exploratory runs earlier in the session, on the uncommitted tree with the same logic, also passed: Codex 20005 at the cut and 20009 when idle was read (70.6 s of streaming), Pi bare 20005 and 20074 (18.6 s); neither changed in the 1.5 s after.
Those runs show text arriving after the cut, and do not show whether it arrived before the idle event or after it.
The baseline is read when `wait_for` next polls after the idle event, up to about 50 ms later, not at the event, so text that arrives in that gap is absorbed into the baseline instead of failing the check.
The length is near 20000 in every run because the wait stops there; it measures what was in flight at the cut, not what the model would have written.
The hole the probes' own comment names -- the cut is taken before the request, so a turn that ends of its own accord inside the round trip still passes -- is narrowed rather than closed: every turn here was a handbook asked for at least 8000 words, cut a little over 20000 characters in, with the wire showing it still streaming at the cut.

**The growth check was seen red live before it was believed.**
With the Pi probe deliberately comparing the settled turn against the turn as it stood halfway between the long prompt and the cut (`turn_messages(pre_abort[: (abort_start + abort_index) // 2], ...)` in place of the snapshot at idle), the bare run reported `"result": "fail"`, exit 1, with `RuntimeError: the aborted turn changed after it reported idle: [{'index': 3, 'role': 'user', 'chars': 0}, {'index': 4, 'role': 'assistant', 'chars': 9094}] -> [{'index': 3, 'role': 'user', 'chars': 0}, {'index': 4, 'role': 'assistant', 'chars': 20004}]` (20:58:56.104 to 20:59:41.782), and no `abort` check was written.
That is a faithful red: the same comparison, against the same turn's real positions, sees the growth of that turn's own message when there is growth to see.
A first attempt that compared against the turn as it stood at the cut passed (20:57:54.208 to 20:58:45.472), because in that run no text landed between the cut and the idle read -- 20009 at both -- so text arriving after the cut, which two runs above did show, is not something a red can rely on.

**The misattribution and the shorter late message can only be shown red against a synthetic event list.**
No live turn can be made to append a message after idle, and the earlier turns here are too short to outrun a 20000-character one, so a throwaway script (not committed) built an event list in `ServerEvent`'s shapes -- a snapshot of an earlier turn whose reply is 5000 characters, then the long prompt's user upsert, a `status` with `isStreaming: true`, the aborted turn's assistant upserts at 100, 200 and 400, and a `status` with `isStreaming: false` -- and ran both reads over it in three cases.
`max_assistant_length` reported 5000 at the cut in every case and its growth check passed in every case, including when a 50-character message appeared at a new position after idle and when the aborted message grew from 400 to 450.
`turn_messages` reported 400, failed both of those cases, and passed the case where nothing arrived after idle.
With the helper deliberately broken to a floor of 0 -- the whole session instead of the turn -- it reported 5400, and the script's own check went red.

## Codex fixtures that keep their rollout (OW-zadupu)

Run on the home server 2026-09-30, between 21:28 and 21:35 local (`-04:00`), on **`codex-cli 0.157.1`**, from the `card/OW-zadupu` worktree, by `python3 resources/probes/capture_fixtures.py --backend codex --scenario <name> --timeout 240`, one or more scenarios per invocation.
Each thread ran under `codex -m gpt-5.6-luna app-server` with `gpt-5.6-luna` also named on `thread/start` and every `turn/start`, at the `sandbox: "danger-full-access"` and `approvalPolicy: "never"` `CodexAdapter` sends, in a throwaway `CODEX_HOME`; every rollout's `turn_context` named `gpt-5.6-luna` before the scrub, recorded as `models_seen` in each `.meta.json`.
Unlike every earlier `capture_fixtures.py` capture the threads were not ephemeral, so each scenario keeps the rollout Codex wrote for its run beside the stream, as `resources/fixtures/codex/<scenario>.rollout.jsonl`.
The one rollout committed before them, `resources/fixtures/codex/fork.jsonl` (`codex-cli 0.147.0`, written by `fork_probe.py`), has no stream beside it.

| Scenario | Stream lines | Rollout lines | Completed items on the thread's own stream |
| --- | --- | --- | --- |
| `plan` | 63 | 15 | `userMessage`, `reasoning`, `plan` |
| `interrupt` | 59 | 13 | `userMessage`, `reasoning` |
| `collab-failed` | 43 | 26 | `userMessage`, 2 `reasoning`, `collabAgentToolCall`, `agentMessage` |
| `collab-multi` | 101 | 46 | `userMessage`, 4 `reasoning`, 3 `collabAgentToolCall`, `commandExecution`, 2 `agentMessage` |
| `long-shell` | 73 | 26 | `userMessage`, 2 `reasoning`, `commandExecution`, `agentMessage` |
| `multi-patch` | 41 | 22 | `userMessage`, `reasoning`, `fileChange`, 2 `agentMessage` |
| `compact-rollout` | 144 | 20 | `userMessage`, `agentMessage`, `contextCompaction` |

**A plan is one `plan` item live and a wrapped assistant message on disk.**
On a connection that set `initialize`'s `capabilities.experimentalApi` and a `turn/start` naming `collaborationMode` `plan`, the reply arrived as 42 `item/plan/delta`s and one `plan` item of 180 characters, a three-line numbered list, with no `agentMessage` at all.
The rollout stored the same text as an assistant `message` with `phase: "final_answer"`, wrapped in `<proposed_plan>` and `</proposed_plan>`, and an `event_msg` `item_completed` of type `Plan` carrying the bare text.
The turn's `turn/completed` listed no items, at `itemsView: "notLoaded"`.

**An interrupted turn's partial reply is never completed live, and is not on disk.**
`turn/interrupt` went out at the reply's 40th `item/agentMessage/delta`, 51 characters in.
The `agentMessage` had its `item/started` and no `item/completed`; `turn/completed` followed with `status: "interrupted"`, `error: null`, no items at `itemsView: "notLoaded"`, and no `thread/tokenUsage/updated` arrived at any point in the turn.
The rollout held no assistant message, an `event_msg` `turn_aborted` with `reason: "interrupted"`, and a user-role message wrapping a `<turn_aborted>` notice, as on 0.156.0 (OW-gunuke above).

**A failed collab call is a `collabAgentToolCall` with `status: "failed"` and no message.**
Asked to `wait` on an agent id that does not exist, the model called `tools.multi_agent_v1__wait_agent` from an `exec` script; the live item was `tool: "wait"`, `status: "failed"`, `receiverThreadIds` naming the id, and `agentsStates` mapping it to `{"status": "notFound", "message": null}`.
On disk the call is the `custom_tool_call` `exec` script and its output, `{"status":{"<id>":"not_found"},"timed_out":false}`.

**One `wait` named two children, but only once both had finished.**
In a first run of `collab-multi`, whose fixture was not kept, the model spawned two children with one `exec` script and then called `wait_agent` naming both; the call returned when the first child finished, and the live `wait` item named only that child in `receiverThreadIds` and `agentsStates`.
The committed run had the model run `sleep 15` between the spawns and the wait, and its `wait` item named both children, each `{"status": "completed", "message": "Hello"}`.
Both spawns are separate `spawnAgent` items live and one `exec` script calling `tools.multi_agent_v1__spawn_agent` twice on disk.
Each child's completion also reached the parent's rollout as a user-role message wrapping `<subagent_notification>`, which the live stream has no item for.
As on 0.153.4 (`subagent.jsonl`), no `thread/started` arrived for either child.

**A shell run that outlasts its yield is one item live and two scripts on disk.**
A 45-second loop ran as one `commandExecution` live.
On disk the model's first `exec` script called `tools.exec_command` with `yield_time_ms: 30000`, got back a session id, and a second script polled it with `tools.write_stdin`.
In the first `long-shell` run, whose fixture was not kept, a 15-second loop finished inside the first yield and no `write_stdin` was written.
The live item's `aggregatedOutput`, and its `item/commandExecution/outputDelta`s, began at the loop's second line, and so did the rollout's own `CommandExecution` `item_completed` (`aggregated_output`, `stdout` and `formatted_output` alike); only the raw `exec_command` output the `exec` script returned, stored as its `custom_tool_call_output`, began at the first.
So it is Codex's item that drops the line, not only the wire; nothing was run to explain it (OW-miwofi).

**A two-file patch is one `fileChange` live and an `exec` script on disk.**
The live item carried both files in `changes`, an `update` and an `add`; on disk the model's `exec` script called `tools.apply_patch` with the whole patch as a string, and its output was `{}`.

**A compaction's stored message is empty.**
After one turn and `thread/compact/start`, the rollout's `compacted` record carried `message: ""`; its `replacement_history` held the user's prompt and a `compaction` item whose only content is `encrypted_content`.
The live marker's `tokensBefore`, sampled at the `contextCompaction` `item/started`, was 11778, and the preview's, the last `token_count` before the `compacted` record, was 11778 too; one `thread/tokenUsage/updated` arrived between the item's start and its completion, at 4623, and its `token_count` was written after the `compacted` record.
The existing `compact` fixture, captured on 0.147.0, was not re-captured: the OW-kelomi test asserts its exact pre-compaction figure, and the three token updates between that compaction's start and completion it guards against are that capture's.

**Image generation was not provoked.**
Asked to generate an image with its image generation tool, the model read the bundled `imagegen` skill, said the built-in `image_gen` tool was not available in the session, and drew an SVG with `apply_patch` and converted it with `convert` instead.
Asked to call `image_gen` directly and to answer `UNAVAILABLE` if it had no such tool, it answered `UNAVAILABLE`, using no tool.
`codex features list` showed `image_generation` as stable and enabled; why the tool was absent was not established, and no `image-gen` fixture is committed.

**The rollout's `item_completed` records cover every item kind captured, in a shape `mapItem` cannot take.**
Across the seven rollouts, every `item/completed` on the thread's own stream -- 34 items of eight kinds -- had an `event_msg` `item_completed` with the same id, in the same order, and nothing else did.
Their items are a different serialization from the wire's `ThreadItem`: the type is capitalised (`CommandExecution`), fields are snake_case, an `AgentMessage` carries `content` blocks rather than `text`, a `CommandExecution`'s `command` is an argv array and its `cwd` a `file://` URL, a `FileChange`'s `changes` is a map from path to `{type, unified_diff | content}`, and a `CollabAgentToolCall`'s `agents_states` maps each child to a bare status string, or `{"completed": "<message>"}` once it has answered, with `tool` spelled `spawn_agent` where the wire says `spawnAgent`.
So the records could feed `mapItem` only through a translation per kind, but they name the item the live wire names, with no `exec` script to see through; the partial reply of an interrupted turn has no record, as it has no `item/completed`.

**What the two mappers disagree on.**
`src/server/sessions/codex-conformance.test.ts` replays each stream through `CodexReducer` and each rollout through `extractCodexPreviewTurns`, and lists every difference with the card that owns it.
`plan` and `compact-rollout` agree; the plan's text differs only by the preview keeping the `<proposed_plan>` tags, which the projection leaves out.
Every tool call the model made through `exec` other than `tools.exec_command` previews as a tool named `exec`, and the preview marks every tool result `isError: false`, so the failed `wait` reads as a success.
Those were the differences before OW-luvema (2026-10-01), which draws a rollout whose `item_completed` records are a full copy, as these seven are, through `mapItem` too; of them, only the interrupted turn's reply, `pending` live and absent on disk, is left, and the rest now hold only for a rollout that keeps the preview's own mapper.

**The scrub grew three cases.**
A rollout's `session_meta` names the account as `creator_user_id` and `creator_account_id`, its `token_count` records carry `rate_limits`, and 0.157.1's stream carries an `account/updated` naming the plan; `capture_fixtures.py` now scrubs all of them, and `src/fixture-scrub.test.ts` fails on live `rate_limits` values in a rollout as it already did on the wire, and on a `session_meta` naming any `creator_user_id` or `creator_account_id` but the placeholders.
Each guard was seen red first, on a one-line rollout placed under `resources/fixtures/codex/` and removed again: one carrying `primary` and `plan_type` values, which the guard as it stood before passed, and one carrying made-up creator ids.

## The live Pi probes follow a session by its handle (OW-niwusi)

Run on the home server 2026-09-30, between 22:25 and 22:30 local (`-04:00`), on **`pi 0.87.1`**, from the `card/OW-niwusi` worktree at `219493b`, the commit that moved the probes, each run passing `--model openrouter/deepseek/deepseek-v4.1-flash:high`.
`python3 resources/probes/agentpane_pi_steer_probe.py` ran once (22:25:06.461 to 22:25:47.088), `python3 resources/probes/agentpane_pi_smoke.py` once bare (22:27:33.006 to 22:28:02.181) and once with `--skip-build --tool-check` (22:28:08.272 to 22:28:30.190), and every one reported `"result": "pass"` with every check inside it passing, exited 0, and left `cleanup.result: "pass"`.

**The steer probe could not have passed since OW-mofuho, and was seen failing before it was moved.**
It waited for a `renamed` event before its first turn, and OW-mofuho retired that event from both wires on 2026-09-25 (`e8c9253`).
The probe as `6cd6337` left it, run from a copy in `/tmp` with its own `agentpane_live_support.py` against this worktree's build (`--app-root`, `--skip-build`), failed after a minute with `TimeoutError: timed out waiting for Pi to adopt its own session id (D9); saw 3 events` (22:26:10.697 to 22:27:12.855), having posted no prompt.

**All three probes now key every per-session wait by the handle the attach reply carried, and record a move rather than wait on one.**
The shared readers in `resources/probes/agentpane_live_support.py` take a handle or a ref (`is_of`), and `refs_under` lists every ref a handle carried on the wire, oldest first.
The steer probe posts both its prompts to the attach reply's ref and records `session` with the handle, those refs, `renamed_during` and `session_id_is_jsonl_path`.
The smoke probe no longer waits for the move before its first prompt, which made a rename on the first prompt a 60-second timeout rather than the legitimate ordering its comment called it; it reads the refs once the first turn is idle, asserts that the last is a JSONL path, and records `refs` in `checks.rename`, then `refs_at_end` after the abort.
`fork_attach_probe.py`'s `turn` waits by handle, and reports the session's last ref and every ref it carried.

**Every Pi run saw the rename at attach, and the `virtual:` id never appeared under the handle.**
The steer run and both smoke runs reported `renamed_during: "attach"` with `refs` holding a single JSONL path under the throwaway state home, the same at the end of the run as after the first turn, so nothing moved the session after attach.
The attach reply already named that path (`still_virtual_after_attach: false`): the rename inside `start()` writes the name at once and announces nothing (`SessionManager`'s `#rename`, `announce` false), so the first snapshot under the handle carries the adopted ref.
The created `virtual:` id still resolved to it, and the first prompt through that id was answered 202, in both smoke runs.

**What the steer probe measured is what OW-yuyofu recorded on 0.85.1.**
The first turn had streamed 184 upserts and 1208 characters when the marker prompt went out, with `streaming_at_post: true`, and was answered 202.
Pi put it on the `steering` queue in a `queue_update` at tap index 188, the first line past the cut, with no `agent_end` and no `agent_settled` between it and the answer; the gardening reply's `message_end` held 13421 characters, and the marker came back in a 24-character assistant message inside the same run, giving `verdict: "steered_into_running_turn"` by both the queue and the turn boundaries.
The session reported idle 25.091 s after the marker prompt went out, and the model read back was `openrouter/deepseek/deepseek-v4.1-flash`.
The tree was `bun → bwrap → bwrap → pi → pi → tee`, the second `pi` and the `tee` being the probe's shim.

**The rest of each smoke run behaved as the OW-sofige section recorded.**
The tree was `bun → bwrap → bwrap → pi` with one Pi descendant, `copied_credential_files` was `["auth.json", "models-store.json", "settings.json"]`, and `checks.model` read `openrouter/deepseek/deepseek-v4.1-flash` at `effort: "high"`.
Bare: the long turn filled (`abort_wait: "filled"`), the abort went out at 22:28:00.572 with 20031 characters of the turn's own text, idle followed at 22:28:00.587 with 20079, and nothing changed through settling.
`--tool-check`: a `toolCall` arrived in a message of `["thinking", "toolCall"]` blocks, no dialog was cancelled in either turn's window, and the abort went out at 22:28:28.591 with 20084 characters, idle at 22:28:28.608 and unchanged after.
SIGTERM left `remaining_worker_pids: []` in both.

**`fork_attach_probe.py` ran live on Claude Code alone; its Pi and Codex legs could not run in this session's sandbox.**
`python3 resources/probes/fork_attach_probe.py --skip-build` ran all three backends against their real stores, as its docblock says it must (22:28:53.140 to 22:29:28).
The Claude Code leg, on `claude 2.1.283` with `--model haiku`, reported `"result": "pass"` with no failed step: both parent turns settled by the attach reply's handle, the fork attached under a handle of its own and answered `THREE` under it, and `refs` held one ref in each.
The Pi and Codex legs errored at their first attach, before any of the changed code ran, because `~/.pi/agent/sessions` and `~/.codex` were mounted read-only in this session: Pi died on `ENOENT` creating its session directory there, and `codex app-server` on `failed to initialize sqlite state runtime under /home/ark3/.codex`; a `touch` in each from the session answered `Read-only file system`.

## Pi's steer waits for the whole tool batch (OW-nufitu)

Run on the home server 2026-09-30, between 22:46 and 22:51 local (`-04:00`), on **`pi 0.87.1`**, from the `card/OW-nufitu` worktree, each run passing `--model openrouter/deepseek/deepseek-v4.1-flash:high`; every run read back `openrouter/deepseek/deepseek-v4.1-flash`.
`python3 resources/probes/agentpane_pi_steer_probe.py --turn tool` ran once with the build (22:46:46.663 to 22:47:24.527) and twice more with `--skip-build` (22:47:48.711 to 22:48:19.377, 22:48:19.796 to 22:48:50.527), those three from a tree at `9b08469` carrying the uncommitted probe change that was then committed unchanged as `7281022`, and a fourth time at `7281022` itself (22:49:45.169 to 22:50:15.612).
The text turn ran once at `9b08469` plus that change, as `python3 resources/probes/agentpane_pi_steer_probe.py --skip-build` (22:48:50.944 to 22:49:17.055).
All five reported `"result": "pass"` with every check inside passing, exited 0, and left `cleanup.result: "pass"`; the tree was `bun → bwrap → bwrap → pi → pi → tee`, the second `pi` and the `tee` being the probe's shim.

**The question.**
OW-yuyofu's runs and OW-niwusi's re-run were all pure text turns, so D16's Pi measurement never reached the case Pi's documentation describes a steer by.
The `rpc-commands.md` shipped with `pi 0.87.1` says a `"steer"` prompt "is delivered after the current assistant turn finishes executing its tool calls, before the next LLM call".
A turn holding several tool calls has internal structure the steer could land in: between two calls, between their `toolResult` messages, or after the whole batch.

**What the probe did.**
`--turn tool` asks for three `bash` calls in one response, `sleep 4; echo first`, `sleep 15; echo second` and `sleep 25; echo third`.
In all four runs the model put all three in one assistant message, and Pi started them at three consecutive tap indices, before any ended: the batch ran in parallel, which is the default `toolExecution` in the agent loop `pi` 0.87.1 bundles.
The probe polled the tap until the 4-second call had its `tool_execution_end` and the other two had a `tool_execution_start` and no end, took that read's length as the cut, and posted the marker prompt; the session was `streaming_at_post: true` and the POST came back 202 every time.

**Pi accepted the steer while two calls were still executing.**
In every run the `queue_update` carrying the marker in `steering`, with `followUp` empty, was the first line at or past the cut, and the second and third calls' `tool_execution_end` both came after it in the tap (`executing_at_queue` named both).
That ordering is Pi's own, so it does not depend on the probe's clock.

**The steered message landed after the whole batch, and never inside it.**
Pi let both running calls finish, each ending `isError: false` with its own output (`second\n`, `third\n`), emitted all three `toolResult` messages in call order after the last end, and closed the round with `turn_end`.
Only then did it open a new round: `turn_start`, a `queue_update` with both queues empty, and the steered `user` message's `message_start`, the first message of that round.
Tap indices per run:

| run | batch `message_end` | `tool_execution_start` | first call's end | cut = marker's `queue_update` | second, third call's end | `toolResult` `message_end`s | `turn_end` | `turn_start` | marker `user` `message_start` | marker answer `message_end` | `agent_settled` |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 42 | 43, 44, 45 | 50 | 51 | 54, 56 | 58, 60, 62 | 63 | 64 | 66 | 155 | 158 |
| 2 | 56 | 57, 58, 59 | 64 | 65 | 68, 70 | 72, 74, 76 | 77 | 78 | 80 | 117 | 120 |
| 3 | 49 | 50, 51, 52 | 57 | 58 | 61, 63 | 65, 67, 69 | 70 | 71 | 73 | 103 | 106 |
| 4 | 67 | 68, 69, 70 | 75 | 76 | 79, 81 | 83, 85, 87 | 88 | 89 | 91 | 98 | 101 |

So `placement: "after_batch_turn_end"` in all four, and no run disagreed.
The session reported idle 21.3 to 22.1 s after the marker POST, the rest of the 25-second sleep plus the reply, which is the batch being waited out seen from the wire's side.

**It was still a steer into the running turn.**
Each run's whole span was one `agent_start` (tap 2) and one `agent_settled`, holding exactly two `turn_start`/`turn_end` pairs, the batch round and the steered one: the shape `resources/fixtures/pi/tool-read.jsonl` already has with no steer involved.
No `agent_end` and no `agent_settled` fell between the marker's `queue_update` and its answer, so `verdict: "steered_into_running_turn"` by both the queue and the turn boundary, as for the text turn.
In every run the steered round held one assistant message, the 24-character marker reply, followed by `agent_end` and `agent_settled`: the sentence listing the outputs that the first prompt asked for was never written.

**This matches the source and the adapter's comment.**
The agent loop bundled into the `pi` binary, `pi-coding-agent` 0.87.1's `dist/bundle/chunks/chunk-OJP47DM6.js`, carrying the same `runLoop` that `pi-agent-core` 0.87.1 ships as `dist/agent-loop.js`, polls `getSteeringMessages` only after a round's `turn_end`, once the batch's results are in, and emits what it drains as the next round's first messages, which is the order measured above.
The comment beside `submit()` in `src/server/adapters/pi/process.ts`, "deliver after the current tool batch", describes what was measured.
Not exercised: a *sequential* batch, which that loop runs when a tool declares `executionMode: "sequential"` or `toolExecution` is set to `"sequential"`; nothing in `pi-coding-agent` 0.87.1's `dist` declares `executionMode: "sequential"`, and the copied `settings.json` names no `toolExecution`.

**The new gate was broken on purpose first.**
`ready_to_steer` was temporarily changed to fire only once every call in the batch had ended, and the probe run live (22:50:44.196 to 22:51:14.866).
The marker's `queue_update` landed at tap 63, after the batch's `turn_end` at 61, so `executing_at_queue` was empty; the run reported `"result": "fail"` with `checks.tool_placement.result: "fail"` and `"error": "RuntimeError: the steer was not shown to arrive while a tool call was executing, or the batch never finished, so where it landed in the batch was not measured"`, and exited 1, while its `checks.verdict` still read `steered_into_running_turn`.
The change was reverted before the commit.

**The text turn measured what OW-niwusi recorded.**
The first turn had streamed 153 upserts and 1211 characters when the marker went out, the cut was 158, and the `queue_update` putting it in `steering` was at 161, the lines between being the reply's `message_update`s.
The gardening reply ran to its own `message_end` at 1103 with 10531 characters and `turn_end` at 1104; the marker came back in a 24-character assistant message at 1113 in the next round, with `agent_end` at 1115 and `agent_settled` at 1116 and none between, for `verdict: "steered_into_running_turn"` by both readings, idle 18.943 s after the POST.

## A Codex subagent's live thread holds none of the parent messages its rollout copies (OW-hagito)

Run on the home server 2026-10-01 on **`codex-cli 0.157.1`**, from the `card/OW-hagito` worktree at `bfdc1b1`, against three subagent rollouts written by older versions: `01a0825f-1270-...` (**0.153.0**), `01a08935-7d5e-...` (**0.153.4**, the one OW-hagito named) and `01a08bf0-2de1-...` (**0.154.0**), each `thread_source: "subagent"` at depth 1.
Each is one of the 17 subagents that, since OW-luvema, preview from their own item records and so lose a user message their rollout copies from the parent; `01a08935` copies three of the parent's prompts, from "Please execute OW-rizima" on, after a second `session_meta`, and its own task arrives as a `response_item` of type `agent_message` whose payload is encrypted.
The question was whether those copied messages belong in the preview, whose aim since OW-luvema is to show what attaching live shows.
Every app-server ran in a throwaway `CODEX_HOME` under `/tmp` holding copies of `auth.json` and `config.toml` and of the three subagents' rollouts and their parents', at the same paths under `sessions/`, with a `git init`ed scratch directory as the workspace; every `thread/resume` named `model: "gpt-5.6-luna"`, and no turn was started.
The copies mattered: the resumes appended between 800 and 2100 bytes to each copy whose size was read afterwards, and the originals under `~/.codex/sessions` kept their September sizes and mtimes.
The drivers were throwaway scripts, not kept, and what follows is how they ran.

**agentpane cannot attach such a subagent at all.**
`CodexAdapterFactory`, with its production spawner (`direnv exec <workspace> sbox -- codex app-server`), was asked to `start({cwd, resumeId, model: "gpt-5.6-luna"})` each subagent, as an attach from the picker does.
All three starts rejected with the app-server's answer to `thread/resume`: `cannot resume an unloaded multi-agent v2 sub-agent through its parent; resume the parent first, or use thread/read to inspect it` (code -32600).
So the live transcript of such a subagent is no transcript, and attaching it from the picker fails.
`bun resources/probes/agentpane_codex_history_live.ts --thread 01a08935-7d5e-7ff1-adca-be6d47a2665a`, run with the same `CODEX_HOME` and workspace, reproduces the refusal as an uncaught `CodexRpcError` at its reattach.
The parent, `01a0891a-fd1d-...`, attached through the same factory and drew 49 messages, its three prompts among them.

**Neither of the reads the refusal suggests returns any turn.**
On a bare `codex app-server` after `initialize`, `thread/read` with `includeTurns: true` answered each subagent's thread, `status: {"type": "notLoaded"}`, with an empty `turns`, and `thread/turns/list` at `itemsView: "full"` answered an empty page, without an error either way.

**Loaded through its parent, the subagent's thread holds only its own items.**
On one bare app-server, `thread/resume` of the parent and then of the subagent both succeeded, and `thread/turns/list` at `sortDirection: "asc"`, `itemsView: "full"` -- the adapter's `readTurns` -- paged in the subagent's turns: one turn of 20 items for 0.153.4, one of 30 for 0.153.0, three of 6, 10 and 6 for 0.154.0.
They are `reasoning`, `agentMessage` and `commandExecution` items, and not one `userMessage` among them: neither the parent's copied prompts nor the subagent's own task appears in any turn, in any form.
For a depth-2 0.154.0 subagent, `01a08bec-5fa0-...`, resuming its parent was itself refused the same way, its parent being a subagent too; it was not pursued through the grandparent.

**What agentpane would draw from those turns is what the preview draws.**
Those turns were fed to a fresh `CodexReducer` by `hydrate`, as the adapter does after `readTurns`, and the stored rollout from `~/.codex/sessions` to `extractCodexPreviewTurns`, and the two lists of messages compared position by position on role, the first 40 characters of each text block and each tool call's name.
They agreed at every position: 16 of 16 for 0.153.4, 25 of 25 for 0.153.0, 16 of 16 for 0.154.0.
Both open on the subagent's first assistant message, with no prompt above it.

**So the preview stays as it is.**
The copied parent messages the preview stopped drawing at OW-luvema are absent from the live thread too, so leaving them out is matching live rather than losing something live shows; the preview drew them before only because its own mapper read the copy.
`src/server/sessions/preview.test.ts`'s "draws a subagent's rollout from its own item records, neither following its parent nor drawing what it copied" now cites this section, and it was seen red by forcing `projectRollout` onto its `response_item` fallback, which drew the copied `first prompt` and `first reply` ahead of the subagent's own reply.

**Not established.**
Whether a subagent written by 0.157.1 is refused the same way was not tried, nor what a client would show for one attached through its parent's app-server, which agentpane does not do.

## Pi's system-role messages arrive live and from `get_messages` (OW-wavini)

Run on the home server 2026-10-14 on **`pi 1.2.0`**, each process spawned as `pi --mode rpc --model openrouter/deepseek/deepseek-v4.1-flash:high --session-dir <tmp>` from a `git init`ed scratch directory under `/tmp`, directly rather than through `sbox`; `get_state` read back `deepseek/deepseek-v4.1-flash` at `thinkingLevel: "high"`.
Resumes passed `--session <absolute path>` at spawn, as `PiAdapter.start` does, and one ran a fresh process followed by `switch_session` instead.
The driver was a throwaway Python script, not kept: it sent one short prompt per process, logged every event, and called `get_messages` and `get_entries` before and after the turn.

**What Pi writes.**
The 1.2.0 types (`@earendil-works/pi-ai`, `SystemMessage`) say "The leading system message is the system prompt. Later system messages change it", and `Message` now includes `SystemMessage`.
On the wire the message is a bare `AgentMessage` with keys `content`, `role`, `sections` and `timestamp`, plus `toolsAdded` and/or `toolsRemoved` when the tool set changes, and no `id`.
The leading one had `content: ""`, five tag-wrapped `sections` (`preamble` 169 characters, `tools` 339, `rules` 839, `docs` 1367, `cwd` 39) and ten full tool definitions in `toolsAdded`, about 10.5 KB as JSON.
Its `message_end` payload, `get_messages[0]` and the session file's entry were equal, timestamp included.

**A fresh session emits the leading one live, at the first prompt.**
Before any prompt `get_messages` returned no messages.
The first prompt ran `agent_start`, `turn_start`, `message_start`/`message_end` for the system message, then the user's pair, then the assistant's, `turn_end`, `agent_end` and `agent_settled`.
`turn_end.message` was the assistant message alone, `agent_end.messages` was `[system, user, assistant]`, and no other event carried a `role: "system"` object.
`get_messages` then returned `[system, user, assistant]`, and `get_state.messageCount` was 3: the system message is counted and indexed like any other.

**A resume returns it from `get_messages` and does not emit it again.**
Through `--session` and through `switch_session` alike, `get_messages` held the system message at index 0 before any prompt, and a further prompt with an unchanged configuration emitted only the user and assistant pairs.

**A changed configuration emits a later one mid-conversation.**
No RPC command changes the prompt or the tools; `pi-coding-agent` 1.2.0 diffs the prompt sections and the tool set before each run, so a later system message comes from resuming with different flags, or from an extension changing tools.
Resuming with `--append-system-prompt "Always answer in lowercase."` emitted, after the next `turn_start` and before the user message, a system message with `sections: {addendum: …}` and no tool fields; `get_messages` placed it at index 7, just before that turn's user message, not merged into index 0.
Resuming again with `--tools read,bash` as well emitted a third, with `sections` replacing `tools` and `rules` and `toolsRemoved` naming the eight dropped tools, at index 10.
`--tools` took effect over the tool set restored from the transcript.

**So agentpane holds them in both live paths.**
`reducePiNotification` appends a `message_start` of any role, and `hydrateMessages` takes `get_messages` whole, so both the live first turn and every load put the leading system message into the held transcript, and any later one where it fell; the stored preview, through `storedAgentMessage`, dropped them until OW-wavini.

## The Pi fixtures' event census on `pi 1.2.0` (OW-wudija)

Run on the home server 2026-10-14, between 18:02 and 18:06 local (`-04:00`), on **`pi 1.2.0`**, from the `card/OW-wudija` worktree, by `python3 resources/probes/capture_fixtures.py --backend pi --scenario text --scenario tool-read --scenario tool-edit --scenario compact --timeout 300`, which exited 0.
Each scenario spawned `pi --mode rpc --no-session --model openrouter/deepseek/deepseek-v4.1-flash:high` in a throwaway `PI_CODING_AGENT_DIR`, and every assistant `message_end` of all four named `openrouter/deepseek/deepseek-v4.1-flash` (`models_seen`) at `thinkingLevel: "high"`.
The committed side is the fixtures as they stand in `resources/fixtures/pi/`: `text`, `tool-read` and `tool-edit` captured on `pi 0.84.1` (2026-08-10), `compact` on `pi 0.84.2` (2026-08-18).
Their metas predate `models_seen`, so the model they ran on is not recorded.
The comparison was a throwaway script over the two `.meta.json` censuses and over the key sets of each event, message role and `assistantMessageEvent` type in the two `.jsonl`s; it is not kept.

**No event type was added or removed in any scenario, so no fixture was re-captured.**
All four runs ended with `terminated_cleanly: true` and `dialogs_seen: []`, and `compact` reached `compaction_start` and `compaction_end` with `reason: "manual"`, after the four priming turns.

| Scenario | Lines (0.84.x → 1.2.0) | Counts that moved (0.84.x → 1.2.0) |
| --- | --- | --- |
| `text` | 14 → 15 | `message_start` 2 → 3, `message_end` 2 → 3, `message_update` 4 → 3 |
| `tool-read` | 33 → 41 | `message_start` 4 → 5, `message_end` 4 → 5, `message_update` 15 → 21 |
| `tool-edit` | 42 → 118 | `message_start` 4 → 7, `message_end` 4 → 7, `message_update` 22 → 85, `tool_execution_start` 1 → 2, `tool_execution_end` 1 → 2, `tool_execution_update` 2 → 5, `turn_start` 2 → 3, `turn_end` 2 → 3 |
| `compact` | 3587 → 3968 | `message_start` 8 → 9, `message_end` 8 → 9, `message_update` 3544 → 3923 |

Every other type held its count: one `response` per command sent, and in each run one `agent_start`, `agent_end` and `agent_settled` per prompt.

**One `message_start`/`message_end` pair more in every scenario is Pi's leading system message.**
Each run's first turn opened with a `role: "system"` message carrying `content: ""`, five `sections` (`preamble`, `tools`, `rules`, `docs`, `cwd`) and `toolsAdded`, before the user's pair; that is OW-wavini's subject, recorded in the section above, and left to it.
The rest of the count drift is the model's: `tool-edit`'s model listed the directory with `bash` before appending with a second `bash` call, a third turn the 0.84.1 run did not take, and `message_update` scales with reply and reasoning length.

**What changed is inside events of the same types, all additive.**
No key any 0.84.x event carried was missing from its 1.2.0 counterpart, and the compaction events and the `compact` response kept the same keys.
The version each change is attributed to is a reading of `pi-coding-agent`'s `CHANGELOG.md` for 0.84.1 to 1.2.0, not a measurement.

- The `prompt` response gained `data: {"disposition": "started"}`, which the changelog dates to 0.99.0; Pi's `docs/rpc.md` says a `"handled"` disposition starts no run, so no `agent_settled` follows -- the handled prompts OW-kokotu carries, left to it.
- Assistant messages gained `thinkingLevel`, the per-message level OW-zarine carries, left to it, along with `durationMs` and `responseId`.
  OW-zarine has since landed it; see its section at the end of this file.
- `agent_settled` gained `aborted: false`, dated to 1.1.0.
- `tool_execution_end` and the `toolResult` message gained `durationMs`, dated to 1.1.0 for the event, and `tool_execution_end.result` gained `structuredContent`: the `bash` output, exit code and timing as an object, and for `read` the file text as a string.
- `toolcall_start` gained `id` and `toolName`, dated to 0.84.3.
- `message_update` gained a cumulative `usage` in the three 0.84.1 captures; the 0.84.2 `compact` capture already carried it, as the changelog dates the fix to 0.84.2.
- `thinking_delta` appeared in `tool-read` and `compact`, whose 0.84.x captures had `thinking_start`/`thinking_end` with no delta between them, and `tool-edit`, whose 0.84.1 capture had no thinking sub-event at all, gained all three along with `thinking` blocks in its assistant content; these are `assistantMessageEvent` types inside `message_update`, not census types, and with the earlier model unrecorded they are not attributable to the CLI.

**A re-capture of `tool-edit` would need its directory listing scrubbed.**
This run's first `bash` call was `ls -la`, whose output names the operator's user and group, in the tool result's `content` and `structuredContent` alike; `capture_fixtures.py` scrubs by key and does not reach it.
The run was not kept, so nothing carrying it was committed.

## Pi fixtures that keep their session file (OW-piyulu)

Run on the home server 2026-10-14, at 18:13 and 18:14 local (`-04:00`), on **`pi 1.2.0`**, from the `card/OW-piyulu` worktree, by `python3 resources/probes/capture_fixtures.py --backend pi --scenario tool-read-session --scenario compact-session --timeout 300`, which exited 0.
Each scenario spawned `pi --mode rpc --session-dir <throwaway PI_CODING_AGENT_DIR>/sessions --model openrouter/deepseek/deepseek-v4.1-flash:high`, and every assistant `message_end` named `openrouter/deepseek/deepseek-v4.1-flash` (`models_seen`).
Unlike every earlier Pi capture the runs did not pass `--no-session`, so each wrote exactly one session file under that directory, kept as `resources/fixtures/pi/<scenario>.session.jsonl`; a listing of `~/.pi/agent/sessions` taken before the run matched one taken after it.

| Scenario | Stream lines | File entries |
| --- | --- | --- |
| `tool-read-session` | 33 | `session`, `model_change`, `thinking_level_change`, then `system`, `user`, `assistant`, `toolResult`, `assistant` messages |
| `compact-session` | 1700 | `session`, `model_change`, `thinking_level_change`, then `system`, `user`, `assistant`, `user`, `assistant` messages, then `compaction` |

**The file holds every message the stream does, in the same order, and the stream's system message verbatim.**
The leading `role: "system"` message in each file was deep-equal to the one its stream's `message_end` carried.
After the header, the `model_change` entry had `parentId: null` and every later entry named the one before it, so each file is one branch.

**A compaction is an entry, not a message.**
`compact-session`'s `compaction_end` carried `tokensBefore: 5915` and `estimatedTokensAfter: 5270`, and arrived before the `compact` response, as on `pi 0.84.2`.
The file recorded it as a `type: "compaction"` entry carrying `summary`, `firstKeptEntryId`, `tokensBefore`, `details`, `usage`, `fromHook`, and `systemMessage`, a copy of the leading system message.
Its `firstKeptEntryId` named the second `assistant` message, the run's last.

**Assistant messages carry `thinkingLevel: "high"` on both halves.**
The stream's assistant `message_end`s and the file's assistant messages both had it, beside `durationMs`, `responseId`, and `rawStopReason`.

`src/server/sessions/pi-conformance.test.ts` replays both halves and, when this capture landed, listed two disagreements, a level each live assistant turn named and the preview did not (OW-zarine), and the compaction marker the preview did not draw (OW-livowu).
OW-zarine has since made the preview name each stored reply's `thinkingLevel`, see its section at the end of this file, and OW-livowu has made it draw each `compaction` entry as the marker, where it sits on the branch, so the test lists no difference for either scenario.
The system message is drawn on both sides, as OW-wavini left it.

## Pi's fork, resume and model-restore facts re-measured on `pi 1.2.0` (OW-vijine)

Run on the home server 2026-10-14, on **`pi 1.2.0`**, from the `card/OW-vijine` worktree cut at `271a359`.
By Pi's CHANGELOG, `1.2.0` is ten releases past the `pi 0.87.1` five of the seven sections this re-measures were run on, `1.0.0` among them, and fourteen past the `0.85.1` of the other two.
D18 re-verifies nothing on a version bump; the owner chose to re-measure this set once, because each fact licenses code in `src/server/adapters/pi/process.ts` or `src/client/controller.ts`.
**All six held.**
Every turn ran on `openrouter/deepseek/deepseek-v4.1-flash`: the probes pass `--model openrouter/deepseek/deepseek-v4.1-flash:high`, and the throwaway driver below read `get_state` before every prompt and refused to send one unless it named that model.
The fact 3 to 6 drivers recorded the owner's `~/.pi/agent/settings.json` as sha256 `fc2bbcc0...` before and after each of their runs; the probes behind facts 1 and 2 recorded no hash, and a `sha256sum` by hand before the first probe run and after the last run read the same.
Nothing under `~/.pi/agent/` was written.
The fact 3 to 6 drivers recorded no version either: what shows `1.2.0` is the probes' own records, `cli_versions.pi` in each `fork_probe.py` run and `pi_version` in each `hydrate_window_probe.py` run, and `pi --version` reading `1.2.0` on the home server on 2026-10-14, before and after the runs.

**How facts 3 to 6 were run.**
As in the OW-dojebo, OW-sinoha, OW-riyeku and OW-lehita sections, by a throwaway Python driver speaking LF-framed JSON to `pi --mode rpc --session-dir <workspace>/sessions` directly, not through `sbox` or agentpane's server, logging every stdout and stderr line.
Each fact had its own `PI_CODING_AGENT_DIR` under `/var/tmp/ow-vijine/`, holding copies of `auth.json`, `models-store.json` and `settings.json`, and a `git init`ed workspace beside it.
Every spawn passed `--extension` naming a throwaway `before_provider_request` handler that appended each request payload's `model` and `reasoning` to a file and returned nothing; on this model `reasoning.effort` read `none` for `off`.
None of it is committed; the driver, extension, wire logs and JSON records were left under `/var/tmp/ow-vijine/`.
Every prompt was `Do not use any tools. Reply with exactly: ok`, every reply was `ok`, each cost $0.00005 or less, and no process wrote a line to stderr.

**1. A mid-stream fork succeeds, stops the turn, and keeps the streamed text (OW-sededi, OW-gajesu): held.**
`python3 resources/probes/fork_probe.py --backend pi --no-fixtures`, unchanged, twice, both exiting 0 with `midstream_result: "measured"`.
At the fork itself the streamed-into turn had 55 and 53 `text_delta`s on the wire, `midstream_still_streaming_at_the_fork_itself: true`; the fork answered `success: true`, `isStreaming` read `false` after it, `agent_settled` arrived, and `midstream_messages_tail` was `ALPHA -> ALPHA`.
`midstream_abandoned_tail_chars`, the length of the abandoned file's last assistant entry, read 551 and 519: the reply's beginning, `1\n2\n3\n…`, kept on disk.
In the first run the streaming turn made one tool call before its text (the census counted `toolcall_start`, `toolcall_delta` and `toolcall_end`), so that file held an empty assistant entry for the call and then the text entry; the second made none.
The rest of the cell reproduced what OW-gajesu recorded: `copy_on_write`, `original_file_unchanged`, `active_file_moves_at_fork` and `moved_file_on_disk_at_fork` all `true` in both runs, the moved-to file holding `ALPHA -> ALPHA` at the fork, and `forked_message_present_in_get_messages: false`.
One number differs, and not because the fact moved: `messageCount` after the second-message fork read 3, where OW-gajesu's 0.85.1 run read 2, because Pi has written and counted a leading `role: "system"` message since `0.86.0` (OW-riyeku's section, which cites that release's CHANGELOG); the probe's `midstream_expected_message_count` still says 2, a prediction the cell reports and its exit status never reads.

**2. The abandoned turn ends before the `fork` response, and nothing follows it (OW-dutute): held, three times.**
`python3 resources/probes/hydrate_window_probe.py --backend pi --json <file>`, unchanged, three runs, each exiting 0, forking at 67, 58 and 55 text deltas with the turn still streaming.
In all three the lines from the `fork` request to its response were, in order, `message_update` `thinking_end`, `message_update` `text_end`, `message_end` for the assistant, `turn_end`, `agent_end`, `agent_settled`, then the `fork` response; between it and the `get_messages` answer there was only the `get_state` response; and nothing arrived in the three seconds after.
`get_messages` answered the system message and the two short turns, nothing of the third.
The second process, resuming the abandoned file, saw no line before, between or after its `get_state` and `get_messages` responses, and `get_messages` answered 7 messages.
So `hydrateMessages`' replace is still the truncating merge D24 asks for.

**3. A fork puts the spawn's `--model` back over a model `set_model` chose, unrecorded (OW-sinoha): held.**
Settings copied unchanged, so the default was the pin at `high`; the spawn named `--model openrouter/google/gemini-2.5-flash-lite`, which `get_state` read at `medium`, and no turn ran on it.
`set_model` to the pin read `high`, `set_thinking_level` `low` read `low`, and two prompts each asked for `deepseek/deepseek-v4.1-flash` at `reasoning.effort` `low`.
`fork` at the second user entry answered `cancelled: false` with no line before it, and `get_state` then read `openrouter/google/gemini-2.5-flash-lite` at `low`, `messageCount` 3, on the moved-to file.
The branch read `model_change` gemini, `thinking_level_change` `medium`, `model_change` pin, `thinking_level_change` `high` then `low`, the system message, and the first turn's user and assistant, the leaf on the assistant: the file's last model is the chosen one, and nothing recorded the model in force.
No turn was sent after that fork; a bare `--session` resume of the forked file, which was already on disk, read the pin at `low`.
A second run, after the same fork, sent the adapter's remedy by hand: `set_model` back to the pin announced `thinking_level_changed` `high`, `set_thinking_level` `low` announced `low`, both were appended to the branch, the next turn asked for the pin at `low`, and a bare resume of that file read the pin at `low`.

**4. A fork in a process spawned with a suffixed `--model` puts the suffix's level back, unrecorded (OW-dojebo): held.**
Settings rewritten to name `max` in `modelThinkingLevels` for the pin, so that suffix, chosen level and settings default differed.
Spawned with `--model openrouter/deepseek/deepseek-v4.1-flash:high` and set to `off`, two turns asked for `none`; a fork at the second prompt answered with no line before it, `get_state` read `high`, the branch's last level entry still named `off`, the next turn asked for `high`, and a bare resume of the forked file read `off`.
Set to `low` instead: the turns before asked for `low`, after the fork `get_state` read `high` and the turn asked for `high`, and the bare resume read `low`.
Forked at the first prompt: the branch kept `model_change`, both `thinking_level_change` entries and the system message, `messageCount` 1, and the result was the same, `high` and a turn asking for `high`, with the file's last level `off`.
The unsuffixed control spawned at `max`, the rewritten setting, and after `set_thinking_level` `off` a fork at either prompt left `get_state` at `off`, the next turn asked for `none`, and the bare resume read `off`.

**5. A fork at the first message of a resumed session runs at the settings default when it keeps no message (OW-riyeku): held, and a kept system message counts.**
A session was made under the unchanged settings copy by `--model openrouter/deepseek/deepseek-v4.1-flash:high` and two turns, so it was written by `pi 1.2.0`: header `{"type": "session", "version": 3, ...}`, then `model_change` pin, `thinking_level_change` `high`, a `role: "system"` message, and the two turns.
The header is no guide to the writer: the owner's session files written 2026-09-14 to 2026-09-16, before `0.86.0`, carry `version: 3` too, and only the system message tells them apart.
The throwaway `settings.json` was then rewritten to `defaultModel` `google/gemini-2.5-flash-lite` under `defaultProvider` `openrouter`, `defaultThinkingLevel` `low`, `modelThinkingLevels` emptied, and a fresh `pi --mode rpc` read that model at `low`.
The copies below were resumed bare, `pi --mode rpc --session <copy>`, the shape agentpane's resume spawn takes.

- **Written by 1.2.0, with its system message.**
  The resume read the pin at `high`, `messageCount` 5.
  `fork` at the first user entry answered `cancelled: false` with no line before it, and `get_state` then read `openrouter/deepseek/deepseek-v4.1-flash` at `thinkingLevel: "high"`, `messageCount` 1.
  The branch was `model_change` pin, `thinking_level_change` `high` and the `role: "system"` message, the leaf on the system message, and nothing was appended: the kept system message is a message, and Pi restored the branch's own model and level from it.
  A second copy sent one turn after the same fork, which asked for `deepseek/deepseek-v4.1-flash` at `reasoning.effort` `high`, and the forked file read those three entries, then the turn's user and assistant, with no model or level entry added.
- **The same file with its system message removed**, the first user message reparented onto the `thinking_level_change`.
  The resume read the pin at `high`, `messageCount` 4; after the fork `get_state` read `openrouter/google/gemini-2.5-flash-lite` at `low`, `messageCount` 0, and the branch read the kept `model_change` and `thinking_level_change` `high`, then a new `model_change` naming gemini and a `thinking_level_change` `low`, the leaf on the last.
  No turn was sent.
- **A copy of one of the owner's own files**, the 2026-09-14 one OW-riyeku used, its branch holding `thinking_level_change` `off`, `model_change` `moonshotai/kimi-k2.6` and `model_change` pin ahead of its first user message and no system message.
  The resume read the pin at `high`, `messageCount` 34; the fork read gemini at `low`, `messageCount` 0, with the same two entries appended.
- **The remedy, by hand**, on another system-less copy: after the same fork, `set_model` to the pin announced nothing and read `low`, since no `modelThinkingLevels` entry named it, and `set_thinking_level` `high` announced `high`; the turn after asked for the pin at `high`, and the forked file held the six entries, then a system message, then the turn.

None of these forked files was on disk when its process exited unless a turn had run, as OW-riyeku recorded on `0.87.1`; the `0.99.0` CHANGELOG's "The session file is now created when the first user message is sent" changed nothing these runs needed, since every one forked from a file a turn had already written.
What it did change is when a new session's own file appears: on `1.2.0`, at its first user message's `message_end`, where OW-bohodu read the first reply's end on `0.87.1`; a first-message fork's branch is written the same way, with its first user message (OW-tigaye, below).
A first pass took the system-less copies from the file after the trailing `thinking_level_change` below had been appended; they resumed at `low` rather than `high` and forked to the same answers, and the copies recorded above were cut before it.

**And a level changed after the turns.**
In the same process, after the second turn, `set_thinking_level` `low` announced `low` and appended a `thinking_level_change` `low` after the last assistant message, and the file was copied; no further turn ran.
A bare resume of that copy read the pin at `low`, `messageCount` 5.
`fork` at the first user entry answered with no line before it, and `get_state` read `openrouter/deepseek/deepseek-v4.1-flash` at `thinkingLevel: "high"`, `messageCount` 1, the branch `model_change` pin, `thinking_level_change` `high` and the system message, nothing appended.
So such a fork runs at the level the kept branch recorded, `high`, not the `low` in force when it was cut.
The level was changed after the second turn rather than the first; a fork at the first user message keeps nothing past the system message either way.

**6. A resume that clamps the recorded level, or is given an override, records no level (OW-lehita): held.**
A session spawned with `--model openrouter/deepseek/deepseek-v4.1-flash:high` ran one turn, and its file read `session`, `model_change`, `thinking_level_change` `high`, then the system, user and assistant messages: six lines, as on `0.87.1`.
With the copy's `thinkingLevel` hand-edited to `minimal`, which the model lacks, a bare resume read `low`, `get_entries` still named `minimal` only, the file still held six lines, the turn asked for `reasoning.effort` `low`, the file grew by its user and assistant alone, and a second bare resume read `low` with `minimal` still the only level.
Resumed with `--model openrouter/deepseek/deepseek-v4.1-flash:low`, `get_state` read `low` and the turn asked for `low`; with `--thinking off`, `off`, and the turn asked for `none`.
Each file grew by the turn's messages alone, and a bare resume of each read `high`, the level recorded before the override.
Where OW-lehita's `0.87.1` run rested on `get_state` and on missing thinking blocks for the level those turns ran at, the payloads here show it.

**What agentpane makes of it.**
Nothing moved, so no code changed; the copies of each fact that name a version now name `1.2.0` beside it.
`fork` in `src/server/adapters/pi/process.ts` re-sends the parent's model and level only when `get_state` answers `messageCount` 0, and the fact-5 runs again found a kept system message counted, so on a file written since `0.86.0` a first-message fork never reaches that re-send and runs at what the kept branch recorded.
That is the parent's model and level unless one changed after the first turn: read from the code, not run through it, a process resumed after that change has chosen nothing for the adapter to re-send, so the level-changed fork above would have run at `high`, where D23 holds a fork that keeps no turn to the parent's `low` as it stood when cut.

**Not established.**
Nothing here went through `sbox`, agentpane's server, the browser or Emacs, and the adapter's re-sends were run as commands by hand, not through the adapter.
No turn ran on a snapped-back or settings-default fork, so what such a turn would run on rests on `get_state`.

## Pi stamps each reply with its level, and `get_messages` carries it (OW-zarine)

Run on the home server 2026-10-14, from 19:16:57 to 19:17:01 local (`-04:00`), on **`pi 1.2.0`** (`pi --version` before the run), from the `card/OW-zarine` worktree cut at `8d6330d`.
The driver was a throwaway Python script, not kept, speaking LF-framed JSON to `pi --mode rpc --session-dir <scratch>/sessions --model openrouter/deepseek/deepseek-v4.1-flash:high` directly, not through `sbox` or agentpane's server, from a `git init`ed scratch directory under `/tmp`.
It read `get_state` before every prompt and refused to send one unless it named `deepseek/deepseek-v4.1-flash`.
Every prompt was `Do not use any tools. Reply with exactly: ok`, every reply was `ok`, and each cost $0.00006 or less; no process wrote a line to stderr.

`PI_CODING_AGENT_DIR` pointed at a scratch directory holding copies of `auth.json`, `models-store.json` and `settings.json`, because a first attempt without it could not run a turn: in this session's sandbox the home server's `~/.pi/agent/` was mounted read-only, and Pi warned on stderr that it could not take `settings.json.lock` and refused the `prompt` with `Credential store read failed for openrouter: EROFS: read-only file system, mkdir '/home/ark3/.pi/agent/auth.json.lock'`.
The owner's `settings.json` read sha256 `fc2bbcc0...` before and after.

**What ran.**
One process ran three turns: the first at `high`, as spawned, then one after `set_thinking_level` `low`, then one after `set_thinking_level` `off`, each `get_state` reading back the level just set.
Then it answered `get_messages`, and exited.
A second process resumed the file with `--session <file>` and answered `get_state` and `get_messages`; it also passed the pinned `--model` with its `:high` suffix, which agentpane's resume spawn does not, so it read `high` though the file's last level entry was `off`.

**In this run each reply's `message_end` carried `thinkingLevel`, and its `message_start` did not.**
Every assistant `message_start` carried neither `thinkingLevel` nor `providerThinkingLevel`.
That is not every `message_start`: read at the source, `streamAssistantResponse` emits one as a copy of the finished, stamped reply when the stream ends without a `start` event.
Each `message_end` carried `thinkingLevel`, `high`, `low` and `off` in turn, and no `providerThinkingLevel`, with `api: "openai-completions"` and `provider: "openrouter"`.

**`get_messages` carries it, live and after a resume.**
Both `get_messages` answers held the three assistant messages with the level each ran at, the resumed one while `high` was in force:

```json
{"role": "assistant", "model": "deepseek/deepseek-v4.1-flash", "timestamp": 1792019818399, "thinkingLevel": "high"}
{"role": "assistant", "model": "deepseek/deepseek-v4.1-flash", "timestamp": 1792019819172, "thinkingLevel": "low"}
{"role": "assistant", "model": "deepseek/deepseek-v4.1-flash", "timestamp": 1792019819803, "thinkingLevel": "off"}
```

The session file held the same three values on its assistant messages, each after the `thinking_level_change` entry naming it.

**What the two fields mean, read at the source in `pi 1.2.0`.**
`thinkingLevel` is Pi's own level, the one the picker and `thinking_level_change` use: `streamAssistantResponse` in `pi-agent-core`'s `agent-loop.js` assigns `config.reasoning ?? "off"` onto the finished reply, `config.reasoning` being the agent's level as `prepareRequest` left it, which `setThinkingLevel` in `pi-coding-agent`'s `core/agent-session.js` has already clamped to the model.
So a model that does not reason is stamped `off`, as is a reasoning model run at `off`.
`providerThinkingLevel` is the provider's own effort string, after the model's `thinkingLevelMap`: in `pi-ai` only `anthropic-messages` sets it, for a model whose compat has `supportsMidConvoEffort`, and `pi-messages` copies it from its server's answer.
The pinned model goes through `openai-completions`, which never sets it, and this run saw none.

**What agentpane makes of it.**
`withLoadedEfforts` in `src/server/adapters/pi/reducer.ts` names a loaded turn by its message's `thinkingLevel`, unclamped, and reads only a turn without one from the session file's entries, so the mislabel of a level its model has since dropped is left to turns written before the stamp.
The live reducer renames a turn `message_start` named by the stamp at `message_end`, and one `message_start` left unnamed takes the level in force as it ends, as before; and `storedAgentMessage` in `src/server/sessions/preview-message.ts` names a stored reply by it, except `off`, which a file cannot tell from a model that does not reason.
`thinkingLevel` names the turn rather than `providerThinkingLevel` because it is in the vocabulary the rest of agentpane speaks and is on every reply the agent loop makes.
A reply built outside that loop carries no stamp: read at the source, `handleRunFailure` in `pi-agent-core`'s `agent.js` builds a run failure's error or aborted reply without one, so such a turn, like one written before the stamp, is read from the entries.

**Not established.**
No turn ran on a model that does not reason, so its `off` stamp rests on the source.
No turn ran under a resume's `--model` suffix or `--thinking` override, so that a stamped turn records the override, where no entry does, rests on the source too; so does a virtual model's routing, which can change the level a request runs at.
No model on `anthropic-messages` or `pi-messages` ran, so `providerThinkingLevel` was never seen present.
Nothing here went through agentpane's server, the browser or Emacs.

## A second Pi prompt sent before the first's `agent_start` is refused, and an extension command's is answered with nothing (OW-kokotu)

Run on the home server 2026-10-14, five runs between 19:40:42 and 19:46:40 local (`-04:00`), on **`pi 1.2.0`** (`pi --version`, recorded by the probe in each run), from the `card/OW-kokotu` worktree cut at `854a8f0`.
The vehicle is `resources/probes/agentpane_pi_prompt_window_probe.py`, committed in `ea22bcf`:

```bash
python3 resources/probes/agentpane_pi_prompt_window_probe.py --part rpc                    # run 1
python3 resources/probes/agentpane_pi_prompt_window_probe.py                               # run 2
python3 resources/probes/agentpane_pi_prompt_window_probe.py --part agentpane --skip-build # runs 3 and 4
python3 resources/probes/agentpane_pi_prompt_window_probe.py --skip-build                  # run 5
```

Runs 1 to 4 ran a draft without the `idle_steer` cell and the `model_on_wire` field; run 5 is the committed probe.
Every model call was pinned with `--model openrouter/deepseek/deepseek-v4.1-flash:high`: part `rpc` passes it on Pi's command line, and `get_state` answered `openrouter/deepseek/deepseek-v4.1-flash` at `high`; part `agentpane` passes it through the create route's `model` field, and run 5 read `openrouter/deepseek/deepseek-v4.1-flash` back off the wire.
Every prompt asked for one word, and every reply was that word.

**The configuration is this machine's.**
`PI_CODING_AGENT_DIR` pointed at a scratch copy of `~/.pi/agent`'s `auth.json`, `models-store.json` and `settings.json`, plus its `extensions/` directory dereferenced: `auto-read-agents-refs.ts` and `background-jobs.ts`, the two user extensions installed on the home server.
`get_commands` listed three commands, all `source: "extension"`: `refs` from `auto-read-agents-refs.ts`, and `llama` and `mcp` from `builtin:llama.cpp` and `builtin:mcp`, which Pi 1.2.0 loads unless `--no-extensions` is passed.
No prompt template or skill was listed.
The workspace was an empty directory under `/var/tmp` holding only `.sandbox-workspace`, which `sbox` needs to find a workspace outside a git repository; so no `AGENTS.md` was in it, and `auto-read-agents-refs.ts`'s `before_agent_start` handler had nothing to add.
Part `rpc` ran Pi directly, not through `sbox`; part `agentpane` ran the production chain, `direnv exec <workspace> sbox -- pi --mode rpc --model <ref>`, spawned by the built server, with a `pi` shim teeing Pi's stdin and stdout.

### The window, at Pi's RPC

**The response comes before `agent_start`, and the gap is well under a millisecond.**
Fifteen prompts across runs 1, 2 and 5, each awaited to `agent_settled` before the next, all answered `{"disposition": "started"}`.
Measured on the probe's clock from the `write()`, the response arrived after 7.8, 5.5, 4.1, 1.8 and 4.1 ms in run 1, 13.1, 2.6, 3.9, 3.6 and 3.9 ms in run 2, and 8.2, 5.0, 3.9, 3.7 and 3.8 ms in run 5.
`agent_start` followed the response by 0.1 to 0.6 ms, every time in a later `read()` chunk than the response.
No model call is inside that window: read at the source, `_startRun` in `core/agent-session.js` sets the session busy, runs `_prepareRun`, which awaits `before_agent_start` handlers and any compaction, emits the response, and only then calls the agent loop that emits `agent_start`.
So its width depends on the handlers and compaction, not on the model, and with this configuration's handlers it was a few milliseconds.

**A bare second prompt in that window is refused, and Pi is busy before it has even answered the first.**
With two bare `prompt` commands in one `write()` (runs 1, 2 and 5), the second was answered `success: false` with `Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.`, and that refusal came out **before** the first's `started` response and its `agent_start`.
With the second written by the reader thread the instant it parsed the first's response line, before it read anything after it (same three runs), it was refused with the same error; `agent_start` had not been read by then, but it may already have been in the pipe, so that cell does not show which side of `agent_start` Pi was on.
One run started and settled in each case; the refused text never appeared as a user message.
So as of `pi 1.2.0` the rule in Pi's `docs/rpc-commands.md` -- a `prompt` without `streamingBehavior` while the agent is streaming "returns an error" -- holds from the moment Pi accepts a run, before its response, not only once `agent_start` is out.

**With `"steer"` the same second prompt is queued into the first's run, and on an idle session `"steer"` changes nothing.**
The second prompt carrying `streamingBehavior: "steer"` in the same `write()` (runs 1, 2 and 5) was answered `{"disposition": "queued"}`, after a `queue_update` naming it in `steering` and before the first's response; both user messages went into the one run, the queued one drained right after the first, and one assistant reply and one `agent_settled` followed.
A single prompt carrying `"steer"` while Pi was idle (run 5) was answered `{"disposition": "started"}` and ran an ordinary turn.

### The window, through agentpane's prompt route

**Two POSTs sent together: the one that reached Pi second went out bare and was refused with a 500.**
In runs 2 to 5, two threads released by one barrier each POSTed a one-word prompt to `/prompt`.
In all four, the stdin tap held both `prompt` commands **without** `streamingBehavior`, Pi answered the first `started` and the second `success: false` with the error above, and the route answered that POST **500**, body `{"error": "internal_error", "detail": "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message."}`, 70 to 98 ms after release; the other POST was 202 after 14 to 23 ms.
The SSE wire carried one turn, `isStreaming` true then false, with only the admitted prompt's user message, and no `error` event for the refused one.
The cause was the adapter's, read at the code then: `SessionManager.submit` runs a session's submits one at a time (`#serially`), so the second is issued as soon as the first's `submit()` resolves on Pi's response; `PiAdapter.submit` set `streamingBehavior` only when `this.state.isStreaming`, which `reducePiNotification` sets at `agent_start`; and Pi writes the response and `agent_start` separately, the second after the first (at the RPC above, always in a later `read()`), so the reducer had not seen `agent_start` when the second submit was built.
A prompt that ran into this was not steered, as D16 says a mid-turn prompt on Pi is.
Since OW-wibude (2026-10-14) the adapter sends `"steer"` on every prompt, and the same cell re-run on `pi 1.2.0` answered both POSTs 202 with both prompts steered ("Two Pi prompts posted together are both steered, and both answered 202 (OW-wibude)", below).

**A POST sent after the first's 202 is steered.**
In the same four runs a second POST sent the moment the first returned 202, about 4 ms after the first was sent, carried `streamingBehavior: "steer"` on stdin, was answered `{"disposition": "queued"}`, and was 202; its user message and its reply arrived in a second round of the same run, inside one `agent_start`…`agent_settled` span, as OW-yuyofu found mid-turn on `pi 0.85.1`.
So agentpane's window was from a prompt being issued to Pi until the adapter had read that run's `agent_start`, and in these runs only a submit queued behind another inside agentpane landed in it; OW-wibude closed it.

### A prompt an extension command handles

**At the RPC, each of the three commands was answered `handled`, with no run.**
`/refs`, `/llama` and `/mcp`, each sent as a bare `prompt` (runs 1, 2 and 5), were answered `{"disposition": "handled"}`, each preceded by an `extension_ui_request` with method `notify`: `No @references found in AGENTS.md files` (`info`), `/llama is available in interactive mode` (`warning`), and `No MCP servers configured. Add them to <state dir>/mcp.json or .pi/mcp.json.` (`info`).
In the five seconds after each, Pi emitted nothing else: no `agent_start`, no message, no `agent_settled`.
Read at the source, `AgentSession.prompt` hands a message starting with `/` to `_tryExecuteExtensionCommand` before anything else, and answers `handled` for an extension command or an `input` handler that consumes the text; prompt templates and `/skill:` forms are expanded and start a run, so they answer `started`.

**Through agentpane, the prompt route answers 202 and the wire says nothing at all.**
In runs 2 and 5 each of the three, and in runs 3 and 4 `/mcp`, was POSTed as the prompt's text, which agentpane passes to Pi unchanged (OW-73); Pi answered `handled` after the same `notify`, and the route answered **202**.
For five seconds after each 202 the SSE stream carried **no event under the session's handle**: no status, no upsert, no error, no notice.
`isStreaming` stayed false, the transcript gained no message, and the `notify` text reached neither wire, because `reducePiNotification` then dropped every fire-and-forget `extension_ui_request`.
Since OW-fusoba (2026-10-14) that `notify` reaches both wires as a notice of kind `notify`, so in what follows the prompt no longer vanishes with nothing in its place: the command's answer shows as a notice.
Since OW-dulipe (2026-10-14) the route answers such a prompt 200 `{"disposition": "handled"}` instead of 202, as OW-wibude's run below observed for `/mcp`.
Nothing on the server waited for a run: the ordinary prompt POSTed next went out bare, was answered `started`, and ran and settled normally, in every run.

**What each client shows, read at the code and not run.**
Neither client was driven; the browser reads that SSE stream, and the Emacs helper reads the same stream through `openEvents` in `src/emacs/sse.ts` and forwards it, so the wire above is what both had.
The browser's `submit` in `src/client/controller.ts` clears the draft on the 202, and `armBadge` in `App.svelte` has already armed the turn-done watch (`watchSubmit` in `src/client/favicon.ts`) and the follow arm, which `disarmSubmit` takes off only for a submit that failed.
Emacs's `agentpane--send-prompt` arms `agentpane--watch-submit` as the prompt goes out and abandons it only for a prompt the server refused or that never went out, and a 202 is neither.
So in both the prompt vanishes with nothing in its place, and the watch stays waiting on the session's handle, to end at the next turn that streams there, whoever started it.

**Not established.**
No `input` handler consuming a prompt was exercised; none is installed on the home server.
Nothing here was a handled prompt sent while a turn streamed, for which agentpane sends `"steer"` and Pi, as read at the source, runs the command at once.
Whether Pi before 1.2.0 counted a run busy before its response was not measured, so this does not say whether the agentpane race above is new with 1.2.0; the adapter sent the second prompt bare either way.
The abort-in-the-window behaviour the 1.2.0 changelog names was not measured.
No real browser or Emacs ran.

## A Pi session's file appears at its first user message, and a fork at that message has none when `fork` returns (OW-tigaye)

Run on the home server 2026-10-14, on **`pi 1.2.0`** (`pi --version`, recorded by the probe in each run), from the `card/OW-tigaye` worktree cut at `6beba55`.
The vehicle is `resources/probes/agentpane_pi_fork_first_turn_probe.py`, committed in `f0542fc`, which the two recorded runs ran from, at 20:01:15 and 20:01:47 local (`-04:00`):

```bash
python3 resources/probes/agentpane_pi_fork_first_turn_probe.py               # run 1
python3 resources/probes/agentpane_pi_fork_first_turn_probe.py --skip-build  # run 2
```

Two passes of a draft ran a few minutes earlier, `--part rpc` and then `--part agentpane`, and answered as the recorded runs did; the draft's agentpane part also asked the listing about the parent after the first-turn fork and about the fork after its turn, and re-attached the parent after the fork, which the committed probe does not, for the reason under "Not established"; both still ask the listing about the session before any prompt and about the fork as it attaches, and re-attach the session before any prompt.
Every model call was pinned with `--model openrouter/deepseek/deepseek-v4.1-flash:high`: part `rpc` passes it on Pi's command line, and `get_state` answered `openrouter/deepseek/deepseek-v4.1-flash` at `high`; part `agentpane` passes it through the create route's `model` field, and both runs read `openrouter/deepseek/deepseek-v4.1-flash` back off the wire.
The configuration is OW-kokotu's, above: a scratch `PI_CODING_AGENT_DIR` holding copies of `auth.json`, `models-store.json` and `settings.json` and the dereferenced `extensions/` (`auto-read-agents-refs.ts`, `background-jobs.ts`), a workspace under `/var/tmp` holding only `.sandbox-workspace`, part `rpc` on `pi --mode rpc --session-dir <scratch> --model <ref>` directly, and part `agentpane` on the production chain through the built server with a teeing `pi` shim.
The owner's `~/.pi/agent/settings.json` read sha256 `fc2bbcc0...` before the first pass and after the last run.
Each run's long turn was the smoke probes' handbook prompt, cut a few hundred characters in; every short turn asked for one word and got it.

The question came from the source, read before the run.
As of `pi 0.87.1` a new session's file was written only once its first turn's reply ended (OW-bohodu, above), the runtime's `fork` threw `This session has not been saved yet` when the current file was not on disk, and `createBranchedSession` wrote a new branch at once only when it kept an assistant message.
In the `1.2.0` source the refusal is still there, and both the first write and `createBranchedSession` wait for a user or assistant message instead.
The `0.99.0` CHANGELOG says "The session file is now created when the first user message is sent".
The server's fork route aborted nothing then (both clients abort a streaming Pi turn first), so a raw request reached whatever Pi answers; since ark3/agentpane#47 `PiAdapter.fork` stops the session first.

### When the file appears

**Named at start, absent until the first user message's `message_end`, and present from that line on.**
Before any prompt, in both runs, `get_state` named a `sessionFile` that did not exist, the session directory was empty, and it stayed empty through every command below.
The probe's reader thread stat'ed the file as each stdout line was parsed.
It was absent at the `prompt` response, `agent_start`, `turn_start`, the system message's `message_start` and `message_end`, and the user message's `message_start`, and present at the user message's `message_end`, 22 and 16 ms after the prompt was written and before any assistant event; read at the source, `_handleAgentEvent` in `core/agent-session.js` appends the message at its `message_end` and `_persist` in `core/session-manager.js` writes the whole file once the session holds a user or assistant message.
A fork's branch that kept no such message behaved the same way: its first turn's samples read absent through the user `message_start` and present from its `message_end`, in both runs.
So on `pi 1.2.0` OW-bohodu's "writes it when the first turn's reply ends" no longer holds; the write is at the first user message, still inside the first turn.

### A fork before the first assistant reply

**At Pi's RPC, before any prompt, nothing can be forked, and only `clone` reaches the refusal.**
`get_fork_messages` answered an empty list and `get_entries` named only a `model_change` and a `thinking_level_change`.
`fork` at an id no entry has, and at each of those two entries, answered `success: false`, `Invalid entry ID for forking`: `fork` accepts only a user message.
`clone` answered `success: false`, `This session has not been saved yet. Send a message before cloning or forking it.`, which is the refusal the card asked after, in `1.2.0`'s wording; `clone` forks *at* the current leaf, here a setup entry, and so meets the on-disk check.
`get_state` afterwards named the same file, still absent.

**During the first turn, before the first assistant `message_end`, a fork at the first user message succeeds and stops the turn.**
`get_fork_messages`, sent after the user `message_end`, named the first user message, and the reader thread sent `fork` at it on the 30th `text_delta` in both runs, with no assistant `message_end` yet and the parent file on disk; the probe's `text_deltas` field, which kept counting until the `fork` response was parsed, read 30 and 34.
Between that write and the `fork` response came the assistant `message_end` with `stopReason: "aborted"`, `turn_end`, `agent_end`, `agent_settled` and the `background-jobs.ts` status line; the response, `success: true`, `cancelled: false`, followed about 0.13 s after the write.
`get_state` then read `isStreaming: false`, `messageCount` 1 (the kept system message), at the pinned model at `high`.
The parent's file held `session`, `model_change`, `thinking_level_change`, the system and user messages, and the aborted reply's first 315 and 394 characters.
Because the file now exists from the user message's `message_end`, every entry `fork` accepts is already on disk when it can be named, so the refusal is unreachable through `fork` on `1.2.0`: that is read from the source, and these runs found nothing to contradict it.
On `0.87.1`, read at the source and not run, a fork at the first user message during the first turn would have met it, since that message's parent is the system message and the file was not yet written.

**Through agentpane, the fork route answered 500 for Pi's `Invalid entry ID for forking`, and the session was unharmed.**
Before any prompt, `GET .../fork-points` answered 200 with no points, and `POST .../fork` with `{"entryId": "no-such-entry"}` answered **500**, body `{"error": "internal_error", "detail": "Invalid entry ID for forking"}`, in both runs; the stdout tap held Pi's `fork` response `success: false` with that error, and the server log the line `session pi:<file>: Invalid entry ID for forking`.
No SSE event followed under the session's handle; its row still read `attached`, not streaming, and a re-attach answered 200 under the same handle; the file was still absent.
The status was the code's, read there at the time: `PiAdapter.fork` let the `PiCommandError` that `sendCommand` rejects with propagate, and `createApp`'s `fetch` maps only `BackendRefusedError` to 400 `backend_refused`, so by the code any fork Pi refused, `This session has not been saved yet` included, was a 500 `internal_error`; only the invalid-entry case went through the route here.
Since OW-rasiwa, `PiAdapter.fork` turns Pi's error answer to the `fork` command into a `BackendRefusedError`, so the route answers it 400 `backend_refused` with Pi's message and logs no internal error; that is asserted in `src/server/adapters/pi/process.test.ts` and was not re-run live.
The Emacs helper's `sessions/fork` passes the route's status through as the JSON-RPC error code (`toRpcError` in `src/emacs/helper.ts`), so it answered `code` 500 then and answers 400 since; both read, not run.
Neither client sends this request: both list `fork-points` first, and before a prompt there are none.

**Through agentpane, a fork at the first user message during the first turn answers 201, and the turn stops.**
With the session streaming and 337 and 314 characters of the reply on the wire, `fork-points` named the first user message and `POST .../fork` at it answered **201** in 0.18 s, `{"ref": {...}}` naming a new file, in both runs; no assistant `message_end` had reached the stdout tap before the request.
On the tap, Pi's assistant `message_end` with `stopReason: "aborted"`, `agent_end` and `agent_settled` came before the `fork` response, and the adapter's `get_state`, `get_messages`, `get_entries` and `get_available_models` after it.
Under the parent's handle the wire carried `status` with `isStreaming: false` and then `ended`, as `#forkOnto` intends; the parent's file held the system and user messages and the reply's first 337 and 314 characters, as it did at the response.
The fork attached with 200 under a handle of its own, not streaming, its transcript the system message alone, and a one-word turn on it answered 202 and ran with no `error` or `notice` on the wire.

### Whether the fork's file is on disk when `fork` returns

**A fork at the first user message: no.**
At the RPC, the directory listing the reader thread took as it parsed the `fork` response held the parent's file alone, in both runs, and the moved-to file `get_state` named was still absent after it; the same held for an idle fork at the first user message of the one-turn file the later-message fork below left.
Through agentpane, the returned ref's file was absent when the response was read and 3 s later, and appeared with the fork's first turn, holding `session`, `model_change`, `thinking_level_change`, the system message, and that turn's user and assistant messages; `#forkOnto` already starts such a fork's container at `onDisk: false`.
This is `createBranchedSession` deferring a branch with no user or assistant message to `_persist`, read at the source.

**A fork at a later user message: yes.**
At the RPC, forked idle at the second user message of a file two turns long, the listing at the `fork` response already held the new file, in both runs, carrying `session`, `model_change`, `thinking_level_change`, the system message and the first turn, `messageCount` 3, and the forked-from file was unchanged.
That is what OW-gajesu found on `0.85.1` and OW-vijine twice on `1.2.0`, and all of those forks were at the second user message.

### What agentpane makes of it

Nothing in `src/` depends on either answer: `#forkOnto` sets `onDisk: false` whatever the fork's file, and the refusal before the first reply is unreachable through the clients.
The 500 for a refused fork is the one finding against agentpane, and it was not changed here.
The copies of OW-bohodu's `0.87.1` timing, and of "the fork's file is on disk when `fork` returns", now name the version and fork point each was measured at.

**Not established.**
The relocated `PI_CODING_AGENT_DIR` moves Pi's store and not the server's index, which walks `~/.pi/agent/sessions` whatever the variable says (the harness defect OW-lajehi's section records), and that directory is mounted read-only in this session's sandbox; so nothing here says how the listing or a re-attach treats the parent or the fork after the fork.
The draft's re-attach of the parent after the first-turn fork answered 404 `no such session` with the parent's file on disk, which is that defect, not a finding.
Nothing ran on `pi 0.87.1`, so what a first-turn fork answered there rests on the source.
A first turn forked before its user `message_end` could not be tried, since no fork point exists then.
No real browser or Emacs ran.

## The home server's Pi store, surveyed for what agentpane does not read (OW-tadoju)

Run on the home server 2026-10-14, first at 20:29 local (`-04:00`) and last at 20:48 after the review's fixes, on **`pi 1.2.0`** (`pi --version` before each run) and `bun 1.4.0`, from the `card/OW-tadoju` worktree, by `bun resources/probes/pi_store_survey.ts`, which read `~/.pi/agent/sessions` and wrote nothing.
The store held 13 files, 9 last modified in 2026-09 and 4 in 2026-10.
The months are the UTC month of each file's mtime, which is its last write; a Pi file does not name the Pi version that wrote it, so a month only brackets the versions that may have.
The full output of the last run follows the findings; it was read through before this was committed, and it holds no text, path, name or other value from the store.
Every file under the root had a Pi session header and every directory and file was readable, so nothing was skipped; the earlier run's census and lists were the same.

**Three entry types are read by no reader.**
`session_info` (4, all 2026-09) carries the session's `name`, which the listing reports as `null` for every stored Pi session; reading it is OW-yilene's.
`model_change` (16) and `thinking_level_change` (14) are read by the live adapter's reducer in `src/server/adapters/pi/reducer.ts` and not by the preview.
None of the 27 assistant messages in the 2026-09 files carries `thinkingLevel` and all 77 in the 2026-10 files do, so read at the code, a pre-stamp reply gets no effort label in the preview where `withLoadedEfforts` names an attached session's from the entries.

**Nothing in this store is dropped whole.**
Every message role (`user`, `assistant`, `toolResult`, `system`) and content block type (`text`, `thinking`, `toolCall`) is one `storedAgentMessage` names, and no line failed to parse.

**Eight keys reach the preview wire only through a spread.**
They are the assistant's `rawStopReason`, `responseId`, `durationMs`, `responseModel` and `errorMessage`, the thinking block's `thinkingSignature`, and the tool result's `durationMs` and `details`.
`errorMessage` is the one a client reads by name: both clients draw it on a reply whose `stopReason` is `error` (`src/client/render/Message.svelte`, `src/emacs/nodes.ts`), so it reaches them only because the assistant branch spreads; the one in this store sat on an `aborted` reply, which carries no `rawStopReason`.
Both `durationMs` keys appear only in the 2026-10 files.

**Six keys are dropped.**
Each entry's `id` and `parentId`, the header's `id`, `version` and `parentSession`, and the user message's own `timestamp`, which the entry's stands in for.
`version` read `3` on all 13 headers; no reader checks it.

**One entry starts an in-file branch.**
In one 2026-10 file of 49 entries, the sixth after the header is a user message whose `parentId` names the system message three lines up, past a user message and an `aborted` reply.
`extractPiPreviewTurns` then read every message line in file order, so the preview drew that abandoned pair ahead of the branch the file goes on with; since OW-gogoka it draws only the branch from the file's last entry back by `parentId`, which is the one `pi 1.2.0`'s `SessionManager` takes as a loaded file's leaf.
A throwaway Python script over the `parentId` chains, printing only positions, types and roles, found it before the probe counted it, and the probe was then given the count.
Not established: what an attached session draws for that file, which no run here tried.

**Not seen in this store.**
`pi 1.2.0`'s `SessionEntry` union, in `dist/core/session-manager.d.ts` of the `@earendil-works/pi-coding-agent` package under the home server's global Bun install (`~/.bun/install/global/node_modules/`, where `which pi` resolves; not in this checkout), also declares `compaction`, `branch_summary`, `custom`, `custom_message`, `context_edit`, `label` and `usage` entries, and its messages module the `bashExecution`, `custom`, `branchSummary` and `compactionSummary` roles; none occurred here, nor did an image block.
The work laptop's store, used daily across many Pi versions with extensions and MCP, is where they would show up; the README entry for the probe names the command to run there.

```text
Pi session store survey: structure only, never content (resources/probes/pi_store_survey.ts).
session files 13, lines 302, unparseable lines 0, non-object lines 0
skipped: files without a Pi session header 0, unreadable directories 0, unreadable files 0

== Census, by UTC month of file mtime ==

-- 2026-09: 9 files; 0 entries not parented on the line before, in 0 files --
entry(message)  58
  id: string 58
  message: object 58
  parentId: string 58
  timestamp: string 58
  type: string 58
entry(model_change)  12
  id: string 12
  modelId: string 12
  parentId: null 8, string 4
  provider: string 12
  timestamp: string 12
  type: string 12
entry(session_info)  4
  id: string 4
  name: string 4
  parentId: string 4
  timestamp: string 4
  type: string 4
entry(thinking_level_change)  10
  id: string 10
  parentId: null 1, string 9
  thinkingLevel: string 10
  timestamp: string 10
  type: string 10
  thinkingLevel = high 9, off 1
header(session)  9
  cwd: string 9
  id: string 9
  parentSession: string 3
  timestamp: string 9
  type: string 9
  version: number 9
  version = 3 9
message(assistant)  27
  api: string 27
  content: array 27
  model: string 27
  provider: string 27
  rawStopReason: string 27
  responseId: string 27
  role: string 27
  stopReason: string 27
  timestamp: number 27
  usage: object 27
  stopReason = stop 14, toolUse 13
message(assistant).content[text]  14
  text: string 14
  type: string 14
message(assistant).content[thinking]  15
  thinking: string 15
  thinkingSignature: string 15
  type: string 15
message(assistant).content[toolCall]  17
  arguments: object 17
  id: string 17
  name: string 17
  type: string 17
message(assistant).usage  27
  cacheRead: number 27
  cacheWrite: number 27
  cost: object 27
  input: number 27
  output: number 27
  reasoning: number 27
  totalTokens: number 27
message(assistant).usage.cost  27
  cacheRead: number 27
  cacheWrite: number 27
  input: number 27
  output: number 27
  total: number 27
message(toolResult)  17
  content: array 17
  details: object 1
  isError: boolean 17
  role: string 17
  timestamp: number 17
  toolCallId: string 17
  toolName: string 17
message(toolResult).content[text]  17
  text: string 17
  type: string 17
message(user)  14
  content: array 14
  role: string 14
  timestamp: number 14
message(user).content[text]  14
  text: string 14
  type: string 14

-- 2026-10: 4 files; 1 entries not parented on the line before, in 1 files --
entry(message)  197
  id: string 197
  message: object 197
  parentId: string 197
  timestamp: string 197
  type: string 197
entry(model_change)  4
  id: string 4
  modelId: string 4
  parentId: null 4
  provider: string 4
  timestamp: string 4
  type: string 4
entry(thinking_level_change)  4
  id: string 4
  parentId: string 4
  thinkingLevel: string 4
  timestamp: string 4
  type: string 4
  thinkingLevel = high 4
header(session)  4
  cwd: string 4
  id: string 4
  timestamp: string 4
  type: string 4
  version: number 4
  version = 3 4
message(assistant)  77
  api: string 77
  content: array 77
  durationMs: number 39
  errorMessage: string 1
  model: string 77
  provider: string 77
  rawStopReason: string 76
  responseId: string 77
  responseModel: string 4
  role: string 77
  stopReason: string 77
  thinkingLevel: string 77
  timestamp: number 77
  usage: object 77
  stopReason = aborted 1, stop 18, toolUse 58
  thinkingLevel = high 77
message(assistant).content[text]  50
  text: string 50
  type: string 50
message(assistant).content[thinking]  74
  thinking: string 74
  thinkingSignature: string 74
  type: string 74
message(assistant).content[toolCall]  96
  arguments: object 96
  id: string 96
  name: string 96
  type: string 96
message(assistant).usage  77
  cacheRead: number 77
  cacheWrite: number 77
  cost: object 77
  input: number 77
  output: number 77
  reasoning: number 76
  totalTokens: number 77
message(assistant).usage.cost  77
  cacheRead: number 77
  cacheWrite: number 77
  input: number 77
  output: number 77
  total: number 77
message(system)  4
  content: string 4
  role: string 4
  sections: object 4
  timestamp: number 4
  toolsAdded: array 4
message(system).toolsAdded[]  40
  constrainedSampling: object 16
  description: string 40
  name: string 40
  parameters: object 40
message(toolResult)  95
  content: array 95
  details: object 3
  durationMs: number 56
  isError: boolean 95
  role: string 95
  timestamp: number 95
  toolCallId: string 95
  toolName: string 95
message(toolResult).content[text]  95
  text: string 95
  type: string 95
message(user)  21
  content: array 21
  role: string 21
  timestamp: number 21
message(user).content[text]  21
  text: string 21
  type: string 21

== Not read by agentpane ==
Entry level: parsePiSession and extractPiPreviewTurns (src/server/sessions/pi.ts), hand-kept as ENTRY_READS.
Message and block level: storedAgentMessage (src/server/sessions/preview-message.ts), measured by calling it.
Objects below a message or block (usage, toolsAdded[], ...) go wherever their parent key goes.

-- entry types no reader reads --
  entry(model_change)  16  [2026-09..2026-10]
  entry(session_info)  4  [2026-09]
  entry(thinking_level_change)  14  [2026-09..2026-10]

-- messages storedAgentMessage drops whole --
  (none)

-- content blocks storedAgentMessage drops --
  (none)

-- keys carried to the wire unnamed, by a spread --
  message(assistant).content[thinking].thinkingSignature  89  [2026-09..2026-10]
  message(assistant).durationMs  39  [2026-10]
  message(assistant).errorMessage  1  [2026-10]
  message(assistant).rawStopReason  103  [2026-09..2026-10]
  message(assistant).responseId  104  [2026-09..2026-10]
  message(assistant).responseModel  4  [2026-10]
  message(toolResult).details  4  [2026-09..2026-10]
  message(toolResult).durationMs  56  [2026-10]

-- keys no reader reads, dropped --
  entry(message).id  255  [2026-09..2026-10]
  entry(message).parentId  255  [2026-09..2026-10]
  header(session).id  13  [2026-09..2026-10]
  header(session).parentSession  3  [2026-09]
  header(session).version  13  [2026-09..2026-10]
  message(user).timestamp  35  [2026-09..2026-10]
```

## The Pi smoke probe passes in a `card run` session whose `~/.pi/agent` is read-only (OW-fitopi)

Run on the home server 2026-10-14 at 22:11 local (`-04:00`), on **`pi 1.2.0`** (`pi --version`), from the main checkout at `05c49d4` with a clean tree.
The session was launched by `card run OW-fitopi`: its process tree read `claude --permission-mode bypassPermissions -p --session-id … --name card run OW-fitopi …` under a `bwrap --setenv SBOX 1 … --ro-bind / / …` whose read-write binds include `~/projects/agentpane`, `~/.claude`, `/tmp` and `/var/tmp` and nothing under `~/.pi`.

**The state directory was read-only.**
`touch ~/.pi/agent/.probe` failed with `touch: cannot touch '/home/ark3/.pi/agent/.probe': Read-only file system`, exit 1, so this session is the case OW-robozi found and `AGENTS.md`, "Do not assume how your session was launched", is written for.
It is not the first smoke pass under a read-only Pi store: in the OW-niwusi section above (2026-09-30, `pi 0.87.1`) a `touch` in `~/.pi/agent/sessions` answered `Read-only file system` in the session where the probe passed twice, though nothing there records how that session was launched or tests `~/.pi/agent` itself.

**The probe passed.**
`python3 agentpane_pi_smoke.py --tool-check --model openrouter/deepseek/deepseek-v4.1-flash:high`, run from `resources/probes/`, exited 0 after 40 seconds with top-level `result: pass` and every check passing: `startup`, `text_stream`, `idle`, `rename`, `model`, `tool_output`, `abort`, `shutdown`, and `cleanup`.
It used the throwaway state directory the probe always builds — `make_state_home` in `resources/probes/agentpane_live_support.py` copied `auth.json`, `models-store.json` and `settings.json` into `/var/tmp/agentpane-live-pihome-8x9wiq12` and the server ran with `PI_CODING_AGENT_DIR` pointing there — and not the real `~/.pi/agent`.
`checks.startup.process_chain`, read from `/proc`, was `bun`, `bwrap`, `bwrap`, `pi`, and the id `checks.rename` adopted at attach was a JSONL path under that temporary directory's `sessions/`, so the Pi beneath the inner `sbox` took its agent directory from the variable.
Its turns completed rather than ending in the `stopReason: "error"` that a lock refused under a read-only store produced before 2026-09-13: `checks.model` read `openrouter/deepseek/deepseek-v4.1-flash` at effort `high` off a `snapshot`, `checks.tool_output` saw `thinking` and `toolCall` blocks, and `checks.abort` stopped the long turn at 20004 characters and read 20025 when idle; `cleanup` removed the state directory and found no orphaned worker.

Not tried: the probe's chain without `PI_CODING_AGENT_DIR`; `docs/ENVIRONMENT.md`, "Each backend needs a writable state directory", records a direct `sbox -- pi --mode rpc` failing that way before 2026-09-13 with `EROFS ... auth.json.lock`, so this run shows the variable suffices, not that it is still necessary.

## Two Pi prompts posted together are both steered, and both answered 202 (OW-wibude)

Run on the home server 2026-10-14, two runs at 23:57:27 and 23:58:22 local (`-04:00`), on **`pi 1.2.0`** (`pi --version`, recorded by the probe in each run), from the `card/OW-wibude` worktree cut at `818ec8f` with one commit on top, `server: steer every Pi prompt, not only once agent_start is seen (OW-wibude)`, which drops `PiAdapter.submit`'s `this.state.isStreaming` condition and sends `streamingBehavior: "steer"` on every prompt.
The vehicle is OW-kokotu's `resources/probes/agentpane_pi_prompt_window_probe.py`, unchanged:

```bash
python3 resources/probes/agentpane_pi_prompt_window_probe.py --part agentpane              # run 1
python3 resources/probes/agentpane_pi_prompt_window_probe.py --part agentpane --skip-build # run 2
```

Pi did not run against `~/.pi/agent`: the probe gave it a throwaway `PI_CODING_AGENT_DIR` holding copies of `auth.json`, `models-store.json` and `settings.json` and the `extensions/` directory dereferenced (`auto-read-agents-refs.ts`, `background-jobs.ts`), and removed it at the end of each run.
The chain was the production one, `direnv exec <workspace> sbox -- pi --mode rpc --model <ref>` spawned by the built server, with the probe's `pi` shim teeing stdin and stdout; the model was pinned through the create route's `model` field, and both runs read `openrouter/deepseek/deepseek-v4.1-flash` back off the wire.

**Two POSTs released together were both 202, and both stdin prompts carried `"steer"`.**
In both runs the stdin tap held the two `prompt` commands of `concurrent_posts` with `streamingBehavior: "steer"`; Pi answered the first `{"disposition": "started"}` and, after a `queue_update` naming the second in `steering`, the second `{"disposition": "queued"}`.
The POSTs were answered 202 after 15 and 77 ms in run 1 and 70 and 14 ms in run 2, the slower being the queued one.
One `agent_start`…`agent_settled` span followed, with both user messages in it, the queued one in a second round after the first's reply, and the SSE wire carried `isStreaming` true then false and both user messages.
This is the cell that answered a 500 in all four of OW-kokotu's agentpane runs.

**A prompt with `"steer"` to an idle Pi started an ordinary turn.**
The first prompt of each pair, and the ordinary prompt after the handled one, went to an idle Pi carrying `"steer"`, were answered `started`, and each ran one `agent_start`…`agent_settled` span; this is OW-kokotu's `idle_steer` cell again, now through agentpane.
`post_after_202` came out as it did for OW-kokotu: both POSTs 202, the second `queued` into the first's run.

**A handled prompt carries `"steer"` too, and changed nothing about it.**
`/mcp`, sent with `"steer"` to an idle Pi, was answered `handled` after its `notify`, with no run; the route answered **200** `{"disposition": "handled"}` and the SSE wire carried one `notice`, which is OW-dulipe's and OW-fusoba's wire shape, not OW-kokotu's 202 with nothing on the wire.

**Not established.**
Each run had one concurrent pair, so two pairs in all against OW-kokotu's four.
No prompt carried an image: that `"steer"` on an idle Pi leaves an image-carrying prompt unchanged was read at the installed package, not run -- `AgentSession.prompt` in `pi 1.2.0`'s `dist/core/agent-session.js` reads `streamingBehavior` only under `this.isStreaming`, both where it hands it to `input` handlers and where it queues, and passes the images to `_startRun` the same way either way.

## A bare abort leaves an undelivered Pi steer unanswered in the transcript or inside the next prompt's run, by what the turn was doing; `clear_queue` first takes it out cleanly (OW-yewiku)

Run on the home server 2026-10-15, between 08:18 and 08:32 local (`-04:00`), on **`pi 1.2.0`** (`pi --version`, recorded by the probe), from the `card/OW-yewiku` worktree at `9a053ee` carrying the uncommitted probe change that was then committed with only its docblock reworded.
Every Pi passed `--model openrouter/deepseek/deepseek-v4.1-flash:high`, and every run's `get_state` read back `openrouter/deepseek/deepseek-v4.1-flash` at `thinkingLevel: "high"`.
Pi did not run against `~/.pi/agent`, which refused a `touch` in this session's sandbox: the probe gave each Pi a throwaway `PI_CODING_AGENT_DIR` holding copies of `auth.json`, `models-store.json` and `settings.json` and the `extensions/` directory dereferenced (`auto-read-agents-refs.ts`, `background-jobs.ts`), and removed it at the end.
The vehicle is OW-kokotu's `resources/probes/agentpane_pi_prompt_window_probe.py`, with a new Pi-alone part, `steer_abort`, whose docblock says what it asks:

```bash
python3 resources/probes/agentpane_pi_prompt_window_probe.py --part steer_abort --runs 3
```

That ran once in full (08:25:08.705 to 08:31:45.989, exit 0), three runs of each of four cells, each run on a fresh `pi --mode rpc --no-session`.
Before it, an earlier cut of the same probe, with only the tool hold, ran the tool cells once (08:18:57 to 08:19:58) and three times (08:20:15 to 08:23:19), and the text cells ran once with `--hold text --runs 1` (08:23:59 to 08:25:01); all of those agreed with the full run, so 7 runs of each tool cell and 4 of each text cell in all, and no two disagreed.
The probe prints its evidence to stdout only, and only the full run's 12 can be re-checked against code that was committed: the earlier cuts' output was read as they ran and not kept.

**The question.**
`PiAdapter.submit` sends a prompt carrying `streamingBehavior: "steer"`, which a busy Pi answers `{"disposition": "queued"}` after a `queue_update` naming the text in `steering`; `PiAdapter.abort` sent a bare `{"type": "abort"}` before OW-wisifo.
If Stop lands while the steer is still queued, the text could (a) run on its own after the abort, (b) stay queued and turn up in the next prompt's run, or (c) be dropped.
`rpc-commands.md` in `pi 1.2.0`, section "clear_queue", says "`abort` continues queued messages when they remain in the session", which is (a); a source read of `AgentSession.abort`, which leaves the steering queue alone, inferred (b).

**What the probe did.**
Each run holds the steer undelivered one of two ways.
The tool hold asks for one `bash` call of `sleep 20; echo done` and waits for its `tool_execution_start` with no end, since Pi delivers a steer only after the tool batch (OW-nufitu).
The text hold asks for OW-nufitu's gardening essay and waits until the reply has streamed 20 `text_delta`s with no `message_end`.
The probe then sends a marker prompt carrying `"steer"`, exactly as the adapter does, waits for the `queue_update` holding the marker, checks the hold is still running, and sends `abort` -- in the `clear_then_abort` cells after a `clear_queue`.
It then sends nothing for 25 s, reads `get_state`, sends an unrelated one-word prompt with `"steer"` as the adapter would, waits for idle, and reads `get_messages`.
In every run the steer was answered `queued`, its `queue_update` held the marker in `steering` with `followUp` empty, and the hold was still running when the abort went out.

**Nothing ran on its own after the abort, in any run: not (a).**
The `abort` response came after the run's `agent_end` and `agent_settled`, and in all 22 runs the 25 s after it carried no event at all, no `agent_start` and no `user` message.

**With the tool hold, the steer is delivered into the aborted run and never answered: none of (a), (b) or (c).**
The abort ended the call at once -- `tool_execution_end`, a `toolResult` reading `Command aborted` with `isError: true`, and `turn_end` -- and Pi then opened a new round anyway: `turn_start`, a `queue_update` with both queues empty, and the marker's `user` `message_start`/`message_end`.
That round's assistant message came back immediately with `stopReason: "error"` and `errorMessage: "This operation was aborted"`, not `"aborted"`, then `turn_end`, `agent_end`, `agent_settled` and only then the `abort` response.
After the 25 s, `get_state` read `pendingMessageCount: 0`; the next prompt's run held only its own `user` message and a one-word reply; and `get_messages` kept the marker as a `user` message between the `toolResult` and the errored assistant message, in the context of every later call.
So the text was neither dropped nor queued: it sits in the transcript as a turn the user sent and the model never answered.

**With the text hold, the steer stays queued and is delivered into the next prompt's run, after that prompt: (b).**
The abort ended the streaming reply with `stopReason: "aborted"` and `errorMessage: "Request was aborted"`, followed by `turn_end`, `agent_end`, `agent_settled` and the `abort` response, with no `queue_update` and no `user` message.
After the 25 s, `get_state` read `pendingMessageCount: 1` with `isStreaming: false`.
The next prompt was answered `started`, and its run emitted that prompt's `user` message first, then a `queue_update` with both queues empty, then the marker's `user` message, then a single assistant message and `agent_settled`.
So the next run carried two user messages and one reply; what that reply said varied (in two runs the marker's one word, in two the essay resumed), and in none was it the one word the new prompt asked for.

**`clear_queue` before `abort` took the text out in both holds, and nothing leaked.**
On `pi 1.2.0` its response, verbatim from one run, was

```json
{"id": "clear", "type": "response", "command": "clear_queue", "success": true, "data": {"steering": ["YEWIKU-40A0BDA4 Reply with exactly the single word KILO and nothing else. Do not use tools."], "followUp": []}}
```

-- `data.steering` and `data.followUp` as arrays of the queued texts, as `rpc-commands.md` documents -- preceded by a `queue_update` with both queues empty; every run's response had that shape, carrying its own marker.
The abort then ended the run as in the bare cells, except that the tool hold's extra round carried no `user` message, only the errored assistant message.
After the 25 s, `pendingMessageCount` was 0, the next prompt's run held only its own `user` message and was answered with its one word, and the marker was nowhere in `get_messages`.

**Why, at the source.**
In the agent loop the `pi` binary bundles (`dist/bundle/chunks/chunk-TJXZSVTD.js`, the same `runLoop` `pi-agent-core` 1.2.0 ships as `dist/agent-loop.js`), an aborted tool batch leaves `hasMoreToolCalls` true, so the loop opens another round whether or not anything is queued -- which is why the `clear_then_abort` tool cells still show an errored assistant message -- and its steering poll after that round's `turn_end` does not check the abort signal, so a steer queued during the batch is drained into that round, whose model call then fails on the aborted signal.
A streaming reply that is aborted returns from the loop before that poll, and `AgentSession`'s `_handlePostAgentRun` and `_startRun` skip their `hasQueuedMessages()` checks once `_agentRunAbortRequested` is set, so the steer stays queued; the next prompt's `runAgentLoop` emits its own prompt first and only then reaches the loop's initial steering poll.
So the source read's (b) holds for an abort mid-reply and not for an abort mid-tool.
The doc's "`abort` continues queued messages when they remain in the session" holds on `pi 1.2.0` only in the narrowest sense: mid-tool the aborted run did go on into a round carrying the message, but that round's reply failed, and mid-reply the message waited for the next prompt; in neither case was it answered as the user sent it.

**Not established.**
An abort during the model's thinking before any text, during a `bash` call the user ran through `!`, or during a compaction or retry, none of which was held.
A batch of several calls, and a sequential batch.
Whether agentpane renders the tool hold's errored assistant message, or the text hold's two user messages, any differently from what Pi stored; this run was Pi alone, with no server.

## The loopback API refuses a process without its token and a page naming another host

Run on the home server (`may`) on 2026-11-13, local time `-05:00`, on `bun 1.4.0`, `pi 1.5.2` and `codex-cli 0.169.0`, with the `sbox` checkout at `4c19fad` (2026-10-28), from the `fix/loopback-api-token` branch as each commit named below left it.
Every run but the owner's trial took place inside an agent session's own `sbox` (bwrap), whose tmpfs `~/.ssh` held a throwaway `agentpane-token` that a server started there created; none of those read or wrote the real `~/.ssh`.
The owner's trial, the paragraph "The owner's trial, outside any sandbox", ran outside any sandbox against the real `~/.ssh`, and recorded no versions; those above are the agent session's.
The work-laptop visit, the paragraph "The work laptop, on macOS", ran there on 2026-11-18 and records its own versions.
In the agent session's runs every Pi ran on a throwaway `PI_CODING_AGENT_DIR` holding copies of `auth.json`, `models-store.json` and `settings.json`, and the Codex run on a throwaway `CODEX_HOME`; neither used the session's own state directory.
D29 in `docs/DESIGN.md` is the decision these runs check.

**On `main` at `ada7204d` the exposure reproduced.**
`python3 resources/probes/loopback_token_repro_probe.py --skip-build`, in its default mode, against a server from the branch's first commit (`961a4065`, which changed no server code), sent no `Authorization`, `Origin` or `Sec-Fetch-Site`.
Its create (`POST /api/sessions`, a Pi session in a fresh `/var/tmp` directory) answered 201 and its attach (`GET` of the session route) answered 200, and it printed "fails: the exposure reproduced" and exited 1.
The attach spawned one Pi; the probe's `DELETE` on the attach's own ref answered 204, and no Pi pid outlived it.
Two more runs, one of them `--base-url` against a server started by hand, read the same 201, 200 and 204.
The probe never prompts, so no model turn ran.

**The `Host` allowlist, live** (`293e3a95`).
Against `PORT=40411 bun run start`, curl to `/api/sessions` with `Host: evil.example:40411` and with `Host: 127.0.0.1.evil.example:40411` answered 403 `forbidden_host`, as did `/api/events` and `/` with the evil `Host`, and an `--http1.0` request with an empty `Host`.
`localhost:40411`, `[::1]:40411` and `127.9.9.9:1` answered 200 with the session list.

**The token file, created and refused** (`77551194`).
With `HOME` pointed at a fresh temp directory and `PORT=50891 bun run start`, and an empty `.ssh` at `700`, the server listened and created `.ssh/agentpane-token` at `600`, owned by the running user, 43 bytes, and `GET /api/sessions` answered 401 without the token and 200 with it.
After `chmod 644` on the file it exited 1 printing `agentpane: permissions 0644 for <home>/.ssh/agentpane-token are too open; it must be readable by its owner only. Run: chmod 600 <home>/.ssh/agentpane-token`.
With `.ssh` removed it exited 1 naming `<home>/.ssh` as missing and saying agentpane does not create it, and the temp home still had no `.ssh` afterwards.

**The Emacs helper with no token file** (`a5f71372`).
`python3 resources/probes/emacs_helper_no_server_probe.py`, in a sandbox whose `~/.ssh` held no `agentpane-token`, printed ANSWERED 3 of 3 and exited 0: with no file and no server, the unreachable-server errors are unchanged.
Later (`5d63384b`), `src/emacs/dump-nodes.ts` run against a branch server threw the 401 before it sent the token and printed the nodes after.

**The probes, with the token** (`4fab083f`).
Each probe below was run twice by the implementer, at 15:51 and 15:52, and once more at review.
`python3 loopback_token_repro_probe.py` from `resources/probes/` (review run at 15:53:40) exited 0, its create and attach both answered 401 `{"error":"unauthorized","detail":"this API needs its bearer token"}`, verdict "passes: both refused", with no orphaned worker.
`python3 agentpane_pi_smoke.py --skip-build --tool-check --model openrouter/deepseek/deepseek-v4.1-flash:high` (review run at 15:53:49) exited 0 with every check passing (startup with create 201 and attach 200, text stream, idle, rename, model, tool output, abort at about 20000 assistant characters, shutdown, cleanup), which shows the token was sent.
`agentpane_prompt_events_live.ts` was not run, since it costs Claude turns; `bun build --target bun` bundles it.

**The Codex smoke recipe above, with the token** (`baee0a40`).
Against a branch server started inside `sbox` (`PORT=44173 bun run start`, throwaway `CODEX_HOME`), the recipe's create and attach calls answered 401 as they stood before that commit; with `-H "$AUTH"` the create answered 201 and the attach 200, resolving a Codex thread id.
They stopped before the prompt step, so no model turn ran.
At review, on port 44291, the create answered 401 without the header and 201 with it, and the listing 200 with it.

**The finished branch, end to end** (`baee0a40`, about 17:25 local).
`bun run build`, then `PORT=49777 bun run start`, whose `~/.ssh/agentpane-token` was the sandbox's throwaway, at `-rw-------`.
With no token, curl got 401 `unauthorized` with `WWW-Authenticate: Bearer` from every route family `handle` in `src/server/http/app.ts` dispatches: `POST /api/events`, `GET /api/models` with and without `?backend=pi`, `POST /api/edit-draft`, `GET` and `POST /api/sessions`, a session's `GET` and `DELETE`, its `preview`, `prompt`, `abort`, `compact`, `error`, `fork`, `fork-points`, `model`, `name` and `effort` routes, an unknown backend and an unknown `/api` path.
A wrong bearer answered 401 and the right one 200.
`GET /api/events` with no token answered 200 `text/event-stream` and sent `retry: 500`.
`Host: evil.example:49777` answered 403 `forbidden_host` on `/`, `/api/events` and `/api/sessions`, with and without `Origin: http://127.0.0.1:49777` and `Sec-Fetch-Site: same-origin`, and each time with a valid token.
`Host` values `localhost:1`, `localhost:8022`, `127.9.9.9:5173` and `[::1]:41730` passed on `/api/sessions` (200 with the token) and on `/` (200 `text/html` with `Accept: text/html`); `/` with curl's default `Accept: */*` answered 404, as the static handler serves `index.html` only to navigations.
With `HOME` pointed at a temp directory the server created `.ssh/agentpane-token` at `600` holding 43 characters and nothing else in `.ssh`, refused the file at `644` naming the path and `chmod 600`, and refused a missing `.ssh` naming it, without creating it.
`python3 resources/probes/loopback_token_repro_probe.py --base-url http://127.0.0.1:49777` exited 0 at 17:25:03, its create and attach both 401; the same command through a nested `sbox --profile none --` exited 0 at 17:25:59, which shows only that the command line works, since a nested `sbox` adds no confinement the session's own did not.
`python3 resources/probes/sbox_token_mask_probe.py` refused to run, `REFUSED: already inside sbox (SBOX=1 is set)`, exit 3, as it must in a sandbox.

**The owner's trial, outside any sandbox** (`eb6917fb`).
On 2026-11-13 the owner ran the branch's worktree at `eb6917fb` on the home server, outside any sandbox and against the real `~/.ssh`, with the server started by `bun run start` outside a sandbox.
The versions of `bun`, `sbox` and the backends were not recorded.
`ls -l ~/.ssh/agentpane-token` showed `-rw-------`.
The browser asked for the token, the paste worked, and the sessions appeared.
The owner's verdict on the prompt: the dialog is fine, but the field must show what was pasted, so the change that added this paragraph made it a text field instead of a password field.
Emacs listed sessions with no paste.
Rotation, by deleting the file and restarting the server: the browser asked again, and Emacs worked once its helper restarted.
The owner was at first surprised that rotation needs a server restart, and on reflection found it sensible; rotation is unchanged.
`python3 resources/probes/sbox_token_mask_probe.py`, with `sbox` at `/home/ark3/.local/bin/sbox`, printed, apart from `sbox`'s usual "Common mount path not found" warnings:

```
cat: /home/ark3/.ssh/agentpane-token: No such file or directory
PASS: the sandboxed command ran, and the read failed (exit 1); it did not return the token in /home/ark3/.ssh/agentpane-token.
```

That shows that inside `sbox` the real `~/.ssh` is replaced by a tmpfs, so the token file is absent there rather than unreadable.
`sbox --profile none -- python3 resources/probes/loopback_token_repro_probe.py --base-url http://127.0.0.1:4173`, run from the checkout against that server, printed `create: HTTP 401; attach: HTTP 401; passes: both refused`.

**The finished branch, end to end, after the visible field** (`73ef10a2`, about 19:10 local).
Inside the agent session's `sbox` again, with the same throwaway token as "The finished branch, end to end" above.
`bun run check` passed, svelte-check clean and 1822 tests in 62 files, and `bun run test:browser` passed 29 of 29.
With the token check in `handle` disabled, `src/server/http/app.test.ts` and `src/emacs/token.test.ts` run together failed exactly the four `token` refusal tests (4 of 110); with the `Host` check disabled instead, exactly the three `host` refusal tests (3 of 110); the file was restored each time.
Against `bun run build` and `PORT=56599 bun run start`, the same curl sweep as above came out the same, every route family 401 with `WWW-Authenticate: Bearer` and the evil `Host` 403 in all twelve combinations, and it added `HEAD /api/events`, 401 without the token, and `Host: LOCALHOST:3`, which passed.
`python3 resources/probes/loopback_token_repro_probe.py --base-url http://127.0.0.1:56599` exited 0 at 19:13:31, create and attach both 401, as did the same command through a nested `sbox --profile none --`; the mask probe again refused with exit 3.
With `HOME` pointed at a temp directory, the token file was created at `600`, refused at `644` and refused with no `.ssh`, with the same messages as above.

**The visible field** (`f6fbe7e1`).
On 2026-11-13, after the change to a text field, the owner ran the branch's worktree on the home server outside any sandbox, made the browser ask for the token again, and pasted it; the verdict was that the visible field looks good.

**The work laptop, on macOS** (2026-11-18, local time `-05:00`).
The owner ran the laptop's clone of `main`, pulled after the merge `96ce442b`, outside any sandbox, on macOS 26.7.3 (`25G342`), with the `sbox` checkout at `4c19fad` (2026-10-28), the same commit as the home server's; the versions of `bun` and the backends were not recorded.
The server was started with `bun run start` outside a sandbox, and had created the token file on 2026-11-16; the group below is the corporate directory group, elided:

```
$ ls -ld ~/.ssh
0 drwxr-xr-x  17 asa0717  <group>  544 Nov 18 12:31 /Users/asa0717/.ssh/
$ ls -l ~/.ssh/agentpane-token
8 -rw-------@ 1 asa0717  <group>  43 Nov 16 10:03 /Users/asa0717/.ssh/agentpane-token
```

So on macOS the `link(2)` creation left the file at `600`, owned by the user, 43 bytes, as on Linux.
`python3 resources/probes/sbox_token_mask_probe.py`, with `sbox` at `/Users/asa0717/.local/bin/sbox`, printed, apart from `sbox`'s usual "Common mount path not found" warnings and its banner:

```
cat: /Users/asa0717/.ssh/agentpane-token: Operation not permitted
PASS: the sandboxed command ran, and the read failed (exit 1); it did not return the token in /Users/asa0717/.ssh/agentpane-token.
```

That shows seatbelt's read denial: unlike bwrap's tmpfs on the home server, where the file is absent inside `sbox`, on macOS it is present and unreadable.
`sbox --profile none -- python3 resources/probes/loopback_token_repro_probe.py --base-url http://127.0.0.1:4173`, run from the checkout against that server, sent `POST /api/sessions` and the session's `GET`, both answered 401 `{"error":"unauthorized","detail":"this API needs its bearer token"}`, and it printed `create: HTTP 401; attach: HTTP 401; passes: both refused`, with its workspace removed and session cleaned up.
The owner reported that the browser's paste prompt and the Emacs helper both worked against that server, and that rotation, by deleting the file and restarting the server, worked too.

## What a WebSocket does under Bun and in Chromium (D31)

Run first in a claude.ai cloud container on 2026-11-19, on `bun 1.4.4` and Chromium 157.0.8103.78 (the container's `chromium_headless_shell-1243`), with `bun resources/probes/websocket_runtime_probe.ts --chromium <that binary>`.
Run again on the home server the same day, on its system `bun 1.4.0` and Playwright's Chromium 151.0.7922.34, with `bun resources/probes/websocket_runtime_probe.ts`; six runs gave the same output.
There Bun's client and one frame differed, both noted below, and every other line matched.
To tell the version from the machine, the npm `@oven/bun-linux-x64@1.4.4` binary, installed into a throwaway directory beside the system Bun, ran the probe three times on the home server and matched the cloud run in every line.
No agentpane code and no backend took part: each server was a bare `Bun.serve` on a free loopback port.

**Chromium's client and Bun 1.4.4's handled one message per task; Bun 1.4.0's ran two messages' handlers before either's continuations.**
The server wrote six frames in one synchronous run, the third of 200 kB.
In each `message` handler the client started a `then` and an `async` function awaiting twice, and logged all three.
In Bun 1.4.4's client, Chromium 157's and Chromium 151's the log read `msg0, then0, await0, msg1, ...` through `msg5`: every continuation a message started ran before the next message's handler.
In Bun 1.4.0's it read `msg0, msg1, then0, then1, await0, await1`, then one message per task from `msg2` through `msg5`, in each of six runs.
The handlers still ran in arrival order; what ran late was the work a handler deferred.

**Default pings kept an idle socket open, and `Bun.serve`'s own `idleTimeout` did not reach it.**
This held in both places and on both Bun versions.
With `websocket: { idleTimeout: 4 }` and `sendPings` left at its default, a client that sent nothing was still open after 14s, and the server's `pong` handler had run three times.
With `sendPings: false` beside it, the same client was closed with 1006 after 8.0s.
With `Bun.serve`'s `idleTimeout: 3` and the `websocket` options at their defaults, the client was still open after 14s and the server saw no pong.

**Frames, under the default `websocket` options.**
Every row was the same on both Bun versions except the 130 MB frame from the server.

| Size | Server to client | Client to server |
|---|---|---|
| 1 MB | `send()` returned 1048576; received | received |
| 15 MB | `send()` returned -1; received | received |
| 17 MB | `send()` returned -1; received | the server closed the socket, 1006 "Received too big message" |
| 40 MB | `send()` returned -1; received | closed, the same |
| 130 MB | `send()` returned -1; the client saw close 1006 on `bun 1.4.4`, 1009 on `bun 1.4.0` | closed, the same |

So an inbound frame past 16 MB costs the whole connection, not that one request, and an outbound one somewhere between 40 MB and 130 MB does too.
Which end refused the 130 MB outbound frame was not determined.

## A Pi stop with no turn running answers both commands, and the fork after it succeeds (ark3/agentpane#47)

Run on the home server on 2026-11-19, on `pi 1.5.2` with `--model openrouter/deepseek/deepseek-v4.1-flash:high`, with `python3 pi_idle_stop_fork_probe.py` from `resources/probes/`, which exited 0 with `result: pass`.
Pi ran under a throwaway `PI_CODING_AGENT_DIR` holding copies of `auth.json`, `models-store.json` and `settings.json`, with `--session-dir` in a scratch workspace; no agentpane code took part.
The question was whether `PiAdapter.fork` may stop the session before every fork, a turn running or not, as D30 moves the stop there.

One short turn ran and settled, and `get_state` then read `isStreaming: false`.
`clear_queue` answered `success: true` with `steering: []` and `followUp: []`, and `abort` answered `success: true`.
From the `clear_queue` until two seconds after the `abort`'s answer Pi wrote three lines: a `queue_update` with both queues empty, then the two responses.
`reduce` in `src/server/adapters/pi/reducer.ts` returns its state unchanged for a `queue_update`, so the adapter emits nothing for it.
A `fork` at the first user message then answered `success: true`, `cancelled: false`, and the `get_state` after it named a `sessionFile` other than the one before the stop.
A first run of the same script, before its check allowed the `queue_update`, read the same lines and reported `fail` on that check alone.

## A create starts the session on all three backends, and a start that fails leaves no row (ark3/agentpane#48)

Run on the home server on 2026-11-19, on `pi 1.5.2`, `codex-cli 0.170.0` and `claude 2.1.328`, each on its pinned model (`openrouter/deepseek/deepseek-v4.1-flash:high`, `gpt-5.6-luna`, `haiku`), named to the create route, and `bun 1.4.0`, against this checkout once `POST /api/sessions` and `sessions/create` started the session (D30).
Each probe below was run from `resources/probes/` and exited 0; `loopback_token_repro_probe.py` built the client, and the rest ran with `--skip-build`.
The two smoke probes and the steer, prompt-window and fork-first-turn probes gave each run a throwaway state directory (`make_state_home`); `fork_attach_probe.py` and the two runs by hand below used each backend's own, which was writable in this session.

The first three runs, `loopback_token_repro_probe.py`, `agentpane_pi_smoke.py --tool-check` and `agentpane_codex_smoke.py`, served a build of the change whose failure path still kept the created container behind a flag; it differed from what landed only when a start fails, which none of them reaches.
`agentpane_pi_smoke.py` without `--tool-check` was run again on what landed.

**Each backend's create answered 201 with an attached session, and nothing followed it.**
`agentpane_pi_smoke.py` passed every check in both runs, `startup.http` reading `[201]` with no attach sent: Pi had named its JSONL path by the time the create answered (`still_virtual_after_create: false`, `renamed_during: "create"`), so the client never saw the `virtual:` id, and a prompt through the ref the create answered got 202.
`agentpane_codex_smoke.py` passed every check, its create answering a Codex thread id.
`fork_attach_probe.py` passed on all three backends, each create answering 201 with a handle, then two turns, a fork of the last turn and of the fork, and a second fork of the parent.
`agentpane_pi_steer_probe.py` passed with `steered_into_running_turn`.
`agentpane_pi_prompt_window_probe.py --part agentpane` and `agentpane_pi_fork_first_turn_probe.py --part agentpane`, which record rather than assert, ran to the end; the fork-first-turn probe recorded its create as its first attach, at 201, with no file on disk yet.
`loopback_token_repro_probe.py` read 401 for both the create and the attach and passed.

**`agentpane-new-session` created a Pi session through the real helper in one request.**
A batch Emacs 31.1 loaded `agentpane.el`, started `bun run src/emacs/main.ts` against a server on port 4791, and ran `agentpane-new-session "pi"` with `completing-read` answering the empty string.
The new buffer was attached under the create's handle, holding the create's `token` as its attach, and `agentpane--creates-sent` was empty after.
The model read offered 407 models from `models/list`, which the server answers for Pi only from a live adapter, and the effort read offered the session's own model's four levels.
The server's listing then held the one session, `attached`, `onDisk: false`; nothing was prompted.

**A start that failed answered 500 and left no row.**
`POST /api/sessions` for Pi with `cwd` a fresh `/var/tmp` directory holding no `sbox` marker and no git root answered 500 `internal_error`, whose detail carried Pi's exit and `sbox`'s `Could not detect workspace`.
The listing after it held no session in that directory, none with a `virtual:` id, and no session with a handle.

## A prompt names a handle or a ref, on Claude Code and through agentpane-mode (ark3/agentpane#49)

Run on the home server on 2026-11-19, on `claude 2.1.328` with `haiku` named to the create route, `bun 1.4.0` and Emacs 31.1, against this checkout once both clients addressed their prompts so (D30).
Two throwaway drivers, kept outside the repo, used `resources/probes/agentpane_live_support.py` to start `bun run start` on a free port after `bun run build`, and drove Claude Code against its own state directory, which was writable in this session; the runs left two small sessions in the repo's project there.

**A handle that a close ended was refused across a re-attach, and a prompt naming no handle started its session.**
A create answered 201 under the handle `…:1`, and a prompt naming it answered 202 with no body, its turn streaming and ending.
After a close (204) and an attach of the same ref (200, under `…:2`), a prompt naming `…:1` answered 409 `not_attached`, its detail naming the handle, and in the 8s after it the stream carried nothing under `…:2`.
After a second close, a prompt naming no handle answered 202 with `disposition: "started"` and the session `attached` under a new handle `…:3`; the snapshot under `…:3` was on the stream before the reply, and the turn streamed and ended.

**agentpane-mode sent from a detached buffer in one request.**
A batch Emacs loaded `agentpane.el`, started `bun run src/emacs/main.ts` against that server, previewed a closed Claude Code session with `agentpane-refetch`, and sent a prompt with `agentpane-send`.
The requests sent after the preview were one `sessions/prompt`, with no `handle` and the `token` 1, and the `models/list` the attached buffer reads; no `sessions/attach` went out.
The buffer counted as attaching while the prompt was out, and at its answer was attached under the server's handle, with the turn-done watch armed there and the draft cleared; the turn's end, with no window showing the buffer, raised the indicator.

## The socket through agentpane's own binding (ark3/agentpane#52)

Run on the home server on 2026-11-19, on its system `bun 1.4.0`, against this checkout once `src/server/index.ts` bound the socket beside the HTTP routes (D31).
A throwaway Bun script, kept outside the repo, started `bun src/server/index.ts` on a free loopback port with the production composition, read the token through `loadApiToken`, and drove the socket with Bun's own `WebSocket`; no session was attached, so no backend took part.

**The upgrade, the token and the frames behaved as the in-process tests say.**
A plain GET of `/api/socket` answered 426.
An upgrade with `Origin: https://evil.example` was refused before the handshake, which Bun's client reported as close 1002, "Expected 101 status code".
A `hello` with a wrong token closed the socket 4401 with no frame sent.
After a good `hello` and a `sessions/list` sent behind it, the frames were the hello's reply and then the listing's, 141 sessions under the repo's workspace.
A frame that was not JSON closed the socket 4400, and SIGTERM to the server closed a socket that had said hello with 1001.

**The size limits held at 32 MB in and 64 MB buffered out.**
A 31 MB `sessions/list` frame was answered; a 33 MB one closed the socket, 1006, with no reply.
On a bare `Bun.serve` with the same `websocket` options, one 40 MB frame from the server returned -1 from `send()` and arrived.
Six 20 MB frames sent in one synchronous run returned -1 four times and then 0 twice, and the client received none of them: the socket was closed, 1006, rather than left open with frames dropped.

## Live transcripts past 64 MB at a hello (ark3/agentpane#62)

Run on the home server on 2026-11-20, on its system `bun 1.4.0`.
A `hello` writes every live session's snapshot and then its reply in one synchronous run, so the question was what a client receives once that run is large (D31 point 8).

**There are two ceilings, measured on a bare `Bun.serve`.**
Inline throwaway scripts, kept nowhere, ran a bare `Bun.serve` with `maxPayloadLength` 32 MB and `closeOnBackpressureLimit`, which wrote the frames below and then one small frame from its `open` handler, to Bun's own `WebSocket` client; no agentpane code took part.
The first ceiling is the total buffered for one socket, which is `backpressureLimit`.
At the 64 MB agentpane then set:

| Written in one run, then a small frame | The client received |
|---|---|
| 40 × 1 MB | all 40 and the small frame; the socket stayed open |
| 100 × 1 MB | 2 frames, no small frame; close 1006 |
| 12 × 6 MB | nothing; close 1006 |
| 1 × 70 MB | nothing; close 1006 |

The second is one frame, which the receiving client caps.
With `backpressureLimit` raised to 1 GB, so the first ceiling is out of the way:

| Written in one run, then a small frame | The client received |
|---|---|
| 300 × 1 MB | all 300 and the small frame, in 973 ms |
| 4 × 100 MB | all 4 and the small frame, in 1541 ms |
| 1 × 70 MB | the frame and the small frame |
| 1 × 100 MB | the frame and the small frame |
| 1 × 130 MB | nothing; Bun's client closed 1009 "Message too big" |
| 1 × 200 MB | nothing; the same |

So Bun's client, which is the Emacs helper's, took one frame of 100 MB and refused one of 130 MB; Chromium's cap is not measured.
ark3/agentpane#50's record had left open which end refused its 130 MB frame; here it was the client.
A second throwaway script on the same bare server, writing from the `message` handler as agentpane does as well as from `open`, read 2 × 40 MB then a small frame as `send()` returning -1, -1 and 0 with 81 MB buffered, and the client received nothing, close 1006.

**Through agentpane's binding, a client busy through the run was refused its hello at 64 MB, and is answered at 1 GB.**
The test "live transcripts past 64 MB" in `src/server/index.test.ts` starts `bun src/server/index.ts` against a throwaway home, with Node 26.8.1's `WebSocket` as the client.
Two Claude Code store files of 40 exchanges, each answered by 1 MB of text, were attached through the real Claude adapter, with `direnv` on the server's `PATH` replaced by a shell script that answers control requests, so no backend took part.
Each attach's snapshot was 41,959,231 characters, and each attach was answered under 64 MB.
A fresh socket then said hello while the test thread blocked for 500 ms, reading nothing through the run.
Against 64 MB the socket closed 1006 having received nothing, no snapshot and no reply, in 3 runs of the file alone and 1 inside the full suite; at 1 GB it received both snapshots, 83,918,515 characters, and then the reply.

**A client that kept reading got through 84 MB under 64 MB.**
With the test's stall removed and the limit at 64 MB, the reply arrived after both snapshots in 3 of 3 runs.
The client drained while the server stringified the next snapshot: Bun's buffered amount, read after each send through a temporary log in `src/server/index.ts`, was 39.2 MB after the first snapshot, 60.4 MB after the second, and 43.7 MB after the reply.
The second bare script's client shared the server's process, so it too read nothing through the run; whether the first scripts' did is not recorded.
So the total that refuses a hello depends on how fast the client reads through the run, while one snapshot past the limit refuses it however fast the client reads: the bare server's single 70 MB frame left 70.8 MB buffered after its own `send()`.

## Both clients over the socket (ark3/agentpane#53)

Run on the home server on 2026-11-19, on its system `bun 1.4.0`, Emacs 31.1 with jsonrpc.el 1.0.29, and Playwright's Chromium 151.0.7922.34, against this checkout once both clients spoke D31's socket.
Two throwaway drivers, kept outside the repo, each started `bun src/server/index.ts` on a free loopback port with the token in `~/.ssh/agentpane-token`.

**The real helper drove a Claude Code session through create, prompt and close.**
On `claude 2.1.328` with `haiku` named to `sessions/create`, against Claude Code's own state directory, which was writable in this session; the run left one small session in the repo's project there.
The driver wrote JSON-RPC frames to `bun run src/emacs/main.ts` on stdin.
A `sessions/list` answered; a `sessions/create` carrying the token 1 was answered by a `session/snapshot` under the new handle carrying `token: 1`, and then its reply.
A `sessions/prompt` naming that handle answered `null`, and the turn's nodes and statuses followed under the handle until `isStreaming: false`.
A `sessions/abort` naming a handle the server never minted answered -32000 with `data.error` `not_attached`.
A `sessions/close` carrying the token was answered after a `session/detached` under the handle with `cause: "ended"`.
The server killed, the helper exited 0, 0.02s later.

**The helper's three probes passed over the socket.**
`emacs_helper_no_server_probe.py`, 5 runs: both requests were answered -32000, "could not reach the agentpane server", `data.error` `unreachable`, and the helper exited 0.02s to 0.03s after they were sent; until D31 the replies carried no `data`.
`emacs_helper_drop_probe.el`, 3 runs a case, against its stand-in whose socket closes 500 ms after it opens: RAISED 3 of 3, busy and idle.
`emacs_helper_server_death_probe.el`, 8 runs, its stand-in server SIGKILLed 0.3s after the prompt went out: RAISED 8 of 8, every prompt failing with "the helper exited"; over HTTP the prompt's own request could fail first and answer it with a -32603, which the probe existed to keep from reading as a refusal.

**The built browser client asked for the token, lost the server, and reconnected on its own.**
`bun run build`, then a Playwright script opened the server's own page, with no token stored.
The token prompt opened at the refused `hello`; with the token pasted, the page said hello again, listed 566 sessions, read the auto-selected session's preview, and read "Connected".
The frames it sent were `hello`, `sessions/list` and `sessions/preview`, and no HTTP command went out.
SIGTERM to the server showed "Reconnecting…" 1.4s later; the server restarted on the same port 6s after that, and the page reconnected 3.8s after the restart, with the stored token and no prompt.

## The probes over the socket (ark3/agentpane#54)

Run on the home server on 2026-11-19, on its system `bun 1.4.0`, against this checkout as each probe was ported from Python, HTTP and the event stream to Bun and the socket (D31), each probe's run once on what it committed.
Each probe that talks to agentpane does it through `resources/probes/agentpane_live_support.ts`, which says `hello` with the token the probe's own server created in this session's tmpfs `~/.ssh`.

**`agentpane_pi_smoke.ts --tool-check` passed every check.**
On `pi 1.5.2` with `--model openrouter/deepseek/deepseek-v4.1-flash:high`, read back as `openrouter/deepseek/deepseek-v4.1-flash` at `effort: "high"`, in a throwaway state directory (`makeStateHome`); 45 s from start to finish.
The create answered a Pi JSONL path with a handle (`still_virtual_after_create: false`, `renamed_during: "create"`), through `bun`, `bwrap`, `bwrap`, `pi`, and an attach by the ref the create answered reached the same ref under the same handle.
The first turn's text grew across two upserts, a tool turn put a `toolCall` block on the wire, and no dialog was cancelled in either turn.
The long turn was aborted at 20023 assistant characters (`abort_wait: "filled"`), went idle 10 ms after the abort's request with `queued: []`, and still held 20023 1.5 s later.
SIGTERM to the server left no Pi worker, and the state directory and the server's log were removed.

**`loopback_token_repro_probe.ts` passed, and failed when it held the token.**
On `pi 1.5.2`, against its own server on a free port with a throwaway Pi state directory; 7 s.
A socket whose first frame was a `sessions/create` was closed 4401, "the first frame must be a hello carrying the token", with no event and no reply; so was one sending a `hello` with a random token and, without waiting, the create and a `sessions/attach`.
Asked with the token afterwards, the workspace held no session, and no Pi ran under the server.
A throwaway copy that sent the server's real token in the second case exited 1: its `hello` and create were answered `ok`, the attach of a placeholder ref `not_found`, and the listing held the Pi session, `attached`, whose Pi the probe then closed.

**`agentpane_prompt_events_live.ts --root <this checkout>` drew no snapshot for either prompt.**
On `claude 2.1.328` with `haiku`, in a fresh `git init`ed `/var/tmp` directory, against Claude Code's own state directory, which was writable in this session; the run left one small session there.
The create was answered 1.6 s after it was sent, its `sessions-changed` and its empty snapshot ahead of the reply.
Each prompt's own user upsert and `isStreaming: true` status came before its reply, `disposition: "started"`, as D31 point 3 says; the assistant upserts and the idle status followed it.
Snapshots per prompt, send to turn end: `[0,0]`, as in the OW-yirosu run after its change.

**`agentpane_codex_smoke.ts` passed every check.**
On `codex-cli 0.170.0` with `--model gpt-5.6-luna`, read back as `gpt-5.6-luna` off a `status` event, in a throwaway `CODEX_HOME` holding copies of `auth.json` and `config.toml`; 88 s.
Every command and wait was keyed by the create's handle, where the Python one keyed them by a ref.
The first turn's text grew across nine upserts, and a second socket, opened once it was idle, repainted it from its opening snapshot, two messages and 971 characters of answer, with the same Codex worker before and after.
The long turn, sent on that second socket, streamed 72 s and was aborted at 20002 assistant characters (`abort_wait: "filled"`); it went idle 54 ms after the abort's request, `queued: []`, and still held 20002 1.5 s later.
The server exited 0 at SIGTERM, leaving no worker, and the state directory and the server's log were removed.

**`agentpane_pi_steer_probe.ts` found the mid-turn prompt steered into the running turn.**
On `pi 1.5.2` with `--model openrouter/deepseek/deepseek-v4.1-flash:high`, read back off a `status` event, in a throwaway state directory, through `bun`, `bwrap`, `bwrap`, the tapping shim and `pi`; 53 s with the build.
The mid-turn prompt was sent by the create's handle at 1279 assistant characters with the turn streaming, and its reply was `disposition: "started"`.
Pi's `queue_update` put the text in `steering`, `followUp` empty, 17 tap lines after the cut, all of them text deltas, where the OW-yuyofu run had it on the next line.
The user message carrying the marker came after the essay's assistant `message_end` (13602 characters), a `turn_end` and a `turn_start`, with no `agent_end` and no `agent_settled` between, and its answer followed: `steered_into_running_turn`.
Nothing was left running, and the state directory, the shim and its tap were removed.

**`fork_attach_probe.ts` forked, attached and answered on every backend.**
On `pi 1.5.2`, `codex-cli 0.170.0` and `claude 2.1.328`, each on its pinned model, against each backend's own state directory, which was writable in this session; 50 s for all three, and the run left four small sessions in each store.
Every step was one `sessions/forkPoints` and one `sessions/forkAndPrompt` at the last point where the Python one sent a fork and then an attach, so each fork it made answered a turn of its own: the fork of the last turn THREE, the fork of the fork FOUR, the second fork of the parent at the same point FIVE, every reply read back off the wire.
Each fork's transcript kept the first turn and replaced the forked turn's prompt with its own, and its re-attach answered `ok` under the same handle.
The fork's store file was there when the fork-and-prompt replied on Pi and Codex, and 0.31 s after it on Claude Code, which the Python one did not measure.
On Codex, closing either side of the fork pair and attaching it again while the other lived answered `ok` both times, under a new handle (OW-voyezi).
The parent attached again under its own handle on Claude Code and Codex, and under a new one on Pi, whose fork had moved the live process onto the fork's file.

**`agentpane_pi_prompt_window_probe.ts` and `agentpane_pi_fork_first_turn_probe.ts`, the two Python probes' agentpane parts, ran to the end.**
On `pi 1.5.2` with `--model openrouter/deepseek/deepseek-v4.1-flash:high`, read back as `openrouter/deepseek/deepseek-v4.1-flash`, each in a throwaway state directory, through the shim that taps Pi's stdin and stdout; 27 s and 16 s.
The Python files keep their Pi-direct parts, which were not re-run.

In the prompt-window probe, two `sessions/prompt` frames written back to back on one socket both reached Pi carrying `"steer"`; Pi answered the first `started` and the second `queued`, both replies read `disposition: "started"`, 11 ms and 91 ms after they were sent, inside one `agent_start` to `agent_settled` span, and both user messages were in the transcript, as in the OW-wibude and ark3/agentpane#48 runs.
A second prompt sent at the first's reply carried `"steer"` too and was queued into the first's run.
The extension command `mcp` was answered `handled`, with one `notify` notice on the wire and no run, and an ordinary prompt after it started a turn.

In the fork-first-turn probe, the create answered a Pi JSONL ref with no file on disk yet.
Before any prompt, `sessions/forkPoints` answered no points, and a fork-and-prompt at index 9999 was refused `not_a_fork_point` with nothing sent to Pi but two `get_fork_messages`; in the OW-tigaye run the fork route had passed an unknown entry to Pi and answered 500.
A fork-and-prompt at the first user message, sent at 335 assistant characters before any assistant `message_end`, answered `started` in 0.20 s with the fork under its own handle and streaming; Pi's stdin read `clear_queue`, `abort`, `fork`, then the fork's `get_state`, `get_messages`, `get_entries`, `get_available_models` and `prompt`, the stop-first order of ark3/agentpane#47.
The parent's reply ended `aborted` at 335 characters, and the fork's file was on disk at the reply, which now comes once the fork's prompt is admitted rather than at Pi's `fork` response.

## HTTP after the routes went (ark3/agentpane#55)

Run on the home server on 2026-11-19, on its system `bun 1.4.0`, against this checkout once the HTTP command routes, the event stream and `Bun.serve`'s `idleTimeout: 60` were gone (D31).
A throwaway Bun script, kept outside the repo, started `bun src/server/index.ts` on a free loopback port with the production composition and the token in `~/.ssh/agentpane-token`, with no client bundle built; no session was attached, so no backend took part.

**Only the upgrade answered under `/api`.**
`GET /api/sessions`, `GET /api/events` and `POST /api/sessions`, each with the bearer token, answered 404 `not_found`; a plain `GET /api/socket` answered 426.
`GET /` answered 404 too, since no bundle was built.

**A socket left idle past Bun's default idle timeout stayed open.**
After a `hello` and a `sessions/list`, both answered, the socket sat idle for 15 s, past the 10 s `idleTimeout` `Bun.serve` now runs at by default, and a `models/list` sent then was answered.

## A server's death with the watch in the helper (ark3/agentpane#72, ark3/agentpane#73)

Run on the home server on 2026-11-21, on its system `bun 1.4.0` and Emacs 31.1 with its bundled jsonrpc.el 1.0.29, against this checkout once the helper held the turn-done watch and answered every request still out at its socket's close (D32 points 6 and 7).
It is the live confirmation of D32 point 7's reading of jsonrpc.el 1.0.29's source: the dead helper's last messages are still handled after its sentinel has run.
`emacs_helper_server_death_probe.el` drove the real helper, `bun run src/emacs/main.ts`, over its stand-in server, `emacs_helper_server_death_server.ts`, so no backend took part and no state directory was used.

```bash
emacs --batch -L emacs -l ert -l agentpane -l agentpane-test \
  -l resources/probes/emacs_helper_server_death_probe.el \
  --eval '(ert-run-tests-batch-and-exit "agentpane-probe-")'
```

**The helper's `session/turnEnded` raised the indicator before the teardown, 8 of 8, three times.**
The stand-in sent the session's status streaming over the socket at the prompt, leaving the prompt unanswered, so the helper's watch saw the turn, and was SIGKILLed 0.3 s after the prompt went out.
Three runs of 8 each printed `RAISED 8 of 8`.
With the stand-in's status sent as `isStreaming: false` instead, a run of 3 printed `RAISED 0 of 3`, so the raise came from the helper's watch and not from agentpane-mode.

**The helper's `-32001` reached the prompt, 8 of 8, three times.**
Each run printed `ANSWERED 8 of 8`, every prompt failing with "agentpane: sessions/prompt failed: the connection to the agentpane server closed before it answered", the helper's own message, and none read as a refusal.

## A Codex resume reads a running thread `active` on `codex-cli 0.170.0` (ark3/agentpane#78)

Run on the home server on 2026-11-21 by `python3 resources/probes/hydrate_window_probe.py --backend codex --json /tmp/hydrate-codex-0170.json`, from `resources/probes/`, one invocation exiting 0: `codex-cli 0.170.0`, with `gpt-5.6-luna` named on `thread/start` and `turn/start`.
It drove `codex app-server` directly, not through agentpane, in a throwaway `CODEX_HOME` the probe's `make_state_home` copied `auth.json` and `config.toml` into, and a throwaway workspace.
The JSON it wrote was kept only in `/tmp`, so what is below is the whole of the record.
D34's refusal rests on the resume's thread status, last measured on `codex-cli 0.156.0` (OW-dirazu's section above), so it was measured again before the running-turn merge was deleted.

**`thread/resume` on the live app-server read the thread `active` mid-turn.**
The probe gated on the turn's `agentMessage` streaming, then sent on the same connection `thread/resume` with `excludeTurns: true`, as `CodexAdapter.startBorrowed` does.
The resume went out at 41 deltas of that item, 53 streamed characters, with neither the item nor the turn completed, and was answered at the same 41, with no line between request and answer.
Its `thread.status` was `{"type": "active", "activeFlags": []}`, and it carried no turns.
The `thread/turns/list` that followed, at `itemsView: "full"`, named one turn `inProgress` with its `userMessage` and a `reasoning` item, and left the streaming `agentMessage` out, as on `0.156.0`.
After `turn/completed` (`status: "completed"`) the listing held that `agentMessage` at 1491 characters, equal to all its deltas carried.

## Attaching a stored Pi session makes no rename, on `pi 1.5.2` (ark3/agentpane#90)

Run on the home server on 2026-11-22 by `bun resources/probes/pi_attach_rename_probe.ts --out /tmp/pi_attach_rename_run1.json`, one invocation exiting 0, on `pi 1.5.2` and `bun 1.4.0`, against this checkout at 0dfbcb14, before #90 changed the manager.
The create named `openrouter/deepseek/deepseek-v4.1-flash:high`; the attach, a resume, passes no model (D23).
It used the machine's own Pi state directory, `~/.pi/agent/sessions`, which was writable in this session, because the server's index reads only that store; it left the one session it made there, under the worktree's directory.
D35 point 1 holds a live session under its current ref alone, so it rests on this: an attach that moved a stored session's ref would list it twice.

**The first prompt did not move the ref.**
The create answered a JSONL path, Pi having named it inside the start, and the one ref under the create's handle after a one-word turn was that same path, now on disk.
The listing after the close held one row for it, `detached`, with no handle.

**The attach by that ref did not move it either, and the listing held one row.**
The attach answered the same path under a new handle, and in the five seconds after it no snapshot under that handle carried any other ref.
The listing then held one row for the path, `attached` under the new handle, and it was the only attached Pi row in the workspace.

**Run again once #90 had built D35 point 1, it read the same.**
The same probe, built from this checkout with the change, made another session in the same store and exited 0: no move at the first prompt or at the attach, and one row, `attached`.
`bun resources/probes/agentpane_pi_smoke.ts --skip-build`, whose superseded-ref attach #90 replaced with a check that the create's ref is the first its handle carried, passed every check on the same build, with a throwaway `PI_CODING_AGENT_DIR` and the pinned model read back as `openrouter/deepseek/deepseek-v4.1-flash` at `high`; the rename came inside the create, and the handle carried no other ref.

## `thread/settings/updated` reaches only an experimental connection, on `codex-cli 0.170.0` (ark3/agentpane#83)

Run on the home server on 2026-11-22 by `bun codex_settings_updated_probe.ts --out /tmp/issue83/run.json`, from `resources/probes/`, one invocation exiting 0 with every request answered, on `codex-cli 0.170.0` and `bun 1.4.0`, every app-server spawned as `codex -m gpt-5.6-luna app-server` and the model also named on `thread/start` and each overriding `turn/start`.
It drove `codex app-server` directly, not through agentpane, in a throwaway `CODEX_HOME` under `/var/tmp` holding copies of `auth.json` and `config.toml`, and a throwaway workspace; `~/.codex` was writable in this session, and the throwaway home kept the probe's threads out of the machine's store.
The copied `config.toml` names `gpt-5.6-luna` at `model_reasoning_effort = "medium"`.
After each reply the probe waited three seconds, and after a `turn/start` its `turn/completed` and then three seconds, so a late event would be caught.
Each app-server's stdout is kept as `resources/fixtures/codex/settings-1.jsonl` to `settings-4.jsonl`, with the steps in each `.meta.json`; the JSON in `/tmp` was kept nowhere else.
The question was whether `thread/settings/updated` could replace the `thread/start` and `thread/resume` replies as the source of the model and effort `CodexReducer` names (D34 point 5).

**On a connection whose `initialize` sent `capabilities: null`, as `CodexAdapter`'s does, none arrived.**
App-server 1: `thread/start` answered `reasoningEffort: "medium"`; three `turn/start`s followed, at `effort: "low"`, at `low` again, and naming neither model nor effort; then a `thread/resume` of the thread on the same app-server, a re-attach, answered `low`; a `thread/fork` of the whole thread answered `medium`, and the borrower's `thread/resume` of the fork `medium`.
App-server 2, fresh: a `thread/resume` naming no model answered `low`.
App-server 3, fresh: a `thread/resume` naming the model answered `medium`.
Not one `thread/settings/updated` arrived on any of the three, in 51, 9 and 9 lines.
Those answers read as OW-sayaju's on `0.156.0` (above, "What model and effort a Codex resume and fork run at"): a resume naming no model keeps the override, one naming the model resets it to the config's, and a fork takes the config's.

**On a connection whose `initialize` set `experimentalApi`, it came ahead of the reply of a `turn/start` that changed a setting, but not after `thread/start`.**
App-server 4, fresh, with `capabilities: {"experimentalApi": true}`: `thread/start` answered `medium`, and no event followed it.
A `turn/start` at `effort: "low"` was answered at line 8, and line 7 was `thread/settings/updated` with `model`, `modelProvider` and `effort: "low"`, `collaborationMode.mode` `default` and its `reasoning_effort` `low`.
A `turn/start` naming `collaborationMode` `plan` with `reasoning_effort: null`, as `plan.jsonl`'s did on `0.157.1`, was answered at line 23, and line 22 was the event again, now `effort: null` and mode `plan`.
A resume on such a connection was not tried.
So the one earlier sighting, in `plan.jsonl`, came on a connection that set the capability, and OW-kokalo's bare probe on `0.156.0`, which sent the adapter's request shapes, saw none after its override.

**The event cannot stand in for the replies, and the reducer keeps taking them.**
The adapter's connection gets no event at all, and on one that opted in no event follows the request a start makes, so nothing would carry the model and effort a start or a resume answered.

## A socket's close with the watch in the helper (ark3/agentpane#72, ark3/agentpane#92)

Run on the home server on 2026-11-22, on its system `bun 1.4.0` and Emacs 31.1 with its bundled jsonrpc.el 1.0.29, against this checkout once the drop probe's stand-in sent the session's status streaming over the socket at the prompt.
`emacs_helper_drop_probe.el` drove the real `runHelper` through `emacs_helper_drop_stand_in.ts`, whose socket closes 500 ms after it opens, so no backend took part, no model was called and no state directory was used.

```bash
emacs --batch -L emacs -l ert -l agentpane -l agentpane-test \
  -l resources/probes/emacs_helper_drop_probe.el \
  --eval '(ert-run-tests-batch-and-exit "agentpane-probe-")'
```

**Before the change both cases printed `RAISED 0 of 3`.**
The probe fed `session/status :isStreaming t` straight into Emacs, which since ark3/agentpane#72 raises nothing at its own teardown, and the stand-in sent no streaming status over the socket, so the helper's watch never saw the turn.

**After it, the helper's `session/turnEnded` raised the indicator 3 of 3, busy and idle, three times.**
Each of three invocations printed `busy: RAISED 3 of 3` and `idle: RAISED 3 of 3`, the echo area reading `[jsonrpc] Server exited with status 0` and then "agentpane: sessions/prompt failed: the connection to the agentpane server closed before it answered", the helper's own message.
With the stand-in's status sent as `isStreaming: false` instead, one invocation printed `RAISED 0 of 3` in both cases, so the raise came from the helper's watch and not from agentpane-mode.

## Pi's replies to a compaction and an extension command, on `pi 1.5.2` (ark3/agentpane#12)

Run on the home server on 2026-11-22, on `pi 1.5.2` and `bun 1.4.0`, every Pi spawned as `pi --mode rpc --session-dir <scratch> --no-extensions -e <the probe's command> --model openrouter/deepseek/deepseek-v4.1-flash:high`.
`resources/probes/pi_stop_compact_probe.ts` drove Pi directly, not through agentpane, in a throwaway `PI_CODING_AGENT_DIR` under `/var/tmp` holding copies of `~/.pi/agent`'s state files, with `compaction.keepRecentTokens` lowered to 2000; `~/.pi/agent` was writable in this session, and the throwaway directory kept the probe's sessions out of the machine's store and its extensions out of the run.
It is #12's step 1, the re-measure its prior reading of `pi 1.2.0` asked for, and each case ran in a fresh Pi.
Two full invocations ran every case, and two more ran `command_then_abort` alone; two earlier invocations of `command_waits_idle`, after the probe's timestamps were fixed, are counted with them.
Times below are from the send of the request named.

**A `compact` on an idle session was answered with its `compaction_end`.**
After two priming turns, `compaction_start` came 5 and 8 ms after the `compact`, and `compaction_end` at 5.5 s and 6.6 s, the reply 0 and 2 ms after it, carrying `summary`, `firstKeptEntryId`, `tokensBefore`, `estimatedTokensAfter`, `usage` and `details`.
That is the order `compact.jsonl` showed on `pi 0.84.2`.

**A `compact` sent mid-turn aborted the turn, and then compacted.**
Sent at the long turn's first streamed update, 0.3 s and 0.4 s into it, the turn's assistant message ended `stopReason: "aborted"`, "Request was aborted", and `agent_settled` came with `aborted: true`, 6 and 8 ms after the `compact`; `compaction_start` followed 10 ms later, and `compaction_end` with the reply at 8.8 s and 10.1 s.
So a Pi compaction never waits behind a running turn, which #12 had left open; it stops it, as `AgentSession.compact`'s opening `await this.abort()` reads.

**A prompt naming an extension command that awaits idle was answered only at the turn's end.**
The command's handler was `await ctx.waitForIdle()`, sent as `/probe-wait-idle` at the long turn's first update.
In three runs whose turn ran to `stopReason: "stop"` it was answered `disposition: "handled"` in the same millisecond as `agent_settled`, 14.2 s, 16.9 s and 19.1 s after it was sent; in a fourth, the turn was ended at 6.9 s by the provider, `stopReason: "error"`, "Output data may contain inappropriate content.", and the command was answered at that `agent_settled` too.
So #12's first consequence still holds on `pi 1.5.2`: a Stop that `PiAdapter.abort` holds behind every unanswered prompt waits for such a command, and the command for the turn.
ark3/agentpane#93 has since bounded that wait at 5 s; see "A Stop behind a Pi extension command that awaits idle ends at the deadline", below.

**An `abort` sent while such a command was unanswered stopped the turn at once.**
Sent 1 s after the command, the `abort` ended the turn within 14, 18 and 22 ms, `stopReason: "aborted"` and `agent_settled` with `aborted: true`, and the command's `"handled"` and then the `abort`'s reply came at that `agent_settled`, in three runs.
In a fourth the provider's filter ended the turn before the `abort` went out, and the `abort`, reaching an idle Pi, was answered in 1 ms; it measured nothing of a stop.
So what holds the Stop is the adapter's wait, not Pi: Pi takes an `abort` behind an unanswered command and answers both.

**Not counted.**
The probe's first two invocations of `command_waits_idle` stamped every event at 0 ms, a bug in its own timeline since fixed, and their turns ran to `stop`; a third, the first with real times, saw its turn end `stopReason: "error"` 1.1 s into streaming, before the probe recorded a message's error, and the command was answered at that `agent_settled`.

## A Stop behind a Pi extension command that awaits idle ends at the deadline, on `pi 1.6.0` (ark3/agentpane#93)

Run on the home server on 2026-11-23, on `pi 1.6.0` and `bun 1.4.0`, through agentpane's production server built from 4f5406dc, which bounds `PiAdapter.abort`'s wait on the prompts before it at `stopWaitMs`, 5 s.
`resources/probes/agentpane_pi_stop_command_probe.ts` drove it over the socket in three invocations, each creating its session with `model: "openrouter/deepseek/deepseek-v4.1-flash:high"` and the checkout as its workspace.
Each ran in its own throwaway `PI_CODING_AGENT_DIR`, `/var/tmp/agentpane-pi-stop-command-*`, passed in the server's environment and removed afterwards; it held copies of `~/.pi/agent`'s `auth.json`, `models-store.json` and `settings.json`, and the command as `extensions/probe-wait-idle.ts`, since agentpane's spawn passes no `-e`.
The command is `pi_stop_compact_probe.ts`'s, a handler that awaits `ctx.waitForIdle()`, sent as `/probe-wait-idle` once `LONG_PROMPT`'s reply was streaming, and the Stop was `sessions/abort` 1 s after it.
Times below are from the Stop, measured at the probe's end of the socket.

**The turn stopped at the deadline, in all three runs.**
The turn was streaming at the Stop; the abort was answered at 5018, 5023 and 5024 ms with `queued: []`, and the turn reported idle at 5037, 5030 and 5071 ms, read by polling every 50 ms.
The command was answered `handled` in the same millisecond as the abort each time, so on `pi 1.6.0` too Pi held it until the turn ended, here by the abort.
In #12's runs, the section above, the same command on `pi 1.5.2` was answered 14.2 s to 19.1 s in, at a turn that ended by itself; no run here measured the adapter without the bound.

## Two Codex rollout censuses behind the store reader

Two counts that `src/server/sessions/codex.ts` once carried in its comments, kept here as the evidence behind the facts those comments now state.
Neither census recorded the `codex-cli` version of every rollout it counted.

**The first user-role item of a rollout is usually wholly synthetic.**
Taken on 2026-08-11 over a corpus of 583 rollouts, by the commit that wrote the store reader, 2fe009bf: in 18 of a random sample of 20 sessions the first user-role item was entirely synthetic wrapper content, and the real first human message typically the second or third.
The record does not name the machine; 583 is the count HANDOFF finding 19 gives for the work laptop's corpus the day before.
This is why `SYNTHETIC_USER_PREFIXES` exists.

**`forked_from_id` does not mark every subagent rollout.**
Taken on the home server on 2026-09-11 over the 72 September rollouts, written by `codex-cli` 0.150.1 through 0.154.0, of which 45 carried `thread_source: "subagent"` (D19).
39 of those 45 carried `forked_from_id`; all six without it were written by 0.154.0, which emitted it for 5 of its 11 subagent rollouts.

## D36 on the work laptop's Mac

Run by the owner on 2026-11-30 on the work laptop, a Mac standing in for the Linux one (`docs/ENVIRONMENT.md`), with `main` at `505672c8` pushed and agentpane-mode installed by the straight recipe in `README.md`.
The server log names `bun install v1.4.5`; the Emacs and macOS versions were not recorded.

- `agentpane-project-directory` defaulted to `/Users/asa0717/.emacs.d/straight/repos/agentpane/`, straight's own clone (D36 point 1).
- `M-x agentpane-start-server` started the server, which installed, built and listened on `127.0.0.1:4173`; the browser client and agentpane-mode both worked against it.
  A picker that first showed nothing was filtered to a directory with no sessions, not a fault.
- The browser's "Restart server" button and `M-x agentpane-restart-server` each restarted it: `*agentpane server*` showed `agentpane: restarting` and a second log file, whose content was the install (no changes), the build and the listening line.
- After Emacs quit, `lsof -iTCP:4173 -sTCP:LISTEN` and `pgrep -fl serve.ts` both printed nothing, so the server ended with Emacs on macOS too, as measured on Linux for `agentpane-start-server` (`1ff2e839`).
- `bun run serve` in a terminal served, and Ctrl-C ended it.

## HANDOFF findings 1–49

These numbered findings established the design, from August to October 2026, and were kept in `docs/HANDOFF.md` until #40 retired that file on 2026-11-18.
They moved here verbatim and keep their numbers, so a citation of the form "HANDOFF finding 41" anywhere in the repo names a row below.
Each row is a record of what was measured and when, not a claim about the current CLIs; where a later run corrected one, the row says so.

### Validated facts (with evidence)

Every load-bearing assumption was reproduced live.
Re-run the probes in `resources/probes/` to re-confirm.

| # | Claim | How it was verified |
|---|-------|---------------------|
| 1 | `pi-web-ui@0.75.3` is maintained and exports the renderers (`MessageList`, `ChatPanel`, `registerMessageRenderer`, `registerToolRenderer`) | `npm view @earendil-works/pi-web-ui`; extracted `dist/*.d.ts` from the tarball |
| 2 | The UI renders **`AgentMessage[]`** (from `@earendil-works/pi-agent-core`), not raw protocol events | `MessageList.d.ts`: `messages: AgentMessage[]` |
| 3 | Pi's `--mode rpc` `message_end` events **already are `AgentMessage` objects** (role, content blocks, usage, stopReason, model, timestamp) | `resources/probes/pi_rpc_probe.sh`, live turn on pi 0.84.1 |
| 4 | `codex app-server` speaks a real protocol over **stdio** (`stdio://` is the default `--listen`), so it is sbox-transparent like Pi | `codex app-server --help`; `resources/probes/codex_turn_probe.py` |
| 5 | Codex ships its **entire protocol as generated TypeScript + JSON Schema** (`codex app-server generate-ts` / `generate-json-schema`) | Generated bindings copied to `resources/codex-protocol/` (726 files, 631 of them under `v2/`, regenerated from `codex-cli 0.156.0` on 2026-09-24 by OW-riluye) |
| 6 | A full Codex turn works: `initialize` → `thread/start` → `turn/start` → streaming `item/agentMessage/delta` → `item/completed` → `turn/completed` | `resources/probes/codex_turn_probe.py`, live turn on codex-cli 0.147.0 |
| 7 | **Both** backends support fork-from-past natively: Pi `fork`/`get_fork_messages`; Codex `thread/fork` + `thread/rollback` | Pi `docs/rpc.md`; Codex `resources/codex-protocol/ClientRequest.ts` **— corrected by findings 43–48: this flattens two operations, and `thread/rollback` is deprecated. Nothing here had been run; OW-mewiga ran it.** |
| 8 | The sandbox seam works transparently over stdio | Proven in production: pipane ran `sandboxed-pi` (`~/.local/bin/sandboxed-pi` → `sbox -- pi`) |

**No showstopper was found in this first round.**
The main engineering task it identified was the Codex `ThreadItem` → `AgentMessage` mapping; that mapping has since landed (see `docs/DESIGN.md`).

### Second round: one reversal, and further findings

Facts 1 and 2 above are true as stated, but the *conclusion* originally drawn from them — build the client on `pi-web-ui` — was **reversed**; findings 9–15 are why.
Findings 16–25 are new ground covered while settling the transport and session model and while capturing protocol fixtures.
Everything here is reproducible from the 0.75.3 tarball (`npm pack @earendil-works/pi-web-ui@0.75.3`), the installed packages, the session directories named in 18, and `resources/probes/capture_fixtures.py`.

| # | Finding | How it was verified |
|---|---------|---------------------|
| 9 | `Agent` (in `pi-agent-core`) is a **concrete class** that runs the LLM loop in-process — it owns `streamFn`, `getApiKey`, tool execution. `ChatPanel.setAgent()` and `AgentInterface.session` both want one, which is structurally incompatible with running the model in a sandboxed subprocess | `pi-agent-core/dist/agent.d.ts`; `pi-web-ui/dist/ChatPanel.d.ts` |
| 10 | `pi-web-ui` ships **four** tool renderers — Bash, Calculate, GetCurrentTime, Default. **None** for coding tools. pipane wrote 663 lines of its own (`bash`, `read`, `edit`, `write`, `canvas`) | `ls dist/tools/renderers/`; `pipane/src/client/tool-renderers.ts` |
| 11 | `renderMessage` transitively drags `pdfjs-dist`, `xlsx`, `docx-preview`, `jszip` via a side-effect import chain (`Messages.js` → `tools/index.js` → `extract-document.js` → `attachment-utils.js`, all static top-level imports). Neither package declares `sideEffects: false`, so it cannot be tree-shaken. `xlsx` resolves from `https://cdn.sheetjs.com/...tgz`, not the registry | import chain read in `dist/`; `jq .sideEffects package.json` on both |
| 12 | No fallback tool renderer exists. pipane's patch **added** `setFallbackToolRenderer`; 0.75.3 still lacks it. Codex's `mcpToolCall`/`dynamicToolCall` carry arbitrary names that cannot be pre-registered, so one is required | `grep setFallbackToolRenderer` over the patch and over 0.75.3 `dist/` |
| 13 | mini-lit's `MarkdownBlock` escapes HTML with regexes over the markdown *source* (`escapeHtml` defaults true), then renders via `unsafeHTML` with no sanitizer on the output | `mini-lit@0.2.1 dist/MarkdownBlock.js:14-58,241` |
| 14 | Of pipane's 181-hunk `pi-web-ui` patch, ~95% is a mechanical class-fields → constructor-assignment downlevel that **0.75.3 already ships**; `createStreamFn` was absorbed upstream. Only `allowSendDuringStreaming` and `setFallbackToolRenderer` remain unfixed | patch vs. `dist/components/AgentInterface.js` in 0.75.3 |
| 15 | mini-lit is still `@mariozechner/mini-lit@0.2.1` (personal scope; the pi packages moved to `@earendil-works/*`), last published 2025-11-12 | `npm view @mariozechner/mini-lit time` |
| 16 | Codex sends **server-initiated requests** with a `RequestId` — approvals, `item/tool/requestUserInput`, MCP elicitation, dynamic tool call — and blocks until answered | `resources/codex-protocol/ServerRequest.ts` |
| 17 | pipane binds **all interfaces** (`server.listen(PORT)` with no host), gates remote access with a token, and bypasses auth for loopback. There is **no `Origin` validation** anywhere in its server | `pipane/src/server/server.ts:98,389`; `grep -ri origin src/server/` |
| 18 | **Both** backends store sessions as JSONL on disk and are enumerable with **no process running**. Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl`, first line `{"type":"session_meta","payload":{id,cwd,timestamp,model_provider,…}}`. Pi: `~/.pi/agent/sessions/**/*.jsonl`, first line `{"type":"session",…,cwd}` | walked and parsed directly; see D9 |
| 19 | Enumeration is **fast**: 583 Codex + 390 Pi files across 28 workspaces — walk ~0.01s, read first line of all 973 files ~0.27s (Python). No index cache is warranted yet | measured on the work laptop, 2026-08-10 |
| 20 | Codex header format has **drifted**: 5 of 583 files use an older bare `{id,timestamp}` header with no `cwd`. The walk must tolerate unrecognised headers rather than throw | same census |
| 21 | Codex also exposes `thread/list` over the protocol (cursor pagination, sort, `cwd`/`archived`/`searchTerm` filters), returning `Thread` with `id`, `sessionId`, `forkedFromId`, `preview`, `name`, `cwd`, `createdAt`, `updatedAt`, `status`. Not needed for enumeration (18), but richer for an attached session | `resources/codex-protocol/v2/{ThreadListParams,ThreadListResponse,Thread}.ts` |
| 22 | Codex **does** send approval requests: a live `item/fileChange/requestApproval` (followed by `serverRequest/resolved`) appears in a captured turn. Leaving one unanswered hangs the turn | `resources/fixtures/codex/tool-edit.jsonl` |
| 23 | Codex emits substantially more than the DESIGN mapping table lists — `turn/diff/updated`, `thread/tokenUsage/updated`, `thread/status/changed`, `thread/started`, `account/rateLimits/updated`, `mcpServer/startupStatus/updated`, `remoteControl/status/changed` | event census in `resources/fixtures/codex/*.meta.json` |
| 24 | Pi chose the **`bash`** tool to edit a file, not a dedicated edit tool; its assistant messages carry `text`, `thinking`, and `toolCall` blocks, with `stopReason` of `stop` and `toolUse` | `resources/fixtures/pi/*.jsonl` |
| 25 | `thread/start` accepts **`ephemeral: true`**, which keeps a thread out of the on-disk rollout store — how the fixture capture avoids polluting `~/.codex/sessions` | `resources/codex-protocol/v2/ThreadStartParams.ts`; used in `capture_fixtures.py` |
| 26 | Codex's session layout is **not uniformly `YYYY/MM/DD/`** — 3 files sit flat at `~/.codex/sessions/`, 580 are nested. Walk to arbitrary depth | census over the real directory |
| 27 | A Codex session's **first user-role block is almost never the human's text** — 19 of 20 sampled open with harness-injected content (AGENTS.md, `<environment_context>`, `<user_instructions>`, plugin/skill boilerplate). The real message is usually the 2nd or 3rd user turn. Pi is unaffected | independent samples by the session-index workstream and by review |

On 9–15, the net effect: `pi-web-ui`'s real contribution was message chrome, markdown, and a registry — while the tool renderers, the fallback hook, and the diff rendering were all going to be ours regardless.
DESIGN D5 records what we build instead.

On 18–21: an earlier draft of D9 had the server keep a workspace-less `codex app-server` alive purely to answer `thread/list`, on the mistaken assumption that Codex sessions were only reachable through the protocol.
They are on disk, exactly like Pi's.
If you find yourself about to spawn a process to answer a *listing* question, re-read 18.

### Third round: what building the Pi adapter established

Findings 28–30 came out of implementing an adapter against a real subprocess rather than a fixture.
DESIGN's "What the wrapper chain does to process events" is where they are acted on.
Each is also pinned by a test in `src/server/adapters/pi/process.test.ts` that was confirmed to fail against the unfixed code.

| # | Finding | How it was verified |
|---|---------|---------------------|
| 28 | A **failed spawn emits `error` then `close`, and never `exit`** (ENOENT gives `close` code `-2`). Reaping on `exit` alone therefore never reaps a failed spawn — the Pi adapter's readiness probe hung forever, so `start()` never rejected | direct probe against `node:child_process`, spawning a nonexistent binary |
| 29 | **`direnv` writes routine diagnostics to stderr**, so a healthy start produces stderr output. Treating stderr as an error channel reports errors on working sessions; the useful signal is the retained tail at process death | `direnv exec` observed writing to fd 2 |
| 30 | **Pi's `fork` veto is reported as `success: true`** with `data.cancelled: true`, not as an error response — a `session_before_fork` extension handler cancelling reads as a successful rewind unless the flag is checked | `pi-coding-agent/docs/rpc.md`, "fork" |

### Fourth round: what building the renderer established

Findings 31–33 came out of checking the render layer against the *tools'* own schemas rather than against hand-written samples.
Each is pinned by a test that was confirmed to fail against the unfixed code.

| # | Finding | How it was verified |
|---|---------|---------------------|
| 31 | **Pi's `edit` tool nests its replacements**: the arguments are `{ path, edits: [{ oldText, newText }, …] }`, an array, because one call may carry several disjoint edits. The result content is only the sentence `Successfully replaced N block(s) in <path>` — the diff and the unified patch are in `details`, which no renderer sees by default | `pi-coding-agent/dist/core/tools/edit.js`, `editSchema` and the result construction |
| 32 | **A Pi tool result can carry an image.** `read` returns `[{type:"text"},{type:"image",data,mimeType}]` for any path it detects as an image, so a card that renders `resultText()` alone shows a blank body for `read shot.png` | `pi-coding-agent/dist/core/tools/read.js`, the `mimeType` branch |
| 33 | **`toggle` fires for programmatic `<details>` changes too.** The spec queues it whenever the `open` attribute changes state, whoever changed it — so a component that auto-opens a disclosure and also listens for `toggle` reads its own change as a user action | direct probe in jsdom: setting `open` on a detached `<details>` delivers a `toggle` event |

Finding 31 is the one with reach beyond its slice: it is why the renderer accepts *both* an `edits[]` array and a flat `oldText`/`newText` (or `old_string`/`new_string`) pair.
An adapter that maps an edit-shaped call into `AgentMessage` should emit one of those two shapes, or register its own renderer.

### Fifth round: what the live vertical slice established

Findings 34–38 came out of running the built server against a real `codex app-server` over the production REST/SSE path, rather than against fixtures.
Finding 34 settles DESIGN's third open question — for Codex.

| # | Finding | How it was verified |
|---|---------|---------------------|
| 34 | **A signal to the server does reach the agent through the whole wrapper chain.** SIGTERM to the server exits the native `codex app-server` leaf two `exec`s down inside `bwrap`, leaving no orphan. The live chain is `bun server → bwrap → bwrap → node launcher → native codex`; `direnv` and the Python sbox wrapper `exec` into it rather than surviving as separate processes. Confirmed for Pi too — see 39 | `resources/probes/agentpane_codex_smoke.py`; run-scoped process tree captured before and after SIGTERM |
| 35 | **The npm Codex launcher is itself a Node process whose argv also says `app-server`**, so counting workers by argv reports two agents where one is running. The live worker is the leaf whose `comm` is `codex` | same run; the launcher topology in its recorded process tree |
| 36 | **An adapter owns its subprocess before `start()` resolves** — Codex across its `initialize` round trip, Pi across its `get_state` probe. Teardown that walks only the process table cannot see it, and `disposeAll()` returning is the server's licence to exit, so that window orphaned an agent on every attach that raced it | `src/server/http/session-manager.test.ts`, "teardown racing a startup" — each case confirmed failing first |
| 37 | **`submit()` resolving is a promise that the backend admitted the turn.** The prompt route relays a rejection as a 500, and the browser answers by preserving the draft to send again. Any round trip an adapter runs *after* admission must therefore be unable to fail the submit, or the user is invited to resend a prompt that is already running | `src/server/adapters/pi/process.test.ts`, the first-prompt id probe |
| 38 | **`/proc/<pid>/stat` cannot be split on whitespace.** `comm` sits in parentheses and may itself contain spaces and parentheses, so `split()[3]` is not the parent pid — it silently drops that process and every descendant hanging off it. Parse after the final `)` | direct probe against a synthesised stat line and against `ps` for every visible pid |

Findings 36 and 37 are the same lesson from two directions: the moment a subprocess exists is earlier than the moment our bookkeeping says it does, and the moment a turn is committed is earlier than the moment `submit()` returns.
Both windows are milliseconds wide and both were reachable on every prompt.

### Sixth round: what running Pi live established

Findings 39–42 came out of the first execution of the production Pi spawn chain.
Nothing had run it before: `capture_fixtures.py` deliberately bypasses sbox because it only needs the protocol, so `direnv exec <workspace> sbox -- pi --mode rpc` had been assembled, unit-tested against a fake, and never once executed.
All four are pinned by `resources/probes/agentpane_pi_smoke.py`.

| # | Finding | How it was verified |
|---|---------|---------------------|
| 39 | **The production Pi chain works, and a signal reaches through it.** `bun server → bwrap → bwrap → pi`, one agent, and SIGTERM to the server leaves no run-scoped worker. With 34, this settles DESIGN's third open question for both Pi and Codex | live run; process tree captured at attach and again before shutdown |
| 40 | **Pi's process reports `comm=pi` with a command line of exactly `pi`.** It is a `#!/usr/bin/env node` script, so both the name and the missing flags are surprising: setting `process.title` in Node overwrites the argv memory the command line is read from. The only processes still carrying `--mode rpc` are the `bwrap` wrappers, so an agent identified by argv is either invisible or triple-counted | `/proc/<pid>/{comm,cmdline}` for the live agent and every wrapper above it |
| 41 | **Pi names its session file during `start()`, not on the first prompt.** D9 said a `virtual` session has no JSONL path until its first prompt writes one, and `PiAdapter` carries a second `get_state` probe in `submit()` for exactly that case. On 0.84.1 the file is already named when `start()`'s probe answers, so the id changes during **attach** and that second probe never fires. The adapter contract is satisfied either way — it promises `ref` is unstable at two points, not that it moves at exactly one — but code written for only the prompt-time rename will miss this. Named is not written: this row first said the file already *exists* at that point, which its evidence, a rename, cannot show, and on `pi 0.87.1` the named file did not exist until the first turn's reply ended (`docs/MANUAL_TESTING.md`, OW-bohodu), on `pi 1.2.0` until the first user message's `message_end` (OW-tigaye) | live `renamed` event, observed before any prompt was sent |
| 42 | **Pi emitted a shell tool call and no approval dialog request reached the wire.** The turn produced `thinking` and `toolCall` blocks and settled with no `extension_ui_request` beside it. This was first claimed on `pi 0.84.1` from a field that structurally could not carry it — the probe snapshotted requests before the tool prompt was posted — and was measured for the first time on **`pi 0.85.1`**, home server, 2026-09-13, where the tool turn's own window was empty. Read it with all three of its limits: nothing here records a `toolResult`, so this is a tool call reaching the client and not a command observed to execute; the home server has no `trust.json` for the harness to copy, so this says Pi asked nothing *there* rather than that the sandboxed path never adds a prompt; and the field only ever sees an `extension_ui_request` carrying a dialog method, so empty means no dialog request reached the wire, never that Pi asked nothing | `--tool-check` run at `2760e01`; `agent_requests_seen.tool_turn` spans the tool prompt to that turn's recorded idle and is empty, with `checks.tool_output.turn_idle_at` closing it. See `docs/MANUAL_TESTING.md`, "The Pi smoke probe measures the tool turn's own requests" |

Finding 41 is the one to be careful with: it means the first-prompt materialisation path is currently dead code against this Pi version.
Do not delete it on that basis — a `virtual` session whose backend has not yet written a file is exactly what D9 describes, and the behaviour here may be a property of how `pi --mode rpc` starts rather than a promise.

### Seventh round: the first fork ever run on either backend (OW-mewiga)

Finding 7 asserted fork support from `rpc.md` and the Codex bindings alone; nothing had run a fork on either backend.
Findings 43–48 are the four cells of `{Pi, Codex} × {rewind, new session}` run live on the work laptop, plus the two command-surface deltas OW-mewiga asked to bring back.
All are reproduced by `resources/probes/fork_probe.py` (pi 0.84.2 / codex-cli 0.147.0), with a forked session fixture per backend at `resources/fixtures/{pi,codex}/fork.jsonl`.
Finding 7 is corrected below; DESIGN's fork goal (`DESIGN.md:21`) was likewise flattened and is now split into the two operations.

| # | Finding | How it was verified |
|---|---------|---------------------|
| 43 | **Pi's `fork` is copy-on-write, not the in-place rewind its adapter docblock claims.** the fork docblock in `pi/process.ts` ("fork-from-past") then said `fork` "rewinds the active branch of the SAME session file in place." On 0.84.2 it does not: the active file is left **byte-identical** (sha unchanged, its tail still the abandoned assistant reply), and the post-fork re-ask lands in a **new** file whose header carries a `parentSession` pointer back to it. The abandoned tail therefore always survives on disk. Separately, 81 of 419 corpus files carry in-file sibling branches under one parent id — the TUI `/fork` shape — so both routes preserve and neither destroys. No destructive-rewind warning is warranted, which was the open question the cell existed to settle | `resources/probes/fork_probe.py` `pi_rewind` cell; corpus tree scan over `~/.pi/agent/sessions` |
| 44 | **Pi's `clone` takes NO entry id** (the highest-value unknown in OW-mewiga). `rpc.md` "clone": it duplicates the *whole active branch* into a new session at the current position — there is no per-entry parameter. So branching-into-a-new-session-from-a-chosen-point on Pi is a composition: `fork` (rewind) to the point, then `clone`; or `clone` then `switch_session` into the copy. The RPC process does **not** auto-switch to the clone (`get_state` still reports the original file), so a caller that wants to work in it must `switch_session` first. The probe clones, switches, and drives a completed turn inside the clone | `resources/probes/fork_probe.py` `pi_new_session` cell; `rpc.md` "clone" |
| 45 | **Codex `thread/fork` mints a new thread whose on-disk rollout carries `forked_from_id`.** `thread/fork` with `lastTurnId` (inclusive) returns a new thread id; a real turn drives to a completed `agentMessage` inside it; the fork writes nothing to the parent rollout (which is not the same as the parent being idle — a parent forked mid-turn keeps writing its own turn, OW-gojado). The lineage is on disk, not only over the protocol: `session_meta.payload.forked_from_id` (snake_case) mirrors the `Thread.forkedFromId` (camelCase) of finding 21. 21 of 597 corpus files carry it — `source: cli` / `thread_source: user` for real user forks, and a `subagent` variant for spawned agents | `resources/probes/fork_probe.py` `codex_new_session` cell; `forked_from_id` census over `~/.codex/sessions` |
| 46 | **Codex still cannot rewind in place — `thread/rollback` remains DEPRECATED.** The generated schema for 0.147.0 (`ClientRequest.json` → `ThreadRollbackParams`) carries `description: "DEPRECATED: \`thread/rollback\` will be removed soon."`, and its own docstring warns it only edits history and does not revert file changes. There is no non-deprecated in-place rewind command. "Codex cannot rewind" is a result, not a gap in the probe: rewind on Codex is expressed as a new-session fork through an earlier turn (finding 45), which is exactly the adapter's design (`codex/adapter.ts`, "fork-from-past") | `resources/probes/fork_probe.py` `codex_rewind` cell reads the live schema |
| 47 | **`rpc.md` documents 32 RPC commands; `PiCommand` transcribes 11.** The 21 absent, all real and simply never sent: `steer`, `follow_up`, `new_session`, `cycle_model`, `set_thinking_level`, `cycle_thinking_level`, `get_available_thinking_levels`, `set_steering_mode`, `set_follow_up_mode`, `set_auto_compaction`, `set_auto_retry`, `abort_retry`, `bash`, `abort_bash`, `get_session_stats`, `export_html`, `switch_session`, `clone`, `get_tree`, `get_last_assistant_text`, `set_session_name`, `get_commands`. Fork-relevant among these: **`clone`** (finding 44), **`switch_session`** (drive a turn in a clone), **`new_session`** (with optional `parentSession` lineage), and **`get_tree`** (`DESIGN.md:520` lists it but it is not transcribed). `PiCommand`'s docstring already says it is a deliberate subset; this records the exact delta so the next fork/tree work knows what is upstream vs. untranscribed | `diff` of `#### ` command headers in `rpc.md` §Commands against `type: "…"` arms of `PiCommand` (`pi/protocol.ts`) |
| 48 | **Codex's `ClientRequest.json` carries 133 request methods; the adapter speaks ~11.** The generated schema (`codex app-server generate-json-schema --experimental`) enumerates 133 client→server methods. The adapter uses `initialize`, `thread/start`, `thread/resume`, `thread/fork`, `thread/read`, `thread/compact/start`, `turn/start`, `turn/interrupt`, and reads `model/list` — *corrected by OW-kelene*: `thread/read` is gone from that list, replaced by a paged `thread/turns/list` for fork points and a reattach's transcript, because as of `codex-cli 0.156.0` every full-history load of a paginated thread drew a deprecation notice. Directly fork/rewind-relevant and unused: **`thread/rollback`** (deprecated, finding 46), **`thread/list`** (finding 21, lineage over the protocol), **`thread/turns/list`** / **`thread/items/list`** (turn granularity for fork points without a full `thread/read`; `thread/turns/list` used since OW-kelene), and **`thread/delete`** / **`thread/archive`** (managing the threads a fork multiplies). `ThreadForkParams` also offers a `path`-based fork and per-fork config overrides (`model`, `sandbox`, `approvalPolicy`, `cwd`) — *corrected by OW-18*: the adapter now passes `cwd`, `sandbox` and `approvalPolicy` on `thread/fork`, because a fork inherits the parent's `approvalPolicy` but not its sandbox, which falls back to `workspaceWrite`. `model` is still not passed | `ClientRequest.json` method census vs. `client.request(...)` call sites in `codex/adapter.ts` |

On finding 7's correction: "both backends support fork-from-past natively" was true but flat — it collapsed two operations that behave differently per backend.
**New-session fork** is native and symmetric: Pi `clone` (whole branch) or `fork`+`clone`, Codex `thread/fork` (turn-granular), both leaving lineage on disk.
**In-place rewind** is not symmetric: Pi's `fork` does it (as copy-on-write, preserving the old branch), Codex has no supported command for it and expresses it as a new-session fork instead.
The table's finding-7 row is unchanged as a record of what was believed; this round is its correction.

### Eighth round: spawned Codex agents share one connection (OW-fafeja)

Finding 49 came from a live parent turn that spawned one child and waited for it on the home server with the required Luna model pin.

| # | Finding | How it was verified |
|---|---------|---------------------|
| 49 | **A spawned Codex agent is a separate thread on the parent's app-server connection.** Its thread status, turn lifecycle, item lifecycle, agent-message deltas, token usage, and MCP startup notifications interleave with the parent turn, so transcript reduction must reject notifications whose `threadId` is not the attached parent. The parent receives `collabAgentToolCall` spawn/wait lifecycle items that identify the child and eventually carry its terminal message. Codex-cli 0.153.4 emitted no child `thread/started` in this run | `resources/fixtures/codex/subagent.{jsonl,meta.json}`; captured with `codex -m gpt-5.6-luna app-server` |
