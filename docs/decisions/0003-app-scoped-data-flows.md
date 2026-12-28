# 0003 — App-owned, sharable data flows inside 3D Inspect

Status: accepted · 2026-12-25

## Context

Data flows (`pipeline` definitions) were originally implemented as workspace-wide objects managed under Workspace Admin (`/w/:ws/workspace/data-flows`), with workspace-only HTTP endpoints, workspace-only MCP builder tools (`create_pipeline`, `list_pipelines`, `run_pipeline`, `list_runs`), and no membership in the app asset graph (`app.assets` / `app.uses`) or the workspace Library.

That created four mismatches with the rest of Sharable's app-first model:

1. **Wrong ownership boundary:** Native tables, data types, views, queries, pages, and automations are all created inside an app (`scope = app.id` on publish) and explicitly shared to the workspace Library (`scope = 'workspace'`) when another app needs them. Data flows were the lone exception.
2. **Invisible in 3D Spatial Inspect:** `packages/core/src/machine.ts` read `pl.output?.table` even though `PipelineDef.output` is a plain `string`, silently hiding all data flows from Floor 3 (Data Vaults). Even when wired, `BuildInspectHost` unconditionally showed a workspace-owned banner, lacked a Library Share control, and linked out of Inspect to Workspace Admin.
3. **Excluded from app versioning & packaging:** Because `parseAssetRef` rejected `pipeline:`, data flows were omitted from `appGraph`, `validate_app`, `publish`, `PackagesService.export`, CLI `pull`/`push`, and GitHub sync despite `pipelines/*.yaml` already existing in the package format.
4. **No controlled cross-app reuse:** Makers often build a data flow to mask sensitive columns or pre-aggregate data for another team. Sharing a flow needs clear, non-leaky presets so makers never accidentally expose private source tables when they only meant to share the cleaned output or the flow itself.

## Decision

1. **Data flows are app-owned by default:**
   - Creating or saving a data flow in an app attaches `pipeline:<name>` (and its generated `recordType:<output>` when not already present) to `app.assets` and checks `isAppBuilder` / `canEditAsset` atomically before mutating definitions.
   - `parseAssetRef` (`packages/core/src/graph.ts`), `KIND_ORDER` (placed after `table` and `function`), `classifyChange` (`packages/metadata/src/classify.ts`), `KIND_WORDS`, and JSON schema `FILE_NAMES` all include `pipeline`.
   - Publishing an app stamps local pipelines (`scope = app.id`), snapshots them in `app_versions.local`, validates them during `validate_app`/`publish`, and includes them in `PackagesService.export`/`import`, CLI `pull`/`push`, GitHub sync, and `explain_app`.
   - Dependency direction stays strictly one-way (`pipeline` → `sources[].table`, `table:<output>`, `function:<step>`) so the asset graph remains a DAG with no `table ↔ pipeline` cycle.

2. **Three explicit, mutually-exclusive sharing modes (no mix-and-match):**
   - **`output` (Output table only):** Shares `recordType:<output>` and `table:<output>` (plus any tables referenced by output columns). Both the `pipeline` definition and its raw `sources` tables remain private to the owning app.
   - **`flow` (Data flow & output):** Shares `pipeline:<name>`, `table:<output>`, `recordType:<output>`, and any `pipelineStep` `function` steps, while keeping raw `sources` tables private to the owning app. Consuming apps pin `pipeline:<name>` in `app.uses` without triggering `not_shared` foreign-asset errors on the owner's private source tables.
   - **`full` (Sources, data flow & output):** Shares the source tables (and their default data types), `pipeline:<name>`, any `pipelineStep` `function` steps, and the output table/data type together as one Library bundle.
   - Promoting an existing share to a broader preset (`output` → `flow` or `full`, or `flow` → `full`) is supported cleanly without re-versioning already-shared assets.
   - `useAsset(app, 'pipeline:<name>')` adds `pipeline:<name>` to `app.uses` and, when the output `recordType:<output>` is also shared and `scaffold !== false`, attaches it and scaffolds the app's views and navigation entry.

3. **3D Spatial Inspect is the in-app home for data flows:**
   - Data flows appear on **Floor 3 — Data Vaults** alongside tables, with wires connecting source tables, the data flow, its output table, and any Floor 2 code steps.
   - `MachineBlock` carries accurate `shared`, `usedBy`, and failed-run `warnings` (from `runs` where `kind = 'pipeline'`).
   - Clicking a data flow opens `DataFlowEditor` in place: `WorkspaceNote` appears only when `block.shared` is true, the 3-mode **Share** control matches `TableEditor`'s Library flow, clicking the output table switches to that table block inside Inspect (`onOpenBlock`), and "Ask AI to change it" preserves `&app=<slug>`.
   - Workspace Admin removes **Data flows** from the sidebar and the Admin Overview architectural diagram (`/w/:ws/workspace/data-flows` redirects to `/w/:ws/workspace/library`), while **Library** (`/w/:ws/workspace/library`) gains `pipeline: 'Data flow'` support alongside tables and data types.

4. **Phased Inspect replay:**
   - **Phase 1 (this change):** Full app ownership, 3-mode Library sharing, fixed Floor 3 visibility, wires, `shared`/`usedBy` badges, failure warnings, in-place configuration, and Admin cleanup.
   - **Phase 2 (future):** Emit `record_trails` from `PipelinesService.run` and queue steps on source-table writes so pipeline executions render animated Floor 3 flow lines and activity pills in 3D Inspect replay.

## Amendment — 2026-12-28 (Admin tooling for Data flows & Communications + dependency-validated Unshare)

- Data flows and Communications (Emails via Gmail and Transcriptions via Google Meet) remain **app-owned by default** with 3D Inspect as their in-app view, while regaining dedicated management sections in Workspace Admin (**Admin → Data flows** and **Admin → Communications** with Emails & Transcriptions tabs) mirroring **Admin → Tables**.
- Makers and admins can create Tables, Data flows, Email flows, and Transcription flows either associated with an app or **independently and shared immediately to the Library** for all future apps.
- Shared assets in the Library can now be **unshared** (`POST /assets/:asset/unshare`, `unshare_asset` MCP tool, and UI controls in Tables, Data flows, Communications, and Library) with a read-only dependency preflight (`GET /assets/:asset/unshare-plan`) that blocks unsharing whenever another app (draft or live), another shared Library asset, or an organisation library publication depends on the asset.
