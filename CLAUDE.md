# CLAUDE.md: project rules

Local-network multiplayer minigames for 5–15 office colleagues. One Windows PC runs the
server, phones play in the browser. See `README.md` (usage) and `ROADMAP.md` (phases).

## Workflow

- **Every finished coding batch ends with a pull request** against `main`.
  Opening the PR is the last step of the batch. Don't subscribe to it, watch it, merge it,
  or act on its reviews or CI on your own. The user checks the PR and handles the outcome.
  Act on it only when the user asks in the conversation.
- Before the PR: `npm run check` (types) and `npm test` must pass. Exercise UI changes in a
  real browser (Playwright, phone viewport) before calling them done.
- Keep `ROADMAP.md` checkboxes in sync with what was actually built.
- The owner has general coding knowledge only. Explain decisions in plain words, and keep
  setup steps doable by double-clicking a `.bat` file.

## Hard constraints

- **Strictly local.** No cloud services, CDNs, external fonts, analytics or telemetry.
  At runtime, the server and the clients must work without internet.
- **Minimal UI.** No lobby screens, no big menus. A game starts by sharing a link in a chat app.
  Phone-first (thumb-sized controls, one column, readable at arm's length).
- **Privacy first** for usage tracking:
  - Persist only per-day totals per *pseudonymous* key (HMAC of the device token).
    Never persist names, session timelines, timestamps of play, IPs or results tied to people.
  - Usage data is encrypted at rest (AES-256-GCM) and deleted after the retention period.
  - The admin sees aggregates only, never a per-person list. A player sees only their own usage.
  - Do not add features that would let anyone monitor or reprimand individuals.
- **Rules never cut a running round.** Limits apply at the next join, start or round.
- Target **Windows** for the server PC. Scripts are `.bat` with CRLF line endings
  (`.gitattributes` handles it). Paths must use `path.join`, never hard-coded separators.

## Code conventions

- TypeScript everywhere, run directly by Node (≥ 22.18 type stripping). Hence
  **erasable syntax only**: no `enum`, no `namespace`, no constructor parameter properties.
  Imports use explicit `.ts` extensions and `import type` for types.
- Browser code lives in `src/client` and `src/games/*/client.ts`. It is bundled by esbuild
  when the server starts (no separate build step). Shared code goes in `src/shared`.
- Dependencies: keep them minimal (currently `ws`, `esbuild`). Pin exact versions.
- Games that use sensors must work without them (manual fallback): most phones run the plain browser.
- Game settings: declare `meta.settings`; read them only from `ctx.settings` (per game session, the host can change them).
  Mark long games with `meta.long` (the emergency exit then only steps out instead of leaving).
- New minigames are plugins: `src/games/<id>/server.ts` + `client.ts`, registered in
  `src/games/registry.ts` (server) and `src/client/games.ts` (client). Games never touch
  sessions, usage or rules directly. They only use the `GameContext` / `ViewContext` APIs.
- Browser features that need HTTPS (`crypto.randomUUID`, clipboard API, Web Share, wake lock,
  sensors, microphone) are unavailable on the plain-http LAN page (the optional HTTPS address on 8443 has them).
  Always have a fallback.
- Never put model names or identifiers in code, comments, commits or PR texts.

## Android app (`android/`)

- Plain Java, platform APIs only (no AndroidX, no Kotlin): keep it a thin shell. Game logic stays in the web app.
- `Bridge.java` (window.UTrackNative) and `src/client/sense.ts` + `src/client/escape.ts` are one contract: change both sides together.
- `ToneDetector.java` is a port of `ToneDetector` in `src/shared/sense.ts`: same block size, reference
  offsets and thresholds. Keep the tests on both sides in sync (`test/sense.test.ts`, `ToneDetectorTest.java`).
- Every build must be signed with `android/utrack.keystore`, or installed apps refuse the update.
- Build: `cd android && ./gradlew testDebugUnitTest assembleRelease lintRelease` (needs the Android SDK;
  CI does it in `.github/workflows/android.yml`).

## Commands

```
npm start        # server on :8765 (start.bat on Windows)
npm test         # unit + integration tests
npm run check    # type check
npm run bots -- 10   # simulated network-test clients
```
