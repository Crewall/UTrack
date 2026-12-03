# UTrack: local multiplayer minigames

Minigames for 5–15 colleagues, played on phones over the office network.
Everything runs on one office PC. No internet, no cloud, no install on the phones.

**Status:** all roadmap phases are built and waiting for real-life testing. See [ROADMAP.md](ROADMAP.md).

| Game | What | Players |
|---|---|---|
| **Tangle** | Steer a line that leaves a trail; cut others off, slip through gaps. Square or round map, optional border jump. Phone = left/right controller, PC/TV = big screen. | 1–12 |
| **Sketch & guess** | One player draws a secret word, the others guess in an anonymous chat. | 2–16 |
| **Reflex** | Tap when the screen flashes. Fastest wins. | 1–16 |
| **Moles** | Real-life hidden roles around the office: tasks at printed spots, secret moles, meetings and votes on the phone. | 3–16 |
| *Sound check* | Tool: tests the "same room" sensor between phones. Not counted as play time. | any |

---

## Setup on the Windows PC (once)

1. **Install Node.js**: the LTS version from <https://nodejs.org> (22.18 or newer),
   or in a terminal: `winget install OpenJS.NodeJS.LTS`
2. **Get this folder onto the PC**: on GitHub, *Code → Download ZIP*, and unzip it (or `git clone`).
3. **Allow phones through the firewall**: right-click `firewall-allow.bat` → *Run as administrator*.
   Alternatively, when Windows asks on the first start, allow Node.js on **all** networks.
   On a company-managed PC this may be blocked. Then IT has to allow inbound TCP 8765 (and UDP 8766 for the app's auto-discovery).

## Start

Double-click **`start.bat`**. The first start installs dependencies (needs internet once).
After that, everything runs locally. The window shows the addresses, and the admin page opens:

```
  Phones open (same Wi-Fi):
      http://192.168.x.x:8765
  Admin page on this PC:     http://localhost:8765/admin
  Network test (phones):     http://192.168.x.x:8765/net
```

## Playing

1. Open `http://192.168.x.x:8765` on the phone (once: type your name. Bookmark it, or add it to the home screen).
2. Tap a game. You get a game link like `…/g/K7MQ`. Tap **Share link** and paste it into the chat.
3. Others tap the link → **Join game** (or **Watch**). Whoever created the game presses **Start**.
4. After a round: **Again** or **End game**. Scores add up across rounds.

- **Game settings:** whoever creates a game sees its settings in the waiting room (they start as the admin's defaults)
  and can change them before each round. They apply to that game only.
- **Tangle network stats** (game setting): phones show ping, late updates and how long your last press lasted, plus a
  10-second chart. The bars show the time between updates (red = late), the yellow line the ping, blue bands your own
  presses (their width is how long you held), and pink dots the ping of the press and release messages themselves,
  so you can see whether presses get held up.
- **Tangle steering timing** (game setting):
  - *By arrival* (classic): your line turns when your press reaches the PC, in whole update steps. Wi-Fi delays change
    how far a tap turns, and your line can hop sideways a little when you press.
  - *Exact* (default): your phone tells the PC the moment you pressed, a little ahead of time. The PC turns your line at
    exactly that moment, in fractions of an update, so a short tap turns a little and the phone's picture matches the
    PC's. If a message comes too late anyway, the PC catches up the missing turn and the phone fades the difference
    out. Network stats then also show *late inputs* and how far ahead the phone schedules (*ahead*).
    The others see your turns that much later.
- **Tangle soft start** (game setting in ms, default 60, 0 = off): turning builds up over the first part of each press (starting at a
  quarter of full speed), so quick taps make fine corrections while long holds turn almost as before.
- **Big screen:** open the game link on a PC or TV browser and choose **Watch**.
- **Dropped connection or locked screen:** the page reconnects by itself and puts you back into the running round.
- **Joining late:** you watch the current round and play from the next one.
- Open games are also listed on the start page, for anyone who missed the link.

## Sketch & guess

- Someone is picked to draw (secretly: nobody sees who). The drawer sees the word and gets pens, undo and clear.
- Everyone else types guesses into the shared chat below the drawing. Guesses are anonymous lines: no names.
- The drawer can't write, but taps good guesses to mark them **green and pin** them; tap again to unpin.
- Between two guesses each player waits *(number of players × 1 s)*; the host can change the factor.
- The round ends when someone types the exact word (upper/lower case doesn't matter) or after 2 minutes.
  The guesser and the drawer score; after the round everyone sees the word.
- The word list is a game setting: put in your own words, in any language.

## Microphone in the browser (optional HTTPS)

Phone browsers only allow the microphone on secure pages. The server therefore also runs on
**`https://<pc-address>:8443`** (shown on the admin page and in the server window). Typing it without `https://` also works: the port redirects. The certificate is made by
the PC itself, so the first time the phone warns *"Your connection is not private"*: tap **Advanced → Proceed**.
After that, Sound check and the witness detection in Moles work without the Android app.
On the HTTPS address the phone also stays awake by itself during a game. If the screen gets locked (power button), Android
stops the microphone for web pages; only the Android app could listen with the screen off.
Everything else works on the plain http address as before. Run `firewall-allow.bat` again once (it now also opens 8443).

## Running the server on an Android phone (Termux), not yet tested

The server is plain Node.js, so it should also run on an Android phone. This is handy with the phone's own
hotspot when there is no office PC.

1. Install **Termux** from F-Droid (the Play Store version is outdated).
2. In Termux: `pkg update && pkg install nodejs git`, then `git clone <this repository>` and `cd UTrack`.
3. `npm install --omit=dev`, then `termux-wake-lock` (keeps Android from pausing it) and `npm start`.
4. Share the address it prints. In Android settings, turn off battery optimisation for Termux,
   and keep the phone plugged in.

## Emergency exit

Every game has an **Emergency** button (top right; **Esc** on a PC). One tap and an everyday page is on screen.

1. On the start page, tap **Set an emergency page** and enter a work site (e.g. your mail, intranet or a report).
   It is stored on that phone only.
2. When you open the app, tap **Start**: the game moves to a new tab and your original tab loads the emergency
   page in the background, already loaded when you need it.
3. **Emergency** closes the game tab, so the emergency page is in front instantly.
   The others in that game see a short note at the top for 3 seconds ("Anna left (emergency)").
   - Quick games (Tangle, Reflex): you leave the game.
   - Long games (Moles): you only step out. Open the game link again to continue.

In the Android app the page is preloaded in a hidden view instead; the back gesture returns to the game.
If the browser blocks the new tab, allow pop-ups for the server address. Without a preloaded tab, the button shows a
blank page at once and then opens your emergency page.

## Moles setup (once)

1. Admin page → **Game settings → Moles**: list the task spots in your office (one per line) and the meeting point.
2. **Print cards →** prints one card per spot with a 4-letter code. Stick each card at its place.
3. Start Moles like any game (at least 3 players). Everyone looks at their role in private.
   - **Crew:** walk to your task spots and type the code you find there.
   - **Moles:** tag someone in person, then tap *Caught someone*, pick them, and they confirm on their phone.
     With the Android app on both phones, tapping the phones together (NFC) is enough.
   - **Caught?** Stay where you are and keep quiet until someone finds you and reports it.
   - **Meetings:** *Report / meeting* calls everyone to the meeting point. Discuss, then vote on the phone.
   - **With the Android app,** a caught player's phone gives a short high-pitched chirp; phones nearby
     that hear it warn their owner ("you heard something nearby").
   - The crew wins by finishing all tasks or voting out every mole. The moles win when they equal the crew, or when time runs out.

## Android app (optional)

Everything works in the phone browser. The app adds what browsers block on a plain-http
office page: **microphone** (for the "same room" sound sensor), **NFC** phone taps, and the screen staying awake.
The app is only a thin shell: the games themselves still come from the office PC, so they update instantly.

- **Getting the APK:** GitHub → *Actions* → *Android app* → latest run → download **utrack-apk**.
  Unzip it into the `apk` folder next to `start.bat` (`apk\utrack.apk` + `apk\version.json`).
- **Installing:** phones see *Get the Android app* at the bottom of the start page. Android asks
  once to allow installing from the browser ("unknown apps").
- **Finding the server:** the app finds the office PC by itself (UDP 8766). If not, type the address shown on the server PC.
- **Updates:** put a newer build into `apk`. Installed apps offer the update on their next start.
- Every build is signed with the same key (`android/utrack.keystore`), so updates install over the old version.

## Admin page

`http://localhost:8765/admin` on the server PC (from another device: the `/admin?key=…` link
printed in the server window).

- **Daily limit per person** (default 15 min, *soft*): `off` · `soft` (a reminder only) · `hard` (no new rounds after the limit). A warning comes 2 min before.
- **Game time** (default *off*): time windows and weekdays, again `off` / `soft` / `hard`.
- **Rules never cut a running round.** They apply when joining, starting, and before the next round.
- **Open games** can be ended from here.
- **Phones open:** the address to share, with a copy button.
- **Default game settings** for each game (the creator of a game can change them for that game):
  - Tangle: speed, turning radius, line thickness, gap frequency and length, updates per second, steering timing,
    soft start, network stats on the phones.
  - Reflex: flashes per round, points per place, false-start penalty, waiting times, tap window.
  - Moles: spots, meeting point, timings.

  Changes apply to games created afterwards.
- **Usage**: anonymous totals per day (players, minutes). There is deliberately no per-person view.

### What is stored, and why it can't be used against anyone

| Stored | Not stored |
|---|---|
| Seconds played per day per *anonymous device key* (an HMAC of a random token in the phone's browser) | Names, times of day, game results, sessions, IP addresses |
| Admin rules (`data/rules.json`) | Any per-person history or report |

- The usage file `data/usage.dat` is encrypted (AES-256-GCM) and deleted day by day after the retention period (default 7 days).
- Watching a game is not counted, only playing.
- Names exist only in memory while the server runs.
- `data/secret.key` and `data/admin.key` are generated on first start. Deleting the `data` folder resets everything.
- Clearing the browser's site data gives a phone a new anonymous key (and a fresh budget). This is accepted on purpose: the limits are a friendly agreement, not surveillance.

---

## Network test (Phase 0)

Measures whether the office network is fast enough for real-time games.

1. Phones open **`http://192.168.x.x:8765/net`**, type a name, and keep the screen on.
2. On the server PC, open the dashboard: `http://localhost:8765/dash` (also linked from the admin page).
3. Pick **Full test (~2 min)** → **Start test**. Each phone shows its verdict, and the dashboard shows the full table.
   Results are saved to the `results` folder (JSON + CSV).

| Step | What happens |
|---|---|
| Idle ping (30 s) | 5 pings/s. Base latency (phones in power-save often look worse here) |
| Game 30 Hz / 60 Hz (40 s each) | Game-like traffic both ways, like a real action game |
| Stress (optional) | 60/s with 2 KB frames. Does the Wi-Fi cope with everyone at once? |

**Keep Wi-Fi awake** (switch on the test page): idle phones put their Wi-Fi to sleep between
data, which adds up to ~100–300 ms to a single ping and gives a regular up-and-down pattern.
Switch it on to send a little traffic like a game does, and watch the ping drop. Games keep the
Wi-Fi awake by themselves while you play.

**GOOD** means ping p95 ≤ 40 ms, p99 ≤ 80 ms, no spike over 300 ms, input delay p95 ≤ 60 ms,
≤ 0.5% stalled frames. **OK** is playable with smoothing. **BAD** means real-time action games would suffer.
`bots.bat 15` adds simulated clients (`--lag 30 --jitter 20` simulates a worse network).

## Sound check (calibrating the "same room" sensor)

Start **Sound check** like a game with a few phones that have the Android app.
Tap **Enable microphone**, then **Chirp from this phone**: the list shows who heard it and how loud (dB).
Try the same room, the next room and the corridor. Detection needs a level of about 12 dB or more.
On the plain http address phone browsers can chirp but not listen; use the HTTPS address (above) or the app.
Each result lists every phone: heard (with level), did not hear, or why it could not listen.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Phone: page does not load at all | Not the same network, or the firewall blocks port 8765 |
| Several addresses printed | Virtual or VPN adapters. The first link is the best guess |
| Port already in use | Server already running, or use `start.bat --port 8766` |
| "Opened in another tab" | The same phone opened the app twice. Use one tab |
| Network test result "not valid" | Screen turned off or another app was in front |
| App says "not found automatically" | UDP 8766 blocked: run `firewall-allow.bat` again, or type the address |
| Nobody hears chirps | Media volume up? Phone cases and pockets muffle it; check the levels in Sound check |

## For developers

```
npm install          # all dependencies, incl. TypeScript
npm start            # server on :8765
npm test             # unit + integration tests
npm run check        # type check

cd android && ./gradlew testDebugUnitTest assembleRelease   # Android app (needs the Android SDK)
```

| Folder | What |
|---|---|
| `src/server` | HTTP + WebSocket server. `play/`: sessions, users, rules, usage store. `hub.ts`/`runner.ts`: network test |
| `src/client` | Browser code: `app.ts` (phones), `admin.ts`, `probe.ts` + `dash.ts` (network test) |
| `src/games` | Minigame plugins: `types.ts` is the API; `reflex/` is the simplest example |
| `android` | The Android shell app (Java, no extra libraries). `Bridge.java` is what the web app calls |
| `src/shared` | Protocols, rules logic, statistics: shared by server and browser |
| `public` | HTML + CSS |

**Adding a minigame:** create `src/games/<id>/server.ts` (implements `GameServer`) and `client.ts`
(a `ViewFactory`), then register them in `src/games/registry.ts` and `src/client/games.ts`.
Games only see `GameContext` (players, send/broadcast, timers, `endRound`) and `ViewContext`.
Sessions, links, reconnects, scores and time limits are handled by the frame.
Project rules for contributors (and Claude) are in [CLAUDE.md](CLAUDE.md).
