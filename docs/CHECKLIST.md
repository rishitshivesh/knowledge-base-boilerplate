# Implementation checklist

Status: done, partial, not started. Evidence is a test file or command. "Done" means covered by synthetic automated tests only; nothing here has been run against real employer systems.

## Known gaps (read first)

- No real source adapters exist. Only a deterministic mock adapter ships, so a Studio run cannot collect real data.
- Studio never invokes an agent CLI. The copyable prompt handoff is the only agent path.
- Merged run output stays in `local/runs/<id>/merged/`. Nothing is written to `data/`; promotion to approved records is manual.
- Keyboard accessibility was reviewed in code only. No Tab-only pass in a real browser has been performed.
- Real file import (file picker) and JSON download in a browser are unverified; only the pure scrub/validation logic is tested.
- A `data/` or `local/` symlink pointing outside the workspace is now refused (tests/symlinks.test.js). Symlinked data/ inside the workspace and symlinked records/runs on Windows are not tested.
- `studio/*.js` escaping was audited by hand (every dynamic value in `innerHTML` goes through `esc()` or a helper that does). There is no DOM-level test.

## P0: security and correctness

| Item                                                                   | Status  | Evidence                                             |
| ---------------------------------------------------------------------- | ------- | ---------------------------------------------------- |
| Loopback binding, Host/Origin checks, token, body limits               | done    | `tests/server.test.js`                               |
| Config save validation, credential rejection, stale-write protection   | done    | `tests/workspace.test.js`                            |
| MCP discovery is metadata-only, never executes or contacts servers     | done    | `tests/discovery.test.js`                            |
| Validator subprocess, bounded output                                   | partial | `tests/validate.test.js`, `npm run validate`         |
| Record explorer: malformed/oversized files, destination-bound approval | done    | `tests/records.test.js`                              |
| Log and export redaction (key-name and value patterns, depth limit)    | done    | `tests/runs-hardening.test.js`                       |
| Checkpoint advances only after durable staging and merge               | done    | `tests/runs.test.js`, `tests/runs-hardening.test.js` |
| Resume preserves incomplete-history state; never falsely complete      | done    | `tests/runs-hardening.test.js`                       |
| Symlink escape for `data/` and `local/`                                | partial | `tests/symlinks.test.js`                             |
| XSS: output escaping in Studio                                         | partial | manual audit only; `grep -n innerHTML studio/*.js`   |

## P1: core experience

| Item                                                                                      | Status      | Evidence                                                    |
| ----------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------- |
| Setup wizard, import/export of sanitized config                                           | partial     | `tests/cli-commands.test.js` (CLI); browser flow unverified |
| Source library with per-source status                                                     | done        | `tests/sourcestatus.test.js`                                |
| Connection manager (config discovery)                                                     | partial     | `tests/discovery.test.js`; no opt-in live connection test   |
| Run model: plan, approve, pause, cancel, resume, recovery                                 | done        | `tests/runs.test.js`                                        |
| Adapter contract, retry/backoff, rate limit                                               | done        | `tests/runs.test.js` (mock adapter only)                    |
| Real source adapters                                                                      | not started | none                                                        |
| Direct agent CLI invocation (opt-in, allowlisted)                                         | not started | none                                                        |
| Record browser, review workflow, coverage                                                 | done        | `tests/records.test.js`, `tests/server.test.js`             |
| Derived views (graph, chronology, skills, coverage, export), approved public records only | done        | `tests/derived.test.js`, `tests/server.test.js`             |
| Git diff and sync plan (no commit or push)                                                | done        | `tests/gitplan.test.js`                                     |
| CLI with machine-readable output and exit codes                                           | done        | `tests/cli.test.js`, `tests/cli-commands.test.js`           |
| Accessible UI (keyboard, focus, ARIA)                                                     | partial     | code review only                                            |

## P2: extensibility

| Item                                                                    | Status      | Evidence                                                                    |
| ----------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------- |
| Source-specific ingestion adapters                                      | not started | none                                                                        |
| Relationship graph, offline search/index                                | partial     | relationships and search in `tests/records.test.js`; no graph view or index |
| Skill progression, chronology, case studies, interview stories, exports | not started | none                                                                        |

## Verification commands

- `npm test`
- `npm run validate`
- `npx biome check lib tests studio docs`
