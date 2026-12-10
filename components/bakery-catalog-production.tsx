"use client";

import { useState, type FormEvent } from "react";
import { testedProductionRecipe, type CatalogProductionProfile, type CheckoutCatalogItem, type DashboardAction } from "@/lib/bakery-orders";
import type { Library } from "@/lib/domain";
import { PackagingFields, readPackaging } from "./bakery-packaging-fields";
import { Button, Field } from "./ui";

export function CatalogProductionForm({ item, profile, library, busy, save }: {
  item: CheckoutCatalogItem;
  profile?: CatalogProductionProfile;
  library: Library;
  busy: boolean;
  save: (action: DashboardAction) => Promise<boolean>;
}) {
  const current = profile?.catalog_revision === item.revision ? profile.mapping : undefined;
  const flavors = Object.values(item.flavors);
  const hasChoices = item.selection_size > 0;
  const isJar = item.id === "mini-cookie-jars";
  const isBox = item.id === "traditional-cookie-box-6" || item.id === "traditional-cookie-box-12";
  const recipes = library.versions.filter(({ id, recipe_id, document }) =>
    library.approvals[recipe_id] === id && testedProductionRecipe(document));
  const [packageCount, setPackageCount] = useState(Math.max(current?.packaging.length ?? 0, 1));
  const [recipeCount, setRecipeCount] = useState(Math.max(current?.parts.length ?? 0, 1));
  const rows = hasChoices ? flavors : Array.from({ length: recipeCount }, (_, index) => `Recipe ${index + 1}`);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const parts = rows.flatMap((name, index) => {
      const versionId = String(fields.get(`recipe-${index}`));
      if (!versionId) return [];
      const units = isBox ? 1 : Number(fields.get(`units-${index}`));
      return [{ versionId, units, ...(hasChoices ? { flavor: flavorKey(name) } : {}) }];
    });
    if (!parts.length || parts.some(({ units }) => units < 1)) {
      event.currentTarget.querySelector("output")!.textContent = "Choose a recipe and enter units for every recipe you selected.";
      return;
    }
    void save({ action: "catalog_production_profile", id: item.id, catalogRevision: item.revision,
      revision: profile?.revision ?? -1,
      mapping: { parts, packaging: readPackaging(fields, packageCount, isBox || isJar) } });
  }

  const mappedCount = current?.parts.filter(({ versionId }) => recipes.some(({ id }) => id === versionId)).length ?? 0;
  return <>
    {profile && !current && <p>The checkout product changed. Review its recipes and packaging before saving again.</p>}
    {!recipes.length ? <p>Approve a tested recipe with an exact yield to set up production for this product.</p> :
      <form onSubmit={submit} className="stack">
        {hasChoices && <p>{mappedCount} of {flavors.length} flavors mapped. Orders with an unmapped flavor need review.</p>}
        {rows.map((name, index) => {
          const existing = hasChoices ? current?.parts.find(({ flavor }) => flavor === flavorKey(name)) : current?.parts[index];
          return <div className="cols" key={name}>
            <Field label={hasChoices ? `Recipe for ${name}` : name}>
              <select name={`recipe-${index}`} defaultValue={existing?.versionId} required={!hasChoices}>
                <option value="">{hasChoices ? "Needs review" : "Select an approved recipe"}</option>
                {recipes.map(({ id, document }) =>
                  <option key={id} value={id}>{document.name} · {document.doughYield
                    ? `${document.doughYield.portionGrams} g dough per piece` : `${document.yieldLow} ${document.yieldUnit}`}</option>)}
              </select>
            </Field>
            {!isBox && <Field label={isJar ? `Cookies per ${name} jar` : `Units per purchased item for recipe ${index + 1}`}>
              <input name={`units-${index}`} type="number" min="1" max="10000" defaultValue={existing?.units} required={!hasChoices} />
            </Field>}
          </div>;
        })}
        {!hasChoices && <div className="actions">
          <Button tone="secondary" onClick={() => setRecipeCount(recipeCount + 1)} disabled={recipeCount >= 20}>Add recipe</Button>
          {recipeCount > 1 && <Button tone="secondary" onClick={() => setRecipeCount(recipeCount - 1)}>Remove last recipe</Button>}
        </div>}
        <PackagingFields count={packageCount} adjust={setPackageCount} existing={current?.packaging ?? []} required fixed={isBox || isJar}
          primary={isJar ? "Jar used for one item" : isBox ? "Box used for one item" : "Packaging name"} />
        <output role="status" />
        <div><Button type="submit" disabled={busy}>Save production profile</Button></div>
      </form>}
  </>;
}

function flavorKey(name: string) {
  return name.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}
