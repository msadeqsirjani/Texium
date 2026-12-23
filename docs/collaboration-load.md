# Collaboration load testing

Results from the 2026-12-22 working tree on `feat/live-review`, based on
`704a01d`. The benchmark creates an isolated Texium server, signed-in users
with Editor access to shared projects, and independent CodeMirror live
connections. It generates deterministic bursts of edits, then interrupts one
connection while the remaining participants continue editing. The test checks
convergence on the server and verifies the saved source of every project.

## Reproduce

Build the local binary and run the workload from the repository root.

```sh
cargo build --locked
npm run test:load --prefix web
TEXIUM_LOAD_PROJECTS=8 TEXIUM_LOAD_USERS=6 TEXIUM_LOAD_EDITS=60 npm run test:load --prefix web
```

The three environment variables select the number of projects, distinct
accounts editing each project, and edits made by each tab during the steady
workload. The script prints the machine configuration, measured latency,
throughput, reconnection time and sampled server memory as JSON.

## Measurements

- macOS 26.7.4 (Darwin 25.6.0), Intel Core i9-9980HK, 16 logical CPUs, 64 GiB RAM
- Rust 1.100.1, Node.js 22.14.0, debug Texium binary
- Local loopback HTTP, one live file per tab, seeded randomized edits, no compilation

| Workload | 4 projects × 4 users | 8 projects × 6 users |
| --- | ---: | ---: |
| Simultaneous editing connections | 16 | 48 |
| Steady workload edits | 640 | 2,880 |
| Elapsed time to convergence | 1.20 s | 2.10 s |
| Observed edits per second | 531.5 | 1,371.0 |
| Median edit confirmation | 109.9 ms | 279.3 ms |
| 95th percentile confirmation | 243.2 ms | 989.5 ms |
| Maximum confirmation | 271.2 ms | 1,687.1 ms |
| Reconnect and convergence | 11.6 ms | 12.3 ms |
| Server memory at start | 30.3 MiB | 31.5 MiB |
| Sampled peak server memory | 32.8 MiB | 38.3 MiB |

Confirmation time measures each local edit from its enqueue time to server
acknowledgment in the originating client, including batching and rebasing.
The reconnect measurement starts when the simulated connection is restored
and ends when every participating document has converged. Each tab makes ten
additional edits during the interruption scenario. Server resident memory is
sampled at 200 ms intervals. These are observed results for this workload and
machine rather than a maximum supported user count or a network performance
claim.

Both completed workloads converged and matched the sources on disk. Before the
retry fix, the 16-connection workload occasionally left rebased edits pending
when an earlier push was still in flight. `web/tests/live-tests.ts` now has a
controlled regression that delivers a remote update before the stale push
response and checks that the client retries without another keystroke.

## Revocation regression workload

The same 48-connection, 2,880-edit workload completed after adding
response-time session and project authorization checks. Both runs converged,
including the reconnect edits, and matched every project's saved source.

| Measurement | With concurrent regression suites | Run by itself |
| --- | ---: | ---: |
| Elapsed time to convergence | 5.80 s | 4.38 s |
| Edits per second | 496.8 | 657.1 |
| Median edit confirmation | 3,251.2 ms | 2,606.5 ms |
| 95th percentile confirmation | 5,240.4 ms | 3,983.8 ms |
| Reconnect and convergence | 150.6 ms | 110.8 ms |
| Sampled peak server memory | 42.4 MiB | 41.0 MiB |

The host had a one-minute load average of 33.45 on 16 logical CPUs just after
the standalone run, with substantial background activity. A controlled
comparison on an otherwise idle host is still needed to measure the performance
cost of the added authorization checks.

## Configured resource bounds

| Resource | Current bound |
| --- | --- |
| UTF-8 source and live request body | 2 MiB |
| Updates in one push | 1,000 |
| Retained updates per live document | 1,000 |
| Indexed live files in one poll | 1,000 |
| Long-poll waiting interval | 25 seconds |
| Source write after first unsaved edit | 2 seconds |
| Idle live document eviction | 10 minutes after saving |
| Default storage per account | 1 GiB, adjustable by an administrator |

Each editor tab uses one long poll for its open documents, project events and
presence. The benchmark exercises editing, reconnection and source persistence.
The separate compilation and package stress suites cover build resources.
