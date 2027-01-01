"use client";

import { useEffect, useState } from "react";
import { Building2, KeyRound, LockKeyhole, ShieldCheck, UserRound, Wifi, WifiOff } from "lucide-react";
import { getStoredUser } from "@/lib/api";
import {
  backendBaseUrl,
  getCachedSnapshot,
  hasLocalPin,
  hasPinSkip,
  isOnline,
  loadLocalSession,
  pinLockRemainingSeconds,
  setLocalPin,
  setPinSkip,
  storeLocalSession,
  tryOnlineLogin,
  verifyLocalPin,
  type OfflineUser,
} from "@/lib/offlineStore";
import { homeForRole, routePath } from "@/lib/nav";
import ThemePicker from "@/components/ThemePicker";

type Phase = "signin" | "verify_pin" | "set_pin";

function digits(value: string): string {
  return value.replace(/\D/g, "").slice(0, 4);
}

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pins, setPins] = useState(["", ""]);
  const [phase, setPhase] = useState<Phase>("signin");
  const [pending, setPending] = useState<OfflineUser | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(true);
  const [online, setOnline] = useState(true);

  const goHome = (user: OfflineUser, manual = false) => {
    if (manual) {
      try {
        window.sessionStorage.removeItem("hs_auto_home_redirect");
      } catch {
        /* تجاهل */
      }
    }
    const target = user.mustChangePassword ? "/change-password" : homeForRole(user);
    window.location.assign(routePath(target));
  };

  // كاسر حلقة التوجيه: إن عادت شاشة الدخول بعد توجيه تلقائي مرتين خلال 30 ثانية
  // (جلسة غير مستقرة/خادم لا يستجيب) نتوقف هنا ونعرض النموذج بشكل ثابت.
  function claimAutoRedirect(): boolean {
    try {
      const now = Date.now();
      const raw = window.sessionStorage.getItem("hs_auto_home_redirect");
      const state = raw ? (JSON.parse(raw) as { count: number; at: number }) : null;
      if (state && now - state.at < 30000 && state.count >= 2) {
        window.sessionStorage.removeItem("hs_auto_home_redirect");
        return false;
      }
      const next =
        state && now - state.at < 30000 ? { count: state.count + 1, at: now } : { count: 1, at: now };
      window.sessionStorage.setItem("hs_auto_home_redirect", JSON.stringify(next));
      return true;
    } catch {
      return true;
    }
  }

  useEffect(() => {
    setOnline(isOnline());
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);

    const token = window.localStorage.getItem("access_token");
    const stored = getStoredUser();
    const session = loadLocalSession();
    const cached = getCachedSnapshot(session?.id);

    if (token && stored) {
      if (claimAutoRedirect()) {
        goHome(stored as unknown as OfflineUser);
      } else {
        setChecking(false);
        setError("تعذر استقرار الجلسة تلقائياً — سجّل الدخول من جديد");
      }
    } else if (session && cached) {
      if (claimAutoRedirect()) {
        goHome(session);
      } else {
        setChecking(false);
        setError("تعذر استقرار الجلسة تلقائياً — سجّل الدخول من جديد");
      }
    } else {
      setChecking(false);
    }
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (phase !== "signin") return;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const result = await tryOnlineLogin(username.trim(), password);
      if (result.ok) {
        if (result.user.mustChangePassword) {
          window.location.assign(routePath("/change-password"));
          return;
        }
        if (!hasLocalPin(result.user.username) && !hasPinSkip(result.user.username)) {
          setPending(result.user);
          setPins(["", ""]);
          setPhase("set_pin");
          setNotice("يمكنك ضبط رمز PIN للدخول دون إنترنت على هذا الجهاز (اختياري) — أو تخطَّه الآن.");
          return;
        }
        goHome(result.user, true);
        return;
      }

      if (result.code === "unauthorized") {
        setError("اسم المستخدم أو كلمة المرور غير صحيحة");
        return;
      }

      // تعذر الوصول للخادم: نسمح بالدخول المحلي فقط لحساب موجود في النسخة
      // المحفوظة وله رمز PIN مُعدّ مسبقاً على هذا الجهاز.
      const cached = getCachedSnapshot();
      // النسخة المحفوظة تخصّ آخر مستخدم متصل فقط؛ لا نسمح بالدخول دون إنترنت
      // لحساب آخر حتى لا يرى بيانات إدارة لا تخصّه.
      const wanted = username.trim().toLowerCase();
      const owner = String(cached?.username || cached?.bootstrap?.user?.username || "").toLowerCase();
      const known = cached && owner === wanted ? cached.bootstrap.user : undefined;
      if (!cached || !known) {
        setError(
          typeof navigator !== "undefined" && !navigator.onLine
            ? "لا يوجد اتصال بالإنترنت. سجّل الدخول عبر الشبكة مرة واحدة ثم استخدم رمز PIN للعمل دون إنترنت."
            : `تعذر الاتصال بالخادم (${backendBaseUrl() || "بدون رابط"}). خادم الإنتاج قد يبدأ من النوم ويستغرق حتى دقيقة — أعد المحاولة. وإن لم يكن لديك نسخة محفوظة لهذا الحساب فيلزم تسجيل الدخول عبر الشبكة أولاً.`,
        );
        return;
      }
      if (!hasLocalPin(known.username)) {
        setError("لا يوجد رمز PIN محفوظ لهذا الحساب على الجهاز — سجّل الدخول عبر الشبكة أولاً.");
        return;
      }
      setPending({
        id: known.id,
        name: known.name,
        username: known.username,
        role: known.role,
        roleId: known.roleId,
        roleName: known.roleName,
        contractorId: known.contractorId,
        permissions: known.permissions,
      });
      setPins(["", ""]);
      setPhase("verify_pin");
      setNotice("وضع العمل دون إنترنت — أدخل رمز PIN الخاص بهذا الجهاز.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر الاتصال بالخادم. حاول مجدداً.");
    } finally {
      setLoading(false);
    }
  }

  async function submitPin() {
    if (!pending) return;
    if (phase === "set_pin") {
      if (pins[0].length !== 4) return;
      if (pins[0] !== pins[1]) {
        setError("رمز التأكيد غير مطابق — أعد إدخال الرمز");
        return;
      }
      await setLocalPin(pins[0], pending.username);
      // حفظ الجلسة المحلية فوراً حتى يعمل الدخول دون إنترنت بعد أول دخول ناجح.
      storeLocalSession(pending);
      goHome(pending, true);
      return;
    }
    if (phase === "verify_pin") {
      if (pins[0].length !== 4) return;
      const valid = await verifyLocalPin(pins[0], pending.username);
      if (!valid) {
        const lock = pinLockRemainingSeconds(pending.username);
        setError(lock > 0 ? `رمز الدخول غير صحيح — المحاولة مقفلة ${lock} ثانية` : "رمز الدخول غير صحيح");
        return;
      }
      storeLocalSession(pending);
      goHome(pending, true);
    }
  }

  const pinReady = phase === "set_pin" ? pins[0].length === 4 && pins[1].length === 4 : pins[0].length === 4;

  if (checking) {
    return (
      <main className="login-shell">
        <section className="login-card login-boot" aria-busy="true">
          <div className="brand-mark">
            <Building2 size={29} />
          </div>
          <div className="eyebrow" style={{ textAlign: "center" }}>
            HOUSING MANAGEMENT SYSTEM
          </div>
          <h1>نظام إدارة سكن الموظفين</h1>
          <div className="login-boot-status">
            <span className="boot-spinner" />
            <span>جارٍ تجهيز التطبيق...</span>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="login-shell">
      <section className="login-card">
        <div className="brand-mark">
          <Building2 size={29} />
        </div>
        <div className="eyebrow" style={{ textAlign: "center" }}>
          HOUSING MANAGEMENT SYSTEM
        </div>
        <h1>نظام إدارة سكن الموظفين</h1>

        {phase === "signin" ? (
          <>
            <p className="muted">سجّل الدخول للوصول إلى السكن والسكان والطلبات والتقارير</p>
            <form onSubmit={submit} className="stack-lg">
              <label className="field">
                <span>اسم المستخدم</span>
                <div className="input-wrap">
                  <UserRound size={19} />
                  <input
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    autoComplete="username"
                    placeholder="مثال: admin"
                    required
                  />
                </div>
              </label>

              <label className="field">
                <span>كلمة المرور</span>
                <div className="input-wrap">
                  <LockKeyhole size={19} />
                  <input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    required
                  />
                </div>
              </label>

              {notice && <div className="alert success">{notice}</div>}
              {error && <div className="alert danger">{error}</div>}

              <div className={`online-pill ${online ? "" : "offline"}`}>
                <span className="live-dot" />
                {online ? "متصل بالشبكة" : "لا يوجد اتصال — يمكن الدخول برمز PIN المحفوظ"}
              </div>

              <button className="primary-btn large" disabled={loading}>
                {loading ? "جارٍ الدخول..." : "تسجيل الدخول"}
              </button>
            </form>
          </>
        ) : (
          <>
            <p className="muted" style={{ textAlign: "center" }}>
              الحساب: <strong>{pending?.name}</strong> ({pending?.username})
            </p>
            <p className="muted" style={{ textAlign: "center" }}>
              {phase === "set_pin"
                ? "اضبط رمز PIN مكوّناً من 4 أرقام للدخول المحلي على هذا الجهاز"
                : "أدخل رمز PIN الخاص بهذا الجهاز للدخول دون إنترنت"}
            </p>
            <div className="stack-lg">
              <label className="field">
                <span>رمز PIN</span>
                <div className="input-wrap">
                  <KeyRound size={19} />
                  <input
                    inputMode="numeric"
                    type="password"
                    value={pins[0]}
                    onChange={(event) => setPins([digits(event.target.value), pins[1]])}
                    placeholder="••••"
                    autoFocus
                  />
                </div>
              </label>
              {phase === "set_pin" && (
                <label className="field">
                  <span>تأكيد رمز PIN</span>
                  <div className="input-wrap">
                    <ShieldCheck size={19} />
                    <input
                      inputMode="numeric"
                      type="password"
                      value={pins[1]}
                      onChange={(event) => setPins([pins[0], digits(event.target.value)])}
                      placeholder="••••"
                    />
                  </div>
                </label>
              )}
              {notice && <div className="alert success">{notice}</div>}
              {error && <div className="alert danger">{error}</div>}
              <button className="primary-btn large" onClick={submitPin} disabled={loading || !pinReady}>
                {loading ? "جارٍ التحقق..." : phase === "set_pin" ? "حفظ والدخول" : "دخول محلي"}
              </button>
              <button
                className="link-btn"
                type="button"
                onClick={() => {
                  if (phase === "set_pin") {
                    // تذكُّر قرار التخطي حتى لا تُعرض شاشة ضبط PIN في كل دخول
                    if (pending) {
                      setPinSkip(pending.username);
                      storeLocalSession(pending);
                    }
                    goHome(pending!, true);
                    return;
                  }
                  setPhase("signin");
                  setPending(null);
                  setPins(["", ""]);
                  setError("");
                  setNotice("");
                }}
              >
                {phase === "set_pin" ? "تخطي — الدخول الآن" : "رجوع"}
              </button>
            </div>
          </>
        )}

        <div className="login-foot">
          {online ? <Wifi size={14} /> : <WifiOff size={14} />}
          <span>{online ? "الخادم متاح" : "وضع دون إنترنت"}</span>
          <span className="dot-sep">·</span>
          <span>الإصدار 2.3.0</span>
        </div>
      </section>

      <div className="login-extras">
        <div className="login-theme">
          <span>لون التطبيق</span>
          <ThemePicker compact />
        </div>
        <div className="login-credit">
          <strong className="credit-brand">الغيث لتصميم وتطوير التطبيقات والأنظمة</strong>
          <span className="credit-slogan">من الفكرة إلى الإطلاق… حلول رقمية تُنجز أعمالك.</span>
          <a href="https://alghaithapp.netlify.app/ar" target="_blank" rel="noopener noreferrer" dir="ltr">
            alghaithapp.netlify.app/ar
          </a>
        </div>
      </div>
    </main>
  );
}
