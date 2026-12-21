"use client";

import { useState } from "react";
import { saveTheme, savedTheme, THEMES, type ThemeKey } from "@/lib/theme";

/** اختيار لون التطبيق — يُحفظ لحساب المستخدم على هذا الجهاز. */
export default function ThemePicker({ compact = false }: { compact?: boolean }) {
  const [theme, setTheme] = useState<ThemeKey>(() => savedTheme());
  const choose = (key: ThemeKey) => {
    setTheme(key);
    saveTheme(key);
  };
  return (
    <div className="theme-picker" role="group" aria-label="مظهر التطبيق">
      {THEMES.map((t) => (
        <button
          key={t.key}
          type="button"
          className={`theme-swatch${theme === t.key ? " active" : ""}`}
          onClick={() => choose(t.key)}
          aria-pressed={theme === t.key}
          title={t.label}
        >
          <i style={{ background: t.color }} />
          {!compact && <span>{t.label}</span>}
        </button>
      ))}
    </div>
  );
}
