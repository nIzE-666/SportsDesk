# SportsDesk 3.0 — Native Blood Rewrite (Global Update 2.0)

- **Author:** World / Antigravity
- **Date:** 2026-12-28
- **Status:** Approved & Locked (Goldfish Review Remediated — 3/3 Reviewers: `egm-zoom-out`, `egm-design`, `egm-implementation-readiness`)
- **Branch:** `blood-rewrite` (branched from `main` @ `e46e30e`; `main` remains untouched until release approval)
- **Target Toolchain:** Blood `v0.0.25` (`x86_64-pc-windows-msvc` via portable LLVM 19.1.7 Clang/LLD + Windows SDK 10.0.22621.0)

---

## The Problem

SportsDesk 2.3.0 is a hybrid Tauri 2 + Rust + React 19 + TypeScript + WebView2 application spanning 30 Rust files, 487 TypeScript/TSX files, and 48 CSS stylesheets. This split architecture creates five concrete costs:

1. **Duplicate domain contracts across two languages:** Football club aliasing, status classification, F1 race naming, profile allowlists, and cache/poller semantics are duplicated between Rust (`src-tauri/src/`) and TypeScript (`src/`).
2. **WebView2 process boundary and memory overhead:** Every action crosses JSON IPC (`59 #[tauri::command]` handlers + `11 sportsdesk://*` events) between Chromium WebView2 and Tokio/Rust.
3. **Fragmented rendering and media stack:** Charts require `recharts`, pitches use DOM SVGs, celebrations use HTML5 Canvas 2D, audio uses Web Audio API, and live TV uses `hls.js` inside `<video>`.
4. **Heavy multi-toolchain pipeline:** Building and testing requires Node.js, npm, Rust/Cargo, MSVC, and WebView2 together.
5. **Clean replacement target:** The previous `migrant` Rust-UI branch was removed; the repository needs a complete, native single-language Blood rewrite on branch `blood-rewrite` ready to replace `main` as Global Update 2.0.

---

## Overview

SportsDesk 3.0 replaces the entire Tauri/Rust/React/WebView2 stack with a 4-package **Blood `v0.0.25`** workspace compiling to a single native Windows executable (`sportsdesk.exe`) over Blood's owned **Win32 + DirectComposition + Direct3D 12 + DirectWrite** engine (`pkg/ui`), Blood's pure SQLite 3 engine (`pkg/bsqlite`), and one audited C23 Windows SDK bridge (`pkg/win32`) linking only inbox Windows DLLs.

All SportsDesk 2.3.0 user domains, Russian (`ru-RU`) copy, Modern YouTube + Liquid Glass color tokens (dark/light + 8 dynamic tournament accents), local SQLite schemas (`%LOCALAPPDATA%\com.world.sportsdesk\{cache,history}.sqlite3`), DPAPI secret files (`%LOCALAPPDATA%\SportsDesk\secrets\*.dpapi`), `profile-mirror.json` migration, and `.sdbackup.json` `version: 2` backups are preserved.

---

## Goals

1. **Pure Blood workspace (4 packages):** `pkg/domain` (`caps: []`), `pkg/win32` (thin C23 Windows SDK FFI leaf), `pkg/core` (storage, `bsqlite`, APIs, KinoPub, unified async I/O + poller), and `app` (native D3D12 multi-window desktop UI). Zero Node.js, React, WebView2, or Rust runtime dependencies.
2. **Complete functional parity across all 6 sections and overlays:**
   - **Главное (Home Showcase):** Interest-rated finished matches (1–5 scale, spoiler-safe), upcoming showcase cards, week track, and F1 highlight.
   - **Сегодня (Today & Planner):** Live/today feed, 7-day timeline, viewing planner with time-overlap conflict detection, priority flags, and RFC 5545 `.ics` export.
   - **Футбол (Football, UCL & Cups):** 10 competitions (6 leagues + 4 cups), LiveScore/ESPN live merge onto PitchAPI schedules, standings (Full/Home/Away/Form + UEFA/relegation zones), two-leg knockout aggregate bracket, club profile + points progression chart, players analytics + 5/10-match form chart, and Match Detail (`Обзор` + events + H2H + predictions, `Составы` native Canvas pitch, `Статистика` split bars, `Анализ` ShotMap xG + stepped cumulative xG + diverging momentum bars).
   - **Формула 1 (F1):** Season overview & countdown, calendar + race weekend drill-down, driver/constructor standings, and 3-tab Analysis (`Сравнение` multi-driver chart, `Гоночный темп` OpenF1 lap pace + tyres/pits, `Сессия` stints/pits).
   - **Смотреть (Watch / TV):** KinoPub OAuth2 Device Flow, channel browser (search, sports filter, favorites, recents), live video rendered directly inside D3D12 via `ui.ExternalSlot` (single-process `ffmpeg.exe` BGRA8 pipe under a Windows Job Object with `CREATE_NO_WINDOW`), buffer presets (`fast`/`smooth`/`max`), Theater Mode, persistent mini-PiP across tabs, and external browser fallback.
   - **Моё (My Hub):** Favorites manager, Personal Diary (1–10 ratings, tags, notes, multi-facet filters, spoiler-safe aggregates, JSON export/import), Mini-Games (F1 Start Lights reaction game + 5-league Score Predictions), and Interactive Tactical Board (native Canvas pitch with player drag/nudge, tactical arrows, undo/reset, 20-scheme cap).
   - **Chrome & Overlays:** Multi-window `MiniWindow` (330×460 floating live scoreboard), `Ctrl+K` Global Search (`ё->е` folding), Event Center slide-over drawer, Silent Catch-Up banner, Goal & F1 Finish celebrations + PCM synthesized audio (`waveOut`), 7-day Spoiler Masking, 8-step First-Run Onboarding Wizard, Close-to-Tray with Show/Quit restore menu, and 9-category Settings (DPAPI secrets, backup/restore, offline seasons, live diagnostics).
3. **Production security & Windows correctness:**
   - All production HTTPS via Windows Schannel (`winhttp.dll`: TLS 1.2+1.3, OS cert store, automatic system proxy/VPN, gzip/deflate, disabled redirects, 20s wall-clock deadline, 12 MiB cap, strict CRLF header rejection) — avoiding Blood's unaudited pre-alpha `pkg/tls`.
   - Backup integrity SHA-256 via Windows CNG (`bcrypt.dll`) — avoiding Blood's unaudited pre-alpha `std.crypto.sha256`.
   - Exact DPAPI compatibility (`%LOCALAPPDATA%\SportsDesk\secrets\*.dpapi`, UTF-16LE without trailing NUL, BOM/last-line handling, `SecureZeroMemory`).
   - Exact `.sdbackup.json` `version: 2` (`historySqlite`, `historySha256`, `profile`) + SQLite snapshot vetting (zero triggers/views, row-only copy) and first-run migration from `%LOCALAPPDATA%\com.world.sportsdesk\profile-mirror.json`.
4. **Verified builds & visual proof:** 100% deterministic offline `blood test`, `blood check`, `blood lint`, `blood build`, automated D3D12 multi-screen PNG screenshots via `--render-tour <out_dir>` using `sh.screenshot(...)`, and live Windows 11 verification.

---

## Non-Goals

1. **macOS / Linux builds in this milestone:** Windows 10/11 (`x86_64-pc-windows-msvc`) only; OS boundaries remain behind `shareable service` traits for future portability.
2. **In-process H.264/HEVC decoder:** Live video decodes via single external `ffmpeg.exe` process managed by a Windows Job Object, with graceful fallback to external browser when `ffmpeg.exe` is absent.
3. **Binary self-patching auto-updater:** About screen checks `latest.json` version availability over HTTPS and opens the release page externally.
4. **Overwriting `main` before review:** All commits land on `blood-rewrite`; `main` stays untouched at `e46e30e`.

---

## Technical Plan

### 4-Package Workspace Topology

```
                 +----------------------------------+
                 |       app (sportsdesk.app)       |
                 | Direct ui.Window + ui.Scene loop |
                 | Main (1440x960) + Mini (330x460) |
                 | ui.kit + Canvas Charts + Pitch   |
                 +---------+--------------+---------+
                           |              |
                           v              v
                 +------------------+     |
                 | pkg/core         |     |
                 | bsqlite WAL,     |     |
                 | Profile/Backup,  |     |
                 | ApiBridge, Kino, |     |
                 | Async I/O Actor  |     |
                 +----+--------+----+     |
                      |        |          |
                      v        v          v
         +------------------+  +---------------------+
         | pkg/domain       |  | pkg/win32           |
         | Pure Blood Logic |  | Thin C23 WinSDK FFI |
         | caps: []         |  | WinHTTP, DPAPI, CNG,|
         | Zero FFI / I/O   |  | Tray, Dialogs,      |
         | + PCM Synth      |  | waveOut, FFmpeg Job |
         +------------------+  +---------------------+
```

### Goldfish-Hardened Architectural Invariants

1. **Single-Owner `bsqlite` on Windows (`LockFileEx`):** Windows `bsqlite` holds an exclusive file lock until close. Exactly **one** `bsqlite.Database` handle per DB (`cache.sqlite3`, `history.sqlite3`) is owned by the background I/O worker (`pkg/core/io_actor.blood`). Neither the UI thread nor any second connection ever opens a DB directly. Stale 0-byte `-shm` sidecars are removed before `open_rw`. Before taking a `.sdbackup.json` snapshot or committing a restore, the worker cleanly closes `HistoryDb` (flushing WAL into main), reads/replaces safely, and reopens. Only `bsqlite`-supported PRAGMAs are used (`journal_mode=WAL`, `user_version`, `foreign_keys`, `integrity_check`, `wal_checkpoint(TRUNCATE)`).
2. **Unified Non-Blocking Async I/O Actor (No UI Freeze, No `PoolTasks` Starvation):** `app`'s D3D12 `draw`/`on` never call WinHTTP, `bsqlite`, file dialogs, or backup I/O synchronously. All on-demand fetches, KinoPub auth polls, backup/restore jobs, and periodic football/F1 polling execute inside a dedicated I/O worker communicating over `std.sync.Channel<IoCmd>` / `std.sync.Channel<IoEvt>` with a bounded concurrency limit (max 4 concurrent WinHTTP calls).
3. **Direct `ui.Window` + `ui.Scene` Multi-Window Loop (`AppState: Discard`):**
   - `AppState` contains **zero `linear` fields**. All `linear` handles (`ui.Window`, `Channel`/`Sink`, `Task`s) live as locals inside `main()` with explicit `defer` cleanup.
   - Driving `Main` (`1440×960`) and optional `Mini` (`330×460`, `WindowLevel.Floating`) directly via `ui.Window` + `ui.Scene` gives clean UI-thread access to `sh.upload_external` (D3D12 live TV BGRA8!), `sh.screenshot` (`--render-tour <dir>`), `sh.set_theme`, `sh.set_visible` (close-to-tray), `sh.register_hotkey` (global `Ctrl+Shift+L` via `pkg/ui` native Win32 hotkey!), and `sh.font`.
   - Avoids calling non-`shareable` `ui.WindowHost` from worker threads; main loop drains `IoEvt` channel and video frame double-buffer on paced `poll_inputs_with` ticks (`16ms` active video/animation, `100ms` idle).
4. **Windows `pkg/ui` Platform Contracts:**
   - `Ctrl` maps to **`ui.Mods { cmd: true }`** on Windows (`ctrl: true` is Windows key).
   - Numeric columns, scores, minutes, and lap times use **`ui.FACE_TABULAR_MONO`** (DirectWrite `Cascadia Mono`/`Consolas`), since `tabular_digits` is a no-op on Windows.
   - Liquid Glass uses translucent linear `bg` + 1px `border` (`Color.over_srgb`), never macOS-only `Style.frost`.
   - `v.canvas` respects `CTX_STROKES = 256` / `CTX_TRIS = 128` by layering one canvas per series in `v.stack` and using `v.tris` for dense bars/confetti.
   - `--render-tour <out_dir>` is used instead of `--headless-render` (which `pkg/ui/win/shell_win.c` reserves for a single PNG file path).
5. **100% `std.Unsafe`-Free `pkg/win32` & Single-Process FFmpeg Video:**
   - `pkg/win32` uses opaque integer result tokens (`sd_win32_buf_len`, `sd_win32_buf_copy`, `sd_win32_buf_free`) so Blood code needs **zero `std.Unsafe`** and never leaks C heap memory.
   - All services in `pkg/win32` (`Win32Sys`, `NetClient`, `SecretStore`, `DesktopHost`, `AudioOut`, `VideoHost`) are declared `shareable` with thread-safe C primitives (`InitOnceExecuteOnce`, `SRWLOCK`).
   - Live TV uses **one** `ffmpeg.exe` process launched via `CreateProcessW` with `CREATE_NO_WINDOW`, `SearchPathW` resolution (no CWD hijack), attached to a `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Object, strict `http://`/`https://` URL validation + `-nostdin -protocol_whitelist http,https,tcp,tls,crypto`, fixed `640×360` BGRA8 decode (scaled cleanly on GPU by D3D12 `v.image` across Standard/Theater/PiP without reconnecting!), and non-blocking frame polling on the UI thread.
   - Audio playback (`waveOut`) copies PCM into C-owned ring buffers managed by a persistent audio helper, preventing any use-after-free on `WHDR_DONE`.
6. **Data Format & Path Compatibility (2.3.0 Parity):**
   - App data directory: `%LOCALAPPDATA%\com.world.sportsdesk` (exact Tauri 2.3.0 path!).
   - Secrets directory: `%LOCALAPPDATA%\SportsDesk\secrets\{pitchapi,kinoclient,kino}.dpapi` (exact 2.3.0 DPAPI path & UTF-16LE no-NUL hex format!).
   - First-run profile migration: imports `profile-mirror.json` -> `profile.json` via `std.sys.Fs.write_atomic`.
   - Backups: exact 2.3.0 `version: 2` `.sdbackup.json` (`{ app: "SportsDesk", version: 2, profile: { app: "SportsDesk", version: 1, exportedAt, settings }, historySqlite, historySha256 }`) + `version: 1` profile-only import support + single-step closed-DB vetted restore (zero triggers/views, row-only copy).
   - Path security in `ApiBridge`: checks `%2e`/`%2f`/`%5c`/`%25` **only before `?`** (preserving `season=2026%2F2027`).

---

## Alternatives Considered

1. **Pure Blood `pkg/http` + `pkg/tls` for production HTTPS (`Rejected by author`):** Blood `v0.0.25` marks `pkg/tls` unaudited pre-alpha and TLS 1.3-only without Windows proxy/VPN auto-detection or transparent gzip/deflate. `WinHttp` via `shareable service NetClient` gives audited Schannel TLS 1.2+1.3 and pure-Blood `NetClient.Stub` testing.
2. **Keeping WebView2 + React (`Rejected by author`):** Preserves Chromium RAM/startup overhead, npm toolchain, and dual-language contract duplication.
3. **Dual `ffmpeg.exe` + `ffplay.exe` processes (`Rejected after Goldfish review`):** Double HLS connections break single-stream tokens, desync A/V, and cannot adjust volume without restarting. Replaced by single-process Job-Object-managed `ffmpeg.exe` + internal `waveOut` mixer.
4. **`ui.app.Runner` over direct `ui.Window` + `ui.Scene` (`Rejected after Goldfish review`):** `Runner.with_window` cannot invoke `needs { ui.WindowHost }` calls like `sh.upload_external` or `sh.screenshot`. Direct `ui.Window` + `ui.Scene` gives full, idiomatic control with zero friction.
5. **6-package workspace (`Rejected after Goldfish review`):** Over-fragmented capability plumbing. Collapsed to 4 cohesive packages (`pkg/domain`, `pkg/win32`, `pkg/core`, `app`).

---

## Detailed Implementation Plan

### Stage 0 — Workspace & Assets
1. **`workspace.blood`** (Create): `Workspace { toolchain: "0.0.25", members: ["pkg/domain", "pkg/win32", "pkg/core", "app"] }` (no `grants` for direct deps).
2. **`app/assets/icon.ico`** (Copy from `src-tauri/icons/icon.ico`): Package-relative Windows PE icon inside `app/`.
3. **`docs/designs/sportsdesk-blood-rewrite.md`** (Update): This locked specification.

### Stage 1 — Pure Blood Domain Engine (`pkg/domain/`)
4. **`pkg/domain/package.blood`** (Create): `Package { name: "sportsdesk.domain", version: "3.0.0", caps: [] }`.
5. **`pkg/domain/competitions.blood`** (Create): 10 competitions (6 leagues + 4 cups), slugs, theme IDs, Russian names, lookup helpers.
6. **`pkg/domain/club_match.blood`** (Create): Complete port of `sportsContracts.json` (club normalization, 35 form words, 32 alias groups, women/youth exclusion, status classifier, kickoff fuzzy matcher).
7. **`pkg/domain/football.blood`** (Create): Football domain structs, JSON parsers (PitchAPI, LiveScore, ESPN, SportScore), standings calculator (full/home/away/form + UEFA/relegation zones), two-leg knockout bracket engine, 1–5 `InterestRating` calculator with spoiler-safe projection, player season aggregator, and 5/10-match form analyzer.
8. **`pkg/domain/f1.blood`** (Create): Complete port of `f1Contracts.json` (30 GP Russian titles + country codes), F1 team colors, Jolpica parsers, OpenF1 lap-pace outlier filter + tyre stints + pit stops, F1 reminder scheduler, and F1 live finish detector (`LIVE_GAP_MS = 20m`).
9. **`pkg/domain/planner.blood`** (Create): Today/Week/Plan timeline builder, overlap conflict detector (football 120m, F1 race 120m, quali/sprint/practice 60m), priority store, and RFC 5545 `.ics` generator (75-octet CRLF folding, UTC timestamps, `VALARM`, max 500 events).
10. **`pkg/domain/personal.blood`** (Create): `SpoilerStore` (7-day TTL), `DiaryStore` (500 cap, 190 KB, forward-version guard, filters, spoiler-safe stats, JSON export/import), `TacticsStore` (normalized pitch coords, drag/nudge, max 80 arrows, undo/reset, 20-scheme cap), `StartLightsGame` 5-light reaction state machine, and `PredictionsStore` (5 European leagues, kickoff lock, 3/1/0 settlement, 300 cap).
11. **`pkg/domain/policy.blood`** (Create): `NotificationPolicy` (global + per-team + quiet hours across midnight), `EventCenterItem`, `CatchUpSummary`, `SearchIndex` (Cyrillic `ё->е` folding + multi-entity search), `ProfileAllowlist` (strict 2.3.0 key parity + secret rejection), `ModulesConfig`, `AtmosphereConfig`, `OnboardingState`, pure-Blood PCM audio synthesizer (`synth_radio_beep`, `synth_goal_horn`, `synth_ambient`), and deterministic `DemoFixture` builder.
12. **`pkg/domain/domain_tests.blood`** (Create): Full test suite covering all `sportsContracts.json` (78 cases) and `f1Contracts.json` (11 cases) vectors plus interest rating, standings, bracket, planner conflicts, ICS folding, diary, tactics, Start Lights, predictions, quiet hours, Cyrillic search, profile allowlist, and PCM synth.

### Stage 2 — Audited C23 Windows Bridge (`pkg/win32/`)
13. **`pkg/win32/package.blood`** (Create): `Package { name: "sportsdesk.win32", version: "3.0.0", caps: [], test_caps: [.Env, .Fs], ffi: Ffi { symbols: ["sd_win32_*"], windows: Link { c_sources: ["win32_bridge.c"], c_flags: ["-std=c23", "-Wall", "-Wextra", "-Wshadow", "-Werror", "-DWIN32_LEAN_AND_MEAN", "-DNOMINMAX", "-DUNICODE", "-D_UNICODE"], libs: ["winhttp", "crypt32", "bcrypt", "shell32", "user32", "winmm", "comdlg32", "ole32"] } } }`.
14. **`pkg/win32/win32_bridge.c`** (Create): Thread-safe C23 Windows SDK bridge:
    - Opaque result-token store (`sd_win32_buf_len`, `sd_win32_buf_copy`, `sd_win32_buf_free`).
    - `sd_win32_http_request`: `InitOnceExecuteOnce` WinHTTP session, automatic proxy, TLS 1.2+1.3, gzip/deflate, disabled redirects, `GetTickCount64()` 20s deadline, CRLF header validation, 12 MiB cap.
    - `sd_win32_dpapi_protect` / `unprotect`: UTF-16LE (explicit len, no NUL, `MB_ERR_INVALID_CHARS`), hex ASCII, `SecureZeroMemory` + `LocalFree`.
    - `sd_win32_sha256`: Windows CNG `bcrypt.dll` SHA-256 hex digest.
    - `sd_win32_app_data_dir` (`%LOCALAPPDATA%\com.world.sportsdesk`) & `sd_win32_secrets_dir` (`%LOCALAPPDATA%\SportsDesk\secrets`).
    - `sd_win32_open_url` (`http://`/`https://` only), `sd_win32_file_dialog` (`OFN_NOCHANGEDIR`), `sd_win32_pick_folder` (`IFileOpenDialog` `FOS_PICKFOLDERS`).
    - Tray icon (`NOTIFYICONDATAW` + balloon toast + Show/Quit menu + `sd_win32_tray_poll_action()`).
    - Persistent `waveOut` PCM playback (`sd_win32_play_pcm` + `sd_win32_audio_shutdown`, C-owned heap copy freed safely).
    - Single-process Job-Object-managed `ffmpeg.exe` BGRA8 frame reader (`sd_win32_video_start`, `sd_win32_video_poll`, `sd_win32_video_stop`, `sd_win32_video_has_ffmpeg`, `CREATE_NO_WINDOW`, `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, `SearchPathW`, strict `http`/`https` validation).
15. **`pkg/win32/services.blood`** (Create): `shareable extern service Win32Sys`, `shareable service NetClient` (`.WinHttp` / `.Stub`), `shareable service SecretStore` (`.Dpapi` / `.Memory`), `shareable service DesktopHost` (`.Win32` / `.Memory`), `shareable service AudioOut` (`.WaveOut` / `.Silent`), `shareable service VideoHost` (`.Ffmpeg` / `.Stub`) — zero `std.Unsafe`.
16. **`pkg/win32/win32_tests.blood`** (Create): DPAPI round-trip + BOM/last-line compatibility, CNG SHA-256 known vectors, URL scheme allowlist, `NetClient.Stub`, `SecretStore.Memory`, `AudioOut.Silent`, `VideoHost.Stub`.

### Stage 3 — Storage, APIs, KinoPub & Unified Async I/O Actor (`pkg/core/`)
17. **`pkg/core/package.blood`** (Create): `Package { name: "sportsdesk.core", version: "3.0.0", caps: [.Clock, .Env, .Fs, .Stdio, .Scheduler], deps: [Dep { name: "bsqlite", source: .Blood, caps: [.Clock, .Fs, .Stdio] }, Dep { name: "sportsdesk.domain" }, Dep { name: "sportsdesk.win32", allow_ffi: true }] }`.
18. **`pkg/core/cache_db.blood`** (Create): Single-owner `CacheDb` (`cache.sqlite3`: `api_cache`, `event_center`, `sync_cursor`, `catchup_summary`, 0-byte `-shm` cleanup, clock sync, 24h stale fallback, 30d prune, 500-event trim).
19. **`pkg/core/history_db.blood`** (Create): Single-owner `HistoryDb` (`history.sqlite3` `user_version = 2`: `history_matches` + composite indexes, `offline_seasons` with 60-pkg / 2MB / pin protection, snapshot vetting rejecting triggers/views).
20. **`pkg/core/profile_backup.blood`** (Create): `profile.json` atomic persistence (`std.sys.Fs.write_atomic`), `profile-mirror.json` 2.3.0 migration, `appearance.txt`/`shortcut.json`/`tray-settings.json`, and exact 2.3.0 `version: 2` `.sdbackup.json` create/inspect/restore (CNG SHA-256, closed-DB snapshot, 7-file rotation, row-only vetted import).
21. **`pkg/core/bridge.blood`** (Create): `ApiBridge` (pre-`?` path security check allowing `%2F` in query, LiveScore strict grammar, per-source cache TTLs, OpenF1 500ms/30-rpm limiter, 5s force-refresh throttle, 24h stale fallback, sanitized `DiagnosticsSnapshot`).
22. **`pkg/core/loaders.blood`** (Create): High-level Football (PitchAPI + LiveScore/ESPN merge + SportScore standings/topscorers + history upsert), Formula 1 (Jolpica + OpenF1), and KinoPub OAuth2 Device Flow + `GET /v1/tv` channel loader.
23. **`pkg/core/io_actor.blood`** (Create): Unified background I/O & Poller actor owning `CacheDb` and `HistoryDb` exclusively, serving `IoCmd` requests (fetch competition, fetch match detail, fetch F1, watch match, KinoPub auth/channels, save profile, create/restore backup, export ICS, check updates) and periodic background ticks (football live diffing + spoiler masking + F1 reminders + F1 live finish podium + silent Catch-Up) over `Channel<IoCmd>` / `Channel<IoEvt>`.
24. **`pkg/core/core_tests.blood`** (Create): Comprehensive offline tests (`bsqlite.Database.open_memory_rw`, `TempDir`, `NetClient.Stub`, `SecretStore.Memory`) verifying DB v2 migration, H2H queries, stale cache 24h fallback, offline pin guard, `.sdbackup.json` `version: 2` round-trip + tamper/trigger rejection, pre-`?` path security (`season=2026%2F2027` allowed!), OpenF1 spacing, KinoPub OAuth2 flow, and poller goal/spoiler diffing.

### Stage 4 — Native Direct3D 12 Multi-Window UI (`app/`)
25. **`app/package.blood`** (Create): `Package { name: "sportsdesk.app", version: "3.0.0", entry: "sportsdesk.app.main", caps: [.Clock, .Env, .Fs, .Process, .Stdio, .Scheduler], windows: Windows { icon: "assets/icon.ico", product: "SportsDesk", description: "SportsDesk — Football, Formula 1 & Live TV", company: "World", copyright: "SportsDesk 3.0" }, deps: [Dep { name: "ui", source: .Blood, allow_ffi: true, allow_callbacks: ["blood_ui_live_relayout_cb"] }, Dep { name: "ui.tokens", source: .Blood }, Dep { name: "motion", source: .Blood }, Dep { name: "sportsdesk.domain" }, Dep { name: "sportsdesk.win32", allow_ffi: true }, Dep { name: "sportsdesk.core", caps: [.Clock, .Env, .Fs, .Stdio, .Scheduler] }] }`.
26. **`app/theme.blood`** (Create): Exact SportsDesk 2.3.0 Modern YouTube + Liquid Glass tokens (Dark + Light, all 8 tournament accents, F1 tyres, status colors, `FACE_TABULAR_MONO` numeric styles, layered card/pill/badge styles complementing `ui.kit`).
27. **`app/state.blood`** (Create): Strictly `Discard` `AppState`, `Route`, `Msg`, initialization from persisted profile + rich fallback fixture, and pure state reducers (`apply_msg`, `apply_io_evt`).
28. **`app/charts.blood`** (Create): Native `ui.canvas` + `v.tris` GPU charts (`draw_line_chart` layered per series, `draw_xg_chart`, `draw_momentum_chart`, `draw_points_progression`, `draw_stint_bars`).
29. **`app/pitch.blood`** (Create): Native `ui.canvas` football pitch shared across `MatchLineups`, `ShotMap`, and interactive `TacticsBoard` (player click/move/nudge, tactical arrows, bench swap, undo/reset, save/load).
30. **`app/celebrations.blood`** (Create): Native `v.tris` Goal Confetti + F1 Finish Champagne + Podium celebration banners.
31. **`app/views_shell.blood`** (Create): `NavRail`, `PageHeader` (`Ctrl+K` with `ui.Mods { cmd: true }`, Event Center badge, MiniWindow toggle, Ambient sound toggle, Settings, connection/stale pill), and persistent floating TV mini-PiP.
32. **`app/views_home_today.blood`** (Create): `HomeView` (Showcase Hero, 1–5 spoiler-safe Interest Meter, upcoming showcase cards, week track, F1 highlight) & `TodayView` (`Сегодня`, `Неделя`, `План` with conflict detector & `.ics` export).
33. **`app/views_football.blood`** (Create): `FootballView` (10-competition picker, `Матчи`, `Таблица`, `Сетка`, `Клубы`, `Игроки`) & `MatchDetailView` (`Обзор`, `Составы` pitch, `Статистика`, `Анализ`).
34. **`app/views_f1.blood`** (Create): `F1View` (`Обзор`, `Календарь` + `RaceWeekend`, `Таблица`, `Анализ`: `Сравнение`, `Гоночный темп`, `Сессия`).
35. **`app/views_watch.blood`** (Create): `WatchView` (KinoPub OAuth2 device card, channel browser, native D3D12 `ui.ExternalSlot` video surface, `fast`/`smooth`/`max` presets, volume, Theater `T`, PiP, external fallback).
36. **`app/views_my.blood`** (Create): `MyView` (`Избранное`, `Дневник` + filters/editor/import-export, `Игры`: Start Lights + Score Predictions, `Схемы`: interactive Tactical Board).
37. **`app/views_settings.blood`** (Create): 9-category `SettingsView`, 8-step `FirstRunWizard`, `GlobalSearch` (`Ctrl+K`), `EventCenterDrawer`, `CatchUpBanner`.
38. **`app/views_mini.blood`** (Create): 330×460 floating `MiniWindow` live scoreboard with favorites filter & click-to-open match in main window.
39. **`app/main.blood`** (Create): Direct `ui.Window` + `ui.Scene` multi-window runtime (`Main` + `Mini`), local `linear` resource ownership with `defer`, `IoActor` channel drain, `sh.upload_external` video upload, tray restore polling, global hotkey via `sh.register_hotkey`, and `--render-tour <out_dir>` real D3D12 offscreen PNG generator via `sh.screenshot`.
40. **`app/app_tests.blood`** (Create): Headless `ui.FakeShell` + `ui.OutlineText` UI tests across all 6 sections, competition theme switching, spoiler masking, diary CRUD, Start Lights, tactical board, `Ctrl+K` search, and settings.

### Stage 5 — `theo-playbooks` Audit, Visual Verification & Legacy Cleanup
41. **Build & Verify on Pure Blood Workspace:** `blood check`, `blood lint`, `blood test --all-reaching`, `blood build sportsdesk.app.main -o sportsdesk.exe`.
42. **Visual Verification:** Run `.\sportsdesk.exe --render-tour <out_dir>`, inspect EVERY rendered D3D12 PNG screenshot via `read_file`, fix any visual/clipping/contrast/layout defect, and perform a live Windows 11 launch smoke verification.
43. **`theo-playbooks` Audit:** Execute `#06` (kill slop), `#04`/`#02` (perf & allocations), `#09` (test value), and apply fixes.
44. **Clean Legacy Removal on `blood-rewrite`:** Once 100% green, remove legacy Tauri/React/Node/Rust files (`src/`, `src-tauri/`, `dev/`, `e2e/`, `public/`, `scripts/`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `playwright.config.ts`, `index.html`), update `README.md` and `.gitignore`, and re-run the full verification gate on the clean pure-Blood repository (`main` stays untouched at `e46e30e`).
