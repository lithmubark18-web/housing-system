"use client";

import { useEffect } from "react";
import { applyTheme, savedTheme } from "@/lib/theme";

/** يطبّق مظهر المستخدم المحفوظ عند كل فتح للصفحة. */
export default function ThemeApplier() {
  useEffect(() => {
    applyTheme(savedTheme());
  }, []);
  return null;
}
