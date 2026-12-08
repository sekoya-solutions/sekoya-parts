// GET /api/fit/mine?lang=<lang>&products=<ids> (issue #215,
// docs/adr/0013-visitor-state.md): which of the listed products fit the
// signed-in customer's saved appliances, as JSON (site/saved-fit.ts). The
// product page's answer and the card lists' badges ask it from the browser,
// so the catalog pages stay the same static output for everyone.
//
// The customer is the one whose session the request's cookie names, never
// one the request names. A malformed list, or one longer than
// MAX_FIT_PRODUCTS, is refused before any query. Never cached: the answer
// is the customer's own. A request another site sent is refused, although
// the cookie's SameSite=Lax already keeps it out of such requests and the
// route sends no cross-origin header, so no other site could read the answer.
//
// A request whose sign-in cookie, account_v1, says signed in while its
// session cookie names no customer (the purge, a deletion elsewhere or a
// password change ended the session) gets both cookies deleted with its
// answer, so the next page is cleanly signed out, the signed-in marker and
// the header's mark included (owner decision, 2026-12-08). The session
// cookie is kept when it names an editor, whose admin session is not the
// site's to end.
import config from "@payload-config";
import type { PostgresAdapter } from "@payloadcms/db-postgres";
import { type NextRequest, NextResponse } from "next/server";
import { getPayload } from "payload";
import {
  appliancesFitting,
  savedAppliances,
} from "../../../../../cms/accounts/saved-appliances.ts";
import {
  SESSION_COOKIE,
  SIGNED_IN_COOKIE,
  signedInFromCookies,
} from "../../../../../site/account-rules.ts";
import { requestSession } from "../../../../../site/account-session.ts";
import { isLocale, modelPath } from "../../../../../site/addresses.ts";
import { applianceName } from "../../../../../site/saved-appliances.ts";
import {
  parseProductIds,
  SAVED_FIT_QUERY,
  type SavedFitAnswer,
} from "../../../../../site/saved-fit.ts";

const HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex",
};

const json = (body: SavedFitAnswer | { error: string }, status = 200) =>
  Response.json(body, { status, headers: HEADERS });

export async function GET(request: NextRequest): Promise<Response> {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin")
    return json({ error: "forbidden" }, 403);
  const params = request.nextUrl.searchParams;
  const lang = params.get(SAVED_FIT_QUERY.lang) ?? "";
  const productIds = parseProductIds(params.get(SAVED_FIT_QUERY.products));
  if (!isLocale(lang) || productIds === null)
    return json({ error: "invalid" }, 400);

  const { customer, editor } = await requestSession(request.headers);
  if (!customer) {
    const response = NextResponse.json<SavedFitAnswer>(
      { signedIn: false },
      { headers: HEADERS },
    );
    if (signedInFromCookies(request.headers.get("cookie") ?? "")) {
      response.cookies.delete(SIGNED_IN_COOKIE);
      if (!editor) response.cookies.delete(SESSION_COOKIE);
    }
    return response;
  }
  const payload = await getPayload({ config });
  const pool = (payload.db as unknown as PostgresAdapter).pool;
  const appliances = await savedAppliances(pool, customer.id);
  const fits =
    appliances.length === 0
      ? new Map<number, number[]>()
      : await appliancesFitting(pool, customer.id, productIds);
  return json({
    signedIn: true,
    appliances: appliances.map((appliance) => ({
      id: appliance.id,
      name: applianceName(appliance),
      path: modelPath(lang, appliance),
    })),
    fits: Object.fromEntries(
      [...fits].map(([productId, ids]) => [String(productId), ids.map(String)]),
    ),
  });
}
