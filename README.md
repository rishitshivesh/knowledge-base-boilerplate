# Professional Knowledge Base

A reusable, agent-driven, evidence-first personal professional knowledge repository. No backend or paid service required. The first example subject is Devanand; change config/profile.json for each new person. This is a starter operating contract and JSON format, not a prebuilt ingestion application.

## Setup
1. Create a private repository from this template (only in an approved destination). Obtain subject consent and any necessary employer authorization before collecting.
2. Edit `config/profile.json` with verified subject aliases. Do not commit private email aliases unless approved; use local config instead.
3. Copy `config/sources.example.json` to `local/sources.json`, configure one device's allowed sources and destination. Keep secrets in an approved credential manager. Use separate office/personal boundaries.
4. Open repository in your coding agent and instruct it: `Read AGENTS.md and all referenced instructions. Execute an authorized collection run, starting with source discovery and coverage planning. Do not push without approval.` Agents that do not auto-read AGENTS.md must be explicitly instructed to read it.
5. Review generated records and run `python3 scripts/validate.py`; install the optional `jsonschema` dependency using an approved environment (`pip install -r requirements.txt`). Review diff and organizational security checks before committing/pushing.
6. On another authorized device clone only the approved shared repository; configure its own local sources, then repeat. Stable IDs support deduplication; use separate branches for concurrent runs and review merge conflicts. Never sync restricted raw data between trust boundaries.

## Record conventions
One JSON object per file, named `<id>.json`. All records contain `id`, `kind`, `title`, `summary`, `classification`, `publication`, `provenance`, `created_at`, `updated_at`, `relations`, `attributes`. See schemas/record.schema.json. Use `attributes` for source-specific normalized details; avoid unstructured raw dumps. Evidence IDs referenced in relations must exist in the approved repository. External source references are approved opaque identifiers, not necessarily URLs. Each provenance entry describes source type, source object ID, observation date and evidence basis. All timestamps UTC. File names and stable IDs should not expose sensitive source identities.

Shared records are approved summaries/evidence, not wholesale internal archives. Separate approved internal raw storage can retain richer records when authorized. Example config is inert and contains no credentials. The validator checks structure, ID uniqueness, references and publication flags, not substantive consent or confidentiality. No connectors are bundled or executed automatically. Initial ingestion is delegated to your agent using available tools; it may need to implement source-specific adapters.

## Interactive Knowledge Studio

Run `python3 studio.py` for the terminal menu or `python3 studio.py web` for the local browser application. Python 3.11+ recommended. See [Studio documentation](studio/README.md). The UI is optional; the repository remains agent-first.
