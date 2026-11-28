# Roadmap — local multiplayer minigames

**Goal:** a few minutes of fun daily for 5–15 colleagues, strictly on the local network.

## Architecture (agreed so far)

```
[ Dedicated office PC ]  Node.js + TypeScript server
   - authoritative game loop, lobby, rules, time tracking
   - serves the web client itself (no internet needed)
        ↕ WebSocket over LAN
[ Phones ]     web client in the browser → later wrapped as an APK
[ PC browser ] spectator / shared-screen view + admin panel
```

- Joining: a link (pasted into a chat app) or a QR code, e.g. `http://192.168.x.x:8080`
- Android-first, but the web client also works on iPhones
- No cloud, no internet dependency, at runtime or for updates

---

## Phase 0 — Network test kit  *(build now, before the office test)*
Answers the question "is the network suitable?" with real numbers.
- [ ] Minimal server + join page (nickname, connect)
- [ ] Latency probe: RTT, jitter, p50/p95/p99, spike counter, live graph per device
- [ ] Game-traffic simulation: send/receive at 30 / 60 Hz, as a real game would
- [ ] Simulated bots, to stress-test 15+ clients from a single PC
- [ ] Dashboard on the PC: all devices at once, export results (JSON/CSV)
- [ ] Pass/fail verdict, e.g. p95 RTT < 50 ms, no stalls > 200 ms
- [ ] Test checklist: guest vs. corporate Wi-Fi, PC firewall rule, many phones at once

## Phase 1 — Core frame
- [ ] Identity: nickname + device token (no passwords)
- [ ] Lobby / rooms, ready-up, host controls
- [ ] Reconnect handling (Wi-Fi drops, screen lock)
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
| Which Wi-Fi do phones + PC share? | guest / corporate (they must be on the same one) | Phase 0 test |
| PC operating system | Windows / Linux (affects the start script + firewall) | before Phase 0 test |
| HTTPS (needed later for the mic, wake lock) | APK shell (preferred, avoids it) / self-signed certificate | Phase 4 |
