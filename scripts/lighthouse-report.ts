// Pure helpers for the Lighthouse check (docs/adr/0004-testing-and-ci.md,
// issues #59, #61 and #83): the warm-up split, medians and the minimum scores, the
// redaction of the bypass header, and the texts of the job summary, the
// "Lighthouse scores" checks (one per page since issue #96) and the pull
// request comment.
// No input or output here, so Vitest tests it directly.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { ReportGenerator } from "lighthouse/report/generator/report-generator.js";
import {
  isTemplate,
  TEMPLATE_ATTRIBUTE,
  TEMPLATES,
  type Template,
} from "../site/templates.ts";

/**
 * Measures named otherwise than the template they measure: a page measured a
 * second time, in another state. product-mine (issue #215, owner decision
 * of 2026-12-08) is the product page signed in, with the run account's
 * saved appliance, while product measures it signed out.
 */
export const MEASURES: Readonly<Record<string, Template>> = {
  "product-mine": "product",
};

/** The template a measure's page must be: its own name, or MEASURES's. */
export const templateOf = (page: string): string => MEASURES[page] ?? page;

/**
 * The bypass header every run sends: it reaches a protected preview, and on
 * both targets it keeps the firewall's Bot Protection from challenging the
 * runner's headless Chrome and its requests (issue #135).
 */
export const BYPASS_HEADER = "x-vercel-protection-bypass";

/**
 * The headers of every request and Lighthouse run, on both targets (issue
 * #135): the bypass secret, which must be set.
 */
export function bypassHeaders(secret: string | null): Record<string, string> {
  if (!secret) throw new Error("VERCEL_AUTOMATION_BYPASS_SECRET is not set.");
  return { [BYPASS_HEADER]: secret };
}

/** The four categories PageSpeed Insights shows, in its order. */
export const CATEGORIES = [
  ["performance", "Performance"],
  ["accessibility", "Accessibility"],
  ["best-practices", "Best practices"],
  ["seo", "SEO"],
] as const;

export type CategoryId = (typeof CATEGORIES)[number][0];

/**
 * SEO audits left out on previews, since they fail only because a preview is
 * protected (owner decision on PR #63): Vercel answers previews with
 * `X-Robots-Tag: noindex`, and Lighthouse fetches robots.txt without the
 * bypass header, so it gets Vercel's sign-in redirect. Phase 3 tests the
 * site's own robots.txt and indexing rules (docs/adr/0011-languages-and-seo.md).
 */
export const PREVIEW_SKIPPED_AUDITS = ["is-crawlable", "robots-txt"];

/**
 * What a run measures (issue #67): a protected preview, without the audits
 * above, or the public production site, with them. Both get the bypass header
 * since issue #135.
 */
export type Target = "preview" | "production";

/**
 * The public production address. Vercel's Production deployment_status gives
 * the deployment's own address, which Standard Protection keeps behind a
 * sign-in (a 302 to vercel.com/sso-api), so production is measured here.
 */
export const PRODUCTION_URL = "https://sekoya-parts.vercel.app";

/** The target of a Vercel deployment environment's name, or an error. */
export function targetOf(environment: string): Target {
  if (environment === "Production") return "production";
  if (environment.startsWith("Preview")) return "preview";
  throw new Error(`Unknown deployment environment: ${environment}.`);
}

/**
 * The path a redirect's Location header points to, when it stays on the
 * requested address's origin and is not the same address; otherwise null, so
 * a run never measures another site or loops (issue #73). fetch joins a
 * repeated header with ", ", and Next.js can repeat Location with the same
 * value (e2e/addresses.ts); repeated values must all be the same address.
 */
export function sameOriginPath(
  requested: URL,
  location: string | null,
): string | null {
  if (!location) return null;
  const values = new Set(location.split(", "));
  if (values.size !== 1) return null;
  let target: URL;
  try {
    target = new URL([...values][0] as string, requested);
  } catch {
    return null;
  }
  if (target.origin !== requested.origin) return null;
  const path = `${target.pathname}${target.search}`;
  return path === `${requested.pathname}${requested.search}` ? null : path;
}

/** The audits a target leaves out. */
export const skippedAudits = (target: Target) =>
  target === "preview" ? PREVIEW_SKIPPED_AUDITS : [];

/**
 * The audit that fails on a page robots.txt disallows. On production, the
 * site's own robots.txt says which pages must pass it and which must fail it
 * (issue #130): the crawl showcase is allowed, every other page disallowed on
 * purpose (issue #121).
 */
export const CRAWLABLE_AUDIT = "is-crawlable";

type AuditResult = {
  score: number | null;
  scoreDisplayMode?: string;
  details?: { items?: unknown[] };
};

/** The parts of a Lighthouse result the category scores are built from. */
export type ScoredReport = {
  categories: Record<
    string,
    | {
        score: number | null;
        auditRefs?: { id: string; weight: number }[];
      }
    | undefined
  >;
  audits: Record<string, AuditResult | undefined>;
};

/** Audits Lighthouse leaves out of a category's score. */
const UNSCORED_MODES = new Set([
  "notApplicable",
  "manual",
  "informative",
  "error",
]);

/**
 * A category's score as Lighthouse computes it, the weighted mean of its
 * scored audits, from 0 to 1, leaving out the audits given. With nothing left
 * out it gives Lighthouse's own score, which a test checks.
 */
export function categoryScore(
  report: ScoredReport,
  category: string,
  leaveOut: readonly string[] = [],
): number {
  const refs = report.categories[category]?.auditRefs;
  if (!refs) throw new Error(`No ${category} category in the report.`);
  let weights = 0;
  let total = 0;
  for (const ref of refs) {
    const audit = report.audits[ref.id];
    if (!audit || leaveOut.includes(ref.id) || ref.weight === 0) continue;
    if (
      audit.score === null ||
      UNSCORED_MODES.has(audit.scoreDisplayMode ?? "")
    )
      continue;
    weights += ref.weight;
    total += ref.weight * audit.score;
  }
  if (weights === 0) throw new Error(`No scored ${category} audit is left.`);
  return total / weights;
}

/**
 * The templates meant to carry noindex, which robots.txt also disallows: the
 * cart page (issue #168, ADR 0013), the account pages (issue #177), the
 * checkout's delivery and payment steps (issue #187, missing here until
 * issue #188: production's run for 9a5b93f stopped on them) and an order's
 * page (issue #188). Their pages fail is-crawlable from both.
 */
export const NOINDEX_TEMPLATES: readonly string[] = [
  "cart",
  "account",
  "sign-up",
  "sign-out",
  "checkout",
  "payment",
  "order",
];

/** The robots meta tag with noindex, as Lighthouse quotes it (is-crawlable.js). */
const NOINDEX_META =
  /^<meta name="robots" content="[^"]*\bnoindex\b[^"]*" \/>$/;

type CrawlableItem = { source?: { url?: string; snippet?: string } };

/**
 * Why a production run's is-crawlable result contradicts the site's
 * robots.txt, or null when it agrees (issue #130). An allowed page must pass;
 * a disallowed page must fail, blocked by robots.txt alone, so a stray
 * noindex on it is still caught. A page of a template meant to carry noindex
 * (NOINDEX_TEMPLATES) must fail from exactly robots.txt and its own noindex
 * meta tag (issue #171).
 */
export function crawlableMismatch(
  report: ScoredReport,
  allowed: boolean,
  robotsUrl: string,
  noindex = false,
): string | null {
  const audit = report.audits[CRAWLABLE_AUDIT];
  if (!audit) return `the ${CRAWLABLE_AUDIT} audit did not run.`;
  if (allowed)
    return audit.score === 1
      ? null
      : `robots.txt allows it, but ${CRAWLABLE_AUDIT} failed.`;
  if (audit.score !== 0)
    return `robots.txt disallows it, but ${CRAWLABLE_AUDIT} passed.`;
  const items = (audit.details?.items ?? []) as CrawlableItem[];
  const fromRobots = items.filter((item) => item.source?.url === robotsUrl);
  const fromMeta = items.filter((item) =>
    NOINDEX_META.test(item.source?.snippet ?? ""),
  );
  if (noindex)
    return items.length === 2 &&
      fromRobots.length === 1 &&
      fromMeta.length === 1
      ? null
      : `${CRAWLABLE_AUDIT} failed from other sources than robots.txt and the page's own noindex tag.`;
  return items.length > 0 && fromRobots.length === items.length
    ? null
    : `${CRAWLABLE_AUDIT} failed for another reason than robots.txt.`;
}

/**
 * Why the public address does not serve the deployed commit, or null when it
 * does. The address moves to a new deployment only once Vercel assigns the
 * domain to it, which Vercel does not document as happening before the
 * deployment's success status; a run that measured the older deployment would
 * put its scores on the wrong commit.
 */
export function commitMismatch(served: string | null, expected: string) {
  if (!served)
    return "the public address sent no commit header; the deployment predates it or the header is missing.";
  if (served !== expected)
    return `the public address serves ${served.slice(0, 7)}, not ${expected.slice(0, 7)}; the domain has not moved to this deployment, or a newer one replaced it.`;
  return null;
}

/**
 * The requests a run made to vercel.live, where Vercel's preview toolbar
 * comes from. None is expected: the toolbar sets a third-party cookie, and
 * the owner turned it off for pre-production deployments in the project's
 * settings (PR #63). The documented x-vercel-skip-toolbar header did not keep
 * it out of Lighthouse's browser (run 43263146763).
 */
export function toolbarRequests(lhr: {
  audits: Record<string, { details?: { items?: unknown[] } } | undefined>;
}) {
  const items = lhr.audits["network-requests"]?.details?.items ?? [];
  return items
    .map((item) => (item as { url?: string }).url ?? "")
    .filter(
      (url) => URL.canParse(url) && new URL(url).hostname === "vercel.live",
    );
}

/**
 * Statuses that mean a firewall refused a request: 429 from the project's
 * rate-limiting rule, 403 from a deny rule or a challenge. A run with one of
 * them measured an incomplete page, so its scores cannot count (issue #166:
 * production's runs had images rate-limited without failing).
 */
export const REFUSED_STATUSES = [403, 429];

/** The requests of a run that a firewall refused, with their status. */
export function refusedRequests(lhr: {
  audits: Record<string, { details?: { items?: unknown[] } } | undefined>;
}) {
  const items = lhr.audits["network-requests"]?.details?.items ?? [];
  return items
    .map((item) => item as { url?: string; statusCode?: number })
    .filter(({ statusCode }) => REFUSED_STATUSES.includes(statusCode ?? 0))
    .map(({ url, statusCode }) => ({
      url: url ?? "",
      status: statusCode as number,
    }));
}

const NOTES: Record<Target, string> = {
  preview:
    "On previews, the SEO score leaves out `is-crawlable` and `robots-txt`, which fail only because a preview is protected: Vercel's `X-Robots-Tag: noindex` header, and its sign-in redirect on robots.txt.",
  production: `Measured on the public address, ${PRODUCTION_URL}, with every SEO audit, once it served this commit. \`is-crawlable\` is checked against the site's own robots.txt: a page it allows must pass, a page it disallows must fail because of robots.txt alone, and that page's SEO score leaves the audit out.`,
};

/** How a page robots.txt disallows is marked, in the table and its check. */
export const BLOCKED_LABEL = "blocked by robots.txt, as intended";

/** The figures of one measured address, across its runs. */
export type Figures = {
  /** The page's template, such as home or product (issue #96). */
  page: string;
  path: string;
  htmlBytes: number;
  cache: string;
  /** The discarded warm-up run's performance score, from 0 to 100. */
  warmUp: number | null;
  /** Scores from 0 to 100, one per measured run, in run order. */
  scores: Record<CategoryId, number[]>;
  elements: number | null;
  /**
   * Whether production's robots.txt disallows the page, whose SEO scores
   * then leave is-crawlable out (issue #130). Absent on previews.
   */
  blockedByRobots?: boolean;
};

/**
 * The lowest median mobile score a measured address may have in each gated
 * category: performance (ADR 0004: 90 for Phase 4, owner decision of
 * 2026-11-15, issue #141, while still aiming for the best score possible)
 * and accessibility (ADR 0012, issue #83). Below either, the "Lighthouse"
 * check fails.
 */
export const MIN_SCORES: Partial<Record<CategoryId, number>> = {
  performance: 90,
  accessibility: 95,
};

const categoryName = (id: CategoryId): string =>
  (CATEGORIES.find(([key]) => key === id)?.[1] ?? id).toLowerCase();

/**
 * Splits Lighthouse results by address, in the order they ran: the first run
 * of each address is the warm-up, which is not counted. Lighthouse CI starts a
 * new Chrome for every run, and the first one on a fresh runner is slower: in
 * run 43272369772 it scored 92 against 100, with the same requests and a
 * benchmark index of 1,996 against about 2,950 (issue #61). An address is its
 * path and its query, so the account page and an order's page at
 * ?order=<number> are two (issue #188).
 */
export function splitWarmUp<
  T extends { requestedUrl: string; fetchTime: string },
>(reports: T[]) {
  const byPath = new Map<string, T[]>();
  for (const report of [...reports].sort((a, b) =>
    a.fetchTime.localeCompare(b.fetchTime),
  )) {
    const { pathname, search } = new URL(report.requestedUrl);
    const path = `${pathname}${search}`;
    byPath.set(path, [...(byPath.get(path) ?? []), report]);
  }
  const split = new Map<string, { warmUp: T; runs: T[] }>();
  for (const [path, [warmUp, ...runs]] of byPath)
    if (warmUp) split.set(path, { warmUp, runs });
  return split;
}

/**
 * One measuring argument, <page>=<address>: the page's template, or a
 * measure of MEASURES, names its check (issue #96), and the address is what
 * scripts/lighthouse.ts measures.
 */
export function pageArgument(argument: string) {
  const match = /^([a-z-]+)=(.+)$/.exec(argument);
  if (!match)
    throw new Error(
      `${argument}: expected <page>=<address>, such as home=/fr.`,
    );
  const page = match[1] as string;
  // The page names the template its address must lead to (templateOf),
  // which is checked on the measured HTML (mainTemplate).
  if (!isTemplate(page) && !(page in MEASURES))
    throw new Error(
      `${argument}: ${page} is not a page template (${TEMPLATES.join(", ")}) or a measure (${Object.keys(MEASURES).join(", ")}).`,
    );
  return { page, address: match[2] as string };
}

/**
 * An address of the form first-link:<page>:<prefix>, or
 * first-link:<page>:<list>:<prefix>, parsed; null for a plain address. The
 * list names the data-list marker of the list the link is read from, such as
 * the home page's categories, whatever comes before it in <main>.
 */
export function linkedAddress(address: string) {
  const match = /^first-link:([^:]+):(?:([a-z-]+):)?(\/.*)$/.exec(address);
  if (!match) {
    if (address.startsWith("first-link:"))
      throw new Error(
        `${address}: expected first-link:<page>:[<list>:]<prefix>, the prefix starting with /.`,
      );
    return null;
  }
  return {
    page: match[1] as string,
    list: match[2],
    prefix: match[3] as string,
  };
}

/**
 * The first link in a page's main content whose address starts with the
 * prefix, or null. Links before <main>, such as the facts bar's and the
 * header's menus (issue #144), are skipped. With a list, the link is read
 * from the list marked data-list="<list>" in <main>, so a section placed
 * before it, such as the home page's promotions (issue #155), cannot change
 * which page is measured; null when that list is missing.
 */
export function firstMainLink(
  html: string,
  prefix: string,
  list?: string,
): string | null {
  const main = html.indexOf("<main");
  if (main < 0) return null;
  let start = main;
  if (list) {
    start = html.indexOf(`data-list="${list}"`, main);
    if (start < 0) return null;
  }
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    new RegExp(`href="(${escaped}[^"]*)"`).exec(html.slice(start))?.[1] ?? null
  );
}

/** The template a page's <main> names (site/templates.ts), or null. */
export function mainTemplate(html: string): string | null {
  const main = /<main\b[^>]*>/.exec(html)?.[0];
  if (!main) return null;
  return (
    new RegExp(`\\s${TEMPLATE_ATTRIBUTE}="([^"]*)"`).exec(main)?.[1] ?? null
  );
}

/** The measuring arguments, each page named once. */
export function pageArguments(argv: string[]) {
  const pages = argv.map(pageArgument);
  const seen = new Set<string>();
  for (const { page } of pages) {
    if (seen.has(page)) throw new Error(`The page ${page} is named twice.`);
    seen.add(page);
  }
  return pages;
}

/**
 * A score's symbol, in every category (owner decision of 2026-11-15, issue
 * #141, after issue #96): green from 90, the Phase 4 performance gate, yellow
 * from 80, red below.
 */
export const scoreSymbol = (score: number) =>
  score >= 90 ? "🟢" : score >= 80 ? "🟡" : "🔴";

/** What the symbols mean, under each table. */
export const SYMBOLS_LEGEND = "🟢 at least 90, 🟡 at least 80, 🔴 below 80.";

/** Each address and gated category whose median is below its minimum. */
export function belowThreshold(figures: Figures[], mins = MIN_SCORES) {
  const gated = Object.entries(mins) as [CategoryId, number][];
  return figures.flatMap((f) =>
    gated
      .map(([category, min]) => ({
        page: f.page,
        path: f.path,
        category,
        median: median(f.scores[category]),
        min,
      }))
      .filter((r) => r.median < r.min),
  );
}

/** One line saying whether every address passed, and which did not. */
export function gateText(figures: Figures[], mins = MIN_SCORES) {
  const failed = belowThreshold(figures, mins);
  if (failed.length === 0) {
    const minimums = (Object.entries(mins) as [CategoryId, number][])
      .map(([category, min]) => `${categoryName(category)} of at least ${min}`)
      .join(" and ");
    return figures.length === 1
      ? `Passed: a median ${minimums}.`
      : `Passed: every page has a median ${minimums}.`;
  }
  const failures = failed.map(
    (r) =>
      `${r.page} (\`${r.path}\`) has a median ${categoryName(r.category)} of ${r.median}, below ${r.min}`,
  );
  return `Failed: ${failures.join("; ")}.`;
}

/** Where the measuring script leaves the reports and the figures. */
export const REPORTS_DIR = "lighthouse-reports";
export const FIGURES_FILE = "lighthouse-figures.json";

/** Marks the one comment this check keeps up to date on a pull request. */
export const COMMENT_MARKER = "<!-- lighthouse-scores -->";

export const median = (values: number[]) => {
  if (values.length === 0) throw new Error("median of no values");
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
};

type Report = { configSettings?: { extraHeaders?: unknown } };

/**
 * A copy of a Lighthouse result without the headers Lighthouse sent: it copies
 * its settings, the bypass header included, into every report.
 */
export function redact<T extends Report>(lhr: T): T {
  const copy = structuredClone(lhr);
  if (copy.configSettings) delete copy.configSettings.extraHeaders;
  return copy;
}

/**
 * Throws if a text to be saved still holds the secret or the bypass header's
 * name. The name is checked too, since its value always comes with it. A null
 * secret means a text written without one, where only the name is checked.
 */
export function assertNoSecret(
  text: string,
  secret: string | null,
  what: string,
) {
  if (secret === "") throw new Error("No secret given to check against.");
  if (secret !== null && text.includes(secret))
    throw new Error(`${what} holds the bypass secret; nothing is saved.`);
  if (text.toLowerCase().includes(BYPASS_HEADER))
    throw new Error(`${what} holds the bypass header; nothing is saved.`);
}

/**
 * The JSON and HTML reports of one run, redacted, then checked for the
 * bypass secret and for each other value given, such as the session token of
 * the account page's runs (issue #178).
 */
export function reportFiles<T extends Report>(
  lhr: T,
  secret: string | null,
  others: readonly string[] = [],
) {
  const clean = redact(lhr);
  const json = JSON.stringify(clean);
  const html = ReportGenerator.generateReportHtml(clean as never);
  for (const [text, what] of [
    [json, "The JSON report"],
    [html, "The HTML report"],
  ] as const) {
    assertNoSecret(text, secret, what);
    for (const other of others) {
      if (other === "") throw new Error("An empty value to check against.");
      if (text.includes(other))
        throw new Error(`${what} holds a session token; nothing is saved.`);
    }
  }
  return { json, html };
}

const medians = (f: Figures) => CATEGORIES.map(([id]) => median(f.scores[id]));

/** A page's check, one per measured page (issue #96). */
export const checkName = (f: Figures) => `Lighthouse scores · ${f.page}`;

/** A page check's title, which the checks list shows on one line. */
export function checkTitle(f: Figures) {
  const values = medians(f);
  const title = CATEGORIES.map(([, name], i) => {
    const value = values[i] as number;
    return `${scoreSymbol(value)} ${name} ${value}`;
  }).join(" · ");
  return f.blockedByRobots ? `${title} · ${BLOCKED_LABEL}` : title;
}

/**
 * The figures as a Markdown table: medians, then each run's performance,
 * then the threshold's verdict.
 */
export function scoresTable(figures: Figures[], runs: number, target: Target) {
  const lines = [
    `Median of ${runs} mobile runs per address, as PageSpeed Insights measures, after one warm-up run that is not counted.`,
    "",
    `| Page | ${CATEGORIES.map(([, name]) => name).join(" | ")} | Performance runs | Warm-up | HTML bytes | Elements |`,
    `| --- | ${CATEGORIES.map(() => "---:").join(" | ")} | --- | ---: | ---: | ---: |`,
  ];
  for (const f of figures) {
    lines.push(
      `| ${f.page} \`${f.path}\`${f.blockedByRobots ? ` (${BLOCKED_LABEL})` : ""} | ${medians(
        f,
      )
        .map((m) => `${scoreSymbol(m)} ${m}`)
        .join(
          " | ",
        )} | ${f.scores.performance.join(", ")} | ${f.warmUp ?? "?"} | ${f.htmlBytes} | ${f.elements ?? "?"} |`,
    );
  }
  lines.push(
    "",
    SYMBOLS_LEGEND,
    "",
    `**${gateText(figures)}**`,
    "",
    NOTES[target],
  );
  return `${lines.join("\n")}\n`;
}

/** The pull request comment, replaced in place on each preview. */
export function commentBody(
  figures: Figures[],
  runs: number,
  sha: string,
  runUrl: string,
  reportsUrl: string | null,
  previewUrl: string | null = null,
) {
  const reports = reportsUrl
    ? `[Download the HTML and JSON reports](${reportsUrl}) (any signed-in GitHub user, 30 days).`
    : "The reports could not be uploaded; see the run.";
  // Each commit's own preview address stays reachable after later pushes,
  // which Vercel's comment no longer shows (issue #123).
  const preview = previewUrl ? `[Preview](${previewUrl})` : "Preview";
  return [
    COMMENT_MARKER,
    "### Lighthouse",
    "",
    `${preview} of \`${sha.slice(0, 7)}\`, [run](${runUrl}).`,
    "",
    scoresTable(figures, runs, "preview"),
    reports,
    "",
  ].join("\n");
}

/**
 * A POST on a connection of its own, its answer as a Response (issue #178).
 * Each POST opens a connection of its own (agent: false) rather than
 * fetch's pool: the sign-up comes minutes after the last request, and the
 * deletion after every run, when the deployment has closed the pooled
 * connection, and fetch never sends a POST again on another one. Run
 * 43984792765 failed so ("other side closed"). Nothing retries.
 */
export function postForm(
  url: URL,
  sent: Record<string, string>,
  body: string,
): Promise<Response> {
  const send = url.protocol === "http:" ? httpRequest : httpsRequest;
  return new Promise((resolve, reject) => {
    const req = send(
      url,
      {
        method: "POST",
        agent: false,
        headers: { ...sent, "Content-Length": Buffer.byteLength(body) },
      },
      (res) => {
        res.resume();
        const answer = new Headers();
        for (const [name, value] of Object.entries(res.headers))
          for (const one of Array.isArray(value) ? value : [value])
            if (one !== undefined) answer.append(name, one);
        res.on("end", () =>
          resolve(
            new Response(null, { status: res.statusCode, headers: answer }),
          ),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
