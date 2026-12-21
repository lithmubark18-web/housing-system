/** ألوان مظهر التطبيق — تُحفظ لكل مستخدم على هذا الجهاز. */
export type ThemeKey = "blue" | "green" | "purple" | "teal" | "rose" | "amber";

export const THEMES: { key: ThemeKey; label: string; color: string; soft: string }[] = [
  { key: "blue", label: "أزرق", color: "#1769e0", soft: "#eaf2ff" },
  { key: "green", label: "أخضر", color: "#0f9d68", soft: "#e7f7f0" },
  { key: "purple", label: "بنفسجي", color: "#7c3aed", soft: "#f1ebff" },
  { key: "teal", label: "تركوازي", color: "#0e9aa7", soft: "#e6f6f7" },
  { key: "rose", label: "وردي", color: "#dc3e55", soft: "#fdecef" },
  { key: "amber", label: "ذهبي", color: "#c98213", soft: "#fff5e3" },
];

const THEME_KEY = "hs_theme";

function username(): string {
  if (typeof window === "undefined") return "";
  try {
    return JSON.parse(window.localStorage.getItem("user") || "null")?.username || "";
  } catch {
    return "";
  }
}

export function isThemeKey(value: unknown): value is ThemeKey {
  return THEMES.some((t) => t.key === value);
}

/** مظهر المستخدم الحالي (مع آخر مظهر عام كاحتياط قبل تسجيل الدخول). */
export function savedTheme(): ThemeKey {
  if (typeof window === "undefined") return "blue";
  try {
    const name = username();
    const perUser = name ? window.localStorage.getItem(`${THEME_KEY}_${name}`) : null;
    const value = perUser || window.localStorage.getItem(THEME_KEY);
    return isThemeKey(value) ? value : "blue";
  } catch {
    return "blue";
  }
}

export function applyTheme(key: ThemeKey): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = key;
}

/** يحفظ المظهر للمستخدم الحالي ويطبّقه فوراً. */
export function saveTheme(key: ThemeKey): void {
  if (typeof window === "undefined") return;
  try {
    const name = username();
    if (name) window.localStorage.setItem(`${THEME_KEY}_${name}`, key);
    window.localStorage.setItem(THEME_KEY, key);
  } catch {
    /* التخزين ممتلئ/معطّل — يبقى التطبيق بهذا المظهر لهذه الجلسة */
  }
  applyTheme(key);
}
