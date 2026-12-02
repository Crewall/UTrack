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
- [x] First office test: ping fine, idle pings show a regular "beat" (phone Wi-Fi power saving)
- [x] Random ping spacing (no beat artefacts) and a "Keep Wi-Fi awake" switch to compare
- [ ] Run the Full test with several phones → choose updates per second for Tangle

## Phase 1 — Core frame  ✅ *built, needs RL testing*
- [x] Identity: nickname + random device token (no passwords, no accounts)
- [x] Game sessions by link (`/g/K7MQ`): create → share link in chat → others Join / Watch; no lobby screen
- [x] Small "open games" list on the start page, for anyone who missed the link
- [x] Host starts rounds (Again / End game); scores add up across rounds; host passes on if the host leaves
- [x] Reconnect handling: page reconnects by itself and returns into the running round (state snapshot)
- [x] Spectator mode: any browser (PC / TV) can watch; late joiners watch until the next round
- [x] Minigame plugin API (`GameServer` / `GameContext` on the server, `ViewFactory` in the browser)
- [x] Sample game **Reflex** (latency-fair: reaction time measured on the phone); admin settings for flashes, points, penalty, timings
- [x] A crashing game only cancels its round, never the server
- [x] Admin page (`/admin`, key-protected from other devices): phone address to copy, open games, rules, anonymous usage
- [x] Game settings per game: admin sets defaults, the creator changes them in the waiting room (between rounds)
- [x] Emergency exit in every game: preloaded emergency page (browser: original tab; app: hidden view), instant switch;
      quick games are left, long games only stepped out of
- [x] Personal result lines (only the player sees them), e.g. Reflex: own times per flash; everyone sees all averages

## Phase 2 — Rules & time tracking (privacy first)  ✅ *built, needs RL testing*
- [x] Admin-defined rules: daily cap (default 15 min, soft), game-time windows + weekdays (default off), off/soft/hard each
- [x] Warnings before the cap; a round in progress is never cut off (limits apply at join / start / next round)
- [x] Data minimisation: only seconds played per day per pseudonymous key; no names, times, results
- [x] Encrypted at rest (AES-256-GCM), automatic deletion after the retention period (default 7 days, 1–30)
- [x] No per-person view for anyone: the admin sees daily aggregates only, players see their own usage
- [ ] Tune the defaults after RL testing (cap, windows, warnings)

## Phase 3 — First game: Tangle (curve battle)  ✅ *built, needs RL testing*
- [x] Our own take on the "curvy line with gaps" genre: **Tangle** (own name and look)
- [x] Server-authoritative simulation, 30 Hz ticks, order-independent collision grid, random trail gaps
- [x] Phone = left/right controller (hold left/right half), PC/TV = big screen; arrow keys on a PC
- [x] Client-side smoothing (interpolated between ticks), ping shown in the header
- [x] Admin settings: speed, turning radius, line thickness, gap frequency and length, updates per second
- [x] After the first test (input lag, line stopping on each press): own line predicted on the phone (steering is instant),
      all lines keep moving between late updates, phones resend steering 20×/s to keep Wi-Fi awake
- [x] Optional on-screen network stats (ping, late updates, worst gap) for testing
- [x] Map choice: square or circle; optional border jump (square: opposite edge; circle: opposite point, same direction)
- [x] Jump-back guard: a head never moves backwards for a frame when an update arrives late (the smoothing attempt was reverted)
- [x] Steering timing setting: *exact* (inputs carry their moment, server applies them in fractions of a tick,
      late ones are caught up; phone prediction matches the server, corrections fade out) vs classic *by arrival*
- [x] Soft start setting: turning builds up over the first ms of a press (finer taps)
- [x] Network chart: press length bands, ping of press messages, late inputs and how far ahead inputs are scheduled
- [x] Exact timing felt right in a first single-phone test: it is now the default (with a 60 ms soft start,
      speed 140, a gap every 2 s of 50 units, network stats on)
- [ ] Try exact timing with several players
- [ ] Check in the office that the stall on each press is gone; then choose 30 or 60 updates per second
- [ ] Later: big map with a camera that follows your own line (until near the border)

## More games
- [x] **Sketch & guess**: anonymous drawer and guesses, drawer pins guesses (green), guess cooldown (players × s), exact word or time limit
- [x] Sketch & guess layout: chat 2/3 + pinned 1/3, 11 colours, tools in two rows, page shrinks above the keyboard
- [ ] Next ideas: office quiz, fake answer, memory chain, phone-to-phone air hockey, hot potato, hide and seek by sound

## Phase 4 — Android app (APK) + local updates  ✅ *built and compiled, needs testing on real phones*
- [x] Thin native shell (plain Java WebView, no extra libraries): all game code still comes from the office PC
- [x] Finds the server by itself (UDP broadcast on 8766), or by typed address; opens shared game links
- [x] The office PC serves the newest APK (`apk/` folder); the app checks the version and offers the update. Fully local
- [x] Unlocks: screen stays awake, vibration, microphone (sound sensor), NFC phone taps
- [x] Build: GitHub Actions workflow (unit tests + lint + signed APK); the same key signs every build
- [ ] Install on a few real phones; check the microphone and NFC across different models

## Phase 5 — Closeness detection  ✅ *built, needs calibration in the office*
- [x] Near-ultrasound chirp (17.75–20 kHz) with a Goertzel tone detector (same logic in TypeScript and Java, both tested)
- [x] Server chirp service for games: who heard it / who did not / who can't listen
- [x] **Sound check** tool to measure levels in real rooms (not counted as play time)
- [x] NFC phone-to-phone tap (Android app: tag emulation + reader mode while a game asks for it)
- [x] Optional HTTPS on port 8443 (self-made certificate): phone browsers can use the microphone without the app
- [x] Screen stays awake during games on HTTPS (the microphone stops when a phone locks)
- [ ] Optional: Android app listening with the screen off (foreground service)
- [x] Sound check: always plays the chirp; every phone listed as heard / not heard / why it could not listen
- [ ] Tune the detection threshold (12 dB) from Sound check results in the real building

## Phase 6 — Real-life social deduction game: Moles  ✅ *built, needs RL testing*
- [x] Roles (about 1 mole per 5 players), tasks at physical spots via printed 4-letter codes
- [x] Catch = tag in person + victim confirms (or NFC tap); caught phone chirps, nearby players become witnesses
- [x] Report / emergency meetings, voting on the phone, optional role reveal, time limit
- [x] Admin-editable game settings (spots, meeting point, timings) and printable spot cards
- [ ] Balance after the first games (cooldown, meeting length, tasks per player)
- [ ] Rename the game (new name to be chosen)

### Moles: ideas under discussion (nothing built yet)
Proposals from the brainstorm; decide after the first real game.
- **Chat during meetings:** players are usually together at the meeting point, but a meeting chat helps when the office must stay quiet or someone is late.
  Proposal: chat only during meetings, with names, and ghosts can't write. Votes stay as they are (one per living player, skip possible).
- **Catching by sound:** the mole **picks the victim first**, then the mole's phone chirps. The catch counts only if *that* phone heard it (above the threshold).
  - "Loudest wins" is not reliable: a phone in a pocket hears less than one on a table.
  - Other phones that heard the chirp become witnesses.
  - If the chosen phone can't listen (plain browser, mic blocked), the mole sees that right away and the game falls back to "victim confirms".
- **Attempt cooldown:** every catch attempt, also a failed one, starts a short cooldown (proposal: 15 s; after a success the normal 45 s), so people nearby have time to react.
- **Delayed news:** the victim learns at once (vibration, and the phone shows "out"). Everyone else gets "someone was caught" only after a set delay (proposal: 60 s, a setting), with no place or name, so the news isn't linked to who was standing nearby.
- **Who is playing (5–10 of ~80 people, two floors):** no wristbands or other visible markers. They would mark players for colleagues who aren't playing and change the mood.
  Proposal: an always-visible player list in the app (names; optionally a small photo, see below).
  - Out players turn grey, but *when* is a setting: immediately / after the delay above / only at the next meeting. Immediate greying would give away too much too early.
- **Photos:** the intranet ID photos would make the list easy to recognise. They are other people's personal data, though, so: only for players who opt in, loaded live from the local intranet page, never stored, shown only to the players of that game.
  A simpler alternative is a selfie each player takes in the app (needs the HTTPS address for the camera). Open question: is using intranet photos acceptable in the company?

---

## Open decisions
| Topic | Options | When |
|---|---|---|
| Same network for phones + PC | assumed yes, until the test proves otherwise | Phase 0 test |
| PC operating system | **Windows** (decided) | ✅ |
| Lobby | **none**, game = shared link (decided) | ✅ |
| Default play-time rules | 15 min/day soft, game-time windows off (assumed) | after RL testing |
| HTTPS (needed later for the mic, wake lock) | **APK shell** (decided: avoids certificates) | ✅ |
