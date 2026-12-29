/**
 * وضع الطوارئ (v2.3): إعداد مركزي من مدير النظام يُطبَّق تلقائياً على كل الأجهزة،
 * مع نسخة محفوظة على الجهاز لتعمل دون إنترنت.
 *
 * كل مرحلة لها «تاريخ سريان»؛ يُحسب وضع أي يوم من آخر مرحلة سارية في ذلك اليوم،
 * فالبيانات التاريخية تبقى كما كانت وقت تسجيلها ولا يعيد الوضع الجديد تصنيفها.
 */
import type { EmergencyHistoryItem, EmergencyMode } from "./types";

const KEY_CACHE = "housing_emergency_cache";
export const EMERGENCY_EVENT = "housing-emergency-change";

export const EMERGENCY_MODES: EmergencyMode[] = ["normal", "yellow", "orange", "red"];

export const EMERGENCY_LABELS: Record<EmergencyMode, string> = {
  normal: "الوضع الطبيعي",
  yellow: "المرحلة الصفراء",
  orange: "المرحلة البرتقالية",
  red: "المرحلة الحمراء",
};

export const EMERGENCY_DESCRIPTIONS: Record<EmergencyMode, string> = {
  normal: "كل العمليات تعمل بشكلها المعتاد دون قيود إضافية.",
  yellow: "إيقاف تسجيل الزوار الجدد وتمديد إقامتهم، مع استمرار بقية العمليات.",
  orange: "إضافة إلى إيقاف الزوار: إيقاف طلبات إسكان العمال (يُسمح بطلبات غير المسكن فقط).",
  red: "إيقاف طلبات المتعهدين الجديدة (إضافة/استبعاد)، وطلبات السكن، وتسكين الأسرّة، والزوار. يبقى التحضير اليومي والتقارير متاحين.",
};

/** تاريخ اليوم بالتوقيت المحلي بصيغة YYYY-MM-DD. */
export function todayIso(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** توحيد أي قيمة تاريخ إلى YYYY-MM-DD، أو "" عند التعذّر. */
const isoDayCache = new Map<string, string>();
export function isoDay(value?: string | Date | null): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const text = String(value).trim();
  const cached = isoDayCache.get(text);
  if (cached !== undefined) return cached;
  const match = text.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  const out = match ? `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}` : "";
  if (isoDayCache.size >= 5000) isoDayCache.clear();
  isoDayCache.set(text, out);
  return out;
}

export function isEmergencyMode(value: unknown): value is EmergencyMode {
  return EMERGENCY_MODES.includes(value as EmergencyMode);
}

/** توحيد وترتيب سجل المراحل، مع دمج المدخلات المكرّرة لنفس التاريخ. */
export function normalizeEmergencyHistory(rows: unknown): EmergencyHistoryItem[] {
  if (!Array.isArray(rows)) return [];
  const byDay = new Map<string, EmergencyHistoryItem>();
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const mode = String(row.mode || "").trim().toLowerCase();
    if (!isEmergencyMode(mode)) continue;
    const day = isoDay((row.effectiveFrom ?? row.effective_from) as string | undefined);
    if (!day) continue;
    const createdAt = String(row.createdAt || "");
    byDay.set(day, {
      id: (row.id as string | null | undefined) ?? null,
      mode,
      modeLabel: String(row.modeLabel || EMERGENCY_LABELS[mode]),
      effectiveFrom: day,
      notes: String(row.notes || ""),
      createdBy: (row.createdBy as string | null | undefined) ?? null,
      createdByName: String(row.createdByName || ""),
      createdAt,
      updatedBy: (row.updatedBy as string | null | undefined) ?? null,
      updatedByName: String(row.updatedByName || ""),
      updatedAt: String(row.updatedAt || createdAt),
      isFuture: false,
      isCurrent: false,
    });
  }
  const today = todayIso();
  const list = Array.from(byDay.values()).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  let activeDay = "";
  for (const item of list) {
    const future = item.effectiveFrom > today;
    item.isFuture = future;
    if (!future) activeDay = item.effectiveFrom;
  }
  for (const item of list) item.isCurrent = Boolean(activeDay) && item.effectiveFrom === activeDay;
  return list;
}

export type EmergencyCache = {
  history: EmergencyHistoryItem[];
  synced_at: string;
  updated_at?: string | null;
};

// نسخة في الذاكرة: مفتاح الكاش هو النص الخام نفسه، فأي كتابة (من هذه الصفحة أو تبويب آخر) تُكتشف فوراً.
let emergencyRaw: string | null | undefined;
let emergencyCacheMem: EmergencyCache | null = null;
let emergencyModeMemo = new Map<string, EmergencyMode>();
let lastHistRef: EmergencyHistoryItem[] | null = null;

export function cachedEmergency(): EmergencyCache | null {
  if (typeof window === "undefined" || !window.localStorage) return null;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(KEY_CACHE);
  } catch {
    return emergencyCacheMem;
  }
  if (raw === emergencyRaw) return emergencyCacheMem;
  emergencyRaw = raw;
  if (!raw) {
    emergencyCacheMem = null;
    return null;
  }
  try {
    const data = JSON.parse(raw) as EmergencyCache;
    emergencyCacheMem = { ...data, history: normalizeEmergencyHistory(data?.history) };
  } catch {
    emergencyCacheMem = null;
  }
  return emergencyCacheMem;
}

/** سجل الخادم المخزّن على الجهاز، أو null إن لم تصل نسخة بعد. */
export function serverEmergencyHistory(): EmergencyHistoryItem[] | null {
  return cachedEmergency()?.history ?? null;
}

/** حفظ نسخة الخادم محلياً وإبلاغ الواجهات المفتوحة. */
export function writeEmergencyCache(history: unknown, updatedAt?: string | null) {
  if (typeof window === "undefined" || !window.localStorage) return;
  const payload: EmergencyCache = {
    history: normalizeEmergencyHistory(history),
    synced_at: new Date().toISOString(),
    updated_at: updatedAt ?? null,
  };
  try {
    window.localStorage.setItem(KEY_CACHE, JSON.stringify(payload));
  } catch {
    // تخزين ممتلئ/معطّل: يبقى الحساب على السجل المحفوظ القديم.
    return;
  }
  try {
    emergencyRaw = window.localStorage.getItem(KEY_CACHE);
  } catch {
    emergencyRaw = undefined;
  }
  emergencyCacheMem = payload;
  if (typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(EMERGENCY_EVENT));
  }
}

/** السجل المعتمد: نسخة الخادم إن وُجدت، وإلا قائمة فارغة (الوضع الطبيعي). */
export function emergencyHistory(): EmergencyHistoryItem[] {
  return serverEmergencyHistory() ?? [];
}

/** المرحلة السارية على تاريخ معيّن (افتراضياً اليوم). ما قبل أول مرحلة = الوضع الطبيعي. */
export function emergencyModeAt(date?: string | Date | null): EmergencyMode {
  const history = emergencyHistory();
  if (history !== lastHistRef) {
    lastHistRef = history;
    emergencyModeMemo = new Map();
  }
  const day = isoDay(date) || todayIso();
  const memo = emergencyModeMemo.get(day);
  if (memo) return memo;
  let mode: EmergencyMode = "normal";
  for (const item of history) {
    if (item.effectiveFrom <= day) mode = item.mode;
  }
  if (emergencyModeMemo.size >= 2000) emergencyModeMemo.clear();
  emergencyModeMemo.set(day, mode);
  return mode;
}

/** المرحلة السارية اليوم. */
export function emergencyMode(): EmergencyMode {
  return emergencyModeAt(todayIso());
}
