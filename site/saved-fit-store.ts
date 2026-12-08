// What the fit route answered for this page (issue #215), shared by the
// browser components that show it: the product page's answer, and the check
// mark beside each card's price. A page's lists each ask once for their own
// products (site/saved-fit-view.tsx) and publish the answer here; each mark
// reads its product's entry. Browser only: one store per page load.
import type { SavedFitAnswer } from "./saved-fit.ts";

type Listener = () => void;

const fitting = new Set<number>();
const listeners = new Set<Listener>();

/** Records which of the asked products fit at least one saved appliance. */
export function publishFits(answer: SavedFitAnswer): void {
  if (!answer.signedIn) return;
  let changed = false;
  for (const [id, appliances] of Object.entries(answer.fits)) {
    if (appliances.length > 0 && !fitting.has(Number(id))) {
      fitting.add(Number(id));
      changed = true;
    }
  }
  if (changed) for (const listener of listeners) listener();
}

export function subscribeFits(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether a product fits at least one of the customer's appliances. */
export const fitsMine = (productId: number): boolean => fitting.has(productId);
