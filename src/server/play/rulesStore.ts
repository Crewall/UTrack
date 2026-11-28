import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_RULES, sanitizeRules, type Rules } from '../../shared/rules.ts';

/** Admin rules, kept in data/rules.json (no personal data in there). */
export class RulesStore {
  private readonly file: string | null;
  private rules: Rules;

  constructor(file: string | null) {
    this.file = file;
    this.rules = { ...DEFAULT_RULES };
    if (file && fs.existsSync(file)) {
      try {
        this.rules = sanitizeRules(JSON.parse(fs.readFileSync(file, 'utf8')));
      } catch (e) {
        console.warn(`rules.json is unreadable, using defaults (${(e as Error).message}).`);
      }
    }
  }

  get(): Rules {
    return this.rules;
  }

  set(raw: unknown): Rules {
    this.rules = sanitizeRules(raw);
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.rules, null, 2) + '\n');
    }
    return this.rules;
  }
}
