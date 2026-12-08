import tokens from "./tokens.json";

function themeColor(name: string, theme: "light" | "dark"): string {
  const token = tokens.color.tokens.find((entry) => entry.name === name);
  if (!token) throw new Error("Missing theme token " + name);
  const value = typeof token.value === "string" ? token.value : token.value[theme];
  return value.startsWith("{") ? themeColor(value.slice(1, -1), theme) : value;
}

export const brandMetadata = {
  light: themeColor("background", "light"),
  dark: themeColor("background", "dark"),
  accent: themeColor("brand-primary", "light"),
};
