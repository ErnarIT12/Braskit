# Internals

This section records architectural decisions and constraints as they appear in the implementation. Use it to explain which component owns a behavior, how data crosses a package or process boundary and why the boundary matters.

- [Event core](./event-core.md): how commands become events, projections and client deltas, and how queued side effects run and recover.
- [WebSocket protocol](./protocol.md)
- [Workbench](./workbench.md): panels, saved layouts, presets, commands and shortcuts, and popout windows of the client.
