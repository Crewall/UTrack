# Roadmap — local multiplayer minigames

**Goal:** a few minutes of fun daily for 5–15 colleagues, strictly on the local network.

## Architecture (agreed so far)

```
[ Dedicated office PC ]  Node.js + TypeScript server
   - authoritative game loop, rules, time tracking
   - serves the web client itself (no internet needed)
        ↕ WebSocket over LAN
[ Phones ]     web client in the browser → later wrapped as an APK
[ PC browser ] spectator / shared-screen view + admin panel
```

- **Minimalistic**: no lobby, no big menus. Starting a game = a link shared in the chat app
- Joining: open the link (e.g. `http://192.168.x.x:8765`), type a name once, play
- Android-first, but the web client also works on iPhones
- No cloud, no internet dependency, at runtime or for updates

---

## Phase 0 — Network test kit  ✅ *built, waiting for the office test*
Answers the question "is the network suitable?" with real numbers.
- [x] Minimal server + join page (nickname, connect, auto-reconnect)
- [x] Latency probe: RTT, jitter, p50/p95/p99, spike counter, live graph per device
- [x] Game-traffic simulation: send/receive at 30 / 60 Hz, as a real game would
- [x] Simulated bots, to stress-test 15+ clients (optional artificial lag/jitter)
- [x] Dashboard on the PC: all devices at once, export results (JSON/CSV, also auto-saved)
- [x] Verdict per device and overall: GOOD / OK / BAD with reasons
- [x] Windows: start.bat, firewall-allow.bat, test checklist in the README
- [ ] **Run the test in the office** → decide on tick rate and smoothing for Phase 3

## Phase 1 — Core frame
- [ ] Identity: nickname + device token (no passwords) — *basics exist in Phase 0*
- [ ] Game sessions by link: whoever starts a game gets a link to paste into the chat; no lobby screen
- [ ] Reconnect handling (Wi-Fi drops, screen lock) — rejoin the running game seamlessly
- [ ] Spectator mode (PC browser = shared screen)
- [ ] Minigame plugin API (`onJoin / onInput / tick / render`) — new games plug in
- [ ] Admin panel (local, password-protected)

## Phase 2 — Rules & time tracking (privacy first)
- [ ] Admin-defined rules: daily cap, allowed time windows, soft (warning) / hard (blocked) mode
- [ ] A round in progress is never cut off
- [ ] Data minimisation: keep only per-user daily totals, no session timelines
- [ ] Encrypted at rest, automatic deletion (e.g. rolling 7 days, configurable)
- [ ] No per-person history view for anyone — only the limits are enforced

## Phase 3 — First game: curve battle
- [ ] Our own take on the "curvy snake with gaps" genre (own name and look)
- [ ] Phone = left/right controller, PC = big screen (optional per-phone view)
- [ ] Client-side smoothing, ping shown on screen

## Phase 4 — Android app (APK) + local updates
- [ ] Thin APK shell around the same web client (Capacitor)
- [ ] The office PC serves the newest APK; the app checks the version and offers an update — fully local
- [ ] Unlocks: keep screen awake, vibration, microphone, optional NFC

## Phase 5 — Closeness detection *(optional)*
- [ ] Ultrasound chirp prototype: "same room?" detection
- [ ] Witness detection: who else heard the chirp at the moment of a "kill"
- [ ] NFC tap as a bonus, on phones that support it

## Phase 6 — Real-life social deduction game
- [ ] Roles, tasks at physical spots, meetings / voting on the phone
- [ ] Uses the Phase 5 sensors if available, manual fallbacks otherwise

---

## Open decisions
| Topic | Options | When |
|---|---|---|
| Same network for phones + PC | assumed yes, until the test proves otherwise | Phase 0 test |
| PC operating system | **Windows** (decided) | ✅ |
| Lobby | **none**, game = shared link (decided) | ✅ |
| HTTPS (needed later for the mic, wake lock) | APK shell (preferred, avoids it) / self-signed certificate | Phase 4 |
