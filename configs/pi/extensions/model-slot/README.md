# model-slot

Serializes requests to a single local model endpoint across every pi process on this machine, so
several T3 threads (and their subagents) queue for one GPU instead of stampeding it.

Nothing in T3 Code is changed. This is a pi extension plus a broker daemon.

## Pieces

- `index.ts` - the extension: attaches each pi process to the broker, waits for a slot before every
  provider request, tracks thread families, registers `ask_human` and `/slot`.
- `client.ts` - the broker client and the shared endpoint identity rule.
- `slotd.mts` - the broker: one per machine, unix socket, newline-delimited JSON. Started detached by
  the first gated pi, exits ~30s after the last one detaches.
- `config.json` - knobs below.
- `test/` - `node --test --test-concurrency=1 test/*.test.mts`
  (`gate.test.mts` and `broker-loss.test.mts` spawn real pi processes against a scripted endpoint;
  the files share fixed ports, so they must not run in parallel).

## config.json

| key | default | meaning |
| --- | --- | --- |
| `endpoints` | `[]` | base URLs to arbitrate. A request is gated when the model's base URL matches one. |
| `maxConcurrent` | 1 | in-flight requests per endpoint. An endpoint entry may override it as `{ "url": ..., "maxConcurrent": 2 }`. |
| `familyIdleGraceMs` | 10000 | how long an endpoint stays owned by the family that last used it. |
| `humanHoldMs` | 180000 | reserved-window default when a `hold` arrives without an `ms`. |
| `askHoldMs` | 300000 | how long an `ask_human` keeps the slot. Past that the lease is revoked and the queue runs. |
| `pauseHoldMs` | 21600000 | how long `/pause` walls the slot off before it lapses on its own. |
| `turnEndGraceMs` | 60000 | soft ownership kept after a turn ends, so the next turn from the same thread does not re-queue. |
| `priorityTtlMs` | 900000 | how long an `/immediately` claim lasts before it has to be re-claimed. |
| `notifyAfterMs` | 180000 | wait this long queued before telling the user. |
| `leaseTtlMs` | 30000 | drop a client that stops heartbeating and give its slot back. |
| `parkedLeaseMs` | 300000 | how long a holder parked in a tool keeps the slot before the broker takes it back. |

Environment overrides, mostly for testing: `PI_SLOT_SOCKET`, `PI_SLOT_CONFIG`, `PI_SLOT_MAX`,
`PI_SLOT_GRACE_MS`, `PI_SLOT_TTL_MS`, `PI_SLOT_HOLD_MS`, `PI_SLOT_PARKED_MS`, `PI_SLOT_PARK_NAG_MS`,
`PI_SLOT_CHILD_CLAIM_MS`, `PI_SLOT_IDLE_EXIT_MS`, `PI_SLOT_SWEEP_MS`, `PI_SLOT_DAEMON`.

`~/.pi/agent/models.json` is not read here: the gate matches the model's own base URL, so a model you
do not want gated just needs a different `baseUrl`.

## Rules the broker enforces

- One request per slot per endpoint.
- While a family (a thread plus the subagents it delegated) has work running or queued, no other
  family takes an empty slot. A family never preempts a request already in flight.
- A delegated child inherits its parent's family, so it is served before unrelated threads that
  queued earlier. The child is recognized by the `childThreadId` in the delegation result, by its own
  thread id when it announces one, or - when it announces nothing - by being the process that shows up
  right after the delegation started.
- A thread that asked a human (`ask_human`) keeps the slot for `askHoldMs`: the lease parks with that
  deadline and the family holds the slot hard. When the window runs out the broker revokes the lease,
  the extension drops the reservation, the queue runs, and the turn re-queues once the answer lands.
- A holder blocked in a tool keeps the slot too - the turn is still live and will ask the model
  again - but a tool is not model work, so it can hang. Once such a holder has been parked for
  `parkedLeaseMs` - or the shorter window its own `park` asked for, which is how the ask window is
  carried - the broker takes the slot back, tells that pi (`lease_revoked`), and the queue
  runs. The parked thread re-queues on its next request. The heartbeat TTL cannot catch this case:
  the client is alive and heartbeating the whole time.
- A delegation whose child never shows up stops reserving after `PI_SLOT_CHILD_CLAIM_MS`, so a lost
  child cannot idle the GPU.

## Looking at it

- `/slot` inside pi: holders, queue, families, and which process holds what.
- `node ~/.pi/agent/extensions/model-slot/slotd.mts status` from a shell.
- `<socket>.json` (default `/run/user/1000/pi-model-slot.sock.json`) is a live mirror for anything else.

## Turning it off

Delete or move `~/.pi/agent/extensions/model-slot`, or set `endpoints` to `[]`. If the broker cannot be
reached, pi runs ungated rather than blocking the turn. A broker that dies under a queued request is
re-raised and the request retried once first - it only runs ungated when that comes back empty.
