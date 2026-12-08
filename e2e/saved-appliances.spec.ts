// Saved appliances (issue #215): saved from the account page's finder or
// from a model's page, signed in or through sign-in and sign-up; renamed and
// removed with forms that work without JavaScript; capped at five; the
// product page's answer for each of them, with its room reserved only on a
// signed-in page; one check mark on the cards of every list whose product
// fits one of them; and the fit route, private, refusing what it should.
// Each test signs up its own account, under a random username. Models are
// read from a product page's reference list, by its marker (AGENTS.md,
// section 3).
import { randomBytes } from "node:crypto";
import {
  type APIRequestContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { productReference } from "../catalog/generator.ts";
import { SESSION_COOKIE, SIGNED_IN_COOKIE } from "../site/account-rules.ts";
import {
  accountPagePath,
  accountPath,
  cartPath,
  SEARCH_WORDS,
} from "../site/addresses.ts";
import { getDictionary } from "../site/dictionary.ts";
import { MAX_APPLIANCES } from "../site/saved-appliances.ts";
import { MAX_FIT_PRODUCTS, SAVED_FIT_ROUTE } from "../site/saved-fit.ts";
import { SIGNED_IN_ATTRIBUTE } from "../site/signed-in-marker.tsx";
import { productAddress } from "./addresses.ts";

const BASE = "http://localhost:3100";
const ACCOUNT = accountPath("fr");
const PASSWORD = "a demo password, long enough";
const PRODUCT = 2;
const fr = getDictionary("fr");

const username = () => `e2e-${randomBytes(5).toString("hex")}`;
const main = (page: Page) => page.locator("main");
const notice = (page: Page, name: string) =>
  page.locator(`main [data-account-notice="${name}"]`);
const form = (page: Page, name: string) =>
  page.locator(`main form[data-account-form="${name}"]`);
const cards = (page: Page) =>
  page.locator('main ul[data-list="appliances"] > li');
const fitRequests = (page: Page) => {
  const seen: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === SAVED_FIT_ROUTE)
      seen.push(request.url());
  });
  return seen;
};

/** Clicks a form's button and waits for the page the account route leads to. */
async function submit(page: Page, button: Locator) {
  const landed = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      response.request().isNavigationRequest() &&
      (response.request().redirectedFrom()?.url().endsWith("/api/account") ??
        false),
  );
  await button.click();
  await landed;
  await page.waitForLoadState("domcontentloaded");
}

/** Signs up from the sign-up page, at `address` when it carries a model to save. */
async function signUp(page: Page, address = accountPagePath("fr", "sign-up")) {
  if (!page.url().endsWith(address)) await page.goto(address);
  const signUpForm = form(page, "sign-up");
  await signUpForm.getByLabel("Nom d’utilisateur").fill(username());
  await signUpForm.getByLabel("Mot de passe", { exact: true }).fill(PASSWORD);
  await signUpForm.getByLabel("Confirmez le mot de passe").fill(PASSWORD);
  await submit(page, signUpForm.getByRole("button", { name: fr.signUpButton }));
  await expect(main(page).locator('[data-account="signed-in"]')).toBeVisible();
}

/** The models a product page lists: "Brand REFERENCE" and their addresses. */
async function references(page: Page, address: string) {
  await page.goto(address);
  return page
    .locator('main ul[data-list="references"] > li > a')
    .evaluateAll((anchors) =>
      anchors.map((a) => ({
        name: a.textContent ?? "",
        href: a.getAttribute("href") ?? "",
      })),
    );
}

/** A model's id, which its page's "Add to my appliances" form carries. */
async function modelId(page: Page, href: string) {
  await page.goto(href);
  await expect(main(page)).toHaveAttribute("data-template", "model");
  return (await page
    .locator('main form[data-add-appliance] input[name="model"]')
    .inputValue()) as string;
}

/** Saves a model through the account route, as the model page's form does. */
async function save(request: APIRequestContext, model: string) {
  const response = await request.post("/api/account", {
    form: { lang: "fr", intent: "appliance-add", model },
    headers: { Origin: BASE },
    maxRedirects: 0,
  });
  return response.headers().location ?? "";
}

/** A model product 2 fits, and one it does not, with their ids. */
async function twoModels(page: Page, request: APIRequestContext) {
  const own = await references(
    page,
    await productAddress(request, "fr", PRODUCT),
  );
  const fitting = own[0];
  if (!fitting) throw new Error("Product 2 lists no model: load the catalog.");
  const hrefs = new Set(own.map((model) => model.href));
  for (let id = 40; id < 60; id++)
    for (const model of await references(
      page,
      await productAddress(request, "fr", id),
    ))
      if (!hrefs.has(model.href))
        return {
          fitting: { ...fitting, id: await modelId(page, fitting.href) },
          other: { ...model, id: await modelId(page, model.href) },
        };
  throw new Error("No model outside product 2's list.");
}

test.describe("the account page", () => {
  test("saves an appliance with the finder, then renames and removes it", async ({
    page,
  }) => {
    await signUp(page);
    await expect(main(page).locator('[data-appliances="none"]')).toBeVisible();
    const finder = page.locator(
      'main [data-account-form="appliance-add"] form[data-finder="save"]',
    );
    const brand = finder.getByRole("combobox", { name: fr.finderBrand });
    await expect(brand).not.toHaveAttribute("readonly");
    await brand.click();
    await finder
      .locator('[data-list="finder-brands"] [role="option"]')
      .first()
      .click();
    const type = finder.getByLabel(fr.finderType);
    await expect(type).toBeEnabled();
    await type.selectOption(
      (await type
        .locator("option:not([disabled])")
        .first()
        .getAttribute("value")) as string,
    );
    const model = finder.getByRole("combobox", { name: fr.finderModel });
    await model.click();
    const option = finder
      .locator('[data-list="finder-models"] [role="option"]')
      .first();
    const reference = (await option.textContent()) as string;
    await option.click();
    await finder.getByLabel(fr.applianceLabel).fill("  Four   cuisine ");
    await submit(
      page,
      finder.getByRole("button", { name: fr.applianceAddButton }),
    );

    await expect(notice(page, "appliance-added")).toContainText(reference);
    // The notice links back to the model's page.
    const back = notice(page, "appliance-added").locator("[data-notice-model]");
    await expect(back).toContainText(reference);
    await expect(cards(page)).toHaveCount(1);
    await expect(
      cards(page).first().locator("[data-appliance-name]"),
    ).toHaveText("Four cuisine");
    await back.click();
    await expect(main(page)).toHaveAttribute("data-template", "model");
    await expect(main(page)).toContainText(reference);
  });

  for (const javaScriptEnabled of [true, false])
    test(`renames, refuses a bad name and removes ${javaScriptEnabled ? "with" : "without"} JavaScript`, async ({
      browser,
      page,
      request,
    }) => {
      const { fitting } = await twoModels(page, request);
      const context = await browser.newContext({ javaScriptEnabled });
      try {
        const tab = await context.newPage();
        await signUp(tab);
        await save(tab.request, fitting.id);
        await tab.goto(ACCOUNT);
        const card = cards(tab).first();
        await expect(card.locator("[data-appliance-name]")).toHaveText(
          fitting.name,
        );

        const rename = card.locator(
          'form[data-account-form="appliance-rename"]',
        );
        await rename.getByLabel(fr.applianceLabel).fill("Cave");
        await submit(
          tab,
          rename.getByRole("button", { name: fr.applianceRename }),
        );
        await expect(notice(tab, "appliance-renamed")).toBeVisible();
        await expect(card.locator("[data-appliance-name]")).toHaveText("Cave");

        // Too long a name, which the field itself never sends, is refused
        // by the route, and the old one kept.
        const refused = await tab.request.post("/api/account", {
          form: {
            lang: "fr",
            intent: "appliance-rename",
            id: (await card.getAttribute("data-appliance")) as string,
            label: "x".repeat(41),
          },
          headers: { Origin: BASE },
          maxRedirects: 0,
        });
        expect(refused.headers().location).toContain(
          "account=appliance-invalid",
        );
        await tab.reload();
        await expect(card.locator("[data-appliance-name]")).toHaveText("Cave");

        // An empty name shows the model's brand and reference again.
        await rename.getByLabel(fr.applianceLabel).fill("");
        await submit(
          tab,
          rename.getByRole("button", { name: fr.applianceRename }),
        );
        await expect(card.locator("[data-appliance-name]")).toHaveText(
          fitting.name,
        );

        await submit(
          tab,
          card.getByRole("button", {
            name: new RegExp(`^${fr.applianceRemove}`),
          }),
        );
        await expect(notice(tab, "appliance-removed")).toBeVisible();
        await expect(cards(tab)).toHaveCount(0);
      } finally {
        await context.close();
      }
    });

  test("keeps at most five, then hides the finder and refuses a sixth", async ({
    page,
    request,
  }) => {
    const own = await references(
      page,
      await productAddress(request, "fr", PRODUCT),
    );
    const ids: string[] = [];
    for (const model of own.slice(0, MAX_APPLIANCES + 1))
      ids.push(await modelId(page, model.href));
    expect(ids).toHaveLength(MAX_APPLIANCES + 1);

    await signUp(page);
    for (const id of ids.slice(0, MAX_APPLIANCES))
      expect(await save(page.request, id)).toContain("account=appliance-added");
    expect(await save(page.request, ids[0] as string)).toContain(
      "account=appliance-already",
    );
    expect(await save(page.request, ids[MAX_APPLIANCES] as string)).toContain(
      "account=appliance-full",
    );
    await page.goto(ACCOUNT);
    await expect(cards(page)).toHaveCount(MAX_APPLIANCES);
    await expect(main(page).locator('[data-appliances="full"]')).toBeVisible();
    await expect(
      main(page).locator('[data-account-form="appliance-add"]'),
    ).toHaveCount(0);
  });
});

test.describe("a model's page", () => {
  for (const javaScriptEnabled of [true, false])
    test(`leads a visitor who is not signed in to sign up, then saves the model ${javaScriptEnabled ? "with" : "without"} JavaScript`, async ({
      browser,
      page,
      request,
    }) => {
      const { fitting } = await twoModels(page, request);
      const context = await browser.newContext({ javaScriptEnabled });
      try {
        const tab = await context.newPage();
        await tab.goto(fitting.href);
        await tab
          .locator("main form[data-add-appliance]")
          .getByRole("button", { name: fr.applianceAddToMine })
          .click();
        await tab.waitForURL(/account=appliance-sign-in/);
        await expect(notice(tab, "appliance-sign-in")).toContainText(
          fitting.name,
        );
        // The sign-in form carries the model on; so does the sign-up link.
        await expect(
          form(tab, "sign-in").locator('input[name="model"]'),
        ).toHaveValue(fitting.id);
        const link = tab.getByRole("link", { name: fr.signUpLink });
        await expect(link).toHaveAttribute("href", /\?model=\d+$/);
        await link.click();
        await signUp(
          tab,
          new URL(tab.url()).pathname + new URL(tab.url()).search,
        );

        await expect(notice(tab, "appliance-added")).toContainText(
          fitting.name,
        );
        await expect(cards(tab)).toHaveCount(1);
        await expect(
          notice(tab, "appliance-added").locator("[data-notice-model]"),
        ).toHaveAttribute("href", fitting.href);
      } finally {
        await context.close();
      }
    });

  test("saves the model for a signed-in customer without leaving the page", async ({
    page,
    request,
  }) => {
    const { fitting } = await twoModels(page, request);
    await signUp(page);
    await page.goto(fitting.href);
    const add = page.locator("main form[data-add-appliance]");
    const status = add.locator("[data-add-appliance-status]");
    await add.getByRole("button", { name: fr.applianceAddToMine }).click();
    await expect(status).toHaveAttribute(
      "data-add-appliance-status",
      "appliance-added",
    );
    await expect(status).toContainText(fr.applianceAddedShort);
    expect(new URL(page.url()).pathname).toBe(fitting.href);
    await add.getByRole("button", { name: fr.applianceAddToMine }).click();
    await expect(status).toHaveAttribute(
      "data-add-appliance-status",
      "appliance-already",
    );
    await status.getByRole("link", { name: fr.applianceSeeAll }).click();
    await expect(cards(page)).toHaveCount(1);
  });
});

test.describe("the fit answers", () => {
  test("say which appliances a product fits, in room reserved for signed-in pages only", async ({
    page,
    request,
  }) => {
    const { fitting, other } = await twoModels(page, request);
    const product = await productAddress(request, "fr", PRODUCT);
    const answer = (tab: Page) => tab.locator("main .saved-fit");

    // Not signed in: no marker, no room, no request.
    const asked = fitRequests(page);
    await page.goto(product);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("html")).not.toHaveAttribute(SIGNED_IN_ATTRIBUTE);
    expect((await answer(page).boundingBox())?.height).toBe(0);
    expect(asked).toEqual([]);

    // Signed in, nothing saved: one line, to the account page.
    await signUp(page);
    await page.goto(product);
    await expect(page.locator("html")).toHaveAttribute(SIGNED_IN_ATTRIBUTE, "");
    const none = answer(page).locator("[data-saved-fit-none] a");
    await expect(none).toHaveText(fr.savedFitNone);
    await expect(none).toHaveAttribute("href", ACCOUNT);

    // Two saved: one fits, one does not, each linking to its model.
    // Five lines reserved, the most a customer can save.
    const reserved = await answer(page).evaluate((e) => {
      const style = getComputedStyle(e);
      return (
        Number.parseFloat(style.minHeight) / Number.parseFloat(style.lineHeight)
      );
    });
    expect(reserved).toBeCloseTo(MAX_APPLIANCES);
    await save(page.request, fitting.id);
    await save(page.request, other.id);
    await page.goto(product);
    const lines = answer(page).locator('[data-list="saved-fit"] > li');
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toHaveAttribute("data-saved-fit-line", "fits");
    await expect(lines.nth(0)).toContainText(
      fr.savedFitYes.replace("{name}", fitting.name),
    );
    await expect(lines.nth(0).locator("a")).toHaveAttribute(
      "href",
      fitting.href,
    );
    await expect(lines.nth(1)).toHaveAttribute("data-saved-fit-line", "no");
    await expect(lines.nth(1).locator("a")).toHaveAttribute("href", other.href);
  });

  test("mark the cards of every list once, where a part fits", async ({
    page,
    request,
  }) => {
    const { fitting } = await twoModels(page, request);
    await signUp(page);
    await save(page.request, fitting.id);
    const marks = (list: Locator) => list.locator("[data-fit-mark] svg");

    // Every part on the model's own page fits it.
    await page.goto(fitting.href);
    const parts = page
      .locator("main ul.product-list")
      .first()
      .locator(":scope > li");
    await expect(
      marks(page.locator("main ul.product-list").first()),
    ).toHaveCount(await parts.count());
    // One mark per card, whatever the number of appliances it fits.
    for (const card of await parts.all())
      await expect(card.locator("[data-fit-mark] svg")).toHaveCount(1);

    // A category page: one request for its cards, 48 at most.
    const asked = fitRequests(page);
    const product = await productAddress(request, "fr", PRODUCT);
    // A product's address is its category's, then its own slug.
    await page.goto(product.split("/").slice(0, 3).join("/"));
    await expect(main(page)).toHaveAttribute("data-template", "category");
    await page.waitForLoadState("networkidle");
    const listed = await page
      .locator('main ul[data-list="products"] > li')
      .count();
    expect(listed).toBeGreaterThan(0);
    expect(listed).toBeLessThanOrEqual(MAX_FIT_PRODUCTS);
    expect(asked).toHaveLength(1);
    expect(
      new URL(asked[0] as string).searchParams.get("products")?.split(","),
    ).toHaveLength(listed);

    // The search results and the cart, marked on the server.
    await page.goto(`/fr/${SEARCH_WORDS.fr}?q=${productReference(PRODUCT)}`);
    await expect(
      page
        .locator('main ul[data-list="parts"] > li')
        .filter({ hasText: productReference(PRODUCT) })
        .locator(".fit-mark-inline"),
    ).toHaveCount(1);
    await page.request.post("/api/cart", {
      form: {
        lang: "fr",
        intent: "add",
        product: String(PRODUCT),
        quantity: "1",
      },
      headers: { Origin: BASE },
      maxRedirects: 0,
    });
    const html = await (await page.request.get(cartPath("fr"))).text();
    expect(html).toMatch(/fit-mark-inline/);
  });
});

test.describe("the fit route", () => {
  test("answers privately, refuses another site and a malformed list", async ({
    page,
    request,
  }) => {
    const ok = await request.get(`${SAVED_FIT_ROUTE}?lang=fr&products=2`);
    expect(ok.status()).toBe(200);
    expect(ok.headers()["cache-control"]).toBe("private, no-store");
    expect(await ok.json()).toEqual({ signedIn: false });

    const tooMany = Array.from(
      { length: MAX_FIT_PRODUCTS + 1 },
      (_, n) => n + 1,
    );
    for (const query of [
      "lang=fr&products=1,,2",
      `lang=fr&products=${tooMany.join(",")}`,
      "lang=xx&products=2",
      "lang=fr",
    ])
      expect((await request.get(`${SAVED_FIT_ROUTE}?${query}`)).status()).toBe(
        400,
      );

    expect(
      (
        await request.get(`${SAVED_FIT_ROUTE}?lang=fr&products=2`, {
          headers: { "Sec-Fetch-Site": "cross-site" },
        })
      ).status(),
    ).toBe(403);

    // Signed in, the customer's own appliances only, and Payload's API has
    // no route to the table: it is not one of its collections.
    await signUp(page);
    for (const name of ["customer_appliances", "customer-appliances"])
      expect((await page.request.get(`/api/${name}`)).status()).toBe(404);
    const mine = await page.request.get(
      `${SAVED_FIT_ROUTE}?lang=fr&products=2`,
    );
    expect(await mine.json()).toEqual({
      signedIn: true,
      appliances: [],
      fits: {},
    });
  });
  test("deletes both sign-in cookies once their session has ended elsewhere", async ({
    playwright,
    request,
  }) => {
    // No sign-in cookie: nothing to delete, and no cookie set.
    const anonymous = await request.get(
      `${SAVED_FIT_ROUTE}?lang=fr&products=2`,
    );
    expect(anonymous.headers()["set-cookie"]).toBeUndefined();

    const post = (context: APIRequestContext, form: Record<string, string>) =>
      context.post("/api/account", {
        form: { lang: "fr", ...form },
        headers: { Origin: BASE },
        maxRedirects: 0,
      });
    const here = await playwright.request.newContext({ baseURL: BASE });
    let elsewhere: APIRequestContext | null = null;
    try {
      expect(
        (
          await post(here, {
            intent: "sign-up",
            username: username(),
            password: PASSWORD,
            confirm: PASSWORD,
          })
        ).status(),
      ).toBe(303);
      // The same session in a second browser, which this one then ends.
      elsewhere = await playwright.request.newContext({
        baseURL: BASE,
        storageState: await here.storageState(),
      });
      const names = async (context: APIRequestContext) =>
        (await context.storageState()).cookies.map((c) => c.name).sort();
      expect(await names(elsewhere)).toEqual(
        [SESSION_COOKIE, SIGNED_IN_COOKIE].sort(),
      );
      await post(here, { intent: "sign-out" });

      const stale = await elsewhere.get(
        `${SAVED_FIT_ROUTE}?lang=fr&products=2`,
      );
      expect(await stale.json()).toEqual({ signedIn: false });
      expect(await names(elsewhere)).toEqual([]);
    } finally {
      await elsewhere?.dispose();
      await here.dispose();
    }
  });
});
