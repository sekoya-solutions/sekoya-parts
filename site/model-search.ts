// Model search in PostgreSQL (docs/adr/0010-search.md, issue #113): models
// whose search key (site/search-key.ts) starts with the query's, read through
// the index of migrations/20261114_120000_model_search.ts. It takes the
// database as an argument, with no Payload config or Next.js import, so the
// database test runs the same query and checks its plan.
import { type PostgresAdapter, sql } from "@payloadcms/db-postgres";
import type { ModelKey } from "./addresses.ts";
import { MODEL_SEARCH_KEY } from "./search-key.ts";

export { MODEL_RESULTS } from "./search-key.ts";

/** A model a search found. */
export type ModelMatch = ModelKey & {
  /** Its id, which the account page saves (issue #215). */
  id: number;
  brand: string;
  /** Whether its search key equals the query's, not only starts with it. */
  exact: boolean;
};

type Database = PostgresAdapter["drizzle"];

/** A brand and an appliance type, which the home page's part finder searches within. */
export type ModelPair = { brandId: number; type: string };

/**
 * The query for the models whose search key starts with `key`, in search key
 * order, then by id: at most `limit`. A key equal to the query sorts before
 * every longer one, so exact matches come first. The ORDER BY uses the
 * operator class's own ordering (~<~), so the index both finds and sorts the
 * rows, and a short prefix reads `limit` rows rather than every match. `key`
 * must come from searchKey: ASCII letters and digits only, so it carries no
 * LIKE wildcard.
 */
export function modelSearchQuery(
  key: string,
  limit: number,
  within?: ModelPair,
) {
  const expression = sql.raw(MODEL_SEARCH_KEY);
  // The part finder searches one brand and appliance type only (issue #196).
  const pair = within
    ? sql`AND m.brand_id = ${within.brandId} AND m.appliance_type = ${within.type}`
    : sql``;
  return sql`
    SELECT m.id, m.reference, b.name AS brand, b.slug AS brand_slug,
           ${expression} = ${key} AS exact
      FROM appliance_models m
      JOIN brands b ON b.id = m.brand_id
     WHERE ${expression} LIKE ${`${key}%`} ${pair}
     ORDER BY ${expression} USING ~<~, m.id
     LIMIT ${limit}
  `;
}

/** The models modelSearchQuery finds. */
export async function findModels(
  db: Database,
  key: string,
  limit: number,
  within?: ModelPair,
): Promise<ModelMatch[]> {
  if (!/^[A-Z0-9]+$/.test(key)) throw new Error(`Not a search key: "${key}".`);
  const { rows } = await db.execute<{
    id: number;
    reference: string;
    brand: string;
    brand_slug: string;
    exact: boolean;
  }>(modelSearchQuery(key, limit, within));
  return rows.map((row) => ({
    id: row.id,
    reference: row.reference,
    brandSlug: row.brand_slug,
    brand: row.brand,
    exact: row.exact,
  }));
}
