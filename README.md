# UTrack: local multiplayer minigames

Minigames for 5–15 colleagues, played on phones over the office network.
Everything runs on one office PC. No internet, no cloud, no install on the phones.

**Status:** the frame is ready (game links, spectators, reconnects, admin rules,
privacy-first play-time limits) with one sample game, **Reflex**. The network test kit is
included. See [ROADMAP.md](ROADMAP.md).

---

## Setup on the Windows PC (once)

1. **Install Node.js**: the LTS version from <https://nodejs.org> (22.18 or newer),
   or in a terminal: `winget install OpenJS.NodeJS.LTS`
2. **Get this folder onto the PC**: on GitHub, *Code → Download ZIP*, and unzip it (or `git clone`).
3. **Allow phones through the firewall**: right-click `firewall-allow.bat` → *Run as administrator*.
   Alternatively, when Windows asks on the first start, allow Node.js on **all** networks.
   On a company-managed PC this may be blocked. Then IT has to allow inbound TCP port 8765.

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

- **Big screen:** open the game link on a PC or TV browser and choose **Watch**.
- **Dropped connection or locked screen:** the page reconnects by itself and puts you back into the running round.
- **Joining late:** you watch the current round and play from the next one.
- Open games are also listed on the start page, for anyone who missed the link.

## Admin page

`http://localhost:8765/admin` on the server PC (from another device: the `/admin?key=…` link
printed in the server window).

- **Daily limit per person** (default 15 min, *soft*): `off` · `soft` (a reminder only) · `hard` (no new rounds after the limit). A warning comes 2 min before.
- **Game time** (default *off*): time windows and weekdays, again `off` / `soft` / `hard`.
- **Rules never cut a running round.** They apply when joining, starting, and before the next round.
- **Open games** can be ended from here.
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

**GOOD** means ping p95 ≤ 40 ms, p99 ≤ 80 ms, no spike over 300 ms, input delay p95 ≤ 60 ms,
≤ 0.5% stalled frames. **OK** is playable with smoothing. **BAD** means real-time action games would suffer.
`bots.bat 15` adds simulated clients (`--lag 30 --jitter 20` simulates a worse network).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Phone: page does not load at all | Not the same network, or the firewall blocks port 8765 |
| Several addresses printed | Virtual or VPN adapters. The first link is the best guess |
| Port already in use | Server already running, or use `start.bat --port 8766` |
| "Opened in another tab" | The same phone opened the app twice. Use one tab |
| Network test result "not valid" | Screen turned off or another app was in front |

## For developers

```
npm install          # all dependencies, incl. TypeScript
npm start            # server on :8765
npm test             # unit + integration tests
npm run check        # type check
```

| Folder | What |
|---|---|
| `src/server` | HTTP + WebSocket server. `play/`: sessions, users, rules, usage store. `hub.ts`/`runner.ts`: network test |
| `src/client` | Browser code: `app.ts` (phones), `admin.ts`, `probe.ts` + `dash.ts` (network test) |
| `src/games` | Minigame plugins: `types.ts` is the API, `reflex/` is the example |
| `src/shared` | Protocols, rules logic, statistics: shared by server and browser |
| `public` | HTML + CSS |

**Adding a minigame:** create `src/games/<id>/server.ts` (implements `GameServer`) and `client.ts`
(a `ViewFactory`), then register them in `src/games/registry.ts` and `src/client/games.ts`.
Games only see `GameContext` (players, send/broadcast, timers, `endRound`) and `ViewContext`.
Sessions, links, reconnects, scores and time limits are handled by the frame.
Project rules for contributors (and Claude) are in [CLAUDE.md](CLAUDE.md).
