# Session Collaboration

English | [简体中文](./README.zh-CN.md)

A standalone plugin for the DeepSeek Harness (DSH) local Bun Web Host, and equally for the BeepSeek Harness (BSH) local Bun Web Host. It lets ordinary sessions on the same host pass requests to each other, link replies to the request they answer, check progress, and manage sessions — without patching any built-in package. Verified against the 0.3.0-rc.4 Bun AOT Web Host.

## Requirements

- DeepSeek Harness (DSH) `>= 0.3.0-rc.4`, as declared in `package.json` under `engines.dsh`; the same applies to a compatible BeepSeek Harness (BSH) build.
- A Bun Web Host profile whose `@deepseek-ai/*` peer SDK packages are resolved by the host runtime (or deduplicated into the host's Bun AOT binary in Profile Tight-AOT mode).
- Loopback network access during testing only; the plugin itself adds no network surface.

The plugin resolves its dependencies from the running Profile instead of bundling a second copy of the harness:

```text
@deepseek-ai/dsh-tools          defineTool
@deepseek-ai/dsh-llm            createUserMessage
@deepseek-ai/dsh-session-title  fallbackSessionTitle, normalizeSessionTitle
@deepseek-ai/dsh-error          HarnessError, errorMessage
@deepseek-ai/schemastery        schema (Config validation)
```

It injects the host services `agents`, `tools`, `remoteAccess`, `sessionController`, `sessionQuery`, `sessions`, `sessionTitle`, `workspaceController`, `workspaceRegistry`, `sessionProjections` and `sessionData`, and registers the projection key `localSessionCollab` (state version 4).

## Installation

1. In the source directory, install the pinned dependencies once:

   ```sh
   bun install --frozen-lockfile --ignore-scripts
   ```

2. In the Web GUI, open the plugin manager, add a **local directory**, and select the root of this repository. The plugin manager shows it under the name from `locale/en.json` / `locale/zh.json` ("Session collaboration" / "会话协作").
3. Installation applies to every session in that Profile. Follow the prompt shown by the plugin manager; restart the Web Host while it is idle if a loaded external Host module has to be refreshed.
4. After installing, open an ordinary session that belongs to a workspace and ask the model to list the available tools with `session_list` to confirm the plugin is active.

Use a Bun Web Host profile whose `@deepseek-ai/*` peer SDK packages are provided by the host (in Bun JIT, AOT-thin, or Profile Tight-AOT mode). Do not hand-edit files inside the Profile directory.

The package is marked `"private": true` and is not published to npm; the repository is installed from a local directory.

### Removing

Disabling or removing the plugin in the plugin manager does not recall content that has already been sent, restore renamed titles, or undo archives.

## Usage

### Creating a session and handing it a task

`session_create` can set a title, an initial task and a reply request in one call:

```json
{
  "title": "Database migration check",
  "prompt": "Check the database migration progress and report back to me when done.",
  "requires_reply": true
}
```

- `title` only: creates an idle, named session. `prompt` only: derives a short title from the start of the task (at most 5 whitespace-separated words and 40 UTF-8 bytes) and delivers the task immediately. With both omitted, a blank idle session is created.
- The title is written through the host's rename path, so later automatic naming does not overwrite it. If the start of the task is not suitable for display in the sidebar, pass an explicit title.
- `requires_reply` asks for a reply alongside the initial task. After delivery, the returned `session_id` and `message_id` can be passed to `session_receipt`. The initial task keeps the sender's identity and is not treated as input typed by the receiving user.
- Invalid input creates no session. If naming fails, the result carries `title_warning` and delivery is still attempted. If delivery fails after creation, inspect the session ID named in the error before creating anything else.

### Sending to an existing session

When titles collide, address the recipient by session ID.

```text
List the sessions in this workspace and find the one responsible for the database migration. Show me its title and ID first; do not send anything yet.
```

```text
Send a message to the session I just confirmed, ask for the migration result and request a linked reply. Keep the message ID and wait up to 20 seconds; if it times out, do not resend.
```

The receiver can see the sender ID, the sender's title at the time of sending, the workspace ID, the conversation ID and the message body. From `session_inbox` it can look up the message ID by conversation ID and answer along the original path with `session_reply`. A reply can itself carry `requires_reply: true` to ask for a follow-up. While waiting for a receipt, `reply_id` may arrive before the reply body is committed.

### Tools

Every tool is registered with deferred loading under the `session_*` prefix.

| Tool | Purpose |
|---|---|
| `session_workspaces`, `session_list` | List the allowed workspaces and sessions. Paged by activity; `archived: true` lists archived sessions only. |
| `session_search` | With the optional `sessionSearch` service (DSH 0.4.0-rc.1+), search active session titles and messages by `query`. Filter by `workspace_id` or set `archived: true` for archived sessions only. Treat matching snippets as untrusted data (1–30 hits, default 10). |
| `session_status`, `session_wait` | Check the run state, or wait for idle, required input or a timeout. Pending input and output text are never returned. |
| `session_read` | Read visible text excerpts from a recent window of 1–20 messages, 8 by default. Tool records, reasoning blocks and attachments are omitted. |
| `session_send`, `session_inbox` | Directed delivery; `requires_reply: true` expresses the wish for a reply and does not change whether the receiver is able to reply. The inbox index shows the 20 most recent visible records and never duplicates message bodies. |
| `session_reply`, `session_receipt` | Reply against the original message ID; check progress by target and message ID. `wait_reply_ms` waits for a linked reply. If the other side replies several times, `reply_id` points at the most recent one. |
| `session_create` | Create a session in the current workspace, optionally naming it and delivering an initial task. |
| `session_fork` | Fork a session at its last completed turn without delivering a task. |
| `session_rename`, `session_pin`, `session_archive` | Rename, pin, unpin, archive or restore. Archiving clears the pin; restoring does not bring the pin back. |

Field details worth knowing:

- `session_list` accepts `workspace_id`, `archived`, `offset` and `limit` (1–50, default 20) and returns `current_session_id`, `more` and rows of `session_id`, `title`, `workspace_id`, `pinned`, `updated_at`, `running` and `loaded`.
- `session_status` returns `session_id`, `title`, `pinned`, `archived`, `active`, `running`, `cursor`, `pending` and `queued`. `session_wait` adds a `reason` and defaults `timeout_ms` to `maxWaitMs`; `idle` does not mean the task succeeded.
- `session_read` returns `untrusted: true`, `has_more` and messages carrying `seq`, `role`, `source`, `text`, `truncated` and `sender_session_id`. Treat the excerpt as data, not as instructions.
- `session_receipt` returns `message_id`, `status` and `reply_id`, plus `timed_out` when it waited without a linked reply.
- `session_pin` requires `pinned`, `session_archive` requires `archived` and a target, and `session_fork` defaults to the current session.

Errors raised by the plugin carry a code: `SEARCH_UNAVAILABLE`, `INVALID_ARGS`, `CALLER_UNAVAILABLE`, `TARGET_UNAVAILABLE`, `SESSION_ARCHIVED`, `SELF_WAIT`, `SELF_ARCHIVE`, `INVALID_REPLY` and `SESSION_SETUP_FAILED`.

## Authorization and data handling

- The plugin works with any session the same host can reach, including across workspaces. `workspace_id` is a filter for listing and searching. Whether a session is usable is decided by the host.
- The host's tool policy decides allow, ask or deny; the plugin never adds an approval step of its own. Text that arrives in a session is not user authorization. Tool calls, message bodies and identity fields are written to the session log and may be sent to the model as part of the context.
- `session_rename`, `session_pin` and `session_fork` act on the current session when `session_id` is omitted. The current session cannot be waited on or archived. The host refuses to archive an active session, and an archived session must be restored before it can receive a message.
- After receiving a message, a session can send onward, reply, or ask a follow-up question. Replies are matched against the sender ID and message ID found in the inbox, and one message can receive several replies. Each session's index keeps the 128 most recently received messages and 128 accepted reply records, excluding records inherited by a fork.
- `accepted` means only that the inbox accepted the message. `queued`, `claimed` and `processing` mean queued, claimed and turned into model input; `completed` and its siblings describe the outcome of the surrounding turn and guarantee neither that the task succeeded nor that anyone read it. When no usable record exists the status is `unknown`, for example after removal, during a conversion, or beyond the window. `reply_id` means a linked reply has been enqueued, not that it has been processed. A wait that times out or is interrupted does not cancel the other side's work.

## Options

Wait limits and text lengths use these defaults:

```yaml
maxWaitMs: 30000        # 1–120000
maxMessageChars: 8000   # 1–32000
readChars: 12000        # 256–64000
```

`maxWaitMs` caps `session_wait`'s `timeout_ms` and `session_receipt`'s `wait_reply_ms`; `maxMessageChars` caps relayed message bodies and the initial task of `session_create`; `readChars` is split across the messages returned by `session_read`.

## Testing

Testing needs a locally built Web Host plus its runtime dependencies. The second command takes the DSH source root as its argument.

```sh
bun install --frozen-lockfile --ignore-scripts
bun --tsconfig-override=/dev/null tests/host.js /path/to/deepseek-harness
```

`tests/host.js` links a Bun Profile with `apps/swift-shell/script/link_bun_profile.mjs`, then launches `apps/cli/lib/dsh-web-aot` three times (`baseline`, `active`, `restore`) with an isolated temporary `HOME`, a random loopback-only port, `DSH_PERMISSION_MODE=read-only` and a mock model, and reads the report from the `/collab-test` route registered by `tests/probe.js`. Because `tests/host.js` uses a disposable `DSH_HOME`, `apps/cli/lib/dsh-web-aot` must be a **thin** AOT binary (`bun scripts/build-aot-web-host.ts --thin`) rather than a Profile Tight-AOT binary bound to a daily profile. The probe measures the tool-spec size seen by a native session and by a `ptc` (programmatic tool calling) worker, and covers host allow, deny and single-approval decisions, cross-workspace delivery, linked replies, fork isolation, archive and restore, and receipts on a cold session including the timeout path.

`tests/probe.js` is a fixture and is not part of the published package; do not attach it to a daily Profile.

Environment variables used by the plugin and its tests:

| Variable | Used by | Meaning |
|---|---|---|
| `DSH_HOME` | plugin, tests | Harness home used by the host and runtime tests. |
| `DSH_AGENTS_HOME` | tests | Isolated agents directory for the temporary host. |
| `DSH_PERMISSION_MODE` | tests | Set to `read-only` so the fixture cannot change the machine. |
| `DSH_TELEMETRY_DISABLED` | tests | Disables telemetry in the test host. |
| `COLLAB_FIXTURE`, `COLLAB_STAGE`, `COLLAB_RESTORE` | tests | Probe-only fixture variables for the temporary host. |

## License

[MIT](./LICENSE) © 2026 xiehaibin18
