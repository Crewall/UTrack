// Play-time rules set by the admin, and their evaluation for one player.
// Pure functions: no I/O, so they are easy to test.

export type Mode = 'off' | 'soft' | 'hard';

export interface TimeWindow {
  /** "HH:MM", local time of the server PC. */
  from: string;
  to: string;
}

export interface Rules {
  /** Daily play-time budget per player, in minutes. */
  dailyLimitMin: number;
  /** off = not enforced, soft = warn only, hard = no new rounds once used up. */
  limitMode: Mode;
  /** Warn this many minutes before the budget is used up. */
  warnBeforeMin: number;
  /** Game-time windows: when playing is allowed. */
  windowMode: Mode;
  windows: TimeWindow[];
  /** Days on which play is allowed (0 = Sunday ... 6 = Saturday). Used when windowMode != off. */
  days: number[];
  /** Daily usage totals are deleted after this many days (today included). */
  retentionDays: number;
}

export const DEFAULT_RULES: Rules = {
  dailyLimitMin: 15,
  limitMode: 'soft',
  warnBeforeMin: 2,
  windowMode: 'off',
  windows: [
    { from: '11:30', to: '13:30' },
    { from: '15:00', to: '16:30' },
  ],
  days: [1, 2, 3, 4, 5],
  retentionDays: 7,
};

export interface UsageStatus {
  usedSec: number;
  /** null when no daily limit applies. */
  limitSec: number | null;
  remainingSec: number | null;
  /** A hard rule forbids starting or joining new rounds right now. */
  blocked: boolean;
  /** Why play is blocked (hard) or discouraged (soft). */
  reason: string | null;
  /** Gentle heads-up, e.g. "2 min left today". */
  warning: string | null;
  windowOpen: boolean;
  /** Human text for the next opening, when outside game time. */
  nextWindow: string | null;
}

const MODES: Mode[] = ['off', 'soft', 'hard'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const clampInt = (v: unknown, min: number, max: number, def: number): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

/** Accepts anything (e.g. from the admin page) and returns valid rules. */
export function sanitizeRules(raw: unknown): Rules {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_RULES;
  const mode = (v: unknown, def: Mode): Mode => (MODES.includes(v as Mode) ? (v as Mode) : def);
  const windows = Array.isArray(r.windows)
    ? r.windows
        .filter((w): w is TimeWindow => !!w && HHMM.test((w as TimeWindow).from) && HHMM.test((w as TimeWindow).to))
        .filter((w) => w.from < w.to)
        .map((w) => ({ from: w.from, to: w.to }))
        .sort((a, b) => a.from.localeCompare(b.from))
        .slice(0, 8)
    : d.windows;
  const days = Array.isArray(r.days)
    ? [...new Set(r.days.map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort()
    : d.days;
  return {
    dailyLimitMin: clampInt(r.dailyLimitMin, 1, 480, d.dailyLimitMin),
    limitMode: mode(r.limitMode, d.limitMode),
    warnBeforeMin: clampInt(r.warnBeforeMin, 0, 60, d.warnBeforeMin),
    windowMode: mode(r.windowMode, d.windowMode),
    windows,
    days,
    retentionDays: clampInt(r.retentionDays, 1, 30, d.retentionDays),
  };
}

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

function inWindow(rules: Rules, now: Date): boolean {
  if (!rules.days.includes(now.getDay())) return false;
  if (rules.windows.length === 0) return true;
  const t = hhmm(now);
  return rules.windows.some((w) => t >= w.from && t < w.to);
}

/** Next time play opens, e.g. "15:00" (today), "Mon 11:30"; null if never. */
export function nextOpening(rules: Rules, now: Date): string | null {
  if (rules.days.length === 0) return null;
  const starts = rules.windows.length ? rules.windows.map((w) => w.from) : ['00:00'];
  const t = hhmm(now);
  for (let add = 0; add < 8; add++) {
    const day = (now.getDay() + add) % 7;
    if (!rules.days.includes(day)) continue;
    const s = starts.find((x) => add > 0 || x > t);
    if (s) return add === 0 ? s : add === 1 ? `tomorrow ${s}` : `${DAY_NAMES[day]} ${s}`;
  }
  return null;
}

export function describeWindows(rules: Rules): string {
  const days = rules.days.length === 7 ? 'every day'
    : rules.days.join() === '1,2,3,4,5' ? 'Mon–Fri'
    : rules.days.map((d) => DAY_NAMES[d]).join(', ') || 'never';
  const times = rules.windows.length ? rules.windows.map((w) => `${w.from}–${w.to}`).join(', ') : 'all day';
  return `${times}, ${days}`;
}

export function evaluate(rules: Rules, usedSec: number, now: Date): UsageStatus {
  const s: UsageStatus = {
    usedSec: Math.round(usedSec),
    limitSec: null,
    remainingSec: null,
    blocked: false,
    reason: null,
    warning: null,
    windowOpen: true,
    nextWindow: null,
  };

  if (rules.windowMode !== 'off' && !inWindow(rules, now)) {
    s.windowOpen = false;
    s.nextWindow = nextOpening(rules, now);
    const next = s.nextWindow ? ` Next: ${s.nextWindow}.` : '';
    if (rules.windowMode === 'hard') {
      s.blocked = true;
      s.reason = `Games are closed now (game time: ${describeWindows(rules)}).${next}`;
    } else {
      s.warning = `Outside game time (${describeWindows(rules)}).`;
    }
  }

  if (rules.limitMode !== 'off') {
    s.limitSec = rules.dailyLimitMin * 60;
    s.remainingSec = Math.max(0, s.limitSec - s.usedSec);
    if (s.remainingSec <= 0) {
      if (rules.limitMode === 'hard') {
        s.blocked = true;
        s.reason ??= `Today's ${rules.dailyLimitMin} min are used up. See you tomorrow!`;
      } else {
        s.warning ??= `Today's ${rules.dailyLimitMin} min are used up. Fine to finish, but maybe call it a day.`;
      }
    } else if (s.remainingSec <= rules.warnBeforeMin * 60) {
      s.warning ??= `${Math.ceil(s.remainingSec / 60)} min left today.`;
    }
  }
  return s;
}

/** Local calendar day "YYYY-MM-DD" (the daily budget resets at local midnight). */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
