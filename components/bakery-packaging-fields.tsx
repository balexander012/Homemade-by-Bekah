import type { PackagingSupply } from "@/lib/bakery-orders";
import { Button, Field } from "./ui";

export function readPackaging(fields: FormData, count: number, fixed: boolean): PackagingSupply[] {
  return Array.from({ length: count }, (_, index) => ({
    name: String(fields.get(`packaging-name-${index}`) ?? "").trim(),
    quantity: fixed && index === 0 ? 1 : Number(fields.get(`packaging-quantity-${index}`)),
    unit: fixed && index === 0 ? "each" : String(fields.get(`packaging-unit-${index}`) ?? "").trim().toLowerCase(),
  })).filter((row) => row.name);
}

export function PackagingFields({ count, adjust, existing, primary, fixed, required }: {
  count: number; adjust: (count: number) => void; existing: PackagingSupply[]; primary: string; fixed: boolean; required: boolean;
}) {
  return <>
    {Array.from({ length: count }, (_, index) => <div className="cols" key={index}>
      <Field label={index === 0 ? primary : `Additional supply ${index}`}>
        <input name={`packaging-name-${index}`} maxLength={100} defaultValue={existing[index]?.name} required={required || index > 0} />
      </Field>
      {!(fixed && index === 0) && <>
        <Field label={index === 0 ? "Packages per item" : `Additional supply ${index} per item`}>
          <input name={`packaging-quantity-${index}`} type="number" min="1" max="10000" defaultValue={existing[index]?.quantity ?? 1} required />
        </Field>
        <Field label={index === 0 ? "Packaging unit" : `Additional supply ${index} unit`}>
          <input name={`packaging-unit-${index}`} maxLength={30} defaultValue={existing[index]?.unit ?? "each"} required />
        </Field>
      </>}
    </div>)}
    <div className="actions">
      <Button tone="secondary" onClick={() => adjust(count + 1)} disabled={count >= 10}>Add packaging supply</Button>
      {count > 1 && <Button tone="secondary" onClick={() => adjust(count - 1)}>Remove last supply</Button>}
    </div>
  </>;
}
