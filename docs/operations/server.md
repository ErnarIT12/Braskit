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

## server.json

A running server describes itself in `server.json` in the data directory, so that local clients can find it. The file holds the addresses, the port, the process ID, the protocol and server versions, the start time, an instance ID and the token. It is private to your account (and, on Windows, the system account). Do not copy it into bug reports.

The server removes the file when it shuts down cleanly. A file left behind by a crashed or forcibly ended process is stale; check the process ID it records. A second server started on the same directory replaces the file.

## Shutting down

Press Ctrl+C, or send `SIGINT` or `SIGTERM`. Windows ends a process at once on `SIGTERM` sent by another program, so a parent process should start the server with `--lifeline stdin` and close its standard input instead. The desktop app does this. A shutdown that takes longer than four seconds ends with exit code 1.

## Developing the web client

`pnpm dev:web` starts the server and the web client. The server prints a line such as this one to standard error:

```text
Open http://127.0.0.1:5173/?server=ws%3A%2F%2F127.0.0.1%3A47821%2Fws#token=<token>
```

Open that link. The page moves the token from the address bar into the tab's session storage, so reloading keeps working. The server restarts when its sources change and creates a new token, so open the newly printed link afterwards.

`pnpm dev` and `pnpm dev:web` keep their data in `.braskit-dev` at the repository root, which Git ignores.
