export interface Env {
  DB: D1Database;
  GOCOUNTER_API_KEY: string;
}

type JsonObject = Record<string, unknown>;

type InventoryInput = {
  item_def_index: number;
  name: string;
  item_type?: string;
  weapon_type?: string | null;
  paint_kit?: number | null;
  rarity?: number | null;
  quality?: number | null;
  paint_wear?: number | null;
  paint_seed?: number | null;
  stattrak_count?: number | null;
  custom_name?: string | null;
  custom_description?: string | null;
  is_equipped?: boolean;
  is_tradable?: boolean;
  is_marketable?: boolean;
};

type LoadoutInput = {
  team?: number;
  slot_type: string;
  slot_index?: number;
  inventory_item_id: number;
};

const jsonHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function json(data: unknown, status = 200, extraHeaders: HeadersInit = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...jsonHeaders, ...extraHeaders },
  });
}

function error(message: string, status = 400) {
  return json({ error: message }, status);
}

function corsHeaders(request: Request): HeadersInit {
  const origin = request.headers.get('Origin');
  return {
    'access-control-allow-origin': origin ?? '*',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
    'access-control-max-age': '86400',
  };
}

function validSteamId(value: string) {
  return /^[0-9]{8,32}$/.test(value);
}

function asObject(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : null;
}

function asOptionalNumber(value: unknown): number | null | undefined {
  if (value === undefined || value === null || value === '') return value === null ? null : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : NaN;
}

function asOptionalString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  return typeof value === 'string' ? value : undefined;
}

async function readJson(request: Request): Promise<JsonObject | null> {
  try {
    const value = await request.json();
    return asObject(value);
  } catch {
    return null;
  }
}

async function authenticate(request: Request, env: Env) {
  const expected = env.GOCOUNTER_API_KEY;
  if (!expected) return error('Server API key is not configured', 500);
  const header = request.headers.get('Authorization') ?? '';
  const supplied = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!supplied || supplied !== expected) return error('Unauthorized', 401);
  return null;
}

async function getOrCreatePlayer(env: Env, steamId: string, personaName?: string | null) {
  await env.DB.prepare(`
    INSERT INTO players (steam_id, persona_name, last_seen_at)
    VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT(steam_id) DO UPDATE SET
      persona_name = COALESCE(excluded.persona_name, players.persona_name),
      last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `).bind(steamId, personaName ?? null).run();

  return env.DB.prepare('SELECT * FROM players WHERE steam_id = ?')
    .bind(steamId)
    .first<JsonObject>();
}

async function getPlayerId(env: Env, steamId: string) {
  const player = await env.DB.prepare('SELECT id FROM players WHERE steam_id = ?')
    .bind(steamId)
    .first<{ id: number }>();
  return player?.id ?? null;
}

async function handlePlayer(env: Env, steamId: string) {
  const player = await env.DB.prepare('SELECT * FROM players WHERE steam_id = ?')
    .bind(steamId)
    .first<JsonObject>();
  if (!player) return error('Player not found', 404);
  return json({ player });
}

async function handleInventory(env: Env, steamId: string) {
  const playerId = await getPlayerId(env, steamId);
  if (!playerId) return error('Player not found', 404);

  const result = await env.DB.prepare(`
    SELECT i.*, d.item_def_index, d.name, d.item_type, d.weapon_type,
           d.paint_kit, d.rarity, d.quality
    FROM inventory_items i
    JOIN item_definitions d ON d.id = i.item_definition_id
    WHERE i.player_id = ?
    ORDER BY i.inventory_position IS NULL, i.inventory_position, i.id
  `).bind(playerId).all<JsonObject>();

  return json({ steam_id: steamId, items: result.results });
}

async function handleInventoryReplace(request: Request, env: Env, steamId: string) {
  const body = await readJson(request);
  if (!body || !Array.isArray(body.items)) return error('Body must contain an items array');
  if (body.items.length > 200) return error('Maximum 200 inventory items per request');

  const personaName = asOptionalString(body.persona_name);
  if (Number.isNaN(personaName as unknown as number)) return error('persona_name must be a string');

  const items = body.items as InventoryInput[];
  const statements: D1PreparedStatement[] = [];
  statements.push(env.DB.prepare(`
    INSERT INTO players (steam_id, persona_name, last_seen_at)
    VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ON CONFLICT(steam_id) DO UPDATE SET
      persona_name = COALESCE(excluded.persona_name, players.persona_name),
      last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  `).bind(steamId, personaName ?? null));

  const player = await getOrCreatePlayer(env, steamId, personaName ?? null);
  if (!player) return error('Could not create player', 500);
  const playerId = Number(player.id);

  for (const item of items) {
    if (!item || !Number.isInteger(item.item_def_index) || typeof item.name !== 'string' || !item.name) {
      return error('Each item needs item_def_index and name');
    }
    const itemType = item.item_type ?? 'other';
    const allowedTypes = ['weapon', 'knife', 'glove', 'sticker', 'patch', 'graffiti', 'music_kit', 'case', 'key', 'agent', 'collectible', 'other'];
    if (!allowedTypes.includes(itemType)) return error(`Invalid item_type: ${itemType}`);
    const paintWear = asOptionalNumber(item.paint_wear);
    const paintSeed = asOptionalNumber(item.paint_seed);
    const stattrak = asOptionalNumber(item.stattrak_count);
    if ([paintWear, paintSeed, stattrak].some(Number.isNaN)) return error('Numeric item fields are invalid');
    if (paintWear !== undefined && paintWear !== null && (paintWear < 0 || paintWear > 1)) return error('paint_wear must be between 0 and 1');

    statements.push(env.DB.prepare(`
      INSERT INTO item_definitions
        (item_def_index, name, item_type, weapon_type, paint_kit, rarity, quality, is_tradable, is_marketable)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(item_def_index, paint_kit, name) DO UPDATE SET
        item_type = excluded.item_type,
        weapon_type = excluded.weapon_type,
        rarity = excluded.rarity,
        quality = excluded.quality,
        is_tradable = excluded.is_tradable,
        is_marketable = excluded.is_marketable
    `).bind(
      item.item_def_index,
      item.name,
      itemType,
      item.weapon_type ?? null,
      item.paint_kit ?? null,
      item.rarity ?? null,
      item.quality ?? null,
      item.is_tradable === false ? 0 : 1,
      item.is_marketable === true ? 1 : 0,
    ));
  }

  await env.DB.batch(statements);

  const deleteResult = await env.DB.prepare('DELETE FROM inventory_items WHERE player_id = ?').bind(playerId).run();
  const inserts: D1PreparedStatement[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const definition = await env.DB.prepare(`
      SELECT id FROM item_definitions
      WHERE item_def_index = ? AND name = ? AND paint_kit IS ?
    `).bind(item.item_def_index, item.name, item.paint_kit ?? null).first<{ id: number }>();
    if (!definition) return error(`Could not resolve item definition for ${item.name}`, 500);
    inserts.push(env.DB.prepare(`
      INSERT INTO inventory_items
        (player_id, item_definition_id, inventory_position, paint_wear, paint_seed,
         stattrak_count, custom_name, custom_description, is_equipped, is_tradable, is_marketable)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      playerId,
      definition.id,
      index,
      item.paint_wear ?? null,
      item.paint_seed ?? null,
      item.stattrak_count ?? null,
      item.custom_name ?? null,
      item.custom_description ?? null,
      item.is_equipped === true ? 1 : 0,
      item.is_tradable === false ? 0 : 1,
      item.is_marketable === true ? 1 : 0,
    ));
  }
  if (inserts.length) await env.DB.batch(inserts);
  return json({ ok: true, steam_id: steamId, items_written: items.length, items_deleted: deleteResult.meta.changes });
}

async function handleLoadout(env: Env, steamId: string) {
  const playerId = await getPlayerId(env, steamId);
  if (!playerId) return error('Player not found', 404);
  const result = await env.DB.prepare(`
    SELECT l.*, i.inventory_position, d.item_def_index, d.name, d.item_type,
           i.paint_wear, i.paint_seed, i.stattrak_count
    FROM loadout_slots l
    JOIN inventory_items i ON i.id = l.inventory_item_id
    JOIN item_definitions d ON d.id = i.item_definition_id
    WHERE l.player_id = ?
    ORDER BY l.team, l.slot_type, l.slot_index
  `).bind(playerId).all<JsonObject>();
  return json({ steam_id: steamId, loadout: result.results });
}

async function handleLoadoutReplace(request: Request, env: Env, steamId: string) {
  const body = await readJson(request);
  if (!body || !Array.isArray(body.slots)) return error('Body must contain a slots array');
  if (body.slots.length > 100) return error('Maximum 100 loadout slots per request');
  const player = await getOrCreatePlayer(env, steamId, null);
  if (!player) return error('Could not create player', 500);
  const playerId = Number(player.id);
  const statements: D1PreparedStatement[] = [
    env.DB.prepare('DELETE FROM loadout_slots WHERE player_id = ?').bind(playerId),
  ];

  for (const slot of body.slots as LoadoutInput[]) {
    const team = slot.team ?? 0;
    const slotIndex = slot.slot_index ?? 0;
    if (![0, 2, 3].includes(team) || typeof slot.slot_type !== 'string' || !slot.slot_type || !Number.isInteger(slot.inventory_item_id)) {
      return error('Invalid loadout slot');
    }
    statements.push(env.DB.prepare(`
      INSERT INTO loadout_slots (player_id, team, slot_type, slot_index, inventory_item_id)
      SELECT ?, ?, ?, ?, id FROM inventory_items WHERE id = ? AND player_id = ?
    `).bind(playerId, team, slot.slot_type, slotIndex, slot.inventory_item_id, playerId));
  }
  await env.DB.batch(statements);
  return json({ ok: true, slots_written: body.slots.length });
}

async function handleCaseOpening(request: Request, env: Env, steamId: string) {
  const body = await readJson(request);
  if (!body || !Number.isInteger(body.case_id) || !Number.isInteger(body.result_item_definition_id)) {
    return error('case_id and result_item_definition_id are required integers');
  }
  const player = await getOrCreatePlayer(env, steamId, null);
  if (!player) return error('Could not create player', 500);
  const result = await env.DB.prepare(`
    INSERT INTO case_openings
      (player_id, case_id, case_inventory_item_id, key_inventory_item_id,
       reward_inventory_item_id, result_item_definition_id, result_paint_wear,
       result_paint_seed, result_stattrak_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id, opened_at
  `).bind(
    player.id,
    body.case_id,
    body.case_inventory_item_id ?? null,
    body.key_inventory_item_id ?? null,
    body.reward_inventory_item_id ?? null,
    body.result_item_definition_id,
    body.result_paint_wear ?? null,
    body.result_paint_seed ?? null,
    body.result_stattrak_count ?? null,
  ).first<JsonObject>();
  return json({ ok: true, opening: result }, 201);
}

async function handleTradeup(request: Request, env: Env, steamId: string) {
  const body = await readJson(request);
  if (!body || !Number.isInteger(body.output_item_definition_id) || !Array.isArray(body.inputs)) {
    return error('output_item_definition_id and inputs are required');
  }
  if (body.inputs.length < 1 || body.inputs.length > 100) return error('Trade-up inputs must contain 1 to 100 items');
  if (!body.inputs.every((value) => Number.isInteger(value))) return error('Trade-up inputs must be integer inventory IDs');
  const player = await getOrCreatePlayer(env, steamId, null);
  if (!player) return error('Could not create player', 500);
  const inserted = await env.DB.prepare(`
    INSERT INTO tradeups
      (player_id, recipe_id, output_inventory_item_id, output_item_definition_id,
       output_paint_wear, output_paint_seed, output_stattrak_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    RETURNING id, created_at
  `).bind(
    player.id,
    body.recipe_id ?? null,
    body.output_inventory_item_id ?? null,
    body.output_item_definition_id,
    body.output_paint_wear ?? null,
    body.output_paint_seed ?? null,
    body.output_stattrak_count ?? null,
  ).first<{ id: number; created_at: string }>();
  if (!inserted) return error('Could not create trade-up', 500);

  const statements = (body.inputs as number[]).map((inventoryItemId) => env.DB.prepare(`
    INSERT INTO tradeup_inputs (tradeup_id, inventory_item_id, item_definition_id)
    SELECT ?, id, item_definition_id FROM inventory_items
    WHERE id = ? AND player_id = ?
  `).bind(inserted.id, inventoryItemId, player.id));
  await env.DB.batch(statements);
  return json({ ok: true, tradeup: inserted }, 201);
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
  if (path === '/health' && request.method === 'GET') return json({ service: 'gocounter-api', status: 'online' });

  const authError = await authenticate(request, env);
  if (authError) return authError;

  const playerMatch = path.match(/^\/v1\/players\/([^/]+)$/);
  const inventoryMatch = path.match(/^\/v1\/players\/([^/]+)\/inventory$/);
  const loadoutMatch = path.match(/^\/v1\/players\/([^/]+)\/loadout$/);
  const openingMatch = path.match(/^\/v1\/players\/([^/]+)\/case-openings$/);
  const tradeupMatch = path.match(/^\/v1\/players\/([^/]+)\/tradeups$/);

  const match = playerMatch ?? inventoryMatch ?? loadoutMatch ?? openingMatch ?? tradeupMatch;
  if (!match) return error('Not found', 404);
  const steamId = decodeURIComponent(match[1]);
  if (!validSteamId(steamId)) return error('Invalid SteamID');

  try {
    if (playerMatch && request.method === 'GET') return handlePlayer(env, steamId);
    if (inventoryMatch && request.method === 'GET') return handleInventory(env, steamId);
    if (inventoryMatch && request.method === 'PUT') return handleInventoryReplace(request, env, steamId);
    if (loadoutMatch && request.method === 'GET') return handleLoadout(env, steamId);
    if (loadoutMatch && request.method === 'PUT') return handleLoadoutReplace(request, env, steamId);
    if (openingMatch && request.method === 'POST') return handleCaseOpening(request, env, steamId);
    if (tradeupMatch && request.method === 'POST') return handleTradeup(request, env, steamId);
    return error('Method not allowed', 405);
  } catch (caught) {
    console.error(caught);
    return error('Internal server error', 500);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await route(request, env);
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(corsHeaders(request))) headers.set(key, value);
    return new Response(response.body, { status: response.status, headers });
  },
};
