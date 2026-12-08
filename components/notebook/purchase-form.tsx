"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { bakeryRequest } from "@/lib/bakery-client";
import { easternDate } from "@/lib/domain";
import type { purchaseInput, PurchaseResult } from "@/lib/notebook-costs";
import { Field, message } from "../ui";
import { Pill } from "./primitives";

export type PurchaseDefaults = { item?: string; quantity?: number; unit?: string; total?: number; store?: string; shoppingId?: string };

export function PurchaseForm({ client, workspace, choices, defaults, close, saved }: {
  client: SupabaseClient | null; workspace: string; choices: string[]; defaults: PurchaseDefaults;
  close: () => void; saved: (notice: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [item, setItem] = useState(defaults.item ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PurchaseResult>();
  const [problem, setProblem] = useState("");
  const [preview, setPreview] = useState<z.input<typeof purchaseInput>>();
  useEffect(() => { dialog.current?.showModal(); }, []);

  async function send(input: z.input<typeof purchaseInput>) {
    setBusy(true);
    setProblem("");
    try {
      const answer = await bakeryRequest<PurchaseResult>(client,workspace,"costs",{ ...input, shoppingId: defaults.shoppingId });
      if (answer.status === "saved") { saved(answer.message); return; }
      setResult(answer);
      setPreview(answer.status === "preview" ? input : undefined);
    } catch (failure) { setProblem(message(failure)); }
    finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (preview && result?.status === "preview") {
      void send({ ...preview, confirm: true, preview_token: result.preview_token });
      return;
    }
    const fields = new FormData(event.currentTarget);
    void send({ item, quantity: Number(fields.get("quantity")), unit: String(fields.get("unit")),
      total_paid: Number(fields.get("total")), store: String(fields.get("store")),
      purchased_on: String(fields.get("day")), confirm: false });
  }

  return <dialog ref={dialog} className="nb-sheet nb-purchase-sheet" aria-labelledby="notebook-purchase-title" onCancel={(event) => {
    event.preventDefault();
    if (!busy) close();
  }}>
    <form className="stack" onSubmit={submit}>
      <h2 id="notebook-purchase-title">{defaults.shoppingId ? "Add to inventory?" : "Record purchase"}</h2>
      <fieldset disabled={busy || Boolean(preview)} className="stack compact">
        <Field label="Ingredient or packaging"><input required list="notebook-stock-items" value={item} readOnly={Boolean(defaults.shoppingId)}
          onChange={(event) => setItem(event.target.value)} maxLength={100} /></Field>
        <datalist id="notebook-stock-items">{choices.map((name) => <option key={name} value={name}/>)}</datalist>
        <div className="cols"><Field label="Quantity"><input name="quantity" type="number" inputMode="decimal" min=".000001" step="any" required defaultValue={defaults.quantity} /></Field>
          <Field label="Unit"><input name="unit" placeholder="lb, g, each, pack of 12" required defaultValue={defaults.unit} maxLength={40} /></Field></div>
        <Field label="Total paid ($)"><input name="total" type="number" inputMode="decimal" min="0" step=".01" required defaultValue={defaults.total} /></Field>
        <div className="cols"><Field label="Store"><input name="store" maxLength={100} defaultValue={defaults.store} /></Field>
          <Field label="Purchase date"><input name="day" type="date" required max={easternDate()} defaultValue={easternDate()} /></Field></div>
      </fieldset>
      {problem && <p className="notice error" role="alert">{problem}</p>}
      {result && <div className="notice" role="status">{result.message}
        {result.status === "question" && result.choices?.map((name,index) => <Pill tone="secondary" small key={name + index}
          disabled={Boolean(defaults.shoppingId)} onClick={() => { setItem(name); setResult(undefined); }}>{name}</Pill>)}</div>}
      <div className="actions"><Pill type="submit" disabled={busy}>{preview ? "Confirm purchase" : "Preview purchase"}</Pill>
        {preview && <Pill tone="secondary" disabled={busy} onClick={() => { setPreview(undefined); setResult(undefined); }}>Edit</Pill>}
        <Pill tone="secondary" disabled={busy} onClick={close}>Cancel</Pill></div>
    </form>
  </dialog>;
}
