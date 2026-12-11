# Music Room: high-level design

Status: initial design, 2026-10-02. Implementation progress is tracked in [DETAILED_PLAN.md](DETAILED_PLAN.md).

## 1. Purpose and priorities

Music Room is a mobile-first browser app for musicians who need to read the same songbook together. The room owner, the **Master**, and explicitly approved Follower controllers can control the shared reading position. **Followers** follow that position or temporarily explore independently.

The app runs in Android Chrome and iPhone Safari without installation or a visible login. Priorities, in order: reliable room creation/joining, reliable synchronization, smooth scrolling, mobile usability, automatic reconnection, and a clean interface.

The first milestone is deliberately small: create a room, join from another phone, load the same PDF, and follow the Master's scrolling. Additional controls follow only after this works reliably on two devices.

## 2. Scope

Version 1 includes:

- Create a room with a short numeric code; join by code or link.
- A single configured songbook, rendered independently on every device with PDF.js.
- Owner/approved-controller updates to shared page, position within that page, and practical zoom synchronization.
- Master sync checkbox with default locked following and explicit private browsing opt-out.
- Vertical scrolling, page navigation, page jump, zoom, and text search where the PDF supports it.
- Share link/QR code, mobile viewing, connection status, and reconnect behavior.
- Configuration and deployment instructions for static hosting and Firebase Realtime Database. Initial deployment uses Firebase Hosting with the existing CLI account; Cloudflare Pages remains an alternative.

Version 1 does not include accounts, Master handover, PDF upload per session, external chord sites, screen sharing, favorites, a custom song index, or transposition. No audio or video is transmitted.

## 3. Songbook

The supplied source is `חוברת שירים.pdf` in the repository root: 12,374,130 bytes (approximately 12.4 MB). Preserve this original file. A separately named publishing copy can be placed under `public/songbooks/` for static hosting.

Initial PDF.js inspection found 145 pages, A4-like dimensions (595.4 × 841.8 points) on sampled pages 1, 73, and 145, and no outline bookmarks. Pages 1–2 contain an extractable Hebrew index; sampled song pages 73 and 145 expose only footer text. Full-document text coverage, dimensions, and Hebrew search order still need verification. Search must not be promised for image-based lyrics. OCR is outside the initial scope.

Use a versioned URL such as `/songbooks/songbook-2026-10.pdf` and an explicit version ID. A small configuration module supplies the current URL, version, and display title. Build-time environment configuration is sufficient initially; an admin upload interface is not required.

At room creation, copy the current songbook descriptor into the room. All members load that exact descriptor, so a monthly update cannot change page meanings in an active room. New rooms use the latest configured version. Retain earlier PDF files until rooms using them have expired.

Same-origin hosting is the default. An external host must permit browser access through CORS; range-request support should be verified for efficient loading. Cache versioned files and avoid changing content at an existing versioned URL.

## 4. Architecture

`index.html` loads the lightweight `bootstrap.ts` entry point, which establishes `startup.ts` recovery before dynamically importing the main application and its Firebase/PDF dependencies. Import/evaluation failure or a startup watchdog timeout can therefore render a standalone error screen without `RoomService`, viewer controls, browser storage or AbortController. Room setup creates a fresh guarded attempt before constructing controls. Global JavaScript error/unhandled-rejection listeners are active only while startup is pending and detach on readiness, handled failure or navigation. Normal recovery presentation is itself guarded and retains the original error if partial UI cleanup fails. Cleanup continues through independent components even if one teardown throws; failed attempts invalidate room generations and discard their late callbacks.

The local startup trace contains at most 40 stage/timestamp/elapsed-time entries, starts before Firebase, and is included in the redacted, bounded Copy error report and automatic error capture. `window.musicRoomStartupDiagnostics` holds the current attempt's trace in memory. Capturing/queueing needs no successful authentication; cloud delivery requires the default musician identity and separate write-only report permissions. New attempts replace the local trace; queued reports survive room cleanup/reload when browser storage works. Application-module retry performs a full reload to bypass cached failed module evaluation; room-setup retry uses the regular room route. Ordinary authentication/room/download deadlines remain primary, with a slightly longer independent startup watchdog as a recovery backstop. Blocked/unsupported entry code or a frozen JavaScript thread remain outside this in-page boundary.

Room entry progress is separate from the backend's connected flag. `room-loading.ts` owns two compact progress rows and inactivity deadlines; initial connection is indeterminate, room PDF byte percentages come from the streaming download, and PDF page preparation uses completed/total pages. `main.ts` completes connection progress only after both connection and room data arrive, and guards document callbacks by room generation/source revision. Reconnect progress does not interrupt an already-open viewer on timeout. Failed initial loading uses the recovery view and cancels the obsolete PDF task; retries create a fresh attempt. Image sheets retain lazy tile loading.

`operation-timeout.ts` bounds authentication and server-clock waiting. `RoomService.init` accepts optional phase and abort callbacks, releases its one-shot clock subscription on success/error/timeout/navigation, and never accepts a late timed-out result as completed initialization. Room callbacks retain original Firebase errors and local HTTP status instead of reducing them to message strings. Unsubscribed room snapshots are ignored. `viewer.ts` forwards byte/preparation progress through an optional per-load callback while rejecting obsolete source events.

`error-details.ts` builds copyable reports with operation context, browser/network state, error code/status/stack/cause and a timestamp. It redacts URL credentials/query/fragment values and named credential fields, avoids serializing arbitrary error objects and caps text at 12,000 characters. Capture happens after redaction and also records room listener failures before automatic recovery. `error-capture.ts` installs app-lifetime runtime/rejection observers without suppressing errors or changing UI recovery. `clipboard.ts` shares mobile copy/fallback behavior; PDF gestures exclude error-panel controls.

`error-reporting.ts` owns a storage-tolerant, 20-entry queue with seven-day expiry, bounded upload deadlines, one send in flight, minimum attempt spacing and app-lifetime online/visibility/timer retries. Its dependencies remain SDK-free so reporting cannot disable the startup boundary. Bootstrap separately imports `error-reporting-transport.ts`; failure leaves the queue/copy UI usable. Transport reuses only the default musician Auth context and performs abortable authenticated REST writes, independently of room access/listeners; `musician-auth.ts` shares anonymous sign-in between room setup and reporting to avoid competing identities. Cloud credentials are never part of the report. Emulator/static modes do not send reports.

`/roomErrors/$uid/$slot` stores `{id, room, stage, createdAt, expiresAt, receivedAt, report}`. Slots are 0–19; writes require own authenticated UID, strict fields/limits, a fresh server receive timestamp and seven-day capture lifetime. Identical retries are permitted; replacing a slot with a new report requires 60 seconds. Read/delete is Settings-only; no room membership/read permission is required and no room privileges are granted. Like anonymous room creation, this is not global Sybil/abuse protection. The server has no scheduled TTL: Settings prunes expired cloud slots with conditional transactions to avoid deleting newly replaced reports.

Vite-only reporting creates a limited, expiring HttpOnly/SameSite cookie namespace separate from room tokens/administrator cookies. It grants only 20 report slots with the same validation/rate policy; up to 200 live sessions per server are allowed. `server/error-store.ts` persists/prunes serialized atomic writes in `.local-data/errors`. Only existing Settings authorization permits listing/deletion. `error-report-dialog.ts` renders text safely, filters rooms and supports copy/delete while guarding obsolete requests. Deployment requires rules first, actual-service error/control checks, then Hosting; local simulations do not establish production authorization or iOS delivery.

```mermaid
flowchart LR
    M[Master phone: browser + PDF.js] -->|Small position writes| R[Firebase Realtime Database]
    R -->|Position subscription| F[Follower phones: browser + PDF.js]
    H[Static hosting: frontend + versioned PDF] -->|App and PDF download| M
    H -->|App and PDF download| F
    A[Firebase anonymous authentication] -->|Invisible device identity| M
    A -->|Invisible device identity| F
```

Use TypeScript and Vite for a small static frontend, PDF.js for local rendering, Firebase's modular SDK for authentication and synchronization, and a QR library for sharing. No custom application server is needed.

Suggested responsibilities:

| Module | Responsibility |
| --- | --- |
| App/UI | Home, room route, controls, feedback, accessibility |
| Configuration | Firebase settings and current songbook descriptor |
| Room service | Device identity, creation, joining, subscriptions, writes |
| Position model | Validation and conversion between page-relative state and viewport coordinates |
| PDF viewer | Loading, nearby-page rendering, scrolling, page navigation, zoom, search |
| Sync controller | Throttling, interpolation, follow mode, reconnect reconciliation |
| Database rules | Master authorization, schema validation, room expiry |

Development without Firebase uses a Vite server middleware with shared in-memory rooms, Server-Sent Events for reads, and authenticated position writes using a random per-room Master token. This supports separate browsers and devices on the same LAN. The token is returned only at creation and stays in the creator tab; room reads and share links never carry it. Rooms reset on server restart. This is a debugging backend for trusted local networks, not a production service or evidence that Firebase rules pass.

Static builds without Firebase retain a labeled local-storage/BroadcastChannel browser-only fallback. Production internet hosting should use Firebase.

## 5. Room model and lifecycle

Proposed database structure:

```json
{
  "rooms": {
    "482137": {
      "masterId": "anonymous-firebase-uid",
      "createdAt": 1790899200000,
      "expiresAt": 1790985600000,
      "pdfUrl": "/songbooks/songbook-2026-10.pdf",
      "pdfVersion": "2026-10",
      "pdfTitle": "Shared songbook",
      "position": {
        "page": 37,
        "offset": 0.62,
        "zoom": 1.1,
        "horizontal": 0.7,
        "sequence": 142,
        "updatedAt": 1790899260000
      }
    }
  }
}
```

Use six-digit codes for easy entry with more room for collision avoidance than four digits. Create rooms atomically with a transaction and retry collisions. Use a numeric input with a large Join button. A direct link such as `/?room=482137` joins as a Follower unless the device has a valid saved creator session.

Rooms initially last 24 hours. This is a product default, not a requirement from the original prompt. Validate creation/expiry against database time in rules; handle client clock differences. Expired rooms are unavailable. Expiry does not physically delete data: document manual cleanup for the initial release and defer scheduled cleanup unless needed.

The creator remains the Master; refreshing on that device should restore the role through the authenticated identity and saved session. A shared link never carries a Master credential. Closing the Master tab leaves the room at its last position. There is no automatic takeover. Loss of the creator's browser identity requires creating a new room.

Every accepted room snapshot recomputes local ownership from the active room lifetime, matching musician UID and tab-scoped creator marker. A null snapshot suspends control without erasing that marker. The unavailable UI stops the publisher, invalidates pending source loads and resets follow state without destroying it. A later valid snapshot reloads the viewer and restores controls even when its position sequence is unchanged. Actual navigation still destroys follow state/subscriptions. Backend ownership rules are unchanged.

## 6. Synchronization

### Coordinate system

Share a one-based physical PDF page number and a normalized vertical offset within that page. The anchor is the top of the scroll viewport. Do not use whole-document percentages or raw device pixels: different phone widths produce different page heights.

Followers reconstruct the anchor using their own page geometry. Equal anchors do not imply identical amounts of visible content on different screen sizes. At the end of the document, clamp to the last reachable scroll position. Handle page gaps and mixed page sizes consistently.

Zoom means a multiplier relative to each device's base page width, not a fixed pixel size. PDF-specific pointer gestures support 75%–400% zoom, anchored under the fingers, and two-axis dragging. Synchronize horizontal travel as a normalized fraction of the device's available scroll range alongside the page-relative vertical offset. Older room state without this field defaults to the left edge. Followers apply shared zoom and both axes; different screen sizes can still show different amounts of content.

### Publish and receive

- Only the Master publishes. Enforce this in the client and database rules.
- Publish at most 15 times per second while scrolling; send a trailing update when scrolling stops.
- Coalesce pending writes rather than queueing every old position on a slow connection.
- Send explicit page jumps immediately and avoid redundant unchanged updates.
- Use a monotonic sequence to reject stale positions within a room's session.
- Followers interpolate toward the latest target with requestAnimationFrame. Large page jumps, first join, automatic/manual sync return, and reconnect can snap directly.
- Apply received position only after the PDF geometry is ready; retain the latest state during loading.
- Programmatic follower scrolls never publish updates.

Target observed latency is tens to a few hundred milliseconds on a healthy connection, not a guarantee. Measure on two physical phones and record conditions.

### Follow mode

Followers without control permission start with Master sync checked and document interaction locked. The existing viewer lock blocks touch drag/pinch, wheel/keyboard scrolling and internal links while allowing programmatic incoming positions. Explicitly unchecking enables private browsing; no interaction automatically unchecks the box or resumes sync. Rechecking returns immediately to the latest room position and locks again. Masters and approved controllers stay interactive. The shared interaction policy is in `follower-sync.ts`, applied by the room coordinator. Backend write permissions remain unchanged.

## 7. PDF performance and search

Reserve page geometry before drawing so lazy rendering does not change scroll anchors. Render only visible and nearby pages. Cancel obsolete render tasks, remove distant canvases, cap pixel density/canvas area, and avoid rendering the entire book at startup. Bound concurrent rendering and text extraction work.

`viewer-gesture-frames.ts` combines repeated pointer pans/zooms per animation frame, retaining sequential zoom clamping and midpoint travel. Mode transitions and gesture completion flush pending input; source/permission cancellation and received destinations discard it. `viewer.ts` caches measured page geometry until layout/source changes. During a held pinch it scales existing canvases and delays PDF detail rendering, retaining the previously nearby canvases through transient visibility changes; after release it evicts distant pages and refreshes the current nearby set. A replacement canvas renders detached and swaps into the page only on successful, current-generation completion. Cancellation/failure keeps the previous displayed canvas; no obsolete render may attach after source reset. Each canvas retains the existing pixel cap; replacement temporarily requires the old and new canvas for a nearby page. Cached previews cover newly revealed pages when available; a cold page may still need a placeholder. No backend or position schema changes are involved.

`pdf-previews.ts` owns a source-local cache of at most eight canvases, each no wider than 256 pixels and capped at 98,304 pixels. The viewer prioritizes its currently nearby pages, then up to two adjacent pages in each direction. Completed full-detail canvases seed previews by downsampling. Missing previews render serially with 150ms spacing, only outside pointer gestures and full-detail rendering; pausing cancels pending work and a revision guard rejects ignored cancellations. A busy canceled job must settle before another preview starts. Failed preview pages do not create retry loops. Layout and intersection callbacks synchronously attach available previews to pages without a displayed canvas; normal detailed rendering replaces them after completion. Range changes evict old preview nodes and release their pixels. Source reset and destruction dispose the cache and timers; image sheets do not use it. Cached previews require at most 3 MiB of raw pixels plus one pending small canvas, independently of the existing nearby full-detail canvases. Physical WebKit rendering and the reported black flash still require device acceptance.

Load the PDF once per device/session and use HTTP caching across sessions. Realtime messages contain no PDF bytes or page images. The actual 12.4 MB book must be tested on phones for first-page time, distant-page jumps, and sustained memory use.

Search uses extracted PDF text, including Hebrew when available, and file titles/original upload names. Global search covers the original songbook and live shared catalog; local search covers the current manifest. PDF.js extracts one document at a time, reports page progress, and supports cancellation. Completed text/coordinate indexes are cached per URL in IndexedDB for 24 hours with a 20-document cap; failures fall back to extraction. Results use textContent and carry a physical page/normalized offset. Internal index links resolve to the song destination. No OCR or image-text search is included. Text highlighting and a curated song index are optional later additions.

Choosing a different file as Master atomically updates its manifest and initial search destination, avoiding an intermediate page-1 broadcast. Selecting within the current file publishes through the existing position synchronizer. Followers retain the explicit Master sync opt-out behavior; other-file results open private previews. Home/Settings search opens previews. Optional `fileNames` metadata is validated in the local model and Firebase rules; legacy records remain valid.

## 8. Interface

`vertical-scrollbar.ts` owns the room-local **Show vertical scrollbar** checkbox, hidden from read-only Followers and unchecked on room entry. It controls the existing `scrollbar.ts` track without adding shared state or changing write permissions. Hiding the track disables keyboard/pointer interaction and cancels an active drag. Source loading disables the selected track until ready; control loss hides the track and toggle, retaining the local choice for control restoration. Native room-view scrollbars are hidden on both axes; there is no horizontal track.

Use a quiet dark background, high-contrast text, and the original light PDF pages as the focus. Home shows Create Room and Join Room. An active room has a compact header for code, role, sharing, and connection status, with the viewer occupying the remaining screen.

Use compact 32 CSS px header/toolbar controls as requested to maximize PDF space, while preserving accessible labels, keyboard support, safe-area insets, and portrait/landscape layouts. Followers have Master sync as their first bottom-toolbar element with compact zoom controls and no page counter or vertical scrollbar. Synced Followers cannot use zoom buttons; explicit private browsing enables them. Masters/controllers have a first-page arrow followed by previous/next page navigation plus zoom buttons and percentage. Toolbar actions read the latest viewer position rather than a page input; they retain the existing publish/permission pipeline. The Master sees **Master**, the draggable scrollbar, and the navigation/sharing controls. There is no separate Follower button row.

Page/zoom/search controls can live in a compact bottom toolbar or simple sheet. Browser fullscreen is progressive enhancement: provide a usable expanded viewer when the browser cannot offer fullscreen. Keep Hebrew PDF content intact; UI localization can follow separately.

## 9. Connection and errors

Display Connected, Reconnecting, or Offline based on database connection state and browser network events. Anonymous authentication, missing room, expiry, permission denial, and PDF-loading failures need actionable messages and retry/leave paths.

`room-auth.ts` waits for Firebase Auth restoration and validates the musician UID/token on every cloud initialization, even when RoomService was previously initialized. Automatic recovery retains the previously assigned UID. On explicit retry after an identity-change error, a Follower may reconnect with the current or a new anonymous identity. A creator marker keeps the Master identity pinned, and any new identity must obtain control approval independently. `room-subscription.ts` owns one permission-denial recovery per watch, including cancellation after room snapshots: unsubscribe the denied listener, force-refresh the existing user's token with a 15-second deadline, wait 250ms for credential propagation, then recreate the listener. Success never resets this budget; another denial or other errors remain terminal. Epoch guards, an abort signal and timer disposal reject obsolete callbacks on navigation. RoomService suspends active-room/control rights and diagnostic uploads during recovery; replacement snapshots recheck expiry, UID/creator marker and controller grants. Backend rules continue enforcing every write.

Main retains a loaded/loading document, stops queued publishing, cancels gestures, closes room-action dialogs and locks document/room controls while permission recovery is pending. Connection-status events and document progress/completion cannot hide recovery or cancel its deadlines. Replacement data reuses the loaded source, recreates publishing and restores the permitted controls; failure/stall keeps detailed copy/retry actions. Recovery phase callbacks carry only whether data previously arrived and elapsed milliseconds. The bounded startup trace adds denial timing and restoration/failure duration; automatic error capture includes the trace at failure time. Recovery itself changes no room rules/schema or Settings identity. Token propagation remains a suspected cause, not a confirmed diagnosis; the room 496123 report exposed the former after-snapshot recovery gap.

While disconnected, keep the loaded PDF readable and allow local browsing. Stop accumulating shared writes. On reconnect, a following device reads and snaps to the current shared state; a browsing follower stays where it is. Owners and controllers resynchronize to the latest server position on reconnect rather than replaying stale local positions. Handle mobile background/foreground transitions explicitly.

Master presence is distinct from a follower's own connection status. If a Master-online indicator is added, use connection-aware presence; an unchanged position alone does not mean the Master is disconnected.

## 10. Authorization and operating limits

No visible login does not mean an open database. Sign in anonymously so Firebase rules can bind updates to the creator UID. Authenticated participants may read a specific active room; deny room enumeration and root reads. Only the creator may modify its position. Room ownership, songbook descriptor, and lifetime are immutable after creation.

Validate required fields, types, ranges, allowed keys, and valid timestamps. Reject deletion or takeover by Followers. Test rules independently of the UI against Firebase emulators.

A short room code acts as a shared invitation, not strong confidentiality. Anonymous clients and numeric codes alone cannot provide strong abuse prevention or per-user rate limiting. This is initially for small trusted groups; revisit stronger invitations and abuse controls before broad public promotion.

Static hosting and small database updates are intended to fit free tiers for a small group. Verify current service limits before deployment and monitor usage; do not promise zero cost for arbitrary traffic. Avoid automatically introducing paid services or cleanup functions.

Firebase rule and transaction behavior references: [Realtime Database reads/writes](https://firebase.google.com/docs/database/web/read-and-write), [security rules](https://firebase.google.com/docs/database/security), and [rules API](https://firebase.google.com/docs/reference/security/database/). PDF integration reference: [Mozilla PDF.js example](https://github.com/mozilla/pdf.js/blob/master/examples/learning/helloworld.html).

## 11. Future extension boundaries

### Library thumbnail previews

The room library uses a thumbnail grid by default and retains a text-list toggle.
`library-thumbnails.ts` lazily observes visible PDF cards and renders only page 1
through the existing PDF.js compatibility worker. At most two PDF jobs run; bounded
canvases are released offscreen and loading/render tasks are cancelled on rebuild or
close. Images use the first saved JPEG tile with native lazy loading. Previews are
ephemeral browser UI, not new Storage objects or realtime data. `song-dialog.ts`
keeps source selection/private preview permissions identical across both views,
retains the view during catalog refresh and guards callbacks after dialog closure.

### GitHub storage bridge

`src/github-storage.ts` selects the Cloudflare upload endpoint for new imports using the required public Worker origin. PDFs and bounded JPEG tiles stream through `storage-worker/src/index.ts` to private GitHub release attachments; the app repository never contains uploaded binaries or credentials. Attachments are grouped by two hexadecimal file-ID characters (256 releases) and immutable names include Firebase UID/file ID. Download URLs contain the GitHub asset ID and verified logical path, avoiding a separate mapping database. The Worker checks asset metadata before downloads, follows only trusted GitHub HTTPS CDN redirects, and never forwards the repository secret to the CDN. Downloads are public by URL with CORS and one-hour browser caching.

Firebase RS256 token verification checks signature, issuer, audience, subject and times using cached Google signing keys. Current Database rules authorize a readable active room for musician imports; Settings uploads/deletions use a separate administrator token verified through the Settings-only room-list permission. Musicians can only upload into their own UID namespace. Deletes additionally require a tombstoned or absent catalog entry, and reject current default/original and active-room references. Unreferenced interrupted uploads can be cleaned by Settings without granting musicians deletion. Library tombstones are still created before checking retention; source selection rules prevent resurrecting them.

`/storageConfig/githubOrigin` is a Settings-writable HTTPS origin. Catalog URL validators bind it to uploader/file IDs while retaining legacy Supabase validation. Storage configuration/rules must be applied and checked before frontend cutover. Migration scripts back up bytes and metadata locally, verify GitHub copies by SHA-256, recheck the maintenance snapshot, and atomically replace catalog/default/original descriptors. Migrated library IDs change to the Settings uploader namespace; originating room/title/filename metadata remains. Existing room descriptors and Supabase bytes remain unchanged until their lifetimes end. A failed copy does not publish new descriptors; unused GitHub assets can require later cleanup. Local Vite persistence is unaffected.

### Settings administration

Settings is a separate home-screen route and authentication boundary. Musicians keep their anonymous Firebase sessions; the Settings account uses a second Firebase app with in-memory password authentication. A server-controlled UID allowlist authorizes room enumeration/deletion and writes to the current `/songbook` descriptor. Room creation reads this descriptor; active rooms retain their original URL/version/title.

Replacement PDFs use the GitHub storage Worker exclusively, with immutable public file URLs. The Cloudflare Worker verifies Firebase signatures and current database authorization; its GitHub repository credential is a server-only secret. Historical public URLs remain readable if their original host is available; the app no longer uploads to or deletes from that provider. Versioned filenames retain active-room compatibility. Only public client configuration is bundled. Firebase Storage and paid functions are unnecessary.

Local development uses a server-only password, expiring HttpOnly sessions and login throttling. PDF uploads (30 MB maximum and PDF header validation) and default metadata persist under `.local-data/`. Local room listing/deletion uses the same server store as room synchronization, notifying listeners when deleted. Room state itself remains ephemeral.

Keep source identity separate from reading position so future source adapters can support an external chord view or structured songs. Keep room transport separate from PDF rendering. Future source-specific state may contain song IDs and transposition, while a WebRTC feature would use a separate media transport.

Do not build those features now. External sites may block embedding or require authentication/subscriptions; any later integration must respect those restrictions.

## 12. Release gates

1. **Core proof:** two separate phones create/join, render the supplied book, and synchronize scrolling through Firebase.
2. **Safety and recovery:** rules reject follower writes, collision handling works, loading races are resolved, and reconnect brings following devices to the current position.
3. **Usability:** follow/browse controls, navigation, sharing, and mobile layouts work on Android Chrome and iPhone Safari.
4. **Deployment:** reproducible build, published versioned PDF, verified rules, setup guide, and measured performance.

The app runs locally and is deployed on Firebase Hosting with the supplied PDF. Coordinate/coalescing tests, browser create/join/follow checks and live Firebase authorization/update smoke checks pass. Screenshot cloud checks also verify reconnection to the latest source and position. Emulator edge-case coverage and comprehensive physical two-phone testing remain tracked in the detailed plan.

## Screenshot source extension (2026-10-05)

A room can also display a static sheet assembled from screenshots. Matching and JPEG export happen in the browser; the GitHub Worker stores the images, while Firebase distributes a manifest and the existing normalized zoom/two-axis position. The viewer renders only nearby tiles as one continuous sheet. Owner/approved-controller atomic source switches stamp a source ID onto positions, preventing stale PDF updates from moving the image sheet. Local development provides the same upload/sync flow through Vite and ignored local files. The original PDF remains available through the Master toolbar.

This captures the key chosen on the external website. It does not manipulate or transpose the captured chords. No paid remote browser or phone installation is required. Cloud upload, source synchronization, reconnection and administrator cleanup were verified before publication on 2026-10-05. Implementation and remaining physical-phone verification are tracked in [WEBSITE_CASTING_DESIGN.md](WEBSITE_CASTING_DESIGN.md).

Uploaded screenshot songs now belong to a persistent shared library, independent of room expiry. Song names are optional; a filename supplies the default. Masters select the pinned PDF or a library song through Select file/song in the upper-bar hamburger menu. The menu also contains screenshot imports, Settings and RTL; the lower bar prioritizes page navigation, and zoom remains a document gesture. Password-protected Settings lists, previews and deletes songs. Tombstoning prevents new selections while existing rooms finish using their copy; Settings collects unused deleted songs and their images. Local catalog writes are serialized and atomic; Musician creation permissions require the authenticated uploader identity and an active room code. Local Followers receive upload-only join tokens; cloud participants use anonymous Firebase authentication. Follower uploads save to the catalog without switching the room source. The allowlisted Settings account can also add songs directly without a room, and is the only account allowed to delete songs. Both import entry points reuse the same screenshot processing and preview.

## Unified PDF/image library (2026-10-05)

Room deletion now carries an explicit keep/delete-files policy, defaulting to keep. Uploads remain independent permanent catalog entries until a Settings administrator chooses deletion. Settings exposes upload room/date globally and expandable per-room upload previews. Origin matching includes room code and room lifetime for every uploader, including Followers, to avoid deleting older uploads when a code is reused. Bulk deletion protects the current default, tombstones only the selected rooms' uploads and preserves bytes referenced by other active rooms. Firebase updates room removals and tombstones atomically; local catalog writes are serialized before room removal. Existing metadata and Storage policies remain compatible.

Every upload is a shared file with a stable 32-character ID and title. A PDF file contains an immutable URL; an image song contains the existing stitched JPEG segment manifest. Both upload entry points use the same optional-name dialog and save into the persistent catalog before a room switches source. PDFs render with PDF.js and keep page navigation/links; image songs retain the continuous tiled viewer and existing synchronization gestures.

The Settings administrator chooses a global default file ID. Room creation copies that catalog entry into the room and stamps the same ID onto the initial position. Existing rooms never change when the default changes. The original songbook descriptor remains a permanent fallback, represented by default ID `pdf`. Masters and Followers can upload/register their own files from an active room. The Master and approved controllers select the shared source; Followers can preview files privately. Only Settings administrators may write the default or delete records. Rules reject deleting/tombstoning the current default.

Local files/catalog/default are durable under ignored `.local-data/`. Version-2 catalog writes persist files and default in one atomic document and migrate the earlier image-only map. Cloud metadata uses the existing `songs` catalog plus `defaultFile`; room `sheet` accepts either PDF URL or image segments. Cloud file uploads/deletions use only the GitHub Worker, with UID/file-ID namespaces and Settings-only deletion. Missing Worker configuration fails explicitly, including during deployment builds. Non-GitHub tombstones retain their bytes/metadata and report unsupported cleanup; native local persistence remains supported. Existing `songbooks` URLs and screenshot records remain compatible; migration retains active-room descriptors.

Tombstones immediately remove deleted files from selection. Active rooms keep their manifest and stored bytes until they switch away/expire; Settings refresh or room deletion collects unreferenced PDFs/images. PDF header/30 MB checks occur on upload; screenshot stitching and bounded tiles retain their current limits. No additional paid service is introduced.

## Shared room control (2026-10-10)

Rooms now optionally contain `controllers: { [participantId]: true }` and `controlRequests: { [participantId]: true }`. Omitted maps preserve compatibility. Firebase uses anonymous UIDs; the local backend uses random participant IDs bound to bearer join tokens. Only an active room owner or a separately authenticated Settings administrator grants control. Owner grants require a pending request; Settings password grants can be direct. A participant may create/cancel their own request or release their own grant. Controllers cannot approve others. Shared page/source writes accept owner or controller identities and retain existing expiry, schema, catalog and source-ID validation. Settings/default/deletion permissions are unchanged.

`control-dialog.ts` owns password and request dialogs plus the live owner approval list. Password authorization uses `SettingsService`, never the room's authentication context, and signs out afterward, including errors/navigation. The bottom Control room checkbox shows pending until granted, and releases access when unchecked. Role ownership remains separate from editing capability.

Every editor also subscribes to shared positions. Viewer callbacks mark received/programmatic scroll updates as remote; publishing ignores them to avoid feedback loops. A new pan, pinch or scrollbar movement restores local publishing, even while a held gesture receives its own server echo. Cloud position transactions assign the next server sequence under contention. Source selection updates manifest and destination atomically, with bounded retry for concurrent sequence rejection. Local writes are serialized synchronously by the room store. The latest accepted edit wins; there is no edit lock or ownership transfer.

Local grants end with the join session (reload creates a new join); cloud grants remain attached to anonymous UID until released or room expiry. This changes Database rules and requires rules-first release plus the actual-service `test-cloud-control.mjs` permission check before Hosting. No new paid service or Storage policy is needed.

## Delayed scrolling acknowledgements (2026-10-14)

`controller-pinch.ts` guards a local controller's two-touch gesture through the last remaining finger and completion of its final coalesced write. Ordinary tagged positions continue updating room/sequence state without applying to that viewer during the guard; other participants continue receiving live local positions. Suppressed positions are not replayed after completion, since they predate the final local write. Subsequent server updates follow normally. Source/destination switches, role changes, unavailable rooms and reconnect reset the guard and cancel pointer capture before resynchronizing. Untagged legacy/source-destination positions remain authoritative. The guard is browser-local, not a backend lock or permission grant.

`gestures.ts` reports pinch lifecycle separately from ordinary pan; `viewer.ts` retains a normalized page/horizontal anchor for each pinch and clears it on pan/source/gesture reset. `sync.ts` queues the final position behind any in-flight update and reports completion/failure without overlapping writes or unlimited retry loops. A new pinch/source revision invalidates old completion callbacks. `sync-diagnostics.ts` provides opt-in bounded local diagnostics (`syncDebug=1`); transaction failures record only a safe reason and position metadata, and `maxretry` gets a readable error. Pinch protection itself changes no room schema or authorization.

## Automatic diagnostic uploads

`diagnostic-report.ts` defines the strict event/metadata whitelist. `diagnostic-upload.ts` subscribes only for an active debug-enabled view, retains 50 recent events, serializes five-second snapshots and caps attempts at 120/session. `rooms.ts` supplies the existing musician identity or local join token and stops the uploader on missing/expired rooms, lifetime changes or navigation. Debug transport never publishes shared positions or uses the Settings identity; failures are swallowed and only a later bounded timer tick retries. A visibility callback can attempt a due batch, but page closure/background delivery is not guaranteed.

Firebase stores reports under `syncDiagnostics/<roomCode>/<musicianUid>/<randomSessionId>`. Fields are `roomCreatedAt`, `createdAt`, `updatedAt`, `expiresAt`, `batch`, coarse `platform`/`browser` and a snapshot `events` array. Root/room/session reads and deletion are Settings-admin only. Own-UID writes require an active matching room lifetime and enforce event keys/ranges, at most 50 indices, incremental batches 1–120 and timestamp spacing. Parent-level validation also rejects event-only updates that would bypass batch limits. This is active-code/UID authorization, not stronger invitation membership or a universal abuse quota across anonymous identities/sessions.

Local HTTP imports use active room-scoped tokens and `server/diagnostic-store.ts` persists atomic, serialized reports in `.local-data/diagnostics`, independently from the song catalog. Administrator read/delete endpoints use the existing Settings cookie. Reports have a 24-hour expiry; administrator reads prune expired records for the requested code. There is no scheduled TTL service. `diagnostic-dialog.ts`, opened from authenticated Settings, shows device sessions by room code and supports explicit report deletion without exposing administrator credentials to musician code. Cloud rule deployment and actual-service permission verification must precede dependent Hosting publication.

`pinch-diagnostics.ts` samples the viewer's zoom target and actual geometry only with the debug flag: an immediate measurement and a second measurement after two animation frames, at 250ms intervals plus the final target. New movement invalidates pending comparisons; pan, source/follow changes, cancellation and destruction clear pending work. Numeric `geometry` fields are strictly whitelisted in shared validation and Database rules. Both local history and uploaded snapshots retain at most 12 geometry events within the existing 50-event limit, preserving room for gesture/write lifecycle events and fitting the local 16KiB request bound. Measurements never publish room positions or adjust the viewer.

Position writes optionally include `writerId`, a random 32-hex browser-instance marker generated with `crypto.getRandomValues` (works on local HTTP phone testing). This is routing metadata, not an authentication credential or authorization mechanism. Firebase and the local server validate/preserve it; legacy records without it remain readable and writable. Only owner/controller position-write permissions authorize updates.

RoomService stamps scrolling/pinch/zoom writes and identifies incoming own acknowledgements. While controlling the room, the coordinator updates its retained room/sequence state but avoids applying those echoed coordinates to the viewer. Otherwise network latency would repeatedly rewind the user's ongoing gesture. Other-browser updates apply subject to the local pinch protection described above; ordinary following devices ignore origin and follow every new sequence. Source selection/reset writes omit the marker so their destination applies to the initiating browser. Initial source load, reconnect and permission transitions also resynchronize explicitly. The optional-field Database rule was deployed before its dependent Hosting bundle; this pinch protection adds no schema change.

Room PDF loads stream the file into browser memory before handing the received bytes to PDF.js. The room subscription stays active during document retries. Attempt diagnostics travel through the existing room-error reporting channel.

An optional GitHub Actions publisher reconciles Firebase Hosting copies from the catalog, original songbook and unexpired rooms. It reuses immutable compressed hashes from the live release, publishes to a dedicated site, and serializes releases across jobs. Primary URLs in room state are the source of truth. Clients derive an alternate download URL from the same immutable path.

Room viewer success callbacks record the file type and serving hostname through the existing bounded room-report queue. Repeated loads of the same URL are deduplicated, with at most ten informational reports per room visit. Full paths and query strings are excluded.
