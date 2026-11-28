// Browser-side list of minigame views (keep in sync with src/games/registry.ts).

import { molesView } from '../games/moles/client.ts';
import { reflexView } from '../games/reflex/client.ts';
import { sketchView } from '../games/sketch/client.ts';
import { soundcheckView } from '../games/soundcheck/client.ts';
import { tangleView } from '../games/tangle/client.ts';
import type { ViewFactory } from '../games/types.ts';

export const VIEWS: Record<string, ViewFactory> = {
  tangle: tangleView,
  reflex: reflexView,
  sketch: sketchView,
  moles: molesView,
  soundcheck: soundcheckView,
};
