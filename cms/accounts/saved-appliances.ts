// A demo account's saved appliances (issue #215), the rows of
// customer_appliances (migrations/20261208_120000_customer_appliances.ts).
//
// Each write runs in one transaction that first locks the account's row, as
// the saved addresses' writes do (cms/accounts/saved-addresses.ts), so two
// writes to one account, from two tabs, run one after the other and the cap
// of MAX_APPLIANCES holds. A rename or a removal names an appliance and its
// account together, so an account can never reach another's appliance.
import {
  MAX_APPLIANCES,
  type SavedAppliance,
} from "../../site/saved-appliances.ts";
import type { Client, Pool } from "./saved-addresses.ts";

export type ApplianceWrite =
  | { kind: "add"; modelId: number; label: string }
  | { kind: "rename"; id: number; label: string }
  | { kind: "remove"; id: number };

export type ApplianceOutcome =
  | "added"
  | "renamed"
  | "removed"
  | "already"
  | "full"
  | "unknown-model"
  | "missing"
  | "no-account";

async function apply(
  client: Client,
  customerId: number,
  write: ApplianceWrite,
): Promise<ApplianceOutcome> {
  const account = await client.query(
    "SELECT id FROM customers WHERE id = $1 FOR UPDATE",
    [customerId],
  );
  if (account.rows.length === 0) return "no-account";

  if (write.kind === "add") {
    const model = await client.query(
      "SELECT 1 FROM appliance_models WHERE id = $1",
      [write.modelId],
    );
    if (model.rows.length === 0) return "unknown-model";
    const { rows } = await client.query<{ count: number; saved: boolean }>(
      `SELECT count(*)::int AS count, coalesce(bool_or(model_id = $2), false) AS saved
         FROM customer_appliances WHERE customer_id = $1`,
      [customerId, write.modelId],
    );
    const { count = 0, saved = false } = rows[0] ?? {};
    if (saved) return "already";
    if (count >= MAX_APPLIANCES) return "full";
    await client.query(
      `INSERT INTO customer_appliances (customer_id, model_id, label)
       VALUES ($1, $2, $3)`,
      [customerId, write.modelId, write.label],
    );
    return "added";
  }

  if (write.kind === "rename") {
    const { rowCount } = await client.query(
      `UPDATE customer_appliances SET label = $3
        WHERE id = $1 AND customer_id = $2`,
      [write.id, customerId, write.label],
    );
    return rowCount ? "renamed" : "missing";
  }

  const { rowCount } = await client.query(
    "DELETE FROM customer_appliances WHERE id = $1 AND customer_id = $2",
    [write.id, customerId],
  );
  return rowCount ? "removed" : "missing";
}

const DONE: readonly ApplianceOutcome[] = ["added", "renamed", "removed"];

/** Applies one write to an account's appliances, under the account's lock. */
export async function writeAppliance(
  pool: Pool,
  customerId: number,
  write: ApplianceWrite,
): Promise<ApplianceOutcome> {
  const client = await pool.connect();
  let outcome: ApplianceOutcome;
  try {
    await client.query("BEGIN");
    outcome = await apply(client, customerId, write);
    await client.query(DONE.includes(outcome) ? "COMMIT" : "ROLLBACK");
  } catch (error) {
    // A client whose rollback fails too is destroyed rather than returned
    // to the pool in an open transaction.
    const rolledBack = await client.query("ROLLBACK").then(
      () => true,
      () => false,
    );
    client.release(!rolledBack);
    throw error;
  }
  client.release();
  return outcome;
}

/** A query runner: a pg Pool, or a client inside a transaction. */
export type Queryable = Pick<Client, "query">;

/** An account's saved appliances, in the order they were saved. */
export async function savedAppliances(
  db: Queryable,
  customerId: number,
): Promise<SavedAppliance[]> {
  const { rows } = await db.query<{
    id: number;
    model_id: number;
    label: string;
    brand: string;
    brand_slug: string;
    reference: string;
  }>(
    `SELECT a.id, a.model_id, a.label, b.name AS brand, b.slug AS brand_slug,
            m.reference
       FROM customer_appliances a
       JOIN appliance_models m ON m.id = a.model_id
       JOIN brands b ON b.id = m.brand_id
      WHERE a.customer_id = $1
      ORDER BY a.id`,
    [customerId],
  );
  return rows.map((row) => ({
    id: String(row.id),
    modelId: row.model_id,
    label: row.label,
    brand: row.brand,
    brandSlug: row.brand_slug,
    reference: row.reference,
  }));
}

/** appliancesFitting's query: $1 the account, $2 the product ids. Exported for its plan's test. */
export const FITTING_QUERY = `SELECT p.id AS product_id, a.id AS appliance_id
   FROM unnest($2::int[]) AS p(id)
   JOIN customer_appliances a ON a.customer_id = $1
  WHERE EXISTS (
          SELECT 1 FROM compatibility c
           WHERE c.model_id = a.model_id AND c.product_id = p.id
        )
  ORDER BY p.id, a.id`;

/**
 * Which of an account's appliances each product fits: one probe of the
 * compatibility key (model, product) per pair, at most MAX_APPLIANCES times
 * the number of products, so a product with a million models answers as
 * fast as one with a few. Products that fit none are left out.
 */
export async function appliancesFitting(
  db: Queryable,
  customerId: number,
  productIds: readonly number[],
): Promise<Map<number, number[]>> {
  const fits = new Map<number, number[]>();
  if (productIds.length === 0) return fits;
  const { rows } = await db.query<{ product_id: number; appliance_id: number }>(
    FITTING_QUERY,
    [customerId, productIds],
  );
  for (const row of rows) {
    const list = fits.get(row.product_id) ?? [];
    list.push(row.appliance_id);
    fits.set(row.product_id, list);
  }
  return fits;
}

/** An appliance model's brand and reference, which a notice names; null for none. */
export async function modelNamed(
  db: Queryable,
  modelId: number,
): Promise<{ brand: string; brandSlug: string; reference: string } | null> {
  const { rows } = await db.query<{
    brand: string;
    brand_slug: string;
    reference: string;
  }>(
    `SELECT b.name AS brand, b.slug AS brand_slug, m.reference
       FROM appliance_models m
       JOIN brands b ON b.id = m.brand_id
      WHERE m.id = $1`,
    [modelId],
  );
  const row = rows[0];
  return row
    ? { brand: row.brand, brandSlug: row.brand_slug, reference: row.reference }
    : null;
}
