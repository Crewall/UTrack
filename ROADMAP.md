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

## Phase 1 — Core frame  ✅ *built, needs RL testing*
- [x] Identity: nickname + random device token (no passwords, no accounts)
- [x] Game sessions by link (`/g/K7MQ`): create → share link in chat → others Join / Watch; no lobby screen
- [x] Small "open games" list on the start page, for anyone who missed the link
- [x] Host starts rounds (Again / End game); scores add up across rounds; host passes on if the host leaves
- [x] Reconnect handling: page reconnects by itself and returns into the running round (state snapshot)
- [x] Spectator mode: any browser (PC / TV) can watch; late joiners watch until the next round
- [x] Minigame plugin API (`GameServer` / `GameContext` on the server, `ViewFactory` in the browser)
- [x] Sample game **Reflex** (latency-fair: reaction time measured on the phone)
- [x] A crashing game only cancels its round, never the server
- [x] Admin page (`/admin`, key-protected from other devices): open games, rules, anonymous usage

## Phase 2 — Rules & time tracking (privacy first)  ✅ *built, needs RL testing*
- [x] Admin-defined rules: daily cap (default 15 min, soft), game-time windows + weekdays (default off), off/soft/hard each
- [x] Warnings before the cap; a round in progress is never cut off (limits apply at join / start / next round)
- [x] Data minimisation: only seconds played per day per pseudonymous key; no names, times, results
- [x] Encrypted at rest (AES-256-GCM), automatic deletion after the retention period (default 7 days, 1–30)
- [x] No per-person view for anyone: the admin sees daily aggregates only, players see their own usage
- [ ] Tune the defaults after RL testing (cap, windows, warnings)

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
| Default play-time rules | 15 min/day soft, game-time windows off (assumed) | after RL testing |
| HTTPS (needed later for the mic, wake lock) | APK shell (preferred, avoids it) / self-signed certificate | Phase 4 |
