// A recently viewed history for the product page's Lighthouse runs (issue
// #162, owner decision of 2026-11-16): the page is measured as a returning
// visitor sees it, with the list filled.
//
// A Chrome of its own, on a new profile folder, opens the measured page,
// follows the first SEEDED_PRODUCTS links of its related list (data-list,
// AGENTS.md section 3), each checked to be a product page, then opens the
// measured page again and checks its list shows exactly those products. It
// then closes, and the profile's cache folders are deleted: Lighthouse starts
// its own Chrome on that profile (--user-data-dir, the last one on Chrome's
// command line wins) with its storage reset off, so local storage is kept
// while the HTTP cache, the code cache and the connections start cold, as on
// an unseeded run.
//
// For product-mine (issue #215), the profile also holds the run account's
// two cookies, set before the first page opens and kept in the profile with
// an expiry, so its pages are signed in as in a customer's own browser: the
// signed-in marker and the fit answers read document.cookie, which headers
// sent by Lighthouse would not fill. The measured page, opened last, must
// show the answer for the account's saved appliance.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type CookieData, type Page } from "puppeteer-core";
import { HISTORY_KEY } from "../site/history.ts";

/** How many products the history holds before the measured page opens. */
export const SEEDED_PRODUCTS = 3;

/** The related list the seeded products are read from (site/related.tsx). */
const RELATED_LINKS = 'main ul[data-list="related"] > li > a';
const SHOWN_LINKS = 'main [data-recently-viewed="list"] ul > li > a';
/** The product page's answer for a saved appliance the product fits (site/saved-fit-answer.tsx). */
const FITTING_ANSWER = 'main .saved-fit [data-saved-fit-line="fits"]';

/** A cookie the profile keeps for the measured site: a name, a value, and whether scripts may read it. */
export type ProfileCookie = { name: string; value: string; httpOnly: boolean };

/** Chrome's cache folders in a profile; local storage is elsewhere. */
const CACHE_FOLDERS = ["Cache", "Code Cache", "GPUCache", "DawnCache"];

/**
 * The system's Chrome: CHROME_PATH, else the stable channel's installation.
 * scripts/lighthouse.ts passes the same one to every Lighthouse CI collect,
 * so the seeding and all the runs use one browser.
 */
export const chromePath = async (): Promise<string> =>
  process.env.CHROME_PATH || (await puppeteer.executablePath("chrome"));

async function open(page: Page, url: string): Promise<void> {
  const response = await page.goto(url, { waitUntil: "load" });
  const status = response?.status() ?? 0;
  // A page opened again may be revalidated from the cache (304). Anything
  // else, a mitigation included, stops everything at once, with no retry
  // (AGENTS.md, section 2).
  if (status !== 200 && status !== 304)
    throw new Error(
      `Seeding: ${new URL(url).pathname} answered ${status}; no retry.`,
    );
  const template = await page.$eval("main", (main) =>
    main.getAttribute("data-template"),
  );
  if (template !== "product")
    throw new Error(
      `Seeding: ${new URL(url).pathname} is a ${template ?? "unmarked"} page, not a product page.`,
    );
}

/** How many products the stored history holds, once the page's script ran. */
const waitForHistory = (page: Page, count: number) =>
  page.waitForFunction(
    (key, expected) => {
      try {
        const value = JSON.parse(window.localStorage.getItem(key) ?? "[]");
        return Array.isArray(value) && value.length >= expected;
      } catch {
        return false;
      }
    },
    { timeout: 30_000 },
    HISTORY_KEY,
    count,
  );

/**
 * Seeds a new profile for one Lighthouse run of the product page at url, and
 * returns its folder, which the caller deletes after the run.
 */
export async function seedProfile(
  url: string,
  headers: Record<string, string>,
  chrome: string,
  cookies: ProfileCookie[] = [],
): Promise<string> {
  const profile = mkdtempSync(join(tmpdir(), "lighthouse-profile-"));
  const browser = await puppeteer.launch({
    executablePath: chrome,
    userDataDir: profile,
    headless: true,
  });
  try {
    if (cookies.length > 0) {
      const { hostname, protocol } = new URL(url);
      // A day: longer than the runs, and an expiry makes Chrome write the
      // cookies to the profile, which a session cookie never is.
      const expires = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
      await browser.setCookie(
        ...cookies.map(
          (cookie): CookieData => ({
            ...cookie,
            domain: hostname,
            path: "/",
            secure: protocol === "https:",
            sameSite: "Lax",
            expires,
          }),
        ),
      );
    }
    const page = await browser.newPage();
    await page.setExtraHTTPHeaders(headers);
    await open(page, url);
    const links = await page.$$eval(RELATED_LINKS, (anchors) =>
      anchors.map((a) => (a as HTMLAnchorElement).href),
    );
    const seeded = [...new Set(links)].slice(0, SEEDED_PRODUCTS);
    if (seeded.length < SEEDED_PRODUCTS)
      throw new Error(
        `Seeding: ${new URL(url).pathname} lists ${seeded.length} related products, fewer than ${SEEDED_PRODUCTS}.`,
      );
    for (const [index, link] of seeded.entries()) {
      await open(page, link);
      // The measured page is the first entry, then each product opened.
      await waitForHistory(page, index + 2);
    }
    await open(page, url);
    await page.waitForSelector(SHOWN_LINKS, { timeout: 30_000 });
    const shown = await page.$$eval(SHOWN_LINKS, (anchors) =>
      anchors.map((a) => (a as HTMLAnchorElement).href),
    );
    const expected = [...seeded].reverse();
    if (JSON.stringify(shown) !== JSON.stringify(expected))
      throw new Error(
        `Seeding: the list shows ${shown.length} products, not the ${SEEDED_PRODUCTS} opened, newest first.`,
      );
    if (cookies.length > 0) {
      await page.waitForSelector(FITTING_ANSWER, { timeout: 30_000 });
      if (
        !(await page.$eval("html", (html) =>
          html.hasAttribute("data-signed-in"),
        ))
      )
        throw new Error("Seeding: the page is not marked signed in.");
    }
    console.log(
      `Seeded ${new URL(url).pathname} with ${seeded.map((link) => new URL(link).pathname).join(", ")}.`,
    );
  } finally {
    // A graceful close writes local storage to the profile.
    await browser.close();
  }
  for (const folder of CACHE_FOLDERS)
    rmSync(join(profile, "Default", folder), { recursive: true, force: true });
  return profile;
}
