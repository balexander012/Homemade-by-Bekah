// These three images were approved in the November 25 storefront release.
const photos: Readonly<Record<string, string>> = {
  "jumbo-chocolate-chip": "/storefront-products/jumbo-chocolate-chip.webp",
  "classic-cinnamon-rolls": "/storefront-products/classic-cinnamon-rolls.webp",
  "smores": "/storefront-products/smores.webp",
};

export function storefrontProductImage(id: string) {
  return Object.hasOwn(photos, id) ? photos[id] : undefined;
}

const recipes: Readonly<Record<string, string>> = {
  "jumbo chocolate chip cookies": "jumbo-chocolate-chip",
  "traditional cinnamon rolls": "classic-cinnamon-rolls",
  "homemade cinnamon rolls": "classic-cinnamon-rolls",
  "cinnamon rolls": "classic-cinnamon-rolls",
};

export function storefrontRecipePhoto(name: string) {
  const label = name.trim().toLowerCase();
  return Object.hasOwn(recipes, label) ? storefrontProductImage(recipes[label]) : undefined;
}
