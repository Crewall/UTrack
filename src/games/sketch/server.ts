import type { GameContext, GameRound, GameServer } from '../types.ts';
import {
  COLORS, DEFAULT_WORDS, H, MAX_GUESS, OVER_MS, SETTINGS, SIZES, W, hintFor, sameWord,
  type Line, type SketchInput, type SketchMsg, type SketchSnapshot, type Stroke,
} from './shared.ts';

const MAX_STROKES = 3000;
const MAX_POINTS_PER_MSG = 600;

interface StoredLine extends Line {
  /** Server-only: who wrote it (never sent to anyone). */
  author: string;
}

export class SketchRound implements GameRound {
  readonly drawer: string;
  readonly word: string;
  stage: 'draw' | 'over' = 'draw';
  private readonly ctx: GameContext;
  private readonly strokes = new Map<number, Stroke>();
  private readonly lines: StoredLine[] = [];
  private readonly lastGuess = new Map<string, number>();
  private readonly endsAt: number;
  private readonly roundMs: number;
  private readonly waitMs: number;
  private readonly hint: boolean;
  private nextLine = 1;
  private solver: string | null = null;
  private correctId: number | null = null;

  constructor(ctx: GameContext) {
    this.ctx = ctx;
    const s = ctx.settings;
    const words = (Array.isArray(s.words) && s.words.length ? s.words : DEFAULT_WORDS) as string[];
    this.word = words[Math.floor(ctx.random() * words.length)];
    this.drawer = ctx.players[Math.floor(ctx.random() * ctx.players.length)].id;
    this.roundMs = Number(s.roundSec ?? 120) * 1000;
    // Everyone waits (players × setting) seconds between guesses.
    this.waitMs = Number(s.waitPerPlayer ?? 1) * ctx.players.length * 1000;
    this.hint = s.hint !== false;
    this.endsAt = ctx.now() + this.roundMs;
    ctx.setTimeout(() => this.finish(), this.roundMs);
  }

  private broadcast(m: SketchMsg): void {
    this.ctx.broadcast(m);
  }

  onInput(id: string, data: unknown): void {
    const d = data as SketchInput;
    if (!d || this.stage !== 'draw') return;
    if (id === this.drawer) {
      switch (d.t) {
        case 'draw':
          return this.draw(d);
        case 'undo': {
          const last = [...this.strokes.keys()].pop();
          if (last !== undefined) this.strokes.delete(last);
          return this.broadcast({ t: 'undo' });
        }
        case 'clear':
          this.strokes.clear();
          return this.broadcast({ t: 'clear' });
        case 'pin': {
          // Tap = mark green and pin; tap again = unpin.
          const line = this.lines.find((l) => l.id === d.id);
          if (!line) return;
          line.pinned = !line.pinned;
          return this.broadcast({ t: 'pin', id: line.id, pinned: line.pinned });
        }
      }
      return;
    }
    if (d.t === 'guess') this.guess(id, String(d.text ?? ''));
  }

  private draw(d: Extract<SketchInput, { t: 'draw' }>): void {
    const sid = Math.floor(Number(d.sid));
    const c = Math.floor(Number(d.c));
    const w = Math.floor(Number(d.w));
    if (!Number.isFinite(sid) || !(c >= 0 && c < COLORS.length) || !(w >= 0 && w < SIZES.length)) return;
    if (!Array.isArray(d.p)) return;
    const pts: number[] = [];
    for (let i = 0; i + 1 < Math.min(d.p.length, MAX_POINTS_PER_MSG * 2); i += 2) {
      const x = Math.round(Number(d.p[i]));
      const y = Math.round(Number(d.p[i + 1]));
      if (x >= 0 && x <= W && y >= 0 && y <= H) pts.push(x, y);
    }
    if (!pts.length) return;
    let s = this.strokes.get(sid);
    if (!s) {
      if (this.strokes.size >= MAX_STROKES) return;
      s = { c, w, p: [] };
      this.strokes.set(sid, s);
    }
    s.p.push(...pts);
    this.broadcast({ t: 'draw', sid, c: s.c, w: s.w, p: pts });
  }

  private guess(id: string, raw: string): void {
    const text = raw.replace(/[\u0000-\u001f]/g, '').trim().slice(0, MAX_GUESS);
    if (!text) return;
    const now = this.ctx.now();
    const last = this.lastGuess.get(id);
    if (last !== undefined && now - last < this.waitMs) {
      this.ctx.send(id, { t: 'wait', ms: Math.ceil(this.waitMs - (now - last)) } satisfies SketchMsg);
      return;
    }
    this.lastGuess.set(id, now);
    const correct = sameWord(text, this.word);
    const line: StoredLine = { id: this.nextLine++, text, pinned: false, author: id, correct: correct || undefined };
    this.lines.push(line);
    // No name, no id: just the text.
    this.broadcast({ t: 'line', line: { id: line.id, text: line.text, pinned: false, correct: line.correct } });
    this.ctx.send(id, { t: 'mine', id: line.id } satisfies SketchMsg);
    if (correct) {
      this.solver = id;
      this.correctId = line.id;
      this.finish();
    } else if (this.waitMs > 0) {
      this.ctx.send(id, { t: 'wait', ms: this.waitMs } satisfies SketchMsg);
    }
  }

  private finish(): void {
    if (this.stage === 'over') return;
    this.stage = 'over';
    this.broadcast({ t: 'over', word: this.word, correctId: this.correctId });
    const left = Math.max(0, this.endsAt - this.ctx.now());
    this.ctx.setTimeout(() => {
      // Faster solve = more points for the guesser (3–8); the drawer gets 5 when it was solved.
      const points = new Map<string, number>(this.ctx.players.map((p) => [p.id, 0]));
      if (this.solver) {
        points.set(this.solver, 3 + Math.ceil((5 * left) / this.roundMs));
        points.set(this.drawer, 5);
      }
      const personal: Record<string, string> = {};
      for (const p of this.ctx.players) {
        personal[p.id] = p.id === this.drawer ? `You drew: ${this.word}` : p.id === this.solver ? `You guessed it: ${this.word}` : `The word was: ${this.word}`;
      }
      this.ctx.endRound({
        ranking: [...points.entries()].map(([id, pts]) => ({ id, points: pts })).sort((a, b) => b.points - a.points),
        personal,
        summary: this.solver ? `Guessed with ${Math.round(left / 1000)} s left.` : 'Time ran out.',
      });
    }, OVER_MS);
  }

  snapshot(forPlayer: string | null): SketchSnapshot {
    const isDrawer = forPlayer === this.drawer;
    const last = forPlayer ? this.lastGuess.get(forPlayer) : undefined;
    return {
      stage: this.stage,
      isDrawer,
      word: isDrawer || this.stage === 'over' ? this.word : null,
      hint: this.hint ? hintFor(this.word) : null,
      leftMs: Math.max(0, Math.round(this.endsAt - this.ctx.now())),
      strokes: [...this.strokes.values()],
      lines: this.lines.map((l) => ({ id: l.id, text: l.text, pinned: l.pinned, correct: l.correct, mine: l.author === forPlayer || undefined })),
      waitMs: last === undefined ? 0 : Math.max(0, Math.round(this.waitMs - (this.ctx.now() - last))),
    };
  }
}

export const sketch: GameServer = {
  meta: {
    id: 'sketch',
    name: 'Sketch & guess',
    tagline: 'Someone draws a secret word, everyone guesses. All anonymous.',
    minPlayers: 2,
    maxPlayers: 16,
    settings: SETTINGS,
  },
  startRound: (ctx) => new SketchRound(ctx),
};
