// Saved appliances' rules (issue #215): what a form may send, what a card
// shows, the fit route's product list, and the signed-in marker's script,
// run against a stand-in document.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_NOTICES,
  DONE_NOTICES,
  isAccountNotice,
  signedInFromCookies,
} from "../site/account-rules.ts";
import {
  APPLIANCE_LABEL_MAX,
  applianceName,
  MAX_APPLIANCES,
  parseApplianceLabel,
  parseModelId,
} from "../site/saved-appliances.ts";
import {
  MAX_FIT_PRODUCTS,
  parseProductIds,
  SAVED_FIT_ROUTE,
  savedFitUrl,
} from "../site/saved-fit.ts";
import {
  SIGNED_IN_ATTRIBUTE,
  SIGNED_IN_SCRIPT,
} from "../site/signed-in-marker.tsx";

describe("a model id", () => {
  it("is a positive integer a PostgreSQL integer column holds", () => {
    expect(parseModelId("1")).toBe(1);
    expect(parseModelId("894603")).toBe(894603);
    expect(parseModelId("2147483647")).toBe(2147483647);
  });

  it("refuses anything else", () => {
    for (const value of [
      "",
      "0",
      "007",
      "-1",
      "1.5",
      "1e3",
      " 12",
      "12 ",
      "2147483648",
      "99999999999",
      "abc",
      undefined,
      null,
      12,
      ["12"],
    ])
      expect(parseModelId(value), String(value)).toBeNull();
  });
});

describe("an appliance's name", () => {
  it("is optional, trimmed, with inner runs of spaces made one", () => {
    expect(parseApplianceLabel(undefined)).toBe("");
    expect(parseApplianceLabel("   ")).toBe("");
    expect(parseApplianceLabel("  Lave-vaisselle   cuisine ")).toBe(
      "Lave-vaisselle cuisine",
    );
  });

  it("holds at most 40 characters, counted as a visitor counts them", () => {
    expect(APPLIANCE_LABEL_MAX).toBe(40);
    expect(parseApplianceLabel("é".repeat(40))).toBe("é".repeat(40));
    expect(parseApplianceLabel("🧺".repeat(40))).toBe("🧺".repeat(40));
    expect(parseApplianceLabel("a".repeat(41))).toBeNull();
  });

  it("is one line, with no control character", () => {
    expect(parseApplianceLabel("Four\ncuisine")).toBeNull();
    expect(parseApplianceLabel("Four\tcuisine")).toBeNull();
    expect(parseApplianceLabel("Four\u0085")).toBeNull();
  });

  it("is shown, or the model's brand and reference when none was given", () => {
    const model = { brand: "Bedoren", reference: "CDJ6A3-60" };
    expect(applianceName({ ...model, label: "Cuisine" })).toBe("Cuisine");
    expect(applianceName({ ...model, label: "" })).toBe("Bedoren CDJ6A3-60");
  });

  it("keeps the owner's cap", () => {
    expect(MAX_APPLIANCES).toBe(5);
  });
});

describe("the appliances' notices", () => {
  it("are account notices, read as a status unless they refuse", () => {
    for (const notice of [
      "appliance-added",
      "appliance-renamed",
      "appliance-removed",
      "appliance-already",
      "appliance-full",
      "appliance-invalid",
      "appliance-missing",
      "appliance-sign-in",
    ]) {
      expect(isAccountNotice(notice), notice).toBe(true);
      expect(ACCOUNT_NOTICES).toContain(notice);
    }
    expect(DONE_NOTICES).toEqual(
      expect.arrayContaining([
        "appliance-added",
        "appliance-renamed",
        "appliance-removed",
        // Nothing went wrong: saved already, or an invitation to sign in.
        "appliance-already",
        "appliance-sign-in",
      ]),
    );
    for (const refusal of [
      "appliance-full",
      "appliance-invalid",
      "appliance-missing",
    ] as const)
      expect(DONE_NOTICES, refusal).not.toContain(refusal);
  });
});

describe("the fit route's products", () => {
  it("are read without repeats, up to a listing page's cards", () => {
    expect(parseProductIds("12")).toEqual([12]);
    expect(parseProductIds("3,1,3,2")).toEqual([3, 1, 2]);
    const page = Array.from({ length: MAX_FIT_PRODUCTS }, (_, n) => n + 1);
    expect(parseProductIds(page.join(","))).toEqual(page);
  });

  it("refuse an empty, longer or malformed list, so it costs no query", () => {
    const tooMany = Array.from(
      { length: MAX_FIT_PRODUCTS + 1 },
      (_, n) => n + 1,
    );
    for (const value of [
      null,
      "",
      tooMany.join(","),
      "1,,2",
      "1,",
      "0",
      "1,-2",
      "1, 2",
      "2147483648",
      "1;DROP",
    ])
      expect(parseProductIds(value), String(value)).toBeNull();
  });

  it("are asked at the route's address, in one parameter", () => {
    const url = new URL(savedFitUrl("fr", [3, 1, 2]), "https://example.test");
    expect(url.pathname).toBe(SAVED_FIT_ROUTE);
    expect(url.searchParams.get("lang")).toBe("fr");
    expect(parseProductIds(url.searchParams.get("products"))).toEqual([
      3, 1, 2,
    ]);
  });
});

describe("the signed-in marker", () => {
  /** Runs the script against a document with these cookies; the attributes it set. */
  function mark(cookie: string) {
    const set = new Map<string, string>();
    runInNewContext(SIGNED_IN_SCRIPT, {
      document: {
        cookie,
        documentElement: {
          setAttribute: (name: string, value: string) => set.set(name, value),
        },
      },
    });
    return set;
  }

  it("marks the page exactly when signedInFromCookies says signed in", () => {
    for (const cookie of [
      "account_v1=1",
      "cart_v1=1_2; account_v1=1",
      " account_v1=1 ;cart_v1=3",
      "",
      "account_v1=0",
      "xaccount_v1=1",
      "cart_v1=account_v1=1",
      "account_v1=11",
    ]) {
      const set = mark(cookie);
      expect(set.has(SIGNED_IN_ATTRIBUTE), cookie).toBe(
        signedInFromCookies(cookie),
      );
      if (set.size > 0) expect([...set]).toEqual([[SIGNED_IN_ATTRIBUTE, ""]]);
    }
  });

  it("is a constant of the site's own: no visitor data, no request", () => {
    expect(SIGNED_IN_SCRIPT).not.toMatch(/fetch|XMLHttpRequest|src=|import/);
    expect(SIGNED_IN_SCRIPT).not.toMatch(/<\/script/i);
  });
});
