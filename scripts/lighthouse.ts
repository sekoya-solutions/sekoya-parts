// Runs Lighthouse CI against a ready Vercel deployment
// (docs/adr/0004-testing-and-ci.md, issues #57, #59, #61 and #67): a preview
// at its own address, or production at its public address. It writes the figures of each address to the job
// summary and to lighthouse-figures.json, and the reports of every run to
// lighthouse-reports/, which the workflow uploads. It exits with 1 when an
// address's median performance is below 90 (95 before Phase 4, issue #141)
// or its median accessibility below 95, after
// writing all of these.
//
// Usage: node scripts/lighthouse.ts <environment> <deployment URL> <page>=<path>...
// <environment> is Vercel's name for it ("Production", "Preview"...).
// <page> is the template measured, such as home, which names its check.
// It reads the bypass secret from VERCEL_AUTOMATION_BYPASS_SECRET on both
// targets: a preview needs it past Vercel's sign-in, and since issue #135 it
// keeps the firewall's Bot Protection from challenging production's runs.
// The secret is sent as a header only, never printed or put in a URL.
// Production is measured at its public address once its commit header names
// DEPLOY_SHA. Lighthouse copies its
// settings, headers included, into every report, so each report is redacted
// and checked for the secret before it is saved, and Lighthouse CI's own
// reports are deleted at the end.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ACCOUNT_NOTICE_PARAM,
  ACCOUNT_ROUTE,
  SESSION_COOKIE,
  SIGNED_IN_COOKIE,
} from "../site/account-rules.ts";
import {
  accountPath,
  checkoutPagePath,
  MODEL_WORDS,
} from "../site/addresses.ts";
import { CART_COOKIE, serializeCart } from "../site/cart.ts";
import { CHECKOUT_COOKIE, CHECKOUT_ROUTE } from "../site/checkout-rules.ts";
import { COMMIT_HEADER } from "../site/commit.ts";
import {
  belowThreshold,
  bypassHeaders,
  CATEGORIES,
  type CategoryId,
  CRAWLABLE_AUDIT,
  categoryScore,
  commitMismatch,
  crawlableMismatch,
  FIGURES_FILE,
  type Figures,
  firstMainLink,
  gateText,
  linkedAddress,
  MEASURES,
  mainTemplate,
  NOINDEX_TEMPLATES,
  PREVIEW_SKIPPED_AUDITS,
  PRODUCTION_URL,
  pageArguments,
  postForm,
  REPORTS_DIR,
  refusedRequests,
  reportFiles,
  sameOriginPath,
  scoresTable,
  skippedAudits,
  splitWarmUp,
  targetOf,
  templateOf,
  toolbarRequests,
} from "./lighthouse-report.ts";
import {
  chromePath,
  type ProfileCookie,
  SEEDED_PRODUCTS,
  seedProfile,
} from "./lighthouse-seed.ts";
import { isAllowed, parseRobots } from "./robots-match.ts";

// Measured runs per address; each address also gets one warm-up run first,
// which is not counted (splitWarmUp). Three since issue #162, to keep CI
// shorter (owner decision, 2026-11-16).
const RUNS = 3;
// The template measured with a recently viewed history (issue #162): its
// warm-up run has none, and each measured run starts from a profile that
// scripts/lighthouse-seed.ts filled, which the element count confirms.
const SEEDED_PAGE = "product";
// The product page signed in (issue #215, owner decision of 2026-12-08):
// the run's own account saves the first model of the page's reference list
// (saveApplianceForRun), and each measured run starts from a profile seeded
// as the product page's are, which also holds the account's cookies, so the
// signed-in marker, the fit answer and the related cards' marks run as in a
// customer's browser. The seeding checks the answer shows the appliance.
const MINE_PAGE = "product-mine";
const SEEDED_PAGES = [SEEDED_PAGE, MINE_PAGE];
const LHCI_DIR = ".lighthouseci";
// The cart page (issue #168) is measured with a cart: the cart cookie of
// products 1 to 3, which every catalog holds, sent as a header with every
// request of its runs. The first request checks the page lists the three.
const CART_PAGE = "cart";
const CART_LINES_SEEDED = 3;
const cartHeader = {
  Cookie: `${CART_COOKIE}=${serializeCart(
    Array.from({ length: CART_LINES_SEEDED }, (_, i) => ({
      id: i + 1,
      quantity: 1,
    })),
  )}`,
};

// The account page (issue #178) is measured signed in, as a customer sees
// it, with an account of its own: signUpForRun signs one up through the
// site's account route before the first request, with a random username
// and password made here and kept in memory only, and its session is sent
// as a cookie with every request of its runs. The first request checks the
// page shows it signed in. The account is deleted through "Delete my
// account" once the runs end, whatever their outcome; if that fails, the
// daily purge deletes it 30 days later. The session token is checked out of
// every saved report, like the bypass secret.
//
// Since issue #188, the account is signed up before the first requests, and
// places one demo order through the checkout (placeOrderForRun), so the
// account page is measured with an order in its list, and the order page,
// reached from that list's link, with the same session. The order goes with
// the account when the run deletes it. If the run dies before, the daily
// purge deletes both 30 days later.
const ACCOUNT_PAGE = "account";
const ORDER_PAGE = "order";
const ACCOUNT_PAGES = [ACCOUNT_PAGE, ORDER_PAGE];
type RunAccount = {
  username: string;
  password: string;
  token: string;
  header: Cookie;
};
type Cookie = { Cookie: string };

// The checkout's delivery step (issue #187) is measured with the cart's
// cookie, as the cart page is, and shows its form. The payment step is
// measured with a draft of the run's own: startDraftForRun sends the
// delivery step's form for a fictitious address with the same cart, and
// the draft's checkout cookie goes with every request of its runs. The
// first request checks the page shows the draft. No order is placed: the
// draft is never turned into one, and the daily purge deletes it 24 hours
// later. Its token is checked out of every saved report, like the bypass
// secret.
const CHECKOUT_PAGE = "checkout";
const PAYMENT_PAGE = "payment";
const CART_COOKIE_PAGES = [CART_PAGE, CHECKOUT_PAGE, PAYMENT_PAGE];
type RunDraft = { token: string; header: Cookie };

type Report = {
  requestedUrl: string;
  fetchTime: string;
  runtimeError?: { message: string };
  configSettings: { extraHeaders?: unknown };
  categories: Record<
    CategoryId,
    | { score: number | null; auditRefs?: { id: string; weight: number }[] }
    | undefined
  >;
  audits: Record<
    string,
    | {
        score: number | null;
        scoreDisplayMode?: string;
        details?: {
          debugData?: { totalElements?: number };
          items?: unknown[];
        };
      }
    | undefined
  >;
};

const [environment, deploymentUrl, ...pageArgv] = process.argv.slice(2);
if (!environment || !deploymentUrl || pageArgv.length === 0) {
  console.error(
    "Usage: node scripts/lighthouse.ts <environment> <deployment URL> <page>=<path>...",
  );
  process.exit(2);
}
let pages: ReturnType<typeof pageArguments>;
try {
  pages = pageArguments(pageArgv);
  for (const { address } of pages) linkedAddress(address);
} catch (error) {
  console.error((error as Error).message);
  process.exit(2);
}
const target = targetOf(environment);
const skipped = skippedAudits(target);
const secret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || null;
const expectedCommit = process.env.DEPLOY_SHA ?? "";
let headers: Record<string, string>;
try {
  headers = bypassHeaders(secret);
} catch (error) {
  console.error((error as Error).message);
  process.exit(2);
}
let base = deploymentUrl;
if (target === "production") {
  if (!expectedCommit) {
    console.error("DEPLOY_SHA is not set.");
    process.exit(2);
  }
  // The deployment's own address is behind Vercel's sign-in.
  base = PRODUCTION_URL;
}
// Lighthouse reads these settings through --cli-flags-path, whose parser turns
// numeric strings into numbers, and Chrome then refuses the header ("Invalid
// header value, string expected", run 43262721278).
if (
  Object.values(headers).some((value) => /^\s*-?[\d.]+(e\d+)?\s*$/i.test(value))
) {
  console.error(
    "A header value looks like a number, which Lighthouse would turn into one.",
  );
  process.exit(2);
}

// Nothing from an earlier run is kept or uploaded.
rmSync(REPORTS_DIR, { recursive: true, force: true });
rmSync(FIGURES_FILE, { force: true });

// One request, without following redirects. A mitigation stops everything at
// once, with no retry (AGENTS.md, section 2).
async function request(
  path: string,
  extra: Record<string, string> = {},
): Promise<Response> {
  const response = await fetch(new URL(path, base), {
    headers: { ...headers, ...extra },
    redirect: "manual",
  });
  const blocked =
    response.status === 403 ||
    response.status === 429 ||
    response.headers.has("retry-after");
  if (blocked) {
    console.error(
      `Stopped: ${path} answered ${response.status}; no retry, no further request.`,
    );
    process.exit(1);
  }
  return response;
}

// One form POST to the account or checkout route, as the site's own forms
// send it: from the site's origin, without following the 303. A mitigation
// stops everything, as for request(). It goes on a connection of its own
// (postForm).
const postAccount = (
  fields: Record<string, string>,
  extra: Record<string, string> = {},
): Promise<Response> => postTo(ACCOUNT_ROUTE, fields, extra);

async function postTo(
  route: string,
  fields: Record<string, string>,
  extra: Record<string, string> = {},
): Promise<Response> {
  const response = await postForm(
    new URL(route, base),
    {
      ...headers,
      ...extra,
      Origin: new URL(base).origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    new URLSearchParams({ lang: "fr", ...fields }).toString(),
  );
  if (
    response.status === 403 ||
    response.status === 429 ||
    response.headers.has("retry-after")
  ) {
    console.error(
      `Stopped: ${route} answered ${response.status}; no retry, no further request.`,
    );
    process.exit(1);
  }
  return response;
}

/** Signs up the run's own account and returns its session cookie. */
async function signUpForRun(): Promise<RunAccount> {
  const username = `lighthouse-${randomBytes(6).toString("hex")}`;
  const password = randomBytes(24).toString("base64url");
  const response = await postAccount({
    intent: "sign-up",
    username,
    password,
    confirm: password,
  });
  const location = response.headers.get("location");
  const token = response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0] ?? "")
    .find((pair) => pair.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  if (response.status !== 303 || location !== accountPath("fr") || !token)
    throw new Error(
      `The run's sign-up answered ${response.status} to ${location ?? "nowhere"}${token ? "" : ", with no session"}.`,
    );
  console.log("Signed up the run's own account for the signed-in pages.");
  return {
    username,
    password,
    token,
    header: { Cookie: `${SESSION_COOKIE}=${token}; ${SIGNED_IN_COOKIE}=1` },
  };
}

/** Deletes the run's account; a failure is reported, and the purge remains. */
async function deleteRunAccount(account: RunAccount): Promise<void> {
  const deleted = `${accountPath("fr")}?${ACCOUNT_NOTICE_PARAM}=deleted`;
  try {
    const response = await postAccount(
      { intent: "delete", password: account.password },
      account.header,
    );
    const location = response.headers.get("location");
    if (response.status === 303 && location === deleted)
      console.log("Deleted the run's account.");
    else
      console.log(
        `::warning title=Lighthouse::The run's account was not deleted (${response.status} to ${location ?? "nowhere"}); the daily purge deletes it in 30 days.`,
      );
  } catch (error) {
    console.log(
      `::warning title=Lighthouse::The run's account was not deleted (${(error as Error).message}); the daily purge deletes it in 30 days.`,
    );
  }
}

/** The checkout cookie a checkout route's answer sets, or undefined. */
const checkoutToken = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0] ?? "")
    .find((pair) => pair.startsWith(`${CHECKOUT_COOKIE}=`))
    ?.slice(CHECKOUT_COOKIE.length + 1);

/**
 * Places one demo order of the run's cart for the run's account, as the
 * checkout's two forms do: the delivery step, then "Place order" with the
 * total the payment page shows.
 */
async function placeOrderForRun(account: RunAccount): Promise<void> {
  const signedIn = {
    Cookie: `${cartHeader.Cookie}; ${account.header.Cookie}`,
  };
  const paymentPath = checkoutPagePath("fr", "payment");
  const delivery = await postTo(
    CHECKOUT_ROUTE,
    {
      intent: "delivery",
      name: "Lighthouse Run",
      line1: "1 rue de la Mesure",
      line2: "",
      postalCode: "75001",
      city: "Paris",
      country: "FR",
      method: "home",
    },
    signedIn,
  );
  const token = checkoutToken(delivery);
  const toPayment = delivery.headers.get("location");
  if (delivery.status !== 303 || toPayment !== paymentPath || !token)
    throw new Error(
      `The run's order answered ${delivery.status} to ${toPayment ?? "nowhere"} at its delivery step.`,
    );
  const withDraft = {
    Cookie: `${signedIn.Cookie}; ${CHECKOUT_COOKIE}=${token}`,
  };
  const payment = await request(paymentPath, withDraft);
  const total = /name="total" value="(\d+)"/.exec(await payment.text())?.[1];
  if (payment.status !== 200 || !total)
    throw new Error(
      `${paymentPath} answered ${payment.status} with no total for the run's order.`,
    );
  const placed = await postTo(
    CHECKOUT_ROUTE,
    { intent: "place", total },
    withDraft,
  );
  const toConfirmation = placed.headers.get("location");
  if (
    placed.status !== 303 ||
    toConfirmation !== checkoutPagePath("fr", "confirmation")
  )
    throw new Error(
      `The run's order answered ${placed.status} to ${toConfirmation ?? "nowhere"} when placed.`,
    );
  console.log(
    "Placed the run's own demo order for the account and order pages.",
  );
}

/**
 * Saves, for the run's account, the first model the product page lists in
 * its references (data-list, AGENTS.md section 3), which the product fits,
 * from that model page's own "Add to my appliances" form. The appliance goes
 * with the account when the run deletes it.
 */
async function saveApplianceForRun(
  account: RunAccount,
  productHtml: string,
): Promise<void> {
  const modelHref = firstMainLink(
    productHtml,
    `/fr/${MODEL_WORDS.fr}/`,
    "references",
  );
  if (!modelHref) throw new Error("The product page lists no model.");
  const modelPage = await request(modelHref);
  const modelHtml = await modelPage.text();
  const modelId =
    /<form[^>]*data-add-appliance[\s\S]*?name="model" value="(\d+)"/.exec(
      modelHtml,
    )?.[1];
  if (
    modelPage.status !== 200 ||
    mainTemplate(modelHtml) !== "model" ||
    !modelId
  )
    throw new Error(
      `${modelHref} answered ${modelPage.status} without its "Add to my appliances" form.`,
    );
  const response = await postAccount(
    { intent: "appliance-add", model: modelId },
    account.header,
  );
  const location = response.headers.get("location") ?? "";
  if (
    response.status !== 303 ||
    !location.startsWith(
      `${accountPath("fr")}?${ACCOUNT_NOTICE_PARAM}=appliance-added`,
    )
  )
    throw new Error(
      `The run's appliance answered ${response.status} to ${location || "nowhere"}.`,
    );
  console.log(`Saved ${modelHref} as the run account's appliance.`);
}

/** Sends the delivery step for the run's cart and returns the draft's cookie. */
async function startDraftForRun(): Promise<RunDraft> {
  const response = await postTo(
    CHECKOUT_ROUTE,
    {
      intent: "delivery",
      name: "Lighthouse Run",
      line1: "1 rue de la Mesure",
      line2: "",
      postalCode: "75001",
      city: "Paris",
      country: "FR",
      method: "home",
    },
    cartHeader,
  );
  const location = response.headers.get("location");
  const token = checkoutToken(response);
  if (
    response.status !== 303 ||
    location !== checkoutPagePath("fr", "payment") ||
    !token
  )
    throw new Error(
      `The run's draft answered ${response.status} to ${location ?? "nowhere"}${token ? "" : ", with no checkout cookie"}.`,
    );
  console.log("Started the run's own draft for the payment page.");
  return {
    token,
    header: { Cookie: `${cartHeader.Cookie}; ${CHECKOUT_COOKIE}=${token}` },
  };
}

// The first request: one per address, which checks the deployment answers before
// Chrome loads it, and gives the uncompressed HTML size (fetch decompresses
// the body). An address may be a lookup address, such as /fr/p/sp000001,
// which the site redirects permanently to the product's address (issue #73):
// the address measured is then the redirect's target, on the same origin,
// after one more request, so its words never need to be known here.
// An address may also be first-link:<page>:<prefix>, the first link in that
// page's <main> whose address starts with the prefix, such as a model page linked from
// a product page (issue #79), or first-link:<page>:<list>:<prefix>, the first
// such link in the list marked data-list="<list>" (issue #155): one more
// request reads the page first. Either way the measured page must be the
// template its check names, read from data-template on its <main>.
async function follow(requested: string, extra: Record<string, string> = {}) {
  let path = requested;
  let response = await request(path, extra);
  if (response.status === 308) {
    const next = sameOriginPath(
      new URL(path, base),
      response.headers.get("location"),
    );
    await response.body?.cancel();
    if (!next)
      return stop(
        `Stopped: ${path} redirects outside the deployment or to nowhere.`,
      );
    console.log(`${path} redirects to ${next}, which is measured.`);
    path = next;
    response = await request(path, extra);
  }
  return { path, response };
}

async function firstLink(
  page: string,
  prefix: string,
  list: string | undefined,
  extra: Record<string, string> = {},
): Promise<string> {
  const { path, response } = await follow(page, extra);
  const html = await response.text();
  if (response.status !== 200) {
    await stop(`Stopped: ${path} answered ${response.status}.`);
  }
  const href = firstMainLink(html, prefix, list);
  if (!href)
    return stop(
      `Stopped: ${path} has no link starting with ${prefix} in <main>${list ? `'s ${list} list` : ""}.`,
    );
  console.log(`${path} links first to ${href}, which is measured.`);
  return href;
}

// The run's account and its order come before the first requests: the
// order page is reached from the account page's list, signed in.
let runAccount: RunAccount | null = null;
if (pages.some(({ page }) => [...ACCOUNT_PAGES, MINE_PAGE].includes(page))) {
  try {
    runAccount = await signUpForRun();
    if (pages.some(({ page }) => ACCOUNT_PAGES.includes(page)))
      await placeOrderForRun(runAccount);
  } catch (error) {
    await stop(
      `::error title=Lighthouse::Stopped: ${(error as Error).message}`,
    );
  }
}

/** The cookies a page's first request and runs carry. */
const cookiesFor = (page: string): Record<string, string> =>
  CART_COOKIE_PAGES.includes(page)
    ? cartHeader
    : [...ACCOUNT_PAGES, MINE_PAGE].includes(page) && runAccount
      ? runAccount.header
      : {};

/** Stops the run before its measurements, deleting the run's account first. */
async function stop(message: string): Promise<never> {
  console.error(message);
  if (runAccount) await deleteRunAccount(runAccount);
  process.exit(1);
}

const figures: Figures[] = [];
for (const { page, address } of pages) {
  const linked = linkedAddress(address);
  const requested = linked
    ? await firstLink(linked.page, linked.prefix, linked.list, cookiesFor(page))
    : address;
  const { path, response } = await follow(requested, cookiesFor(page));
  const html = await response.text();
  if (response.status !== 200) {
    await stop(`Stopped: ${path} answered ${response.status}.`);
  }
  // The page measured must be the template its check is named after: a link
  // that leads elsewhere, as the home page's first link did twice (issues
  // #144 and #155), stops the run rather than scoring the wrong page.
  const template = mainTemplate(html);
  if (template !== templateOf(page)) {
    await stop(
      `::error title=Lighthouse::Stopped: ${path} is a ${template ?? "unmarked"} page, not the ${templateOf(page)} page its check measures.`,
    );
  }
  // Signed in as the run's account, which saves the product's first model.
  if (page === MINE_PAGE) {
    if (!runAccount) await stop("Stopped: no run account for product-mine.");
    try {
      await saveApplianceForRun(runAccount as RunAccount, html);
    } catch (error) {
      await stop(
        `::error title=Lighthouse::Stopped: ${(error as Error).message}`,
      );
    }
  }
  if (page === CART_PAGE) {
    const lines = html.split("data-cart-line=").length - 1;
    if (lines !== CART_LINES_SEEDED) {
      await stop(
        `::error title=Lighthouse::Stopped: ${path} lists ${lines} cart lines, not the ${CART_LINES_SEEDED} its cookie holds.`,
      );
    }
  }
  // Signed in as the run's account: its page lists the run's order, and
  // the order page shows it.
  if (
    (page === ACCOUNT_PAGE &&
      !(
        html.includes('data-account="signed-in"') &&
        html.includes('data-list="orders"')
      )) ||
    (page === ORDER_PAGE && !html.includes('data-account="order"'))
  )
    await stop(
      `::error title=Lighthouse::Stopped: ${path} does not show the run's account and its order.`,
    );
  if (page === CHECKOUT_PAGE && !html.includes('data-checkout="delivery"')) {
    await stop(
      `::error title=Lighthouse::Stopped: ${path} shows no delivery form for its cart.`,
    );
  }
  // Production: the public address must serve the deployed commit. No wait
  // and no retry: a mismatch fails the run (issue #67).
  if (target === "production") {
    const mismatch = commitMismatch(
      response.headers.get(COMMIT_HEADER),
      expectedCommit,
    );
    if (mismatch) {
      await stop(`::error title=Lighthouse::Stopped: ${path}: ${mismatch}`);
    }
  }
  figures.push({
    page,
    path,
    htmlBytes: Buffer.byteLength(html),
    cache: response.headers.get("x-vercel-cache") ?? "",
    warmUp: null,
    scores: {
      performance: [],
      accessibility: [],
      "best-practices": [],
      seo: [],
    },
    elements: null,
  });
}

// Production: the site's own robots.txt, read once, from the same deployed
// commit as the pages, says which measured pages must pass is-crawlable and
// which must fail it (issue #130).
const robotsUrl = new URL("/robots.txt", base).href;
if (target === "production") {
  const response = await request("/robots.txt");
  const text = await response.text();
  const mismatch = commitMismatch(
    response.headers.get(COMMIT_HEADER),
    expectedCommit,
  );
  if (response.status !== 200 || mismatch) {
    await stop(
      `::error title=Lighthouse::Stopped: /robots.txt: ${mismatch ?? `answered ${response.status}.`}`,
    );
  }
  const { rules } = parseRobots(text);
  for (const entry of figures)
    entry.blockedByRobots = !isAllowed(rules, entry.path);
}

// Inside this try, failures throw rather than exit, so the finally block
// always deletes the configuration, which holds the secret.
// Lighthouse's default settings are the mobile ones PageSpeed Insights uses:
// a mobile screen and simulated throttling.
const configDir = mkdtempSync(join(tmpdir(), "lhci-"));
const configFile = join(configDir, "lighthouserc.json");
// Reports are written here first, and moved to REPORTS_DIR only once every
// one of them has passed the secret check.
const staging = mkdtempSync(join(tmpdir(), "lighthouse-reports-"));
rmSync(LHCI_DIR, { recursive: true, force: true });
const profiles: string[] = [];
let runDraft: RunDraft | null = null;
try {
  const chrome = await chromePath();
  // Each measure's reports, read after each collect: product and
  // product-mine measure the same address, so reports are told apart by
  // the collect that made them, never by their address alone.
  const reportsOf = new Map<Figures, Report[]>();
  const read = new Set<string>();
  // One Lighthouse CI collect, adding its reports to the earlier ones, then
  // giving each new report to its measure, by address among those it measured.
  const collect = (
    entries: Figures[],
    runs: number,
    seeded?: { profile: string },
    extra: Record<string, string> = {},
  ) => {
    const sent = { ...headers, ...extra };
    writeFileSync(
      configFile,
      JSON.stringify({
        ci: {
          collect: {
            url: entries.map(({ path }) => new URL(path, base).href),
            numberOfRuns: runs,
            chromePath: chrome,
            settings: {
              ...(Object.keys(sent).length > 0 && { extraHeaders: sent }),
              ...(skipped.length > 0 && { skipAudits: skipped }),
              ...(seeded && {
                disableStorageReset: true,
                chromeFlags: `--user-data-dir=${seeded.profile}`,
              }),
            },
          },
        },
      }),
      { mode: 0o600 },
    );
    const lhci = spawnSync(
      "npx",
      ["lhci", "collect", "--additive", `--config=${configFile}`],
      { stdio: "inherit", shell: process.platform === "win32" },
    );
    if (lhci.status !== 0)
      throw new Error(`Lighthouse CI exited with ${lhci.status}.`);
    for (const file of readdirSync(LHCI_DIR)) {
      if (!file.startsWith("lhr-") || !file.endsWith(".json") || read.has(file))
        continue;
      read.add(file);
      const report = JSON.parse(
        readFileSync(join(LHCI_DIR, file), "utf8"),
      ) as Report;
      const { pathname, search } = new URL(report.requestedUrl);
      const entry = entries.find(({ path }) => path === `${pathname}${search}`);
      if (!entry)
        throw new Error(
          `${report.requestedUrl}: a report for no address measured.`,
        );
      reportsOf.set(entry, [...(reportsOf.get(entry) ?? []), report]);
    }
  };
  const plain = figures.filter(
    ({ page }) =>
      ![...SEEDED_PAGES, ...ACCOUNT_PAGES, ...CART_COOKIE_PAGES].includes(page),
  );
  if (plain.length > 0) collect(plain, RUNS + 1);
  for (const entry of figures.filter(
    ({ page }) => page === CART_PAGE || page === CHECKOUT_PAGE,
  ))
    collect([entry], RUNS + 1, undefined, cartHeader);
  for (const entry of figures.filter(({ page }) => page === PAYMENT_PAGE)) {
    runDraft ??= await startDraftForRun();
    // The first request, with the draft this time: the page must show it,
    // and its HTML size is the payment page's with a draft.
    const response = await request(entry.path, runDraft.header);
    const html = await response.text();
    if (
      response.status !== 200 ||
      mainTemplate(html) !== PAYMENT_PAGE ||
      !html.includes('data-checkout="payment"')
    )
      throw new Error(
        `${entry.path} answered ${response.status} without the run's draft.`,
      );
    entry.htmlBytes = Buffer.byteLength(html);
    entry.cache = response.headers.get("x-vercel-cache") ?? "";
    collect([entry], RUNS + 1, undefined, runDraft.header);
  }
  // Their first request was signed in already, and checked the page.
  for (const entry of figures)
    if (ACCOUNT_PAGES.includes(entry.page) && runAccount)
      collect([entry], RUNS + 1, undefined, runAccount.header);
  for (const entry of figures.filter(({ page }) =>
    SEEDED_PAGES.includes(page),
  )) {
    // product-mine's profiles also hold the run account's cookies.
    const cookies: ProfileCookie[] =
      entry.page === MINE_PAGE && runAccount
        ? [
            { name: SESSION_COOKIE, value: runAccount.token, httpOnly: true },
            { name: SIGNED_IN_COOKIE, value: "1", httpOnly: false },
          ]
        : [];
    // The warm-up without a history, then each run from a seeded profile.
    collect([entry], 1);
    for (let run = 0; run < RUNS; run++) {
      const profile = await seedProfile(
        new URL(entry.path, base).href,
        headers,
        chrome,
        cookies,
      );
      profiles.push(profile);
      collect([entry], 1, { profile });
    }
  }

  for (const entry of figures) {
    const { path } = entry;
    const split = splitWarmUp(reportsOf.get(entry) ?? []).get(path);
    if (!split || split.runs.length !== RUNS)
      throw new Error(
        `${path}: ${split?.runs.length ?? 0} runs after the warm-up instead of ${RUNS}.`,
      );
    // The seeded runs show the list: at least an item and its link per
    // seeded product more than the warm-up run, which has no history.
    const elementsOf = (report: Report) =>
      report.audits["dom-size-insight"]?.details?.debugData?.totalElements ??
      null;
    if (SEEDED_PAGES.includes(entry.page)) {
      const before = elementsOf(split.warmUp);
      for (const report of split.runs) {
        const after = elementsOf(report);
        if (
          before === null ||
          after === null ||
          after < before + 2 * SEEDED_PRODUCTS
        )
          throw new Error(
            `${path}: a seeded run has ${after ?? "no"} elements against ${before ?? "no"} without a history, so it did not show the recently viewed list.`,
          );
      }
    }
    // The warm-up run passes the same checks as the measured runs, and its
    // report is saved too, but its scores are not counted.
    for (const [run, report] of [split.warmUp, ...split.runs].entries()) {
      if (report.runtimeError)
        throw new Error(`${path}: ${report.runtimeError.message}`);
      // Previews leave these audits out; production must run them.
      for (const audit of PREVIEW_SKIPPED_AUDITS)
        if (Boolean(report.audits[audit]) !== (target === "production"))
          throw new Error(
            target === "production"
              ? `${path}: the ${audit} audit did not run.`
              : `${path}: the ${audit} audit ran despite skipAudits.`,
          );
      if (target === "production") {
        const mismatch = crawlableMismatch(
          report,
          !entry.blockedByRobots,
          robotsUrl,
          NOINDEX_TEMPLATES.includes(templateOf(entry.page)),
        );
        if (mismatch) throw new Error(`${path}: ${mismatch}`);
      }
      const toolbar = toolbarRequests(report);
      if (toolbar.length > 0)
        throw new Error(
          `${path}: Vercel's toolbar loaded (${toolbar[0]}); it must be off for pre-production deployments in the project settings.`,
        );
      // A refused resource leaves the page incomplete, so its scores would
      // not be the page's (issue #166). Like the seeding, nothing retries.
      const refused = refusedRequests(report);
      const [first] = refused;
      if (first)
        throw new Error(
          `${path}: ${refused.length} request(s) refused, first ${first.url} with ${first.status}; no retry. Check Vercel's firewall before running again.`,
        );
      const scores = CATEGORIES.map(([id, name]) => {
        // A page robots.txt disallows fails is-crawlable on purpose, so
        // its SEO score leaves that audit out (issue #130).
        const score =
          id === "seo" && entry.blockedByRobots
            ? categoryScore(report, id, [CRAWLABLE_AUDIT])
            : report.categories[id]?.score;
        if (score === null || score === undefined)
          throw new Error(`${path}: no ${name} score.`);
        return [id, Math.round(score * 100)] as const;
      });
      if (run === 0) entry.warmUp = scores[0]?.[1] ?? null;
      else for (const [id, score] of scores) entry.scores[id].push(score);
      // Lighthouse 13 reports the element count in its DOM size insight.
      entry.elements = elementsOf(report) ?? entry.elements;

      // A measure of MEASURES adds its name, so its reports never replace
      // those of its template's measure at the same address.
      const name = `${path.replace(/^\/|\/$/g, "").replace(/\W+/g, "-") || "home"}${entry.page in MEASURES ? `-${entry.page}` : ""}-${run === 0 ? "warm-up" : `run-${run}`}`;
      const { json, html } = reportFiles(
        report,
        secret,
        [runAccount?.token, runDraft?.token].filter((token): token is string =>
          Boolean(token),
        ),
      );
      writeFileSync(join(staging, `${name}.report.json`), json);
      writeFileSync(join(staging, `${name}.report.html`), html);
    }
  }
  mkdirSync(REPORTS_DIR, { recursive: true });
  for (const file of readdirSync(staging)) {
    copyFileSync(join(staging, file), join(REPORTS_DIR, file));
    console.log(`Saved ${file}, checked for the secret.`);
  }
} finally {
  if (runAccount) await deleteRunAccount(runAccount);
  for (const profile of profiles)
    rmSync(profile, { recursive: true, force: true });
  rmSync(configDir, { recursive: true, force: true });
  rmSync(LHCI_DIR, { recursive: true, force: true });
  rmSync(staging, { recursive: true, force: true });
}

const summary = `### Lighthouse\n\n${scoresTable(figures, RUNS, target)}`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
writeFileSync(FIGURES_FILE, JSON.stringify({ target, runs: RUNS, figures }));

// The gate (ADR 0004), last, so the summary, the figures and the reports are
// written either way, and the workflow still publishes them.
if (belowThreshold(figures).length > 0) {
  console.error(`::error title=Lighthouse::${gateText(figures)}`);
  process.exit(1);
}
console.log(gateText(figures));
