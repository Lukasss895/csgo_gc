# GO:COUNTER Cloudflare Worker API

This Worker is the server-side API between the CS:GO client and the Cloudflare D1 database.

## Files

- `src/index.ts` — authenticated API
- `wrangler.toml` — Worker and D1 binding configuration
- `.github/workflows/deploy.yml` — automatic deployment from GitHub Actions

## API authentication

All API routes except `/health` require:

```http
Authorization: Bearer YOUR_GOCOUNTER_API_KEY
```

Create the secret once with Wrangler:

```bash
npx wrangler secret put GOCOUNTER_API_KEY
```

Use a long random value. Do not put the key in the game client or in GitHub source files.

## Endpoints

```text
GET  /health
GET  /v1/players/:steamId
GET  /v1/players/:steamId/inventory
PUT  /v1/players/:steamId/inventory
GET  /v1/players/:steamId/loadout
PUT  /v1/players/:steamId/loadout
POST /v1/players/:steamId/case-openings
POST /v1/players/:steamId/tradeups
```

Example inventory sync:

```json
{
  "persona_name": "Player",
  "items": [
    {
      "item_def_index": 7,
      "name": "AK-47 | Redline",
      "item_type": "weapon",
      "paint_kit": 282,
      "rarity": 5,
      "quality": 4,
      "paint_wear": 0.18,
      "paint_seed": 42,
      "stattrak_count": 125,
      "is_tradable": true,
      "is_marketable": false
    }
  ]
}
```

`PUT /inventory` replaces the player's complete inventory. It is intended for a full inventory sync from the GC, not for adding one item at a time.

Example loadout sync:

```json
{
  "slots": [
    {
      "team": 2,
      "slot_type": "primary",
      "slot_index": 0,
      "inventory_item_id": 1
    }
  ]
}
```

Example case-opening history event:

```json
{
  "case_id": 1,
  "case_inventory_item_id": 12,
  "key_inventory_item_id": 13,
  "result_item_definition_id": 77,
  "result_paint_wear": 0.21,
  "result_paint_seed": 12,
  "result_stattrak_count": null
}
```

Example trade-up history event:

```json
{
  "recipe_id": 1,
  "inputs": [11, 12, 13, 14, 15, 16, 17, 18, 19, 20],
  "output_inventory_item_id": 21,
  "output_item_definition_id": 77,
  "output_paint_wear": 0.14,
  "output_paint_seed": 9
}
```

## Deploy manually

1. Replace `REPLACE_WITH_YOUR_DATABASE_ID` in `wrangler.toml` with the D1 database ID.
2. Install dependencies:

```bash
npm install
```

3. Authenticate Wrangler:

```bash
npx wrangler login
```

4. Store the API key as a Worker secret:

```bash
npx wrangler secret put GOCOUNTER_API_KEY
```

5. Deploy:

```bash
npm run deploy
```

## GitHub Actions

Add these repository secrets:

```text
CLOUDFLARE_API_TOKEN
CLOUDFLARE_ACCOUNT_ID
```

The API token needs permission to edit Workers and D1. The workflow deploys the Worker whenever changes are pushed to `main`.
