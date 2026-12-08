// Which products fit the signed-in customer's saved appliances, read on the
// server (issue #215, docs/adr/0013-visitor-state.md) by the pages that
// already read the request on each visit, the cart and the search results:
// their check marks come with their HTML, with no request from the browser.
import config from "@payload-config";
import type { PostgresAdapter } from "@payloadcms/db-postgres";
import { getPayload } from "payload";
import { appliancesFitting } from "../cms/accounts/saved-appliances.ts";
import { signedInCustomer } from "./account-session.ts";

/**
 * The listed products that fit at least one of the request's customer's
 * appliances: none for a visitor who is not signed in, without a query.
 */
export async function productsFittingMine(
  headers: Headers,
  productIds: readonly number[],
): Promise<Set<number>> {
  if (productIds.length === 0) return new Set();
  const customer = await signedInCustomer(headers);
  if (!customer) return new Set();
  const payload = await getPayload({ config });
  const pool = (payload.db as unknown as PostgresAdapter).pool;
  const fits = await appliancesFitting(pool, customer.id, productIds);
  return new Set(fits.keys());
}
