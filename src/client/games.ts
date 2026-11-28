// Browser-side list of minigame views (keep in sync with src/games/registry.ts).

import { reflexView } from '../games/reflex/client.ts';
import type { ViewFactory } from '../games/types.ts';

export const VIEWS: Record<string, ViewFactory> = {
  reflex: reflexView,
};
