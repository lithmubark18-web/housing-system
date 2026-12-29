/** مزامنة وضع الطوارئ من الخادم إلى الجهاز (يعمل لكل الأدوار). */
import { getEmergencyState } from "./api";
import { writeEmergencyCache } from "./emergency";

const MIN_INTERVAL_MS = 60_000;
let lastSyncAt = 0;
let inflight: Promise<boolean> | null = null;

/**
 * يجلب سجل المراحل ويحفظه محلياً. عند فشل الشبكة يبقى آخر وضع محفوظ.
 * `force` يتجاوز المهلة القصيرة (مثلاً بعد تغيير المرحلة أو عودة الاتصال).
 */
export function syncEmergencyMode(force = false): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (inflight) return inflight;
  if (!force && lastSyncAt && Date.now() - lastSyncAt < MIN_INTERVAL_MS) {
    return Promise.resolve(true);
  }
  inflight = (async () => {
    try {
      const state = await getEmergencyState();
      writeEmergencyCache(state.history || [], state.updated_at ?? null);
      lastSyncAt = Date.now();
      return true;
    } catch {
      // بلا اتصال/جلسة: لا نمسح النسخة المحفوظة.
      return false;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
