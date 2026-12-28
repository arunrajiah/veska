# ADR 008 — Plugin Runtime

**Status:** Accepted  
**Date:** 2026-05-13

## Decision

Isolated Node.js `worker_threads` with a capability-restricted SDK. Each plugin runs in its own worker. Communication between the host process and plugin workers is via structured `postMessage` (no shared memory).

## Rationale

- `worker_threads` is built-in to Node.js — no extra runtime dependency.
- Workers run in the same process memory space as V8, making them significantly faster to spin up than child processes or Docker containers.
- The SDK (injected into the worker context) acts as the capability enforcement boundary — plugins receive a `veska` object with only the methods declared in their manifest's `capabilities_required`.
- Synchronous blocking is impossible between host and worker; all communication is async message passing.

## Security Model

1. Plugins receive a context object scoped to their declared capabilities and their tenant. Every call is checked in the host, not in the worker.
2. `fetch` is passed to the host, which only allows hosts in the manifest's `networkWhitelist`.
3. The plugin's code runs in a separate `vm` context without `require`, `process` or environment variables.
4. A run is stopped after 30 seconds, and a worker has a 64 MB heap limit.

This keeps honest plugins inside their limits. It is **not** a boundary against hostile code: neither `worker_threads` nor `vm` is designed for that. So only the official plugins, which are built into the API, can be installed by default. `ALLOW_CUSTOM_PLUGINS=true` lets admins upload others, and is meant for code you trust as much as Veska itself.

## Runs

Database triggers write record changes to `pluginEvents`, in the same transaction as the change. The API turns these and incoming webhooks into rows in `pluginRuns`, and repeats failed runs with growing pauses. Changes a plugin makes itself are not sent back to it.

## Alternatives Considered

- **Deno** — excellent security model (deny-by-default), but requires a separate Deno runtime and plugins would need to be rewritten for Deno-compatible imports.
- **WASM** — ideal long-term for non-JS plugins and stronger sandboxing, but WASI ecosystem is still maturing. Planned for v2.
- **Docker per plugin** — maximum isolation but unacceptable cold-start latency and operational complexity.
- **vm2 / isolated-vm** — `isolated-vm` provides stronger V8 isolation than worker_threads; worth evaluating for high-security tenants in v1.

## Consequences

- Plugin bundles are single-file ESM bundles (esbuild at publish time).
- The SDK types are in `packages/sdk` and published to npm as `@veska/sdk`.
- Plugin developers test locally against a dev SDK that uses in-process direct calls instead of worker messaging.
