// Server-side list of minigames. To add a game: create src/games/<id>/server.ts
// and client.ts, then register it here and in src/client/games.ts.

import { reflex } from './reflex/server.ts';
import type { GameServer } from './types.ts';

export const GAMES: GameServer[] = [reflex];
