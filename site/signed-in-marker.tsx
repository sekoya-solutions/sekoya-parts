// The signed-in marker (issue #215, docs/adr/0013-visitor-state.md): a few
// lines of the site's own script, inline in every page's head, that mark the
// page with data-signed-in on <html> when the account_v1 cookie is set,
// before the browser draws it. The stylesheet then reserves room for the
// product page's fit answers (site/saved-fit-answer.tsx) only for signed-in
// customers, so nothing moves when they arrive and a visitor who is not
// signed in sees no gap. It reads the cookie as signedInFromCookies does,
// holds no data and sends nothing; the same script for everyone, so every
// page stays static output.
import { SIGNED_IN_COOKIE } from "./account-rules.ts";

/** The attribute the marker sets on <html>, which site/site.css reads. */
export const SIGNED_IN_ATTRIBUTE = "data-signed-in";

/** The script, as signedInFromCookies reads the cookie: one pair equal to "account_v1=1". */
export const SIGNED_IN_SCRIPT = `document.cookie.split(";").some(function(p){return p.trim()===${JSON.stringify(`${SIGNED_IN_COOKIE}=1`)}})&&document.documentElement.setAttribute(${JSON.stringify(SIGNED_IN_ATTRIBUTE)},"")`;

export function SignedInMarker() {
  return (
    <script
      // biome-ignore lint/security/noDangerouslySetInnerHtml: a constant of the site's own, with no visitor data.
      dangerouslySetInnerHTML={{ __html: SIGNED_IN_SCRIPT }}
    />
  );
}
