// Server-side list of minigames. To add a game: create src/games/<id>/server.ts
// and client.ts, then register it here and in src/client/games.ts.

import { moles } from './moles/server.ts';
import { reflex } from './reflex/server.ts';
import { sketch } from './sketch/server.ts';
import { soundcheck } from './soundcheck/server.ts';
import { tangle } from './tangle/server.ts';
import type { GameServer } from './types.ts';

export const GAMES: GameServer[] = [tangle, sketch, reflex, moles, soundcheck];
