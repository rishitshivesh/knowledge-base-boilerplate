# Knowledge Studio

Run from the repository root with Python 3.11+:

    python3 studio.py
    python3 studio.py web
    python3 studio.py doctor
    python3 studio.py status
    python3 studio.py prompt --mode incremental
    python3 studio.py validate

The browser opens at http://127.0.0.1:8765 (use --port to override).
No npm install, frontend build, CDN or cloud service is needed. The web studio
requires its local Python server; opening index.html directly does not work.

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

Collection controls generate a copyable agent prompt, not a running agent
process. Paste it into an authorized agent session in the repository. Refresh
the Studio to browse approved JSON records. Validation runs the existing
schema script. Install requirements.txt if needed. No automatic Git push,
live ingestion stream, attachment viewer or approval signing is implemented.
The server binds to loopback, validates host and POST origin, and requires a
session token on API requests. It is a single-user local tool, not intended
for network deployment. Do not use it on an untrusted shared workstation.

If a configuration becomes invalid, repair the ignored local JSON files
manually. Source paths are configuration strings, not automatically scanned.
No data collection or transfer occurs merely by saving a form.
