# CopyRail architecture

CopyRail is a Rust workspace with a Leptos CSR/WASM interface and a Tauri 2 desktop shell. The supported MVP target is Apple Silicon macOS. Node and Chrome are development/test tools, not application runtimes.

## Boundaries

| Component | Responsibility |
| --- | --- |
| `paste-domain` | Content types, identifiers, policies and invariants |
| `paste-storage` | SQLite WAL, FTS5, migrations, content-addressed blobs, backup and restore |
| `paste-core` | Use-case orchestration, capture policy, events and undo |
| `paste-platform` | NSPasteboard, source identity, Accessibility permission, window integration and OCR |
| `paste-sync` | Experimental operation envelopes, clocks and conflict model |
| `paste-cloudkit` | Experimental native CloudKit adapter |
| `apps/desktop` | Leptos interface, layout, selection and interaction |
| `apps/desktop/src-tauri` | IPC, native preview/edit/drag, application lifecycle and local stdio MCP |

The domain does not depend on Tauri, AppKit or SQLite. Platform-specific code uses objc2 bindings and explicit native adapters. Mobile clients are not implemented in this MVP.

## Capture and storage

Normal startup observes later NSPasteboard changes. Capture evaluates application exclusions and concealed/transient markers before importing data. Original representations retain native types and bytes; BLAKE3 addresses blob content. Search/preview normalization does not overwrite the source representation.

SQLite transactions keep records, pinboard membership, search documents and related operation queues consistent. The current schema is v19. FTS5 provides text search, with structured filters and newest-first ordering; pinboards preserve explicit item order. History retention protects pinned items. Backups use SQLite's online backup API, and restore validates application identity, schema and integrity before replacement.

The capture worker sleeps on a control channel between polls. A confirmed pause stops polling, and resuming establishes a fresh change-count boundary without importing the current clipboard. Excluded sources are rejected before reading their types. A native autorelease pool bounds temporary objects for each poll. The worker handles at most 64 controls before polling. If a native read blocks, the pre-save checkpoint processes controls through the last request observed at its first acknowledgement, including queued pauses and privacy changes.

The desktop dispatches history and facet reads to a blocking worker, with one asynchronous permit for the shared connection. Selection and hydration share a SQLite read transaction. Timeline paging and position lookup use the existing live projection index. For first-page unranked text searches, a small recent window can satisfy a full page. The probe bounds both ends of the FTS document ID range, including for newest-first imports. It excludes the entire boundary timestamp so tied IDs cannot be lost. A short result or unsuitable window falls back to the full index. Ranked queries always use the full index.

The rail reads pinboard IDs, names and colors in display order without counting members. Full pinboard reads still compute live counts for MCP and other callers. Source icon requests resolve up to 16 clip IDs in one SQLite statement, preserving first-seen order and rejecting the request if any ID is missing or deleted.

Stored history and backups are not encrypted by the application. See [SECURITY.md](../SECURITY.md) for the privacy boundaries.

## Presentation and native operations

The interface uses a neutral light/dark palette, two-row navigation in normal layout and a compact fallback for shorter windows. Cards keep colored type chips and foreground content; source and metadata appear in their footer. The brand SVG is project-created.

One history reader coalesces input and wakes on changes. It rejects obsolete responses, skips background refreshes when the document is hidden and falls back to periodic checks for external changes when visible. For a stable visible page the reader samples SQLite’s connection-local write count and external data version before loading. It can skip up to 19 subsequent 750 ms polls of unchanged rows. A capture, query edit, moving date filter, failed probe or changed counter forces a full read. A periodic read also retries expiring assets. Grid cards share a compact display model with up to 512 Unicode scalars of body text and a count computed from the complete text. The editor and reader use the original history item. Re-selecting the active tab resets selection synchronously. A missing jump target releases the bookmark writer after the next successful read.

The browser queues up to four thumbnail requests concurrently. Interactive previews take priority over new thumbnail decodes, and cached output is conditional on the source content hash. Drag hit testing uses one geometry snapshot per update.

Image decoding is bounded and native PDF rendering produces thumbnails and drag previews. Rich-text editing uses AppKit text controls with guarded import and concurrent-change checks. Drag export preserves source files or prepares temporary representations; the app tracks its own sessions before accepting a drop back onto a pinboard.

Each restored item carries a fresh random value under the existing internal pasteboard type. After writing, CopyRail reads only those markers, checks the item count and order, and compares the pasteboard change count before and after the check. A mismatch cancels the operation before hiding the panel or sending any key event. CopyRail leaves any newer clipboard contents in place.

Direct paste checks permissions, the intended target application, focus and the verified change count again before submitting the key event. A successful copy can still be followed by a failed paste. Submission cannot confirm that the receiving app consumed the contents.

## Experimental capabilities

Build the MVP with `--no-default-features` to exclude the optional CloudKit adapter. Sync/shared-board models, queues and conflict handling remain in the source tree, but production account setup, multi-device convergence and shared transmission are outside release acceptance. Do not treat the presence of this code or a setting as a supported cloud service.

The local stdio MCP server is off by default. Client authorization is checked during initialization and tool calls. It is not a public network service.

## Validation layers

Rust unit/integration tests cover policy, state, persistence, migration and native helper behavior. Compiled-WASM browser tests use synthetic fixtures and mock IPC. Native debug QA uses independent temporary data and restricted commands. Each layer has a different scope; none substitutes for complete permission, cross-application, multi-display or accessibility acceptance. Current evidence is summarized in [verification.md](verification.md).
