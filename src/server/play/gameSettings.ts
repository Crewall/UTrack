// Admin-editable per-game settings, kept in data/games.json (no personal data).

import fs from 'node:fs';
import path from 'node:path';
import type { GameServer, SettingDef, SettingValues } from '../../games/types.ts';

export function cleanValue(def: SettingDef, raw: unknown): SettingValues[string] {
  switch (def.type) {
    case 'number': {
      const n = Number(raw);
      if (!Number.isFinite(n)) return def.default;
      const step = def.step ?? 1;
      const rounded = Math.round(Math.round(n / step) * step * 1000) / 1000;
      return Math.min(def.max ?? Infinity, Math.max(def.min ?? -Infinity, rounded));
    }
    case 'bool':
      return typeof raw === 'boolean' ? raw : def.default;
    case 'choice':
      return (def.options ?? []).some((o) => o.value === raw) ? (raw as string) : def.default;
    case 'text':
      return typeof raw === 'string' ? raw.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80) : def.default;
    case 'list': {
      const arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split('\n') : null;
      if (!arr) return def.default;
      const out = [...new Set(arr.map((x) => String(x).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60)).filter(Boolean))];
      return out.slice(0, 40);
    }
  }
}

export class GameSettingsStore {
  private readonly file: string | null;
  private data: Record<string, Record<string, unknown>> = {};

  constructor(file: string | null) {
    this.file = file;
    if (file && fs.existsSync(file)) {
      try {
        this.data = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {};
      } catch (e) {
        console.warn(`games.json is unreadable, using defaults (${(e as Error).message}).`);
      }
    }
  }

  get(game: GameServer): SettingValues {
    const stored = this.data[game.meta.id] ?? {};
    const out: SettingValues = {};
    for (const d of game.meta.settings ?? []) out[d.key] = d.key in stored ? cleanValue(d, stored[d.key]) : d.default;
    return out;
  }

  set(game: GameServer, raw: unknown): SettingValues {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const vals: Record<string, unknown> = {};
    for (const d of game.meta.settings ?? []) vals[d.key] = d.key in r ? cleanValue(d, r[d.key]) : d.default;
    this.data[game.meta.id] = vals;
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2) + '\n');
    }
    return this.get(game);
  }
}
