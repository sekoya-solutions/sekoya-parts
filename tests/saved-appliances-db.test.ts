// Saved appliances on a migrated, loaded database (issue #215): the writes
// the account route makes, under the account's lock; the cap held when
// writes race; no account reaching another's appliance; the appliances
// deleted with their account, by "Delete my account" and by the purge; and
// which of them a product fits, the million-model product included, through
// the compatibility key. Needs a database migrated and loaded by
// `npm run generate`.
//
// The test's own accounts get a random username and are deleted afterwards.
// The purge runs inside a transaction that is rolled back, so it changes no
// other account, even on the dev database.
import { randomBytes } from "node:crypto";
import { getPayload, type Payload } from "payload";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MILLION_PRODUCT_ID } from "../catalog/generator.ts";
import { purgeAccounts } from "../cms/accounts/purge.ts";
import {
  type ApplianceOutcome,
  appliancesFitting,
  FITTING_QUERY,
  modelNamed,
  savedAppliances,
  writeAppliance,
} from "../cms/accounts/saved-appliances.ts";
import { CUSTOMER_COLLECTION } from "../cms/collections/customers.ts";
import config from "../payload.config.ts";
import { MAX_APPLIANCES } from "../site/saved-appliances.ts";

// No silent skip: without a database this test fails.
for (const name of ["DATABASE_URL", "PAYLOAD_SECRET"]) {
  if (!process.env[name]) throw new Error(`${name} must be set for this test.`);
}

const PASSWORD = "correct horse battery";
const prefix = `t215-${randomBytes(4).toString("hex")}`;
const created: number[] = [];

let payload: Payload;
let pool: pg.Pool;
/** More models than the cap allows, and an ordinary product with one model it fits and one it does not. */
let models: number[];
let product: number;
let fits: number;
let fitsNot: number;

beforeAll(async () => {
  payload = await getPayload({ config });
  pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
  const { rows } = await pool.query<{ id: number }>(
    "SELECT id FROM appliance_models ORDER BY id LIMIT $1",
    [MAX_APPLIANCES + 1],
  );
  if (rows.length <= MAX_APPLIANCES)
    throw new Error("Too few models: load the catalog.");
  models = rows.map((row) => row.id);

  product = MILLION_PRODUCT_ID + 1;
  const pair = async (productId: number) => {
    const { rows: fitting } = await pool.query<{ model_id: number }>(
      "SELECT model_id FROM compatibility WHERE product_id = $1 ORDER BY rank LIMIT 1",
      [productId],
    );
    const { rows: other } = await pool.query<{ id: number }>(
      `SELECT m.id FROM appliance_models m
        WHERE NOT EXISTS (SELECT 1 FROM compatibility c
                           WHERE c.model_id = m.id AND c.product_id = $1)
        ORDER BY m.id LIMIT 1`,
      [productId],
    );
    const yes = fitting[0]?.model_id;
    const no = other[0]?.id;
    if (yes === undefined || no === undefined)
      throw new Error(`Product ${productId} has no pair: load the catalog.`);
    return [yes, no] as const;
  };
  [fits, fitsNot] = await pair(product);
});

afterAll(async () => {
  if (payload && created.length > 0)
    await payload.delete({
      collection: CUSTOMER_COLLECTION,
      where: { id: { in: created } },
      overrideAccess: true,
    });
  await pool?.end();
  await payload?.destroy();
});

async function account(name: string) {
  const doc = await payload.create({
    collection: CUSTOMER_COLLECTION,
    data: { username: `${prefix}-${name}`, password: PASSWORD },
    overrideAccess: true,
  });
  created.push(doc.id);
  return doc.id;
}

const add = (id: number, modelId: number, label = "") =>
  writeAppliance(pool, id, { kind: "add", modelId, label });

const rowsOf = async (id: number) =>
  Number(
    (
      await pool.query<{ count: string }>(
        "SELECT count(*) FROM customer_appliances WHERE customer_id = $1",
        [id],
      )
    ).rows[0]?.count,
  );

describe("saved appliances", () => {
  it("are added in order up to the cap, then refused", async () => {
    const id = await account("cap");
    for (const [n, model] of models.slice(0, MAX_APPLIANCES).entries())
      expect(await add(id, model, n === 0 ? "Cuisine" : "")).toBe("added");
    expect(await add(id, models[MAX_APPLIANCES] as number)).toBe("full");

    const saved = await savedAppliances(pool, id);
    expect(saved.map((a) => a.modelId)).toEqual(
      models.slice(0, MAX_APPLIANCES),
    );
    const named = await modelNamed(pool, models[0] as number);
    expect(saved[0]).toMatchObject({ label: "Cuisine", ...named });
    expect(saved[1]?.label).toBe("");
  });

  it("refuse a model saved already, or one that does not exist", async () => {
    const id = await account("twice");
    expect(await add(id, models[0] as number)).toBe("added");
    expect(await add(id, models[0] as number)).toBe("already");
    expect(await add(id, 2_147_483_647)).toBe("unknown-model");
    expect(await rowsOf(id)).toBe(1);
    expect(await modelNamed(pool, 2_147_483_647)).toBeNull();
  });

  it("hold the cap when another write to the account has not committed yet", async () => {
    // Another write holds the account's lock and has added the last
    // appliance the cap allows, uncommitted. The add must wait for it, then
    // see that appliance and refuse; without the lock it would see four and
    // save a sixth.
    const id = await account("race");
    for (const model of models.slice(0, MAX_APPLIANCES - 1))
      await add(id, model);
    const other = await pool.connect();
    let late: Promise<ApplianceOutcome> | null = null;
    try {
      await other.query("BEGIN");
      await other.query("SELECT id FROM customers WHERE id = $1 FOR UPDATE", [
        id,
      ]);
      await other.query(
        "INSERT INTO customer_appliances (customer_id, model_id) VALUES ($1, $2)",
        [id, models[MAX_APPLIANCES - 1]],
      );
      let settled = false;
      late = add(id, models[MAX_APPLIANCES] as number).finally(() => {
        settled = true;
      });
      // Waits on a signal: the add's query shown waiting for a lock by the
      // database, or the add ending first, which only happens without the
      // lock. One light query every 50 ms, for 10 s at most.
      const blocker = (
        await other.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      ).rows[0]?.pid;
      for (let tries = 0; tries < 200 && !settled; tries++) {
        const { rows } = await pool.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND $1 = ANY(pg_blocking_pids(pid))`,
          [blocker],
        );
        if ((rows[0]?.waiting ?? 0) > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await other.query("COMMIT");
      other.release();
    } catch (error) {
      other.release(true);
      throw error;
    }
    expect(await late).toBe("full");
    expect(await rowsOf(id)).toBe(MAX_APPLIANCES);
  });

  it("are renamed and removed by their own account only", async () => {
    const owner = await account("owner");
    const other = await account("other");
    await add(owner, models[0] as number, "Four");
    const applianceId = Number((await savedAppliances(pool, owner))[0]?.id);

    expect(
      await writeAppliance(pool, other, {
        kind: "rename",
        id: applianceId,
        label: "Stolen",
      }),
    ).toBe("missing");
    expect(
      await writeAppliance(pool, other, { kind: "remove", id: applianceId }),
    ).toBe("missing");
    expect((await savedAppliances(pool, owner))[0]?.label).toBe("Four");

    expect(
      await writeAppliance(pool, owner, {
        kind: "rename",
        id: applianceId,
        label: "Four cuisine",
      }),
    ).toBe("renamed");
    expect((await savedAppliances(pool, owner))[0]?.label).toBe("Four cuisine");
    expect(
      await writeAppliance(pool, owner, { kind: "remove", id: applianceId }),
    ).toBe("removed");
    expect(await savedAppliances(pool, owner)).toEqual([]);
    expect(
      await writeAppliance(pool, owner, { kind: "remove", id: applianceId }),
    ).toBe("missing");
  });

  it("are refused to an account that no longer exists", async () => {
    expect(await add(-1, models[0] as number)).toBe("no-account");
  });

  it("go with their account when it is deleted", async () => {
    const id = await account("deleted");
    await add(id, models[0] as number);
    expect(await rowsOf(id)).toBe(1);
    await payload.delete({
      collection: CUSTOMER_COLLECTION,
      id,
      overrideAccess: true,
    });
    expect(await rowsOf(id)).toBe(0);
  });

  it("go with their account when the purge deletes it", async () => {
    const id = await account("purged");
    await add(id, models[0] as number);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE customers SET last_sign_in_at = now() - interval '31 days' WHERE id = $1",
        [id],
      );
      expect(await purgeAccounts(client, new Date())).toBeGreaterThanOrEqual(1);
      const { rows } = await client.query<{ count: string }>(
        "SELECT count(*) FROM customer_appliances WHERE customer_id = $1",
        [id],
      );
      expect(Number(rows[0]?.count)).toBe(0);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});

describe("which saved appliances a product fits", () => {
  it("names the appliances each product fits, and leaves out a product that fits none", async () => {
    const id = await account("fit");
    await add(id, fits);
    await add(id, fitsNot);
    const [yes, no] = (await savedAppliances(pool, id)).map((s) =>
      Number(s.id),
    );
    const answer = await appliancesFitting(pool, id, [
      product,
      MILLION_PRODUCT_ID,
    ]);
    expect(Object.fromEntries(answer)).toEqual({
      [product]: [yes],
      // The million-model product fits every model.
      [MILLION_PRODUCT_ID]: [yes, no],
    });

    const none = await account("fit-none");
    await add(none, fitsNot);
    expect((await appliancesFitting(pool, none, [product])).size).toBe(0);
  });

  it("answers nothing without appliances, products, or for another account", async () => {
    const id = await account("empty");
    const other = await account("not-mine");
    await add(other, fits);
    expect((await appliancesFitting(pool, id, [product])).size).toBe(0);
    expect((await appliancesFitting(pool, other, [])).size).toBe(0);
  });

  it("probes the compatibility key, never the product's million rows", async () => {
    const id = await account("plan");
    await add(id, fits);
    const { rows } = await pool.query<{ "QUERY PLAN": unknown }>(
      `EXPLAIN (FORMAT JSON) ${FITTING_QUERY}`,
      [id, [MILLION_PRODUCT_ID]],
    );
    const plan = JSON.stringify(rows[0]?.["QUERY PLAN"]);
    expect(plan).toContain("compatibility_model_product_unique");
    expect(plan).not.toMatch(/"Seq Scan"[^}]*"compatibility"/);
  });
});
