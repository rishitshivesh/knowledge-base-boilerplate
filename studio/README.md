# Knowledge Studio

Run from the repository root with Node.js 22+ (npm install first):

    node studio.js
    node studio.js web
    node studio.js doctor
    node studio.js status
    node studio.js prompt --mode incremental
    node studio.js validate

The browser opens at http://127.0.0.1:8765 (use --port to override).
Run npm install once before launching. No frontend build, CDN or cloud service is needed. The web studio
requires its local Node.js server; opening index.html directly does not work.

The UI saves subject information and per-device source settings in ignored
local/profile.json and local/sources.json. Do not enter credentials. Confirm
the subject, organizational authorization, device boundary and destination
before collecting. Source forms support multiple Git repositories, Azure DevOps
organizations/projects/queries, files, public profiles and generic scoped
sources for additional systems. Generic sources require agent-side adapters.

Connection inventory reads names and transport types from common Claude,
Codex, Cursor and VS Code configurations, and detects installed CLI tools.
It does not return command arguments, URLs, environment values or credentials,
launch MCP servers or claim authentication. Hosted MCPs, custom configurations
and live tool inventories must be discovered by the agent itself.

The Setup wizard (identity, device, destination, sources, review) saves each
step to the ignored local files, resumes where you left off, and offers a
sanitized configuration export/import with preview. Imports never carry
authorization: sources arrive disabled and the destination must be approved
again. Secret-like keys and values are stripped on export and import.

Sources show a status badge from /api/sources/status. Types without an
executable adapter are flagged; a Studio run skips them and they can never make
a run "complete". Collection can preview a dry-run plan, create a run, and
approve, pause, resume or cancel it, with per-source counts read from the run
record (no estimated percentages) and a server-redacted log. The prompt handoff
remains for sources, enrichment and resumed agent work Studio cannot run; Studio
cannot see what a handed-off agent does. Knowledge supports search, filters,
pagination, a record drawer (relations, backrefs, dangling references,
conflicts, missing evidence, revisions, coverage), per-destination review, and a
read-only git plan. Insights shows derived, read-only views (timeline,
skills with evidence counts, a text relationship list, coverage gaps, and
resume/portfolio/interview markdown with copy and download). Nothing is committed or pushed. Validation runs the
existing schema validator using Ajv. Run npm install first.
The server binds to loopback, validates host and POST origin, and requires a
session token on API requests. It is a single-user local tool, not intended
for network deployment. Do not use it on an untrusted shared workstation.

If a configuration becomes invalid, repair the ignored local JSON files
manually. Source paths are configuration strings, not automatically scanned.
No data collection or transfer occurs merely by saving a form.
