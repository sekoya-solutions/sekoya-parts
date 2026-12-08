"use client";
// Whether the part fits the signed-in customer's saved appliances, under the
// product page's "Does it fit my appliance?" form (issue #215, owner
// decisions of 2026-12-08, docs/adr/0013-visitor-state.md): one line per
// appliance, fits or does not fit, each linking to its model's page, or a
// link to the account page for a customer who saved none.
//
// The server renders the same empty block for everyone. Its height, room for
// MAX_APPLIANCES lines, is reserved only on a page the signed-in marker
// marked before its first paint (site/signed-in-marker.tsx), so nothing
// moves when the answer arrives and a visitor who is not signed in sees the
// page as before. Its one request also asks about the related products,
// whose cards' check marks read the answer (site/saved-fit-store.ts).
import { useEffect, useState } from "react";
import type { SavedFitAnswer } from "./saved-fit.ts";
import { askFits } from "./saved-fit-view.tsx";

export type SavedFitLabels = {
  fits: string;
  fitsNot: string;
  none: string;
};

export function SavedFitAnswerView({
  locale,
  productId,
  relatedIds,
  accountPath,
  labels,
}: {
  locale: string;
  productId: number;
  relatedIds: number[];
  accountPath: string;
  labels: SavedFitLabels;
}) {
  const [answer, setAnswer] = useState<SavedFitAnswer | null>(null);
  const related = relatedIds.join(",");

  useEffect(() => {
    const controller = new AbortController();
    const ids = [productId, ...(related ? related.split(",").map(Number) : [])];
    askFits(locale, ids, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setAnswer(next);
      },
      // A failure shows nothing: the page reads as for a visitor.
      () => undefined,
    );
    return () => controller.abort();
  }, [locale, productId, related]);

  // By id: two appliances may share a name.
  const fitting = new Set(
    answer?.signedIn ? (answer.fits[String(productId)] ?? []) : [],
  );
  return (
    // Polite: the answer is announced once it arrives, without a landmark
    // that would be empty for a visitor who is not signed in.
    <div
      aria-live="polite"
      className="saved-fit"
      data-saved-fit={answer?.signedIn ? "signed-in" : ""}
    >
      {answer?.signedIn &&
        (answer.appliances.length === 0 ? (
          <p data-saved-fit-none>
            <a href={accountPath}>{labels.none}</a>
          </p>
        ) : (
          <ul data-list="saved-fit">
            {answer.appliances.map((appliance) => {
              const fits = fitting.has(appliance.id);
              return (
                <li
                  key={appliance.id}
                  data-saved-fit-line={fits ? "fits" : "no"}
                >
                  <span aria-hidden="true">{fits ? "✔" : "✘"}</span>{" "}
                  {(fits ? labels.fits : labels.fitsNot).split("{name}")[0]}
                  <a href={appliance.path}>{appliance.name}</a>
                  {(fits ? labels.fits : labels.fitsNot).split("{name}")[1] ??
                    ""}
                </li>
              );
            })}
          </ul>
        ))}
    </div>
  );
}
