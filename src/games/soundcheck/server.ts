// Sound check: a tool for testing proximity detection in the real office.
// Anyone taps "Chirp"; everyone else's phone listens and reports what it heard.

import type { ChirpResult, SenseCaps } from '../../shared/sense.ts';
import type { GameContext, GameRound, GameServer } from '../types.ts';

export interface CheckEntry extends ChirpResult {
  from: string;
}

export interface SoundSnapshot {
  caps: Record<string, SenseCaps>;
  log: CheckEntry[];
  busy: string | null;
}

export type SoundMsg = { t: 'busy'; from: string } | { t: 'entry'; entry: CheckEntry };
export type SoundInput = { t: 'chirp' } | { t: 'done' };

class SoundRound implements GameRound {
  private readonly ctx: GameContext;
  private readonly log: CheckEntry[] = [];
  private busy: string | null = null;

  constructor(ctx: GameContext) {
    this.ctx = ctx;
  }

  onInput(id: string, data: unknown): void {
    const d = data as SoundInput;
    if (d?.t === 'done') {
      this.ctx.endRound({ ranking: [], summary: 'Sound check finished.' });
      return;
    }
    if (d?.t !== 'chirp' || this.busy) return;
    this.busy = id;
    this.ctx.broadcast({ t: 'busy', from: id } satisfies SoundMsg);
    const listeners = this.ctx.players.map((p) => p.id).filter((p) => p !== id);
    void this.ctx.sense.chirp(id, listeners).then((r) => {
      this.busy = null;
      const entry = { from: id, ...r };
      this.log.unshift(entry);
      this.log.length = Math.min(this.log.length, 12);
      this.ctx.broadcast({ t: 'entry', entry } satisfies SoundMsg);
    });
  }

  snapshot(): SoundSnapshot {
    const caps: Record<string, SenseCaps> = {};
    for (const p of this.ctx.players) caps[p.id] = this.ctx.sense.caps(p.id);
    return { caps, log: this.log, busy: this.busy };
  }
}

export const soundcheck: GameServer = {
  meta: {
    id: 'soundcheck',
    name: 'Sound check',
    tagline: 'Test the "same room" sensor between phones. Not counted as play time.',
    minPlayers: 1,
    maxPlayers: 16,
    tool: true,
  },
  startRound: (ctx) => new SoundRound(ctx),
};
