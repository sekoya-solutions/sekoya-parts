"use client";
// The fit with a signed-in customer's saved appliances on card lists (issue
// #215, owner decisions of 2026-12-08, docs/adr/0013-visitor-state.md): one
// check mark beside the price of each card whose product fits at least one
// of them. The server renders the same cards for everyone: the mark's slot
// is empty, of a fixed width, on the price's line, so nothing moves when it
// fills. Each list asks the fit route for its products, in one request per 48
// of them, and only when the account_v1 cookie says a session was opened;
// without JavaScript, or signed out, the slots stay empty.
import { useEffect, useSyncExternalStore } from "react";
import { signedInFromCookies } from "./account-rules.ts";
import {
  MAX_FIT_PRODUCTS,
  type SavedFitAnswer,
  savedFitUrl,
} from "./saved-fit.ts";
import { fitsMine, publishFits, subscribeFits } from "./saved-fit-store.ts";

/** Asks the fit route about a page's products, if signed in, and publishes the answer. */
export async function askFits(
  locale: string,
  productIds: readonly number[],
  signal?: AbortSignal,
): Promise<SavedFitAnswer | null> {
  if (productIds.length === 0 || !signedInFromCookies(document.cookie))
    return null;
  const response = await fetch(savedFitUrl(locale, productIds), {
    signal,
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Fit route: ${response.status}`);
  const answer = (await response.json()) as SavedFitAnswer;
  publishFits(answer);
  return answer;
}

/**
 * A list's requests: one per MAX_FIT_PRODUCTS products, so one for every
 * list but a model page with more parts. It renders nothing.
 */
export function SavedFitBatch({
  locale,
  productIds,
}: {
  locale: string;
  productIds: number[];
}) {
  const key = productIds.join(",");
  useEffect(() => {
    const controller = new AbortController();
    const ids = key ? key.split(",").map(Number) : [];
    for (let start = 0; start < ids.length; start += MAX_FIT_PRODUCTS)
      // A failure leaves its marks empty: they read as for a visitor.
      askFits(
        locale,
        ids.slice(start, start + MAX_FIT_PRODUCTS),
        controller.signal,
      ).catch(() => undefined);
    return () => controller.abort();
  }, [locale, key]);
  return null;
}

/** The check mark beside a card's price, empty until its product fits. */
export function FitMark({ id, label }: { id: number; label: string }) {
  const fits = useSyncExternalStore(
    subscribeFits,
    () => fitsMine(id),
    () => false,
  );
  return (
    <span className="fit-mark" data-fit-mark={fits ? "fits" : ""}>
      {fits && <FitMarkIcon label={label} />}
    </span>
  );
}

/** The mark itself, also rendered by the server on pages that read the request. */
export function FitMarkIcon({ label }: { label: string }) {
  return (
    <>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="24"
        height="24"
        focusable="false"
      >
        <title>{label}</title>
        <circle cx="12" cy="12" r="11" fill="currentColor" />
        <path
          d="m7 12.5 3.2 3.2L17 9"
          fill="none"
          stroke="#fff"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="sr-only">{label}</span>
    </>
  );
}
