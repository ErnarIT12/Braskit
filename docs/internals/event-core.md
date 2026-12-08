# Event core

`@braskit/core` turns commands into events, read model changes and queued side effects. It uses no Node.js or DOM APIs. The host supplies storage, domain modules, the clock, timers, ID generation and logging.

A domain module declares its commands, its event schemas and a projector. Storage sits behind the synchronous `CoreStorage` port. The package ships an in-memory implementation and `storageContractCases`, which other implementations can run to check their behavior.

## From command to client delta

A caller passes `execute` a command with an ID, a type, a payload and an actor. After looking for an earlier receipt, the core finds the command type and validates the payload against its schema. The rest runs in one storage transaction:

1. `decide` reads the current read model and either rejects the command or returns events, with optional effects and a result.
2. Each event is validated against its schema, stamped with the schema version and appended to the journal at the next position.
3. The projectors of all modules see that event and return collection operations, which are applied at once. The next event therefore sees the changes made by the previous one.
4. The requested effects go into the outbox and the receipt is saved.

An exception in `decide`, an event schema or a projector rolls the whole transaction back and reaches the caller. A rejection is a normal outcome: only its receipt is written.

After the commit, `onCommit` listeners receive a batch with the new journal position, the stored events and the collection operations. The operations are the delta a host forwards to its clients, so a client can update its copy of a collection without running a projector. Listeners are called only when at least one event was written, which keeps batch positions increasing. A listener that throws is logged and does not affect the command.

## Receipts and idempotency

Every accepted or rejected decision leaves a receipt under the command ID. Sending the same ID and type again returns the stored outcome marked `duplicate: true`, without calling `decide` or writing anything. The payload is not compared, so a caller must use a new ID for a new request. Reusing an ID with another type is rejected as `duplicate_command_id`.

`findOutcome` reads a receipt without executing anything. A caller that lost the response can use it to learn what happened.

An unknown command type, an invalid payload and a thrown exception leave no receipt, so the same ID can be sent again.

## Outbox and lanes

Decisions do not perform side effects. They request them, and the request commits together with the events, so neither can be saved without the other. The effect worker runs the queued rows through a handler for each effect type.

Every effect belongs to a lane. Effects in one lane run strictly in the order they were queued. Different lanes run in parallel, up to the worker's `concurrency` (4 by default).

Every effect is queued together with at least one event. A decision that requests effects without events throws and rolls back. The worker does not watch storage for new rows, so the host calls `wake` from an `onCommit` listener, and listeners run only when events were written. An effect without an event would wait until some later commit. The worker also wakes itself when an effect finishes and when a delayed retry becomes due.

A handler's `run` returns commands that report the result. The core marks the effect `done` and executes those commands in one transaction, and listeners receive a single batch for all of them. The commands get the IDs `effect:<effectId>:<index>` and an `effect` actor. A command that is rejected does not undo the settlement; it is logged instead. An unknown type, an invalid payload or a reused command ID points to a bug in the handler and is logged as an error. A domain rejection is logged as a warning. If settlement throws, nothing from it is kept and the effect is marked `failed` with `settle_failed`.

## Retries

When `run` throws, the effect returns to `pending` with a delay. The default delay starts at one second, doubles after each attempt and is capped at one minute. The lane waits behind the delayed effect, which preserves its order.

After the handler's `maxAttempts` (5 by default), the effect is marked `failed` and the commands from `onFailed` are executed with it. The lane then moves on. An effect type with no handler fails immediately with `no_handler`.

Because a failed attempt is repeated, `run` has to tolerate work that an earlier attempt partly completed.

## Interrupted effects

An effect that is still `running` when a worker starts was interrupted: the process ended before it could record an outcome. The side effect may or may not have happened, so the worker does not run it again. It marks the row `abandoned` and executes the commands from `onAbandoned` in the same transaction, then starts claiming pending work.

Each row is written off in its own transaction. If the process dies partway through, the remaining rows are still `running` and the next start handles them.

`stop` signals cancellation to the running handlers, claims nothing new and waits for a grace period (two seconds by default). A handler that succeeds within that period is settled as usual. A failure after cancellation is ignored, because the cancellation may have caused it: it uses no retry and does not run `onFailed`. A result that arrives after the grace period is ignored too. In both ignored cases the row stays `running` and is written off on the next start.
