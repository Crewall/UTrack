// A manually driven GameContext: no real timers, deterministic random, records messages.

import type { GameContext, PlayerInfo, RoundResult, SettingValues } from '../../src/games/types.ts';
import { NO_CAPS, type ChirpResult, type SenseCaps } from '../../src/shared/sense.ts';

export function fakeCtx(players: PlayerInfo[], seed = 1, settings: SettingValues = {}) {
  let now = 0;
  let s = seed;
  const timers: { at: number; fn: () => void; every?: number }[] = [];
  const sent: { to: string | null; msg: any }[] = [];
  const connected = new Set(players.map((p) => p.id));
  let result: RoundResult | null = null;
  const caps = new Map<string, SenseCaps>();
  /** Test decides what each chirp returns. */
  let chirpAnswer: (emitter: string, listeners: string[]) => ChirpResult = (_e, ls) =>
    ({ freq: 18500, emitted: true, heard: [], notHeard: [], unknown: ls, why: {}, levels: {} });
  const chirps: { emitter: string; listeners: string[] }[] = [];
  const ctx: GameContext = {
    players,
    isConnected: (id) => connected.has(id),
    send: (to, msg) => sent.push({ to, msg }),
    broadcast: (msg) => sent.push({ to: null, msg }),
    setTimeout: (fn, ms) => void timers.push({ at: now + ms, fn }),
    setInterval: (fn, ms) => void timers.push({ at: now + ms, fn, every: ms }),
    now: () => now,
    random: () => {
      s = (s * 16807) % 2147483647; // small deterministic PRNG
      return (s - 1) / 2147483646;
    },
    endRound: (r) => {
      result = r;
      timers.length = 0;
    },
    settings,
    stableCode: (label) => `C${label.length}${label[0] ?? ''}`.toUpperCase().slice(0, 4).padEnd(4, 'X'),
    sense: {
      caps: (id) => caps.get(id) ?? NO_CAPS,
      chirp: (emitter, listenerIds) => {
        const ls = listenerIds ?? players.map((p) => p.id).filter((id) => id !== emitter);
        chirps.push({ emitter, listeners: ls });
        return Promise.resolve(chirpAnswer(emitter, ls));
      },
    },
  };
  /** Advance the clock, running due timers in order. */
  const advance = (ms: number) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      now = t.at;
      if (t.every) t.at += t.every;
      else timers.shift();
      t.fn();
    }
    now = end;
  };
  return {
    ctx,
    sent,
    connected,
    advance,
    result: () => result,
    caps,
    chirps,
    onChirp: (fn: typeof chirpAnswer) => (chirpAnswer = fn),
    msgs: (type: string, to?: string) => sent.filter((x) => x.msg?.t === type && (to === undefined || x.to === to || x.to === null)).map((x) => x.msg),
    time: () => now,
  };
}
