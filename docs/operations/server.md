# Local server

The Braskit server listens on the loopback interface and serves the clients on the same machine. The desktop app starts it for you. To run it by hand, use the following command from the repository root.

```sh
node apps/server/src/main.ts serve
```

## Options

| Option                 | Default     | Meaning                                                                                |
| ---------------------- | ----------- | -------------------------------------------------------------------------------------- |
| `--host <host>`        | `127.0.0.1` | Address to listen on: `127.0.0.1`, `localhost` or `::1`.                               |
| `--port <port>`        | `0`         | Port to listen on. `0` picks a free port.                                              |
| `--home <dir>`         | see below   | Data directory.                                                                        |
| `--allow-origin <url>` | none        | Another web origin that may connect, such as `http://127.0.0.1:5173`. Can be repeated. |
| `--lifeline stdin`     | off         | Shut down when standard input closes.                                                  |
| `--print-login <url>`  | off         | Print a login link for the web client at `<url>`. The link contains the token.         |

An allowed origin is a scheme (`http`, `https` or `braskit`), a host and an optional port, without a path or a trailing slash. The desktop interface (`braskit://app`) and the server's own address are always allowed.

Once it is listening, the server writes one line to standard output: `BRASKIT_SERVER_READY` followed by JSON with the addresses, the process ID and the token. Treat that line as a secret and keep it out of logs. Everything else goes to standard error.

## Access

Each start creates a new random token. A client opens a WebSocket at `/ws` and sends the token in its first message. The server closes the connection with code `4401` if the token is wrong. It answers `403` to requests whose `Host` header is not a loopback name with the server's port, and to requests from an origin that is not allowed.

## Data directory

The server takes the directory from `--home`, then from the `BRASKIT_HOME` environment variable, and otherwise uses `.braskit` in your home directory. Relative paths start from the current working directory.

Use a directory that holds nothing else, because the server restricts its permissions:

- On Linux and macOS, it removes access for the group and for other users.
- On Windows, the first start removes inherited permissions and grants access to your account and the system account only. A `.braskit-home` file records that this was done.

### Contents

- `state.sqlite` holds the server's state, such as your projects. The server keeps the database locked while it runs, so other programs cannot read it.
- `state.sqlite-wal` sits next to it while the server runs. A clean shutdown removes it. After a crash it stays and may hold changes that are not in `state.sqlite` yet, so do not delete it. To copy the state, stop the server first and copy both files if both are there.
- `logs/server.log` and `logs/server.prev.log` are the [logs](#logs).
- `server.json` describes the running server. See [server.json](#serverjson).

### Logs

The server writes its log entries to standard error and to `logs/server.log`. When a server writes its first entry, the previous `server.log` becomes `server.prev.log` and replaces the older one. A server that is refused because the directory is in use writes no entry, so it does not rotate the files.

The file holds log entries only. The login link from `--print-login`, and a crash reported by Node.js itself, appear on standard error alone.

The server does not log the token. The logger also writes `[redacted]` in place of:

- the token of the running server, wherever it appears in an entry: in the message, in the details, and in the message, stack and cause of an error;
- the value of any field in the details whose name contains `token`, `authorization`, `secret`, `password` or `cookie`;
- the value of an `Authorization`, `Cookie` or `Set-Cookie` header that appears in text: to the end of the line, or to the closing quote when the value is quoted;
- the word after `Bearer`;
- the word after `=` or `:` when the text before it ends in `token`, `secret`, `password`, `cookie` or `authorization`, such as `access_token=...` or `"password":"..."`. A phrase such as `Invalid token: x` is cut too, because it looks the same. `tokenizer: x` is not.

Apart from the token of the server itself, a string is never recognized by its shape. Other secrets are found by the words next to them, so a secret written without such a word stays in the log. The log also contains local paths, such as the data directory, which often include your user name. Read a log before you attach it to a bug report.

## server.json

A running server describes itself in `server.json` in the data directory, so that local clients can find it. The file holds the addresses, the port, the process ID, the protocol and server versions, the start time, an instance ID and the token. It is private to your account (and, on Windows, the system account). Do not copy it into bug reports.

One data directory serves one server at a time. A second server started on the same directory does not start: it writes `Another Braskit server is using <file>` to standard error and exits with code 3. It does not touch the `server.json` of the running server.

The server removes the file when it shuts down cleanly. A file left behind by a crashed or forcibly ended process is stale, so a client should check that the process ID it records is still running. You do not need to delete it: the lock on the database ends with the process, and the next server replaces the file.

## Shutting down

Press Ctrl+C, or send `SIGINT` or `SIGTERM`. Windows ends a process at once on `SIGTERM` sent by another program, so a parent process should start the server with `--lifeline stdin` and close its standard input instead. The desktop app does this.

## Exit codes

| Code | Meaning                                                                              |
| ---- | ------------------------------------------------------------------------------------ |
| 0    | The server shut down cleanly.                                                        |
| 1    | The server could not start, or its shutdown failed or took longer than four seconds. |
| 2    | The command line is invalid.                                                         |
| 3    | Another server is using the data directory.                                          |

## Developing the web client

`pnpm dev:web` starts the server and the web client. The server prints a line such as this one to standard error:

```text
Open http://127.0.0.1:5173/?server=ws%3A%2F%2F127.0.0.1%3A47821%2Fws#token=<token>
```

Open that link. The page moves the token from the address bar into the tab's session storage, so reloading keeps working. The server restarts when its sources change and creates a new token, so open the newly printed link afterwards.

`pnpm dev` and `pnpm dev:web` keep their data in `.braskit-dev` at the repository root, which Git ignores.

## Agent provider availability

The desktop and standalone server do not launch Codex in this build. Trusting a project
can enable project configuration and external tool servers outside the command sandbox;
the CLI's user-config flag and read-only command mode are not sufficient to isolate those
extensions. Installing or signing in to the CLI does not enable the provider.

### Optional OpenAI review

To enable the **OpenAI review** panel, supply both `BRASKIT_REVIEW_API_KEY` (a dedicated
OpenAI API key) and `BRASKIT_REVIEW_MODEL` (a model ID available to that key) in the server
process environment before starting or restarting it. For the desktop app, launch it with
those variables in the parent environment. Do not put the key in a repository, a command
argument, shared logs or the panel. Without both variables, this provider is disabled. It
does not use a Codex login or an existing `OPENAI_API_KEY`.

Each explicit submission sends only the text you enter as input to the
[OpenAI Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create).
Do not paste sensitive content unless you intend to send it. The provider does not read
repository files, share your local folder path, carry prior messages to the API, run commands,
call tools, or run in the background. The API request disables response storage for later
retrieval; this is not a zero-retention guarantee. The Agent panel can show provisional
text while the response arrives. Braskit saves the completed reply to its local transcript,
not the provisional text from a failed or interrupted review. It does not automatically
resend a failed request.

Responses API usage is billed separately from a ChatGPT or Codex subscription. Each request
caps generated output; this is not a spending cap. Use a dedicated key and review your
OpenAI API limits and billing. A timeout or local cancellation may not prevent API charges.

The in-process test suite injects a deterministic provider to exercise sessions and
transcripts without launching a local CLI or using an account.

### Optional Draft Coding

Draft Coding is off by default and separate from text Review. To opt in, set
`BRASKIT_DRAFT_CODING_ENABLE=1`, `BRASKIT_DRAFT_CODING_API_KEY` (a dedicated OpenAI API key),
and `BRASKIT_DRAFT_CODING_MODEL` (a model ID supporting the Responses API function tools)
in the server environment before launch. The packaged desktop passes those dedicated
variables only when explicitly enabled. Keep the key out of the repository, command
arguments and logs. Settings → Connections reports configuration only, not account
access or model compatibility.

The user explicitly approves an instruction and one local draft selection. The first HTTPS
request sends the instruction and asks for one restricted function call. A separate Continue
action sends that exact selection with the original instruction and bounded provider continuation
context in the second request and asks for one literal edit
proposal. No project path, filesystem, shell, web, MCP or arbitrary tool access is
provided. No automatic application or retry follows. Runs are connection-bound,
ephemeral, and limited to one active run per server. Each network stage expires locally
after 24 seconds; confirmation expires after 60 seconds. The requests use output caps of
1,024 and 4,096 tokens and disable response storage for later retrieval. These are not
spending caps or zero-retention guarantees. Local cancellation may not prevent charges.
The current coding card can display measured input and output tokens if each completed API response includes valid usage. Totals require both stage measurements and include any repeated context. They are not prices or account quota and are not retained as history. API billing is separate from ChatGPT; no subscription or quota is connected. The test
fixture uses synthetic responses rather than a live paid request.

### Optional parallel Draft Coding

After configuring the separate Draft Coding API provider, set
`BRASKIT_DRAFT_CODING_PARALLEL_ENABLE=1` before launch to opt in to comparing two
independent proposals for one approved local draft fragment. This does not start any
requests by itself. The server normally uses two distinct instances of the same explicitly
configured API adapter, with independent transport cleanup and one-use continuation
tickets. It admits either a single coding run or one pair, not both; it cannot reuse
a pair while its previous raw transport is still settling or uncertain.

Each task is separately approved. The pair's two initial requests send only their
respective instructions; each explicit Continue sends the same approved range with
only that worker's continuation context. At most four API requests may be charged.
No shell, arbitrary tools, source-file write, automatic application or retry is
provided. Per-worker measured usage is reported when valid, not subscription quota or
price. Tests use synthetic Responses, not a live paid account.

### Optional pairs across two projects

With both existing Draft Coding and parallel flags enabled, also set
`BRASKIT_DRAFT_CODING_CROSS_PROJECT_ENABLE=1` before launch to configure at most two
independent pairs, each for a distinct registered project. The default remains one
pair. The server initializes a fixed pool of four separate pair transports, not a
provider factory per project. Solo coding remains mutually exclusive with all pairs.
A settling or uncertain transport retains its physical slot; local cancellation may
not prevent charges.

In the Shared workbench, open Runs, explicitly check capability and prepare a pair
for each chosen project using separately pasted literal text and two distinct
instructions. Approve each worker and start each pair explicitly; Continue remains a
separate action per worker. With two pairs, up to four initial and four continuation
requests may be billed. The configured group cap is not free capacity, a spending
limit or a subscription quota. No file access, application of proposals, automatic
dispatch, retry, persistence or background continuation is provided. Leaving the
Shared Runs scope retires its cards. Verify the environment before using live API
billing; tests use only local synthetic providers.

## Staged worktree review

The desktop can attach an existing linked worktree to a previously registered main Git checkout.
It does not create, edit, detach, or clean worktrees, and it does not give an agent access to them.
Choose **Refresh staged diff** to compare the selected worktree's index with its own HEAD. Unstaged
files and staged submodule changes are excluded. A diff is shown as text, not written to the journal.

This preview currently requires a root-owned, non-user-writable `/usr/bin/git` on Linux, launched
as an unprivileged user; other platforms fail closed. The preview rejects unsupported local Git
layouts and config includes, and bounds metadata inspection, process time and output. The
checkouts and Git metadata must belong to the effective local user and cannot be writable by other
users. Do not use the preview on a workspace that can be changed by a separate, untrusted process
running as the same user; these checks are not an OS sandbox. For example,
a repo using alternate object stores or partial clone is not supported. Large diffs are rejected
rather than silently shortened. Windows needs a verified Git runtime before the workflow is enabled there.
