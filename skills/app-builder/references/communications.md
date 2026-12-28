# Communications data flows (Gmail & Google Meet)

Ingest emails from **Gmail** (`google-gmail`) and meeting summary notes from **Google Meet** (`google-meet`) using the
same app-owned data flow engine (`PipelineDef`, `kind: "communications"`), then automatically attach matching
communications to records (such as Projects, Accounts, or Contacts) wherever a `url` or `email` field matches the
sender/attendee domain or email address.

## 1. Connect Gmail & Google Meet (per-user by default)

- `connect` with `google-gmail` (Gmail emails, quoted replies stripped, BCC never stored) and/or `google-meet`
  (Google Meet Gemini Notes summaries and action items; raw speaker-turn transcripts are **off by default** and only
  fetched if the user explicitly enables `includeRawTranscript`).
- Install `emails` (from `google-gmail`) and/or `meeting_notes` (from `google-meet`) with `install_table`. Both
  automatically default to:
  - `storage: "synced"` (every 5 minutes, `deletionStrategy: "none"` so older history is never archived)
  - `userConnection: "perUser"` — while the maker tests in preview, it uses the connection they configured while
    building; once the app is **published**, each signed-in user connects their own Gmail / Google Meet account!
- Always provide a standard **Connections** page containing a `{ kind: "connections" }` block in the app navigation so
  published users can connect/disconnect their accounts (`create_communications_flow` scaffolds this automatically).

## 2. Create the communications data flow

Call `create_communications_flow` with:
- `app`: the owning app slug (optional — omit `app` and pass `share: "flow" | "full" | "output"` to create an independent
  email or transcription flow shared in the Library for all future apps, mirroring **Admin → Communications**)
- `emailTables` and/or `transcriptTables`: the installed synced tables
- `internalDomains`: the company's domain(s), e.g. `["acme.com"]`, so internal-only threads can be skipped cleanly
- `rules`: optional `ingestPolicy` settings (`skipDrafts`, `skipAutomated`, `skipInternalOnly`, `skipShortMinutes`,
  `skipInternalTitles`, `excludeDomains`, `includeDomains`, `mode: "live" | "shadow"`)
- `attachTo`: optional list of target tables (`[{ table: "projects", viewMode: "feed" }]`)

Under the hood this creates a standard `PipelineDef` (`kind: "communications"`) with `dedupe` (on RFC Message-ID /
Calendar Event ID for cross-teammate deduplication), `ingestPolicy`, and `matchRecords` steps. Makers see it on Floor 3
(Data Storage) of 3D Inspect and can share it to the Library using the same three modes (`output`, `flow`, `full`).

## 3. Attach communications to records automatically

Call `attach_communications` whenever the maker wants emails and meeting notes attached to a table such as `projects`,
`accounts`, or `contacts`:
- Auto-discovers every `email` and `url` field on the target table (or uses explicit `targetFields`).
- Matches by exact lowercase email and by registrable domain (`https://www.acme-builders.co.uk/team` matches
  `jane@acme-builders.co.uk`), while never domain-matching free-mail providers (`gmail.com`, `outlook.com`, etc.) or
  `ignoreDomains`.
- Reactive both ways: new emails/meeting notes AND newly added or edited Project records trigger re-matching
  automatically.
- Adds a `related` Communications section to the target record's DetailView showing a reverse-chronological **Activity
  feed** (`modes: ["feed", "table", "cards"]`, `defaultMode: "feed"`) so users can read the timeline or toggle to a
  table list right on the record.
- When consuming a **shared Library** communications flow from another app, `attach_communications` automatically creates
  a lightweight app-local downstream pipeline so the shared flow stays uncoupled from any single app's tables.
