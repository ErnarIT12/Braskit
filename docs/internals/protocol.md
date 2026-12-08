# WebSocket protocol

Connect to `/ws` and send a JSON `hello` with the protocol version and the client's name and version. The server checks the handshake and replies with `welcome` identifying the negotiated version and server. Attach the RPC client after receiving this reply. The transport supplies the authenticated session and its scopes to the RPC server.

A malformed `hello` or an unsupported version gets an `error` message with a code, a message and the supported versions before the server closes the connection.

| Close code | Meaning                                                                     |
| ---------- | --------------------------------------------------------------------------- |
| 4400       | Malformed message                                                           |
| 4401       | Authentication failed                                                       |
| 4408       | Hello deadline expired                                                      |
| 4426       | Unsupported protocol version                                                |
| 1011       | The transport failed to send a message. Reconnect and resume subscriptions. |

## Calls

A `call` carries a positive integer request id, method name and params. Its `result` repeats the id and carries either `ok: true` with a value or `ok: false` with an error. The server looks up the method, checks the session scope, validates params, invokes the handler and validates its result. The client also validates params and results. A result that cannot be serialized is answered with an `internal` error. Errors carry a code, a message of up to 500 characters and optional JSON data.

| Error                          | Meaning                                                 |
| ------------------------------ | ------------------------------------------------------- |
| unknown_method / unknown_topic | The named operation is unavailable on this server.      |
| forbidden                      | The session lacks the required scope.                   |
| bad_request                    | Parameters or the subscription request are invalid.     |
| rejected                       | The handler declined the operation.                     |
| internal                       | Processing or output validation failed.                 |
| timeout                        | The call exceeded its deadline (30 seconds by default). |
| unavailable                    | The client was disposed.                                |

## Subscriptions and reconnects

Send `subscribe` with an id, topic and params. The server returns a `snapshot` tagged with the current journal position, followed by matching `delta` messages. Both carry the subscription id in `sub` and the position in `seq`. Positions can skip commits unrelated to the topic. A snapshot replaces local state. Ignore deltas at or below the last applied position. Send `unsubscribe` with the id to stop delivery. A server-side `sub_end` ends the subscription and may include an error. A snapshot or delta that cannot be serialized ends that subscription with `internal`; the connection stays open.

A connection holds at most 256 active subscriptions, and their ids must be unique within it. A `subscribe` that breaks either rule gets `sub_end` with `bad_request`, which ends that id.

After reconnecting, subscribe first and retry outstanding calls second. Include `resumeFrom` only after applying a snapshot or delta. If the cursor lies between the replay floor and current position inclusive, the server sends `resumed`, with the subscription id in `sub` and the accepted cursor in `from`, and replays matching deltas strictly after that cursor in commit order. Otherwise it sends a fresh snapshot. The floor starts at the position when the server starts and advances to the last evicted batch position. The default buffer retains 2048 batches.

Calls may reach the server twice if a connection breaks after execution but before the result arrives. The client retries with the same request id until its deadline. Methods must be idempotent. Commands carry a stable client-generated commandId so the application can recognize an already committed command and return its recorded outcome.
