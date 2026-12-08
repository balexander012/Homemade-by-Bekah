import { createHash } from "node:crypto";

type Modifier = { catalog_object_id?: string | null; quantity?: string };
type SquareSelection = { catalog_object_id?: string | null; name: string; note?: string; modifiers?: Modifier[] };

function normalizedName(text: string) {
  return text.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

const cookieBoxName = /^Traditional Cookie Box \((\d+)\)$/i;
const miniJarName = /^(?:16 oz )?Mini Cookie Jars?$/i;

export function squareCookieAllocation(line: Pick<SquareSelection, "name" | "note">) {
  if (!cookieBoxName.test(line.name)) return undefined;
  return Object.fromEntries(flavors(line.name, line.note ?? "") ?? []);
}

export function squareMiniJarFlavor(line: Pick<SquareSelection, "name" | "note">) {
  if (!miniJarName.test(line.name)) return undefined;
  const selections = flavors(line.name, line.note ?? "");
  return selections?.[0]?.[0] ?? "";
}

function flavors(name: string, note: string): [string, number][] | null {
  if (!note) return [];
  const jar = /^Flavor: ([^,\n\r]{1,100})$/.exec(note);
  if (jar && /mini cookie jar/i.test(name)) return [[normalizedName(jar[1]), 1]];
  const box = cookieBoxName.exec(name);
  if (!box) return null;
  const entries = new Map<string, number>();
  for (const line of note.split(", ")) {
    const part = /^([1-9]\d?) × ([^,\n\r]{1,100})$/.exec(line);
    if (!part) return null;
    const flavor = normalizedName(part[2]);
    if (!flavor || entries.has(flavor)) return null;
    entries.set(flavor, Number(part[1]));
  }
  if ([...entries.values()].reduce((sum, count) => sum + count, 0) !== Number(box[1])) return null;
  return [...entries].sort(([a], [b]) => a.localeCompare(b, "en"));
}

export function squareSelection(line: SquareSelection) {
  if (!line.catalog_object_id) return null;
  const allocation = flavors(line.name, line.note ?? "");
  const modifiers: [string, number][] = [];
  for (const option of line.modifiers ?? []) {
    if (!option.catalog_object_id || (option.quantity && !/^[1-9]\d{0,3}$/.test(option.quantity))) return null;
    modifiers.push([option.catalog_object_id, Number(option.quantity ?? "1")]);
  }
  if (!allocation) return null;
  modifiers.sort(([a, countA], [b, countB]) => a.localeCompare(b, "en") || countA - countB);
  const signature = createHash("sha256").update(JSON.stringify({ allocation, modifiers })).digest("hex");
  return { signature, allocation, modifiers };
}
