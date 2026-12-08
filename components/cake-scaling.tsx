"use client";

import Decimal from "decimal.js";
import { useState } from "react";
import { batterPerPan, roundCakeBatchFactor } from "@/lib/cake-scaling";
import type { Selection } from "@/lib/domain";
import { Field } from "./ui";

type Source = { diameter: number; layers: number };
export type CakePlan = Pick<Selection, "target" | "frostingTarget" | "cakePans"> & { openForBaking: boolean };
type Input = {
  mode: "pans" | "servings";
  diameter: string; layers: string; originalDepth: string; depth: string;
  originalServings: string; servings: string; frosting: string;
  batter: string; capacity: string;
};

function evaluate(source: Source, input: Input) {
  const pans = Number(input.layers);
  const factor = input.mode === "servings"
    ? Number(input.originalServings) > 0 && Number(input.servings) > 0
      ? new Decimal(input.servings).div(input.originalServings) : null
    : roundCakeBatchFactor(source, {
      diameter: Number(input.diameter), layers: pans,
      originalDepth: input.originalDepth ? Number(input.originalDepth) : undefined,
      depth: input.depth ? Number(input.depth) : undefined,
    });
  const scaledLayers = factor?.mul(source.layers).toNumber() ?? null;
  const target = scaledLayers && scaledLayers <= 100000 ? scaledLayers : null;
  const frosting = Number(input.frosting);
  const adjustedFrosting = Number.isFinite(frosting) && frosting > 0 ? new Decimal(frosting).mul(source.layers).toNumber() : undefined;
  const frostingTarget = adjustedFrosting === undefined || adjustedFrosting <= 0 || adjustedFrosting > 100000
    ? undefined : adjustedFrosting;
  const fill = batterPerPan(Number(input.batter), pans, input.capacity ? Number(input.capacity) : undefined);
  const cakePans = Number.isInteger(pans) && pans > 0 && pans <= 100000 ?
    { count: pans, diameterInches: input.mode === "pans" ? Number(input.diameter) : undefined } : undefined;
  const openForBaking = Boolean(target && cakePans) &&
    (!input.frosting || frostingTarget !== undefined) && (!input.batter || Boolean(fill)) && !fill?.exceedsCapacity;
  return { factor, fill, plan: { target, frostingTarget, cakePans, openForBaking } };
}

export function CakeScaling({ source, onChange }: { source: Source; onChange: (plan: CakePlan) => void }) {
  const [input, setInput] = useState<Input>({
    mode: "pans", diameter: String(source.diameter), layers: String(source.layers), originalDepth: "", depth: "",
    originalServings: "", servings: "", frosting: "", batter: "", capacity: "",
  });
  const { factor, fill, plan } = evaluate(source, input);
  function update<K extends keyof Input>(key: K, value: Input[K]) {
    const next = { ...input, [key]: value };
    setInput(next);
    onChange(evaluate(source, next).plan);
  }
  const numeric = (key: Exclude<keyof Input, "mode">, label: string, step: "1" | "any" = "any") =>
    <Field key={key} label={label}>
      <input type="number" min={step === "1" ? 1 : 0.01} max="100000" step={step}
        value={input[key]} onChange={(event) => update(key, event.target.value)} />
    </Field>;

  return <details>
    <summary>Scale round cake</summary>
    <div className="stack compact">
      <p>Original batch makes {source.layers} layers in {source.diameter}-inch pans.</p>
      <Field label="Scale cake by"><select value={input.mode} onChange={(event) => update("mode", event.target.value as Input["mode"])}>
        <option value="pans">Pan size and layers</option>
        <option value="servings">Servings</option>
      </select></Field>
      <div className="cols">
        {input.mode === "servings" ? <>
          {numeric("originalServings", "Original servings", "1")}
          {numeric("servings", "Desired servings", "1")}
          {numeric("layers", "Pans to fill", "1")}
        </> : <>
          {numeric("diameter", "Target pan diameter (in)")}
          {numeric("layers", "Target layers", "1")}
          {numeric("originalDepth", "Original layer depth (in)")}
          {numeric("depth", "Target layer depth (in)")}
        </>}
        {numeric("frosting", "Frosting batches")}
        {numeric("batter", "Weight of mixed batter (g)")}
        {numeric("capacity", "Safe batter weight per pan (g)")}
      </div>
      {input.mode === "pans" && <p>Leave both depth fields blank to keep the original layer depth.</p>}
      {factor && plan.target && <p>Use {factor.toSignificantDigits(5).toString()} times the original batter batch.</p>}
      {fill && <p>Divide evenly into {input.layers} pans, {fill.amount.toSignificantDigits(5).toString()} g per pan.</p>}
      {fill?.exceedsCapacity && <p role="alert" className="notice warning">The planned batter weight exceeds the safe fill you entered. Adjust the number of pans or the batch size.</p>}
      {input.batter && !fill && <p role="status">Enter a positive batter weight and a whole number of pans.</p>}
      {!plan.target && <p role="status">Enter the full pan or serving measurements to calculate a batch.</p>}
    </div>
  </details>;
}
