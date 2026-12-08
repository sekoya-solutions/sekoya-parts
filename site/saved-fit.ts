// Whether parts fit a signed-in customer's saved appliances (issue #215,
// docs/adr/0013-visitor-state.md): the rules the fit route
// (app/(site)/api/fit/mine/route.ts) and its browser components share. Pure,
// with no Payload, Next.js or React import, so the browser loads it and the
// unit tests read it.

/** Where the browser components ask. */
export const SAVED_FIT_ROUTE = "/api/fit/mine";

/** The most products one request names: a listing page's cards. */
export const MAX_FIT_PRODUCTS = 48;

/** The route's query parameters. */
export const SAVED_FIT_QUERY = { lang: "lang", products: "products" } as const;

/** A saved appliance as the answer names it. */
export type FitAppliance = { id: string; name: string; path: string };

/**
 * The route's answer:
 * - not signed in, or a session that ended: nothing to show;
 * - signed in: the customer's appliances, and for each product that fits at
 *   least one of them, those it fits, by appliance id. A product that fits
 *   none is left out.
 */
export type SavedFitAnswer =
  | { signedIn: false }
  | {
      signedIn: true;
      appliances: FitAppliance[];
      fits: Record<string, string[]>;
    };

/**
 * The product ids a query names, comma-separated, without repeats: null when
 * the list is empty, longer than MAX_FIT_PRODUCTS, or holds anything but
 * positive integers, so a malformed request costs no query.
 */
export function parseProductIds(value: string | null): number[] | null {
  if (!value) return null;
  const parts = value.split(",");
  if (parts.length > MAX_FIT_PRODUCTS) return null;
  const ids = new Set<number>();
  for (const part of parts) {
    if (!/^[1-9][0-9]{0,9}$/.test(part)) return null;
    const id = Number(part);
    if (id > 2_147_483_647) return null;
    ids.add(id);
  }
  return [...ids];
}

/** The route's address for a language and products, at most MAX_FIT_PRODUCTS. */
export function savedFitUrl(
  lang: string,
  productIds: readonly number[],
): string {
  const params = new URLSearchParams({
    [SAVED_FIT_QUERY.lang]: lang,
    [SAVED_FIT_QUERY.products]: productIds.join(","),
  });
  return `${SAVED_FIT_ROUTE}?${params}`;
}
