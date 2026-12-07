# Personal Workbench

> A DeepSeek Harness plugin that merges the **bugs, tasks and stories assigned to you in Zentao**
> with your **local offline tasks** into one risk-sorted overview — open it and you know
> what to do next.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A524-brightgreen.svg)
![Tests](https://img.shields.io/badge/tests-416%20passing-brightgreen.svg)

**Why it exists**: Zentao's "my todo" only covers work that lives inside Zentao.
Real work also includes things that never enter it — waiting on someone's reply,
writing docs, preparing a release. This plugin puts both in one place, sorts them by priority,
and flags configurable risks (overdue, due soon, stalled, behind schedule, blocked).

> 中文说明见 [README.md](./README.md)

---

## Features

### One overview, sorted by risk

Zentao items and offline tasks share one screen, sorted by
**risk level → due date → priority**. A summary bar counts
high-risk / overdue / due-soon / stalled / blocked items.

By default only **open** items are shown — completed items always have risk `none`,
yet an early due date would push them to the top and crowd out what actually needs doing.
A toolbar toggle reveals completed items on demand.

### Only what concerns you

This is a **personal** workbench, not a team board. A large Zentao instance can hold
tens of thousands of bugs; without scoping you would drown in irrelevant items.

| Type | Scope |
|---|---|
| **Bugs** | created-by-me ∪ assigned-to-me. Other people's bugs never appear, and are never cached |
| **Stories** | everything you took part in, across the **full lifecycle** (including closed) — see below |
| **Tasks** | the server-side "my tasks" view |

### Stories: tracked through to closure

Participation dimensions (union): **created** / **assigned to me** / **awaiting my review** /
**reviewed by me** / **closed by me** / **reassigned by me**.

Two ranges with different meanings:

| Range | Meaning |
|---|---|
| **Needs my action** (default) | the ball is in my court |
| **All (incl. closed)** | everything I took part in, full lifecycle |

"Needs my action" excludes what I reassigned away, already reviewed, or closed —
the ball is no longer mine — but those remain traceable under "All".
Each row shows *how* you participated (e.g. "reassigned by me"), and items you no longer
need to act on are additionally marked so it is clear why they are listed.

### Three views

A three-way toggle in the toolbar; the choice is remembered:

| View | Answers |
|---|---|
| **Kanban** | grouped by **type** (stories/bugs/tasks/offline), each with its own paging |
| **Flat list** | one long table |
| **Grouped by status** | collapsed by **status** (todo/doing/blocked/done), across types — "what hasn't moved, what's stuck" |

Kanban splits by type and grouping splits by status — two **complementary axes**,
not the same cut drawn twice.

### Floating window: watch the workbench while talking to the AI

The workbench can **float above the conversation**, so viewing it and chatting can happen at once.

- Open via the toolbar button, or **right-click** the sidebar icon
- Drag the title bar, resize from the bottom-right; position and size are remembered
- On narrow screens (`<768px`) it degrades to fullscreen
- `Esc` closes it, but **never steals focus** while you are typing in the chat box
- Exactly one instance ever exists, so data is never fetched twice

### Session linkage: how far has the AI got on this bug?

DSH session state is mapped onto items:

| State | Meaning |
|---|---|
| **Awaiting your decision** | approval / plan review / question — **sorted first** |
| **Working** | the AI is running |
| **Finished · needs your check** | unread completion |
| **Finished** | stopped |
| **Session archived** | — |

> "Not running" is **never** treated as "completed" — manual stop, error and truncated
> output are indistinguishable in state, so without an unread-completion flag everything
> collapses to "finished" rather than announcing on the user's behalf that the AI is done.

Updates arrive by **subscription**, not polling. Items with no linked session get no badge.

### Due-date heatmap

The next 4 weeks; intensity = number of items due that day; click a day to filter.
The grid starts on **Monday** and spans 28 days (so it often crosses months),
with month labels shown on the week where the month changes.
Overdue items are counted separately and called out.

### Global search (`Ctrl+K`)

Uses Zentao's server-side search. Purely numeric queries additionally fall back to
fetching by ID directly, and only exact ID matches are accepted.
Bugs returned by search are scoped to you under the same rule as the Bugs tab.

### Offline tasks

Create / edit / change status / delete / filter; owner defaults to the current account;
optionally link to a Zentao story, bug or task; keeps a local change history.

### Agent tools

The plugin also exposes tools to the AI, so the workbench is reachable from chat:

| Tool | Purpose |
|---|---|
| `workbench_list` | overview |
| `workbench_risks` | medium/high-risk list |
| `offline_task` | offline task CRUD |
| `zentao_list` / `zentao_get` | read-only queries |
| `zentao_act` / `zentao_create` | writes (**blocked by default**, see below) |

### Write protection: the AI may not modify Zentao by default

Zentao holds real shared team data, and a mistaken edit **has no undo**. So "not allowed"
is enforced as **deny by default**:

| Entry point | Restricted? |
|---|---|
| AI tools writing **bugs / stories** | **Denied by default**; must be explicitly enabled in Settings → Write protection |
| AI tools writing **tasks** | Allowed (task flow is the assignee's own to maintain) |
| Manual clicks in the panel | Allowed (clicking a button is explicit intent) |

When blocked, **no request is sent to Zentao at all** (the check runs before argument parsing),
and the error message explains how to enable it. Only a strict `true` enables it —
dirty values like `"true"` or `1` all collapse to "denied".

### No delete

Delete entry points for `bug` / `task` / `story` are **removed entirely**, closed off at four
layers: detail button, bulk action bar, HTTP routes (**403**), and AI tools.

Deletion in Zentao is irreversible and cascades to related data; it belongs on the Zentao
web UI, which has permission checks and impact warnings. When refused, **no DELETE request is
sent to Zentao**.

> Deleting **offline tasks** (stored locally) is still supported — that is your own data.

---

## Getting started

### Requirements

| Item | Requirement |
|---|---|
| Node.js | **≥ 24** (the plugin uses the built-in `node:sqlite`) |
| DSH | `>=0.2.2-rc.5 <0.3.0` (declared in `engines.dsh`) |
| Zentao | OpenAPI v2 support (generally 16+) |

### Install

```bash
# Option 1: link a local checkout (for development)
dsh plugin --profile web add link:/path/to/this/repo

# Option 2: install from a packed tgz
dsh plugin --profile web add ./workspace-dsh-personal-workbench-0.1.0.tgz

# Confirm the plugin layer is active
dsh --profile web --dump-config

# Restart dsh web
```

> Replace `--profile web` with your own profile name. You **must restart** `dsh web`
> afterwards, otherwise "Personal Workbench" will not appear in the sidebar.

Then open the sidebar entry → top-right "**Settings**" → fill in the Zentao base URL,
account and password.

Enter the URL up to and including `api.php/v2`, e.g.
`http://zentao.example.com/biz/api.php/v2`. A bare hostname also works; the plugin probes
and completes it.

### Uninstall

```bash
dsh plugin --profile web remove @workspace/dsh-personal-workbench
```

---

## Configuration

### Sign-in

Only **account + password** is supported. There is **no** token / cookie input field.

> An earlier "paste your token/cookie manually" mode was removed — it required manual
> maintenance and could not be verified reliably across environments.

The plugin **automatically** exchanges your credentials for Zentao web cookies
(`za`/`zp`, ~30 days), used only for the "scoped fetching" enhancement:

- **Expiry self-heals** by re-logging in; it only surfaces an error if that also fails
  (password changed / account disabled)
- Stored alongside the password in `account.json` (`0600`, never packed)
- "Sign out" also invalidates the cookies (otherwise signing out would not really sign out)
- Switching accounts clears the old cookies

> Writes, details and the image proxy **still use the token**. Even if cookies are entirely
> unavailable the plugin remains fully functional — you only lose "reassigned by me" and one
> fast path.

### Risk rules (defaults, adjustable in the panel)

| Rule | Condition | Weight | Level |
|---|---|---:|---|
| Overdue | due < today and not done | 80 | high |
| Blocked | flagged blocked, or a linked bug is open | 75 | high |
| Behind schedule | remaining hours > remaining workdays × daily hours | 55 | medium |
| Due soon | `0 ≤ due − today ≤ 2` | 45 | medium |
| Stalled | no activity for ≥ 3 days (offline only) | 35 | low |

Thresholds: high ≥ 70, medium ≥ 40. Completed items never alert.

Weights and thresholds are editable under "⚙ Risk settings" and take effect immediately.

### Where data lives

Priority: **plugin `dataDir` config > `DSH_WORKBENCH_DATA_DIR` env var >
`<DSH_HOME>/dsh-zentao-panel` > profile fallback**.

| Data | Default path |
|---|---|
| Zentao credentials | `<DSH_HOME>/dsh-zentao-panel/account.json` |
| Offline tasks / risk config / write policy / participation ledger / cache | `<DSH_HOME>/dsh-zentao-panel/workbench.db` |

**All data stays on your machine.** The plugin uploads nothing.

> Offline tasks are isolated **per Zentao account** (one database, distinguished by an
> account column): after switching accounts you only see your own tasks.

### Environment variables

| Variable | Purpose |
|---|---|
| `DSH_WORKBENCH_DATA_DIR` | Override the data directory |
| `DSH_HOME` | DSH data root |

---

## HTTP API

Prefix `/personal-workbench/api`. Main endpoints:

| Method | Path | Description |
|---|---|---|
| GET | `/workitems` | Overview. Params: `source` / `risk` / `status` / `owner` / `keyword` / `limit` / `includeDone` / `refresh` |
| GET | `/mine` | Zentao "my todo" aggregate; response carries `scopeNotes` (whether the scoped fast path ran, and why not) |
| GET | `/bugs` | Bug list (`product` / `status` / `page` / `limit`) |
| GET | `/stories` | Stories you participate in (full lifecycle) |
| GET | `/bootstrap` | Startup data (current account, products, executions, users) |
| GET | `/bug` `/task` `/story` | Detail by `id` |
| GET | `/tasks` | Task list |
| GET | `/search` | Global search |
| GET | `/users` | Zentao users (account → name) |
| GET/POST | `/config` | Read/save credentials. **Read returns a whitelist only, never the password or cookies** |
| POST | `/logout` | Sign out (invalidates both cookies and password) |
| GET/POST | `/session-links` | Workbench item ↔ DSH session links |
| GET/POST | `/write-policy` | Write-protection policy |
| POST | `/action` | Workflow actions (`delete` is always **403**) |
| POST | `/delete` `/batch` | Always **403** |
| GET | `/risk-summary` | Risk counts |
| GET/POST | `/risk-config` | Risk configuration |
| GET | `/offline-tasks` | Offline list |
| POST | `/offline-task/create` `update` `delete` | Offline task CRUD |

> `refresh=1` bypasses the cache and forces a scan. The `freshness` field reports when the
> data was generated and whether it came from cache.

---

## Troubleshooting

**"Personal Workbench" is missing from the sidebar**
→ You forgot to restart `dsh web` (plugin code changes need a restart).
→ Or `dsh --profile web --dump-config` does not list the layer, meaning it was installed
into a different profile.

**It says Node ≥ 24 is required**
→ Upgrade Node; check with `node -v`.

**Install refused because the DSH version does not satisfy**
→ `engines.dsh` is pinned to `>=0.2.2-rc.5 <0.3.0`.

**The page opens but the list is empty and returns 401**
→ Zentao credentials are missing or expired; reopen "Settings" and save them again.

**The first open is slow**
→ Zentao has no cross-product / cross-execution "assigned to me" endpoint, so it must be
fetched per item and filtered locally; a cold start takes tens of seconds. Afterwards caches
apply (60s in memory, 1 hour on disk). With web cookies installed it also takes the scoped
fast path, further reducing requests.

**After reassigning an item it still shows under my name**
→ Fixed (writes invalidate the cache). If you still hit it, press Refresh to force a rescan.

---

## Development

```bash
npm test              # 416 unit tests (node:test, zero third-party dependencies)
npm run pack:check    # shape self-check: credentials / file list / paths / task-id patterns
npm run pack:audit    # content reverse-check: search the package and repo for your real data
pnpm pack             # produce the tgz
```

### Architecture

```
index.js                Host: ZentaoClient (Zentao v2 + web scoped endpoints) + WorkbenchStore + routes/tools
client.js               Client: panel (overview/offline/my-todo/bugs/tasks/stories) + floating window
lib/workbench-store.mjs SQLite storage (node:sqlite, zero dependencies)
lib/story-scope.mjs     Story participation rules (pure functions)
lib/scope-client.mjs    Web scoped queries (login + parsing + self-verification + expiry self-healing)
lib/risk.mjs            Risk engine (pure functions + configurable thresholds)
lib/workitems.mjs       Work item normalisation and merging
lib/http-util.mjs       HTTP/text helpers
test/*.test.mjs         node:test unit tests
```

### Design and implementation notes

**Read [docs/DESIGN-NOTES.md](https://github.com/lingxiao-daniel/dsh-personal-workbench-zentao/blob/main/docs/DESIGN-NOTES.md) before changing code** — it records
measured Zentao API behaviour, the traps hit along the way, and the trade-offs made. For example:

- why "assigned to me" can only be filtered locally for bugs (the server-side view is
  measurably broken)
- why stories need a local ledger (after reassignment every field loses you)
- why the web scoped endpoints must **verify ownership row by row** (a misspelled parameter
  **silently returns the full dataset**)
- why the three object types need different assignment endpoints (unifying them breaks tasks)

These are the reasons *why the code is written this way*, and the only record preventing
the same mistakes being repeated.

### Upstream sync

This repository is a fork of
[`dsh-zentao-dashboard-x`](https://github.com/qq304379685/dsh-zentao-dashboard-x).
New code is concentrated in `lib/`, the extension area at the end of `client.js`, and the new
route/tool blocks in `index.js`. When syncing upstream, prefer merging `ZentaoClient` /
`normalize*` fixes and avoid overwriting `personal-workbench`-specific code.

---

## License

MIT, see [LICENSE](./LICENSE).

Based on [`dsh-zentao-dashboard-x`](https://github.com/qq304379685/dsh-zentao-dashboard-x) (MIT).
