"use client";
// "Add to my appliances" on the model page (issue #215, owner decisions of
// 2026-12-08): the same form for every visitor, so the page stays static
// output. It posts the model's id to the account route; once the page's
// script runs, it asks for JSON instead and shows the answer under the
// button: added, already saved, or the cap reached, each with a link to the
// account page. A visitor who is not signed in is sent to the sign-in page,
// which saves the model once they sign in or up. Without JavaScript, the
// form leads to the account page, which says the same.
import { type FormEvent, useRef, useState } from "react";
import type { AccountAnswer, AccountNotice } from "./account-rules.ts";
import { APPLIANCE_MODEL_FIELD } from "./saved-appliances.ts";

export type AddApplianceLabels = {
  button: string;
  adding: string;
  added: string;
  already: string;
  full: string;
  error: string;
  seeAppliances: string;
};

type State =
  | { kind: "idle" }
  | { kind: "adding" }
  | { kind: "done"; notice: AccountNotice | null };

const MESSAGES: Partial<Record<AccountNotice, keyof AddApplianceLabels>> = {
  "appliance-added": "added",
  "appliance-already": "already",
  "appliance-full": "full",
};

export function AddAppliance({
  locale,
  modelId,
  action,
  accountPath,
  labels,
}: {
  locale: string;
  modelId: number;
  /** The account route. */
  action: string;
  /** The account page, where the answer's link leads. */
  accountPath: string;
  labels: AddApplianceLabels;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const sending = useRef(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // One post at a time: a second click while the first is sent does nothing.
    if (sending.current) return;
    sending.current = true;
    setState({ kind: "adding" });
    try {
      const response = await fetch(action, {
        method: "POST",
        body: new FormData(event.currentTarget),
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error(`Account route: ${response.status}`);
      const answer = (await response.json()) as AccountAnswer;
      if (
        answer.notice === "appliance-sign-in" ||
        answer.notice === "session"
      ) {
        window.location.assign(answer.location);
        return;
      }
      setState({ kind: "done", notice: answer.notice });
    } catch {
      setState({ kind: "done", notice: "error" });
    } finally {
      sending.current = false;
    }
  }

  const message =
    state.kind === "done"
      ? labels[(state.notice && MESSAGES[state.notice]) || "error"]
      : state.kind === "adding"
        ? labels.adding
        : "";

  return (
    <form
      method="post"
      action={action}
      onSubmit={onSubmit}
      className="add-appliance"
      data-add-appliance
    >
      <input type="hidden" name="lang" value={locale} />
      <input type="hidden" name="intent" value="appliance-add" />
      <input type="hidden" name={APPLIANCE_MODEL_FIELD} value={modelId} />
      <button
        type="submit"
        className="account-button"
        disabled={state.kind === "adding"}
      >
        {labels.button}
      </button>
      {/* Always in the page and one line tall, so nothing moves when the
          answer appears and a screen reader announces it. */}
      <p
        role="status"
        className="add-appliance-status"
        data-add-appliance-status={
          state.kind === "done" ? (state.notice ?? "") : ""
        }
      >
        {message}
        {state.kind === "done" && (
          <>
            {" "}
            <a href={accountPath}>{labels.seeAppliances}</a>
          </>
        )}
      </p>
    </form>
  );
}
