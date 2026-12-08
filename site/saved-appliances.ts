// A demo account's saved appliances (issue #215,
// docs/adr/0014-customer-accounts.md): at most MAX_APPLIANCES per account,
// each an existing appliance model with an optional name. Shared by Payload's
// customers collection, the account route, the account and model pages and
// the fit answers. Pure values and functions with no Payload, Next.js or
// React import, so the browser components and the tests read them too.

/** Saved appliances per account (owner decision, 2026-12-08). */
export const MAX_APPLIANCES = 5;

/** The longest name a customer gives an appliance, in characters. */
export const APPLIANCE_LABEL_MAX = 40;

/**
 * The form field naming the model to save, on the account and model pages,
 * and the account pages' query parameter of the same name: the model a
 * notice is about, which the account page links back to, and on the sign-in
 * and sign-up pages the model to save once the visitor is signed in, which
 * their forms carry on.
 */
export const APPLIANCE_MODEL_FIELD = "model";

/** The form field holding an appliance's optional name. */
export const APPLIANCE_LABEL_FIELD = "label";

// Control characters, line breaks included: a name is one line.
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is what it finds.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The largest id a PostgreSQL integer column holds. */
const MAX_ID = 2_147_483_647;

/** A model's id from a form field or a query: digits only, never 0. */
export function parseModelId(value: unknown): number | null {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,9}$/.test(value))
    return null;
  const id = Number(value);
  return id <= MAX_ID ? id : null;
}

/**
 * An appliance's name as stored, trimmed with inner runs of spaces made one,
 * "" when none was given, or null when it is too long or holds a control
 * character. Lengths are counted in code points, as a visitor counts.
 */
export function parseApplianceLabel(value: unknown): string | null {
  const label =
    typeof value === "string" ? value.trim().replace(/ {2,}/g, " ") : "";
  if ([...label].length > APPLIANCE_LABEL_MAX || CONTROL.test(label))
    return null;
  return label;
}

/** A saved appliance as the pages and the fit answers show it. */
export type SavedAppliance = {
  /** The row's id, which renaming and removing name. */
  id: string;
  modelId: number;
  label: string;
  brand: string;
  /** Its brand's slug, which the model page's address holds. */
  brandSlug: string;
  reference: string;
};

/** What a customer reads for an appliance: its name, or its brand and model. */
export const applianceName = (
  appliance: Pick<SavedAppliance, "label" | "brand" | "reference">,
): string => appliance.label || `${appliance.brand} ${appliance.reference}`;
