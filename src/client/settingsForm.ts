// Form fields for game settings (admin defaults and per-game settings in the waiting room).

import type { SettingDef, SettingValues } from '../games/types.ts';
import { esc } from './spark.ts';

export function settingFields(defs: readonly SettingDef[], values: SettingValues, idPrefix: string): string {
  return defs.map((d) => field(d, values[d.key] ?? d.default, `${idPrefix}-${d.key}`)).join('');
}

function field(d: SettingDef, value: SettingValues[string], id: string): string {
  const help = d.help ? `<span class="muted small">${esc(d.help)}</span>` : '';
  switch (d.type) {
    case 'number':
      return `<label>${esc(d.label)} <input type="number" inputmode="decimal" data-key="${d.key}" value="${Number(value)}" step="${d.step ?? 1}" ${d.min !== undefined ? `min="${d.min}"` : ''} ${d.max !== undefined ? `max="${d.max}"` : ''}></label>${help}`;
    case 'bool':
      return `<label><input type="checkbox" data-key="${d.key}" ${value ? 'checked' : ''}> ${esc(d.label)}</label>${help}`;
    case 'choice':
      return `<label>${esc(d.label)} <select data-key="${d.key}">${(d.options ?? [])
        .map((o) => `<option value="${esc(o.value)}" ${o.value === value ? 'selected' : ''}>${esc(o.label)}</option>`)
        .join('')}</select></label>${help}`;
    case 'text':
      return `<label>${esc(d.label)} <input type="text" data-key="${d.key}" value="${esc(String(value))}"></label>${help}`;
    case 'list': {
      const lines = Array.isArray(value) ? value : [];
      return `<label for="${id}">${esc(d.label)}</label><textarea id="${id}" data-key="${d.key}" rows="${Math.min(12, Math.max(4, lines.length + 1))}">${esc(lines.join('\n'))}</textarea>${help}`;
    }
  }
}

/** Values from a form built with settingFields (the server checks and clamps them). */
export function readSettings(form: HTMLElement): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-key]').forEach((el) => {
    const k = el.dataset.key!;
    if (el instanceof HTMLInputElement && el.type === 'checkbox') values[k] = el.checked;
    else if (el instanceof HTMLInputElement && el.type === 'number') values[k] = Number(el.value);
    else values[k] = el.value;
  });
  return values;
}
