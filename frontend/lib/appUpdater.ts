/* ---------------------------------------------------------------------------
   التحديث التلقائي لتطبيق الجوال (OTA):
   - يُبلّغ إضافة التحديث أن الحزمة الحالية تعمل (notifyAppReady) حتى لا يُرجع
     التطبيق تلقائياً إلى نسخة قديمة عند أي خطأ.
   - يقارن نسخة الحزمة المثبتة (app-version.json المحلي) مع نسخة الخادم
     (/api/app/manifest) وعند الاختلاف يحمّل الحزمة الجديدة من /api/app/bundle
     ويجدّها بـ next() لتُطبّق عند إعادة تشغيل التطبيق.
   - لا يمس أي بيانات: الجلسة والمخزن المحلي في localStorage يبقيان كما هما.
   --------------------------------------------------------------------------- */
import { isNativePlatform, nativeRequest, backendBaseUrl } from "./offlineStore";

type BundleManifest = { version?: string; url?: string; checksum?: string; sessionKey?: string; builtAt?: string };
type LocalBundle = { version: string; builtAt: string };

let checked = false;

async function fetchManifest(): Promise<BundleManifest | null> {
  const base = backendBaseUrl();
  if (!base) return null;
  try {
    const res = await nativeRequest(`${base}/api/app/manifest`, { method: "GET", timeoutMs: 45000 });
    if (!res.ok || !res.data || typeof res.data !== "object") return null;
    return res.data as BundleManifest;
  } catch {
    return null;
  }
}

async function localBundle(): Promise<LocalBundle> {
  try {
    const res = await fetch("/app-version.json", { cache: "no-store" });
    if (!res.ok) return { version: "", builtAt: "" };
    const data = (await res.json()) as { version?: string; builtAt?: string };
    return { version: String(data?.version || ""), builtAt: String(data?.builtAt || "") };
  } catch {
    return { version: "", builtAt: "" };
  }
}

export async function bootAppUpdater(): Promise<void> {
  if (typeof window === "undefined" || checked) return;
  checked = true;
  if (!isNativePlatform()) return;
  try {
    const mod = (await import("@capgo/capacitor-updater")) as unknown as { CapacitorUpdater?: Record<string, (options?: unknown) => Promise<unknown>> };
    const updater = mod.CapacitorUpdater;
    if (!updater || typeof updater.notifyAppReady !== "function") return;

    // إبلاغ الإضافة أن الحزمة الحالية سليمة (مطلوب في كل تشغيل وإلا يُرجع للنسخة السابقة).
    updater.notifyAppReady().catch(() => undefined);

    // نؤجل فحص التحديث ثوانياً حتى لا يبطئ إقلاع التطبيق.
    window.setTimeout(async () => {
      try {
        const [local, manifest] = await Promise.all([localBundle(), fetchManifest()]);
        const current = local.version;
        const nextVersion = String(manifest?.version || "");
        const rawUrl = String(manifest?.url || "");
        const checksum = String(manifest?.checksum || "");
        const sessionKey = String(manifest?.sessionKey || "");
        const base = backendBaseUrl().replace(/\/+$/, "");
        if (!nextVersion || !rawUrl || !base || nextVersion === current) return;
        // لا تُطبَّق حزمة أقدم من الحزمة المثبتة: يمنع تراجع التطبيق إلى بناء قديم
        // إذا كان الخادم ما زال يقدّم نسخة أقدم من الحزمة المدمجة في التطبيق.
        const localBuilt = Date.parse(local.builtAt);
        const remoteBuilt = Date.parse(String(manifest?.builtAt || ""));
        if (Number.isFinite(localBuilt) && Number.isFinite(remoteBuilt) && remoteBuilt <= localBuilt) return;
        // لا نطبق أبداً حزمة بلا توقيع: يرفض الخادم غير الموقّع، ونتحقق هنا أيضاً.
        if (!checksum || !sessionKey) return;
        const nextUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `${base}/${rawUrl.replace(/^\/+/, "")}`;

        // تجنّب إعادة تحميل نفس النسخة إذا سبق تنزيلها وتطبيقها.
        let list: { bundles?: Array<{ id?: string; version?: string }> } | null = null;
        if (typeof updater.list === "function") {
          list = (await updater.list()) as { bundles?: Array<{ id?: string; version?: string }> };
        }
        const bundles = Array.isArray(list?.bundles) ? list!.bundles! : [];
        if (bundles.some((bundle) => String(bundle?.version || "") === nextVersion)) return;

        const downloaded = (await updater.download({ url: nextUrl, version: nextVersion, checksum, sessionKey })) as { id?: string } | undefined;
        if (!downloaded?.id) return;
        if (typeof updater.next === "function") {
          await updater.next({ id: downloaded.id });
        } else if (typeof updater.set === "function") {
          await updater.set({ id: downloaded.id });
        }
      } catch {
        /* فشل التحديث لا يؤثر على التطبيق */
      }
    }, 4000);
  } catch {
    /* الإضافة غير متاحة */
  }
}
