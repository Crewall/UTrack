# UTrack: local multiplayer minigames

Minigames for 5–15 colleagues, played on phones over the office network.
Everything runs on one office PC. No internet, no cloud, no install on the phones.

**Current stage: Phase 0, network test kit.** It measures whether the office network
is fast and stable enough for real-time games. See [ROADMAP.md](ROADMAP.md).

---

## Setup on the Windows PC (once)

1. **Install Node.js**: the LTS version from <https://nodejs.org> (22.18 or newer),
   or in a terminal: `winget install OpenJS.NodeJS.LTS`
2. **Get this folder onto the PC**: on GitHub, open the branch, then *Code → Download ZIP*, and unzip it.
   (Or `git clone`.)
3. **Allow phones through the firewall**: right-click `firewall-allow.bat` → *Run as administrator*.
   Alternatively, when Windows asks on the first start, allow Node.js on **all** networks.
   On a company-managed PC this may be blocked. Then IT has to allow inbound TCP port 8765.

## Start

Double-click **`start.bat`**. The first start installs dependencies (needs internet once).
After that, everything runs locally.

The window shows:

```
  Share this link with the phones (same Wi-Fi):
      http://192.168.x.x:8765
  Dashboard on this PC:      http://localhost:8765/dash
```

The dashboard opens automatically. Send the link to the others in your chat app.
On the phone, open the link, type a name and tap Join. That's all.

---

## Office test checklist

Before the test:
- [ ] The PC and the phones are on the **same network** (if phones use guest Wi-Fi and the PC is wired corporate, they likely cannot see each other)
- [ ] `start.bat` is running, the firewall is allowed
- [ ] Open the link on **your own phone first**. If the page doesn't load at all, it's the network or the firewall, not the app (see Troubleshooting).

The test:
1. Everyone opens the link and joins. They appear on the dashboard within a second or two.
2. **Everyone keeps the screen on and the page in front** during the test. Phones throttle background pages, and such results are marked *not valid*.
3. On the dashboard, pick **Full test (~2 min)** and press **Start test**. Phones vibrate when it starts.
4. When it finishes, every phone shows its own verdict and the dashboard shows the full table.
   The results are also saved to the `results` folder (JSON + CSV).
5. Worth repeating: in different rooms or floors, near/far from the access point, at a busy time (lunch).
   Optionally run **Stress test** once with everyone connected.

### What the test does

| Step | What happens | What it tells us |
|---|---|---|
| Idle ping (30 s) | 5 pings per second | Base latency. Phones in Wi-Fi power-save often look worse here than in the game steps |
| Game 30 Hz (40 s) | Server sends 30 game frames/s to each phone, each phone sends 30 inputs/s | Realistic load for most minigames |
| Game 60 Hz (40 s) | Same at 60/s | Fast action games (curve battle) |
| Stress (optional) | 60/s with 2 KB frames | Headroom: does the Wi-Fi cope with everyone at once? |

### Reading the results

| Column | Meaning | GOOD if |
|---|---|---|
| ping p50 / p95 / p99 / max | Round trip phone ↔ PC (ms) | p95 ≤ 40, p99 ≤ 80, max ≤ 300 |
| input p95 | Phone sends input → sees the server's frame acknowledging it | ≤ 60 ms |
| stalls | Share of frames that arrived >100 ms after the previous one (visible stutter) | ≤ 0.5% |
| jitter p99 | Timing variation the network added to frames | ≤ 30 ms |
| lost / disc. | Pings unanswered for 3 s+ / connection drops | 0 |

**OK** is still playable with some smoothing. **BAD** means real-time action games would suffer
(turn-based or slower games may still be fine). The *Notes* column says which limit failed.

The phone's moving dot (during game steps) is driven only by frames from the server.
If it jumps or turns red, you're seeing network stutter with your own eyes.

---

## Simulated players (bots)

`bots.bat 15` (or `npm run bots -- 15`) connects 15 fake players. Useful to see the dashboard
work and to load-test the server. Options: `--lag 30 --jitter 20` simulates a worse network,
and `--url http://192.168.x.x:8765` connects from another PC.
Bots running *on the server PC* only test the PC itself, not the Wi-Fi.

Measured in development: 20 bots on the stress test, all GOOD, server at ~8% CPU / 130 MB RAM.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Phone: page does not load at all | Not the same network, or the firewall blocks port 8765. Try opening the link on another PC in the office. |
| Several addresses printed | The PC has virtual or VPN adapters. The first link is the best guess. Try the others if it fails. |
| Port already in use | The server is already running in another window, or use `start.bat --port 8766`. |
| Phone result "not valid" | Screen turned off or another app was in front during the test. |
| High "server timer p95" in the dashboard | The PC's own timer is coarse (Windows can be ~16 ms). Not a network problem, and fixable later. |
| Dashboard from another device | Use the `/dash?key=…` link shown in the server window. |

## For developers

```
npm install          # all dependencies, incl. TypeScript
npm start            # server on :8765
npm test             # unit + integration tests (real server + bots)
npm run check        # type check
```

- `src/server`: HTTP + WebSocket server, ping/test runner (Node.js, TypeScript run directly by Node)
- `src/client`: phone page and dashboard (bundled on startup by esbuild)
- `src/shared`: protocol, statistics, verdict rules, measurement core shared by phones and bots
- `src/bots`: simulated clients
- `public`: HTML/CSS
