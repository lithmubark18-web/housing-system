"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Database,
  HardDrive,
  KeyRound,
  List,
  LogOut,
  Palette,
  RefreshCw,
  Save,
  Server,
  Settings2,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserRound,
  Wifi,
  WifiOff,
} from "lucide-react";
import { deleteEmergencyStage, getEmergencyState, logoutAllDevices, saveEmergencyStage, saveSettings } from "@/lib/api";
import { clearCachedSnapshot, clearPinSkip, clearLocalPin, hasLocalPin, getConfig, normalizeBaseUrl, saveConfig, setLocalPin } from "@/lib/offlineStore";
import { formatDate, formatDateTime, formatNumber, timeAgo } from "@/lib/format";
import { routePath } from "@/lib/nav";
import { can, roleLabel } from "@/lib/permissions";
import { useApp } from "@/lib/store";
import {
  EMERGENCY_DESCRIPTIONS,
  EMERGENCY_LABELS,
  EMERGENCY_MODES,
  todayIso,
  writeEmergencyCache,
} from "@/lib/emergency";
import type { EmergencyHistoryItem, EmergencyMode, Settings } from "@/lib/types";
import ThemePicker from "@/components/ThemePicker";
import {
  flushSmsQueue,
  listSims,
  normalizePhone,
  requestSmsPermission,
  saveSelectedSim,
  selectedSim,
  sendSms,
  smsPermission,
  smsQueue,
  smsSupported,
  type SimInfo,
  type SmsPermission,
} from "@/lib/sms";
import {
  Alert,
  Badge,
  Divider,
  EmptyState,
  ErrorNote,
  Field,
  InfoGrid,
  Loader,
  SectionTitle,
  Select,
  TextArea,
  TextInput,
} from "@/components/ui";

const DEFAULT_ATTENDANCE_SHIFTS = ["الوردية الأولى", "الوردية الثانية", "الوردية الثالثة"];

const FEATURE_LABELS: Record<string, { label: string; hint: string }> = {
  bedRotations: { label: "تناوب الأسرّة", hint: "جدولة تناوب السكان على الأسرّة وتنفيذها" },
  auditLog: { label: "سجل العمليات", hint: "تسجيل كل إجراء إداري في النظام" },
  notifications: { label: "الإشعارات", hint: "تنبيه المستخدمين عند تغيّر مراحل الطلبات" },
  bulkImport: { label: "الاستيراد المجمّع", hint: "استيراد السكان من ملفات CSV" },
  contractorPortal: { label: "بوابة المتعهد", hint: "تمكين حسابات المتعهدين من متابعة عمالهم" },
};

const PORTAL_LABELS: Record<string, { label: string; hint: string }> = {
  guests: { label: "بوابة الزوار", hint: "تسجيل الزوار وتسكينهم وتمديدهم — إغلاقها يخفي بيانات الزوار" },
  employees: { label: "بوابة الموظفين الرسميين", hint: "عمال الشركات الرسمية وسكنهم وطلباتهم وتقاريرهم" },
  contractors: { label: "بوابة المتعهدين", hint: "المتعهدون وعمالهم وطلباتهم — حسب تصنيف «متعهد»" },
  subcontractors: { label: "بوابة المقاولين", hint: "المقاولون وعمالهم وطلباتهم — حسب تصنيف «مقاول»" },
};

const SETTINGS_TABS = [
  { id: "general", label: "المؤسسة والتشغيل", icon: Building2 },
  { id: "policies", label: "السياسات والخصائص", icon: ShieldCheck },
  { id: "lookups", label: "القوائم المنسدلة", icon: List },
  { id: "appearance", label: "المظهر والرسائل", icon: Palette },
  { id: "profile", label: "الملف الشخصي", icon: UserRound },
  { id: "system", label: "النظام والجهاز", icon: Smartphone },
] as const;

const LOOKUP_GROUPS = [
  { key: "companies", label: "الشركات والجهات", hint: "قائمة الشركة / المتعهد في نموذج الموظف — إيقاف شركة يستبعدها من التقارير والملخصات" },
  { key: "departments", label: "الإدارات", hint: "قائمة الإدارة في نموذج الموظف" },
  { key: "jobTitles", label: "المسميات الوظيفية", hint: "قائمة المسمى الوظيفي" },
  { key: "dutyTypes", label: "أنواع الدوام", hint: "قائمة نوع الدوام (شرح الدورة)" },
  { key: "shiftTables", label: "جداول الدوام", hint: "قائمة نظام الدوام (الجدول/الكود)" },
  { key: "originalHousings", label: "السكن الأصلي", hint: "قائمة السكن الأصلي" },
  { key: "serviceTypes", label: "أنواع الخدمة", hint: "قائمة نوع الخدمة" },
  { key: "transportTypes", label: "تصنيف النقل", hint: "قائمة نوع النقل" },
] as const;

type LookupKey = (typeof LOOKUP_GROUPS)[number]["key"];

type Draft = {
  orgName: string;
  orgSubtitle: string;
  buildingLabel: string;
  defaultPageSize: string;
  lowVacancyThreshold: string;
  minWorkerAge: string;
  notifyOnRequestStage: boolean;
  notifyOnLowVacancy: boolean;
  requireEmployeeCode: boolean;
  smsTemplates: { stage: string; done: string; rejected: string };
  portals: { guests: boolean; employees: boolean; contractors: boolean; subcontractors: boolean };
  features: Record<string, boolean>;
  attendanceShifts: string[];
  lookups: Record<LookupKey, string[]>;
  inactiveCompanies: string[];
};

function toDraft(settings?: Settings | null): Draft {
  return {
    orgName: settings?.orgName || "",
    orgSubtitle: settings?.orgSubtitle || "",
    buildingLabel: settings?.buildingLabel || "مبنى",
    defaultPageSize: String(settings?.defaultPageSize ?? 50),
    lowVacancyThreshold: String(settings?.lowVacancyThreshold ?? 5),
    minWorkerAge: String(settings?.minWorkerAge ?? 18),
    notifyOnRequestStage: settings?.notifyOnRequestStage !== false,
    notifyOnLowVacancy: settings?.notifyOnLowVacancy !== false,
    requireEmployeeCode: settings?.requireEmployeeCode !== false,
    smsTemplates: {
      stage: settings?.smsTemplates?.stage || "",
      done: settings?.smsTemplates?.done || "",
      rejected: settings?.smsTemplates?.rejected || "",
    },
    portals: {
      guests: settings?.portals?.guests !== false,
      employees: settings?.portals?.employees !== false,
      contractors: settings?.portals?.contractors !== false,
      subcontractors: settings?.portals?.subcontractors !== false,
    },
    features: { ...(settings?.features || {}) },
    attendanceShifts: Array.isArray(settings?.attendanceShifts) && settings.attendanceShifts.length
      ? [...settings.attendanceShifts]
      : [...DEFAULT_ATTENDANCE_SHIFTS],
    lookups: Object.fromEntries(
      LOOKUP_GROUPS.map((group) => [group.key, [...(settings?.lookups?.[group.key] || [])]]),
    ) as Record<LookupKey, string[]>,
    inactiveCompanies: [...(settings?.lookups?.inactiveCompanies || [])],
  };
}

export default function SystemSettings() {
  const { data, user, offline, online, syncedAt, reload, logout } = useApp();
  const [draft, setDraft] = useState<Draft>(() => toDraft(data?.settings));
  const [tab, setTab] = useState<(typeof SETTINGS_TABS)[number]["id"]>("general");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [serverUrl, setServerUrl] = useState("");
  const [newShift, setNewShift] = useState("");
  const [newLookupValues, setNewLookupValues] = useState<Record<string, string>>({});
  const [pinDraft, setPinDraft] = useState(["", ""]);
  const [pinStatus, setPinStatus] = useState("");
  const [smsAvailable, setSmsAvailable] = useState(false);
  const [smsPerm, setSmsPerm] = useState<SmsPermission>({ send: false, phone: false });
  const [sims, setSims] = useState<SimInfo[]>([]);
  const [simChoice, setSimChoice] = useState<number>(-1);
  const [smsTo, setSmsTo] = useState("");
  const [smsText, setSmsText] = useState("رسالة تجريبية من نظام إدارة السكن");
  const [smsStatus, setSmsStatus] = useState("");
  const [smsQueued, setSmsQueued] = useState(0);

  // وضع الطوارئ (v2.3)
  const [emgHistory, setEmgHistory] = useState<EmergencyHistoryItem[]>([]);
  const [emgMode, setEmgMode] = useState<EmergencyMode>(() => data?.emergency?.mode || "normal");
  const [emgDate, setEmgDate] = useState(() => todayIso());
  const [emgNotes, setEmgNotes] = useState("");
  const [emgBusy, setEmgBusy] = useState(false);
  const [emgNotice, setEmgNotice] = useState("");
  const [emgError, setEmgError] = useState("");
  const emgModeTouched = useRef(false);

  const canManage = can(user, "admin.settings");
  const readOnly = offline || !canManage;

  useEffect(() => {
    setDraft(toDraft(data?.settings));
    setDirty(false);
  }, [data?.settings]);

  useEffect(() => {
    const state = data?.emergency;
    if (!state) return;
    setEmgHistory(Array.isArray(state.history) ? state.history : []);
    if (!emgModeTouched.current && state.mode) setEmgMode(state.mode);
  }, [data?.emergency]);

  const currentEmergency = data?.emergency;
  const currentMode: EmergencyMode = currentEmergency?.mode || "normal";

  function emergencyTone(mode: EmergencyMode): "good" | "warn" | "bad" | "info" {
    if (mode === "normal") return "good";
    if (mode === "yellow") return "warn";
    return "bad";
  }

  async function applyEmergencyStage() {
    if (readOnly) return;
    if (!emgDate) {
      setEmgError("يرجى تحديد تاريخ سريان المرحلة");
      return;
    }
    setEmgBusy(true);
    setEmgError("");
    setEmgNotice("");
    try {
      const state = await saveEmergencyStage({ mode: emgMode, effectiveFrom: emgDate, notes: emgNotes.trim() });
      writeEmergencyCache(state.history || [], state.updated_at ?? null);
      setEmgHistory(state.history || []);
      setEmgNotes("");
      emgModeTouched.current = false;
      if (state.mode) setEmgMode(state.mode);
      setEmgNotice(`تم تطبيق «${EMERGENCY_LABELS[emgMode]}» اعتباراً من ${formatDate(emgDate)}`);
      await reload();
    } catch (err) {
      setEmgError(err instanceof Error ? err.message : "تعذر حفظ مرحلة الطوارئ");
    } finally {
      setEmgBusy(false);
    }
  }

  async function removeEmergencyStage(item: EmergencyHistoryItem) {
    if (readOnly) return;
    const key = item.id || item.effectiveFrom;
    if (!key) return;
    const label = item.modeLabel || EMERGENCY_LABELS[item.mode] || item.mode;
    if (!window.confirm(`حذف مرحلة «${label}» بتاريخ ${item.effectiveFrom}؟`)) return;
    setEmgBusy(true);
    setEmgError("");
    setEmgNotice("");
    try {
      const state = await deleteEmergencyStage(String(key));
      writeEmergencyCache(state.history || [], state.updated_at ?? null);
      setEmgHistory(state.history || []);
      if (state.mode) setEmgMode(state.mode);
      setEmgNotice("تم حذف مرحلة الطوارئ");
      await reload();
    } catch (err) {
      setEmgError(err instanceof Error ? err.message : "تعذر حذف مرحلة الطوارئ");
    } finally {
      setEmgBusy(false);
    }
  }

  async function refreshEmergencyAdmin() {
    setEmgBusy(true);
    setEmgError("");
    setEmgNotice("");
    try {
      const state = await getEmergencyState();
      writeEmergencyCache(state.history || [], state.updated_at ?? null);
      setEmgHistory(state.history || []);
      emgModeTouched.current = false;
      if (state.mode) setEmgMode(state.mode);
      setEmgNotice("تم تحديث حالة الطوارئ من الخادم");
      await reload();
    } catch (err) {
      setEmgError(err instanceof Error ? err.message : "تعذر تحديث حالة الطوارئ");
    } finally {
      setEmgBusy(false);
    }
  }

  useEffect(() => {
    setServerUrl(getConfig().server_url || "");
  }, []);

  useEffect(() => {
    if (!smsSupported()) return;
    setSmsAvailable(true);
    setSmsPerm(smsPermission());
    setSims(listSims());
    setSimChoice(selectedSim()?.subscriptionId ?? -1);
    setSmsQueued(smsQueue().length);
  }, []);

  async function allowSms() {
    const result = await requestSmsPermission();
    setSmsPerm(result);
    if (result.phone) setSims(listSims());
    setSmsStatus(
      result.send
        ? "تم منح إذن إرسال الرسائل النصية"
        : "لم يُمنح الإذن — يمكنك منحه لاحقاً من إعدادات التطبيق في الجهاز",
    );
  }

  function chooseSim(value: number) {
    setSimChoice(value);
    const sim = sims.find((item) => item.subscriptionId === value);
    saveSelectedSim(
      value >= 0
        ? {
            subscriptionId: value,
            slotIndex: sim?.slotIndex ?? 0,
            label: sim?.carrierName || sim?.displayName || `شريحة ${value}`,
          }
        : null,
    );
  }

  async function sendTestSms() {
    const phone = normalizePhone(smsTo);
    if (!phone || !smsText.trim()) {
      setSmsStatus("أدخل رقم المستلم ونص الرسالة");
      return;
    }
    setSmsStatus("جارٍ إرسال الرسالة...");
    try {
      await sendSms(simChoice, phone, smsText.trim());
      setSmsStatus("أُرسلت الرسالة بنجاح");
    } catch (err) {
      setSmsStatus(err instanceof Error ? err.message : "تعذر إرسال الرسالة");
    }
  }

  async function sendQueuedSms() {
    const sent = await flushSmsQueue();
    const left = smsQueue().length;
    setSmsQueued(left);
    setSmsStatus(
      sent > 0
        ? `أُرسل ${sent} رسالة من الطابور${left ? ` — بقي ${left}` : ""}`
        : "لم تُرسل أي رسالة — تحقق من الإذن واختيار الشريحة",
    );
  }

  const features = useMemo(() => {
    const known = Object.keys(FEATURE_LABELS);
    const extras = Object.keys(draft.features).filter((key) => !known.includes(key));
    return [...known, ...extras];
  }, [draft.features]);

  function update(patch: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setDirty(true);
    setNotice("");
  }

  async function save() {
    const cleanedShifts = Array.from(new Set(draft.attendanceShifts.map((shift) => shift.trim()).filter(Boolean)));
    if (!cleanedShifts.length) {
      setError("يجب إبقاء وردية واحدة على الأقل في قائمة الورديات");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await saveSettings({
        orgName: draft.orgName.trim(),
        orgSubtitle: draft.orgSubtitle.trim(),
        buildingLabel: draft.buildingLabel.trim() || "مبنى",
        defaultPageSize: Math.max(1, Number(draft.defaultPageSize) || 50),
        lowVacancyThreshold: Math.max(1, Number(draft.lowVacancyThreshold) || 5),
        minWorkerAge: Math.max(1, Number(draft.minWorkerAge) || 18),
        notifyOnRequestStage: draft.notifyOnRequestStage,
        notifyOnLowVacancy: draft.notifyOnLowVacancy,
        requireEmployeeCode: draft.requireEmployeeCode,
        smsTemplates: draft.smsTemplates,
        portals: draft.portals,
        features: draft.features,
        attendanceShifts: cleanedShifts,
        lookups: {
          ...(Object.fromEntries(
            LOOKUP_GROUPS.map((group) => [
              group.key,
              Array.from(new Set((draft.lookups[group.key] || []).map((value) => value.trim()).filter(Boolean))),
            ]),
          ) as Settings["lookups"]),
          inactiveCompanies: Array.from(
            new Set(draft.inactiveCompanies.map((value) => value.trim()).filter(Boolean)),
          ),
        },
      });
      await reload();
      setDirty(false);
      setNotice("تم حفظ الإعدادات وتطبيقها على النظام");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر حفظ الإعدادات");
    } finally {
      setBusy(false);
    }
  }

  async function logoutEverywhere() {
    if (!window.confirm("تسجيل الخروج من كل الأجهزة؟ ستُنهى الجلسات الحالية والمستقبلية لهذا الحساب.")) return;
    setBusy(true);
    try {
      await logoutAllDevices();
    } catch {
      /* سيتم تسجيل الخروج محلياً في كل الأحوال */
    } finally {
      setBusy(false);
      logout();
    }
  }

  function clearCache() {
    if (!window.confirm("مسح النسخة المحفوظة للاستخدام دون إنترنت؟ ستحتاج للاتصال بالخادم لتحميل البيانات لاحقاً.")) return;
    clearCachedSnapshot();
    setNotice("تم مسح النسخة المحلية — أعد التحميل للحصول على بيانات جديدة");
  }

  async function savePin() {
    if (!user) return;
    if (pinDraft[0].length !== 4) {
      setPinStatus("رمز PIN يجب أن يكون 4 أرقام");
      return;
    }
    if (pinDraft[0] !== pinDraft[1]) {
      setPinStatus("رمز التأكيد غير مطابق");
      return;
    }
    await setLocalPin(pinDraft[0], user.username);
    clearPinSkip(user.username);
    setPinDraft(["", ""]);
    setPinStatus("تم ضبط رمز الدخول دون إنترنت على هذا الجهاز");
  }

  async function removePin() {
    if (!user) return;
    if (!window.confirm(`مسح رمز PIN لحساب ${user.username} على هذا الجهاز؟ لن يتوفر الدخول دون إنترنت حتى إعادة ضبطه.`)) return;
    clearLocalPin(user.username);
    setPinStatus("تم مسح رمز PIN من هذا الجهاز");
  }

  function saveServerUrl() {
    const value = normalizeBaseUrl(serverUrl);
    if (value.startsWith("http://")) {
      let local = false;
      try {
        local = ["localhost", "127.0.0.1", "::1", "10.0.2.2"].includes(new URL(value).hostname);
      } catch {
        local = false;
      }
      if (!local) {
        setNotice("");
        setError("رابط الخادم يجب أن يبدأ بـhttps:// — يُسمح بـhttp فقط لـlocalhost أثناء التطوير");
        return;
      }
    }
    saveConfig({ ...getConfig(), server_url: value });
    setServerUrl(value);
    setError("");
    setNotice(
      value
        ? "تم حفظ رابط الخادم على هذا الجهاز — يلزم إعادة تسجيل الدخول لتطبيقه."
        : "تم مسح رابط الخادم — سيُستخدم أصل الصفحة الحالي.",
    );
    if (window.confirm("لتطبيق رابط الخادم الجديد يجب إعادة تسجيل الدخول. هل تريد الخروج الآن؟")) {
      logout();
    }
  }

  if (!data) return <Loader label="جارٍ تحميل الإعدادات..." />;

  return (
    <>
      {notice && <Alert tone="success">{notice}</Alert>}
      <ErrorNote message={error} />
      {!canManage && <Alert tone="info">يمكنك استعراض الإعدادات فقط — التعديل يتطلب صلاحية إدارة الإعدادات.</Alert>}
      {offline && <Alert tone="warning">وضع دون إنترنت: التعديلات معطلة حتى يعود الاتصال.</Alert>}

      <div className="settings-main settings-single">
          <div className="settings-tabs" role="tablist" aria-label="أقسام الإعدادات">
            {SETTINGS_TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className={tab === id ? "active" : ""}
                onClick={() => setTab(id)}
              >
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>

          {tab === "lookups" && (
            <>
              <Alert tone="info">
                جداول القوائم المنسدلة في نموذج إضافة الموظف — أضف أو عدّل أو احذف القيم هنا ثم احفظ الإعدادات لتظهر في كل الأجهزة.
              </Alert>
              {LOOKUP_GROUPS.map((group) => (
                <section className="form-panel" key={group.key}>
                  <SectionTitle title={group.label} hint={group.hint} />
                  <div className="stack-lg">
                    {(draft.lookups[group.key] || []).map((value, index) => (
                      <div className="inline-field" key={index}>
                        <TextInput
                          value={value}
                          disabled={readOnly}
                          onChange={(event) => {
                            const next = [...(draft.lookups[group.key] || [])];
                            next[index] = event.target.value;
                            update({ lookups: { ...draft.lookups, [group.key]: next } });
                          }}
                          aria-label={`قيمة ${group.label}`}
                        />
                        {group.key === "companies" && (
                          <button
                            type="button"
                            className="secondary-btn small-btn"
                            disabled={readOnly}
                            title="إيقاف الشركة يستبعدها من التقارير والملخصات والتحضير"
                            onClick={() => {
                              const name = value.trim();
                              if (!name) return;
                              const exists = draft.inactiveCompanies.some(
                                (item) => item.trim().toLowerCase() === name.toLowerCase(),
                              );
                              update({
                                inactiveCompanies: exists
                                  ? draft.inactiveCompanies.filter((item) => item.trim().toLowerCase() !== name.toLowerCase())
                                  : [...draft.inactiveCompanies, name],
                              });
                            }}
                          >
                            {draft.inactiveCompanies.some(
                              (item) => item.trim().toLowerCase() === value.trim().toLowerCase(),
                            )
                              ? "غير نشطة — تفعيل"
                              : "نشطة — إيقاف"}
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-plain danger"
                          title={`حذف من ${group.label}`}
                          disabled={readOnly}
                          onClick={() =>
                            update({
                              lookups: {
                                ...draft.lookups,
                                [group.key]: (draft.lookups[group.key] || []).filter((_, itemIndex) => itemIndex !== index),
                              },
                            })
                          }
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    ))}
                    <div className="inline-field">
                      <TextInput
                        value={newLookupValues[group.key] || ""}
                        disabled={readOnly}
                        onChange={(event) => setNewLookupValues((prev) => ({ ...prev, [group.key]: event.target.value }))}
                        onKeyDown={(event) => {
                          if (event.key !== "Enter") return;
                          event.preventDefault();
                          const name = (newLookupValues[group.key] || "").trim();
                          if (!name) return;
                          if ((draft.lookups[group.key] || []).some((item) => item.trim().toLowerCase() === name.toLowerCase())) {
                            setError("هذه القيمة موجودة مسبقاً في القائمة");
                            return;
                          }
                          update({ lookups: { ...draft.lookups, [group.key]: [...(draft.lookups[group.key] || []), name] } });
                          setNewLookupValues((prev) => ({ ...prev, [group.key]: "" }));
                        }}
                        placeholder={`قيمة جديدة في ${group.label}`}
                      />
                      <button
                        type="button"
                        className="secondary-btn"
                        disabled={readOnly || !(newLookupValues[group.key] || "").trim()}
                        onClick={() => {
                          const name = (newLookupValues[group.key] || "").trim();
                          if (!name) return;
                          if ((draft.lookups[group.key] || []).some((item) => item.trim().toLowerCase() === name.toLowerCase())) {
                            setError("هذه القيمة موجودة مسبقاً في القائمة");
                            return;
                          }
                          update({ lookups: { ...draft.lookups, [group.key]: [...(draft.lookups[group.key] || []), name] } });
                          setNewLookupValues((prev) => ({ ...prev, [group.key]: "" }));
                        }}
                      >
                        إضافة
                      </button>
                    </div>
                  </div>
                </section>
              ))}
            </>
          )}

          {tab === "appearance" && (
            <>
          <section className="form-panel">
            <SectionTitle title="مظهر التطبيق" hint="اختر لون الواجهة المفضّل — يُحفظ لهذا الحساب على الجهاز" />
            <ThemePicker />
          </section>

          {canManage && (
            <section className="form-panel">
              <SectionTitle
                title="قوالب الرسائل النصية (SMS)"
                hint="تُرسل تلقائياً مع كل انتقال للطلب — تُزامن فوراً إلى كل المستخدمين"
              />
              <div className="stack">
                <Field label="عند وصول الطلب إلى معتمد" hint="تُرسل للمعتمد في المرحلة الحالية">
                  <TextArea
                    rows={3}
                    value={draft.smsTemplates.stage}
                    disabled={readOnly}
                    onChange={(event) => update({ smsTemplates: { ...draft.smsTemplates, stage: event.target.value } })}
                  />
                </Field>
                <Field label="عند اكتمال الطلب" hint="تُرسل لحسابات المتعهد المرتبطة بالطلب">
                  <TextArea
                    rows={3}
                    value={draft.smsTemplates.done}
                    disabled={readOnly}
                    onChange={(event) => update({ smsTemplates: { ...draft.smsTemplates, done: event.target.value } })}
                  />
                </Field>
                <Field label="عند رفض الطلب" hint="تُرسل لحسابات المتعهد مع سبب الرفض">
                  <TextArea
                    rows={3}
                    value={draft.smsTemplates.rejected}
                    disabled={readOnly}
                    onChange={(event) => update({ smsTemplates: { ...draft.smsTemplates, rejected: event.target.value } })}
                  />
                </Field>
              </div>
              <p className="muted small-text">
                المتغيرات: {"{workerName}"} اسم العامل، {"{workerFirst}"} الاسم الأول، {"{workerLast}"} الاسم الأخير،{" "}
                {"{workerCode}"} الكود/البطاقة، {"{workerCodePart}"} «، رقم كوده …» تلقائياً، {"{requestType}"} إضافة/استبعاد،{" "}
                {"{stageLabel}"} المرحلة، {"{contractor}"} المتعهد، {"{department}"} الإدارة، {"{requestId}"} رقم الطلب،{" "}
                {"{formNo}"} رقم النموذج، {"{reason}"} سبب الرفض، {"{capacity}"} السعة، {"{freeBeds}"} الأسرّة المتاحة،{" "}
                {"{totalWorkers}"} العمال المرتبطون، {"{physicalBeds}"} الأسرّة الفعلية، {"{freePhysicalBeds}"} الشاغرة فعلياً.
              </p>
            </section>
          )}
            </>
          )}

          {tab === "general" && (
            <>
          <section className="form-panel">
            <SectionTitle title="بيانات المنشأة" hint="تظهر في الترويسة والتقارير" />
            <div className="form-grid">
              <Field label="اسم المنشأة">
                <TextInput value={draft.orgName} disabled={readOnly} onChange={(event) => update({ orgName: event.target.value })} />
              </Field>
              <Field label="الوصف المختصر">
                <TextInput value={draft.orgSubtitle} disabled={readOnly} onChange={(event) => update({ orgSubtitle: event.target.value })} />
              </Field>
              <Field label="تسمية المبنى" hint="مثال: مبنى، مجمع، سكن">
                <TextInput value={draft.buildingLabel} disabled={readOnly} onChange={(event) => update({ buildingLabel: event.target.value })} />
              </Field>
            </div>
          </section>

          <section className="form-panel">
            <SectionTitle title="الإعدادات التشغيلية" hint="القيم الافتراضية للنماذج والتقارير" />
            <div className="form-grid">
              <Field label="حجم الصفحة الافتراضي" hint="عدد السجلات في الجداول">
                <TextInput type="number" min={1} value={draft.defaultPageSize} disabled={readOnly} onChange={(event) => update({ defaultPageSize: event.target.value })} />
              </Field>
              <Field label="حد انخفاض الشواغر" hint="تنبيه عند بقاء أسرّة شاغرة أقل من هذا الرقم">
                <TextInput type="number" min={1} value={draft.lowVacancyThreshold} disabled={readOnly} onChange={(event) => update({ lowVacancyThreshold: event.target.value })} />
              </Field>
              <Field label="أقل عمر للعامل" hint="يُطبّق على طلبات إضافة العمال">
                <TextInput type="number" min={1} value={draft.minWorkerAge} disabled={readOnly} onChange={(event) => update({ minWorkerAge: event.target.value })} />
              </Field>
            </div>
          </section>
            </>
          )}

          {tab === "policies" && (
            <>
          <section className="form-panel">
            <SectionTitle title="التنبيهات والسياسات" hint="تفعيل أو تعطيل قواعد العمل" />
            <div className="settings-toggles">
              <label className="toggle-row">
                <span>
                  <strong>إشعار تغيّر مرحلة الطلب</strong>
                  <small>إرسال إشعار للمستخدمين عند انتقال طلب متعهد إلى مرحلة جديدة</small>
                </span>
                <input type="checkbox" className="switch" checked={draft.notifyOnRequestStage} disabled={readOnly} onChange={(event) => update({ notifyOnRequestStage: event.target.checked })} />
              </label>
              <label className="toggle-row">
                <span>
                  <strong>إشعار انخفاض الشواغر</strong>
                  <small>تنبيه إداري عند اقتراب امتلاء السكن</small>
                </span>
                <input type="checkbox" className="switch" checked={draft.notifyOnLowVacancy} disabled={readOnly} onChange={(event) => update({ notifyOnLowVacancy: event.target.checked })} />
              </label>
              <label className="toggle-row">
                <span>
                  <strong>إلزام الرقم الوظيفي</strong>
                  <small>لا يمكن اعتماد عامل جديد بدون رقم وظيفي</small>
                </span>
                <input type="checkbox" className="switch" checked={draft.requireEmployeeCode} disabled={readOnly} onChange={(event) => update({ requireEmployeeCode: event.target.checked })} />
              </label>
            </div>
          </section>

          <section className="form-panel">
            <SectionTitle title="خصائص النظام" hint="تفعيل أو تعطيل وحدات متقدمة" />
            <div className="settings-toggles">
              {features.map((key) => {
                const meta = FEATURE_LABELS[key] || { label: key, hint: "خاصية مخصصة" };
                const value = draft.features[key] !== false;
                return (
                  <label className="toggle-row" key={key}>
                    <span>
                      <strong>{meta.label}</strong>
                      <small>{meta.hint}</small>
                    </span>
                    <input
                      type="checkbox"
                      className="switch"
                      checked={value}
                      disabled={readOnly}
                      onChange={(event) => update({ features: { ...draft.features, [key]: event.target.checked } })}
                    />
                  </label>
                );
              })}
            </div>
          </section>

          <section className="form-panel">
            <SectionTitle title="البوابات" hint="فتح أو إغلاق بيانات كل بوابة — الإغلاق لا يمنع المستخدم من الدخول" />
            <div className="settings-toggles">
              {(Object.keys(PORTAL_LABELS) as Array<keyof Draft["portals"]>).map((key) => (
                <label className="toggle-row" key={key}>
                  <span>
                    <strong>{PORTAL_LABELS[key].label}</strong>
                    <small>{PORTAL_LABELS[key].hint}</small>
                  </span>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={draft.portals[key]}
                    disabled={readOnly}
                    onChange={(event) => update({ portals: { ...draft.portals, [key]: event.target.checked } })}
                  />
                </label>
              ))}
            </div>
            <p className="muted small-text">
              إغلاق بوابة يخفي بياناتها من التطبيق والتقارير، ويبقى المستخدم قادراً على الدخول ورؤية بقية البوابات
              حسب صلاحياته. تصنيف المتعهد/المقاول يُضبط من صفحة المتعهدين.
            </p>
          </section>

          <section className="form-panel">
            <SectionTitle title="ورديات التحضير" hint="خيارات نوع الوردية في شاشة التحضير اليومي — إضافة وتعديل وحذف" />
            <div className="stack-lg">
              {draft.attendanceShifts.map((shift, index) => (
                <div className="inline-field" key={index}>
                  <TextInput
                    value={shift}
                    disabled={readOnly}
                    onChange={(event) => {
                      const next = [...draft.attendanceShifts];
                      next[index] = event.target.value;
                      update({ attendanceShifts: next });
                    }}
                    placeholder="اسم الوردية"
                    aria-label={`اسم ال${shift || "وردية"}`}
                  />
                  <button
                    type="button"
                    className="icon-plain danger"
                    title="حذف الوردية"
                    disabled={readOnly || draft.attendanceShifts.length <= 1}
                    onClick={() => update({ attendanceShifts: draft.attendanceShifts.filter((_, itemIndex) => itemIndex !== index) })}
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
              <div className="inline-field">
                <TextInput
                  value={newShift}
                  disabled={readOnly}
                  onChange={(event) => setNewShift(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      const name = newShift.trim();
                      if (name && !draft.attendanceShifts.some((shift) => shift.trim().toLowerCase() === name.toLowerCase())) {
                        update({ attendanceShifts: [...draft.attendanceShifts, name] });
                        setNewShift("");
                      }
                    }
                  }}
                  placeholder="اسم وردية جديدة — مثال: الوردية الرابعة"
                />
                <button
                  type="button"
                  className="secondary-btn"
                  disabled={readOnly || !newShift.trim()}
                  onClick={() => {
                    const name = newShift.trim();
                    if (!name) return;
                    if (draft.attendanceShifts.some((shift) => shift.trim().toLowerCase() === name.toLowerCase())) {
                      setError("هذه الوردية موجودة مسبقاً في القائمة");
                      return;
                    }
                    update({ attendanceShifts: [...draft.attendanceShifts, name] });
                    setNewShift("");
                  }}
                >
                  إضافة وردية
                </button>
              </div>
              <p className="muted small-text">تُحفظ الورديات مع حفظ الإعدادات، وتظهر مباشرة في شاشة التحضير اليومي على كل الأجهزة.</p>
            </div>
          </section>

          <section className="form-panel emergency-admin">
            <SectionTitle
              title="وضع الطوارئ"
              hint="مرحلة مركزية تسري من تاريخها وتُطبَّق تلقائياً على كل الأجهزة"
              action={
                <button type="button" className="secondary-btn" onClick={refreshEmergencyAdmin} disabled={emgBusy || offline}>
                  <RefreshCw size={15} /> تحديث
                </button>
              }
            />
            <div className={`emergency-current emergency-current-${currentMode}`}>
              <div className="emergency-current-head">
                <Badge tone={emergencyTone(currentMode)} dot>
                  {currentEmergency?.label || EMERGENCY_LABELS[currentMode]}
                </Badge>
                {currentEmergency?.effectiveFrom && (
                  <small className="muted">سارية منذ: {formatDate(currentEmergency.effectiveFrom)}</small>
                )}
              </div>
              <p className="muted small-text">
                {currentEmergency?.description || EMERGENCY_DESCRIPTIONS[currentMode]}
              </p>
            </div>
            <div className="form-grid">
              <Field label="المرحلة" required>
                <Select
                  value={emgMode}
                  onChange={(event) => {
                    emgModeTouched.current = true;
                    setEmgMode(event.target.value as EmergencyMode);
                  }}
                  options={EMERGENCY_MODES.map((mode) => ({ value: mode, label: EMERGENCY_LABELS[mode] }))}
                  disabled={readOnly || emgBusy}
                />
              </Field>
              <Field label="تاريخ السريان" required hint="إن وُجدت مرحلة بنفس اليوم فسيتم استبدالها">
                <TextInput
                  type="date"
                  value={emgDate}
                  onChange={(event) => setEmgDate(event.target.value)}
                  disabled={readOnly || emgBusy}
                  dir="ltr"
                />
              </Field>
              <Field label="ملاحظات (اختياري)" className="full">
                <TextInput
                  value={emgNotes}
                  onChange={(event) => setEmgNotes(event.target.value)}
                  disabled={readOnly || emgBusy}
                  placeholder="سبب إعلان المرحلة أو أي تعليمات"
                />
              </Field>
            </div>
            <p className="muted small-text">{EMERGENCY_DESCRIPTIONS[emgMode]}</p>
            <div className="row-actions">
              <button
                type="button"
                className="primary-btn"
                onClick={applyEmergencyStage}
                disabled={readOnly || emgBusy || !emgDate}
              >
                <AlertTriangle size={16} /> {emgBusy ? "جارٍ التطبيق..." : "تطبيق المرحلة على النظام"}
              </button>
            </div>
            {emgNotice && <Alert tone="success">{emgNotice}</Alert>}
            {emgError && <Alert tone="danger">{emgError}</Alert>}

            <Divider label={`سجل المراحل (${formatNumber(emgHistory.length)})`} />
            {!emgHistory.length && (
              <EmptyState title="لا توجد مراحل مسجلة" hint="النظام يعمل حالياً على الوضع الطبيعي" />
            )}
            {!!emgHistory.length && (
              <div className="table-card compact-table">
                <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>المرحلة</th>
                      <th>تاريخ السريان</th>
                      <th>الحالة</th>
                      <th>ملاحظات</th>
                      <th>بواسطة</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {emgHistory.map((item) => {
                      const key = item.id || item.effectiveFrom;
                      const actor = item.updatedByName || item.createdByName || "—";
                      const stamp = item.updatedAt || item.createdAt;
                      return (
                        <tr key={String(key)}>
                          <td>
                            <Badge tone={emergencyTone(item.mode)}>{item.modeLabel || EMERGENCY_LABELS[item.mode]}</Badge>
                          </td>
                          <td dir="ltr">{item.effectiveFrom}</td>
                          <td>
                            {item.isCurrent ? (
                              <Badge tone="good">سارية اليوم</Badge>
                            ) : item.isFuture ? (
                              <Badge tone="info">مجدولة</Badge>
                            ) : (
                              <Badge tone="muted">منتهية</Badge>
                            )}
                          </td>
                          <td>{item.notes || "—"}</td>
                          <td>
                            <small className="muted">
                              {actor}
                              {stamp ? ` · ${formatDate(stamp)}` : ""}
                            </small>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="icon-plain danger"
                              title="حذف المرحلة"
                              aria-label="حذف المرحلة"
                              onClick={() => removeEmergencyStage(item)}
                              disabled={readOnly || emgBusy}
                            >
                              <Trash2 size={15} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              </div>
            )}
          </section>
            </>
          )}

          {canManage && ["general", "policies", "lookups", "appearance"].includes(tab) && (
            <div className="settings-save-bar">
              <span>{dirty ? "لديك تغييرات غير محفوظة" : "كل التغييرات محفوظة"}</span>
              <div className="row-actions">
                <button type="button" className="secondary-btn" onClick={() => { setDraft(toDraft(data.settings)); setDirty(false); }} disabled={busy || !dirty}>
                  تراجع
                </button>
                <button type="button" className="primary-btn" onClick={save} disabled={busy || !dirty || offline}>
                  <Save size={16} /> حفظ
                </button>
              </div>
            </div>
          )}

          {tab === "profile" && (
            <>
          <section className="form-panel">
            <SectionTitle title="الملف الشخصي" />
            <div className="profile-block">
              <div className="avatar avatar-lg">{(user?.name || "؟").slice(0, 1)}</div>
              <div>
                <strong>{user?.name}</strong>
                <small>{user?.username}</small>
                <Badge tone="info">{roleLabel(user?.roleId, user?.roleName)}</Badge>
              </div>
            </div>
            <InfoGrid
              items={[
                { label: "الجوال", value: user?.phone || "—" },
                { label: "المتعهد", value: user?.contractorName || "—" },
                { label: "آخر دخول", value: user?.lastLoginAt ? timeAgo(user.lastLoginAt) : "—" },
                { label: "الصلاحيات", value: formatNumber((user?.permissions || []).length) },
              ]}
            />
            <div className="stack">
              <a className="secondary-btn" href={routePath("/change-password")}>
                <KeyRound size={16} /> تغيير كلمة المرور
              </a>
              <button type="button" className="secondary-btn" onClick={logoutEverywhere} disabled={busy || offline}>
                <LogOut size={16} /> خروج من كل الأجهزة
              </button>
            </div>
          </section>
            </>
          )}

          {tab === "system" && (
            <>
          <section className="form-panel">
            <SectionTitle title="حالة النظام" />
            <ul className="status-list">
              <li>
                <Wifi size={16} />
                <span>الاتصال</span>
                <Badge tone={online && !offline ? "good" : "bad"}>{online && !offline ? "متصل" : "دون إنترنت"}</Badge>
              </li>
              <li>
                <Database size={16} />
                <span>المخزن</span>
                <Badge tone="info">{data.meta?.mode === "postgres" ? "PostgreSQL" : "JSON محلي"}</Badge>
              </li>
              <li>
                <ShieldCheck size={16} />
                <span>الإصدار</span>
                <Badge tone="muted">v{data.meta?.version || "2.4.1"}</Badge>
              </li>
              <li>
                <RefreshCw size={16} />
                <span>آخر مزامنة</span>
                <Badge tone="muted">{syncedAt ? timeAgo(syncedAt) : "—"}</Badge>
              </li>
              <li>
                <HardDrive size={16} />
                <span>سكان مسجّلون</span>
                <Badge tone="muted">{formatNumber(data.meta?.counts?.residents || 0)}</Badge>
              </li>
            </ul>
            <p className="muted small-text">وقت الخادم: {formatDateTime(data.meta?.serverTime)}</p>
          </section>

          <section className="form-panel">
            <SectionTitle title="التطبيق والعمل دون إنترنت" />
            <p className="muted small-text">
              يحفظ التطبيق نسخة محلية للعرض دون إنترنت، ويدعم الدخول برمز PIN على الأجهزة. التعديلات تتطلب الاتصال بالخادم.
            </p>
            <div className="stack">
              {can(user, "admin.settings") && (
                <>
                  <label className="field">
                    <span>رابط الخادم (API)</span>
                    <div className="input-wrap">
                      <Server size={19} />
                      <input
                        value={serverUrl}
                        onChange={(event) => setServerUrl(event.target.value)}
                        inputMode="url"
                        placeholder="https://housing-system-api.onrender.com"
                      />
                    </div>
                  </label>
                  <small className="muted">
                    اتركه فارغاً لاستخدام أصل الصفحة. يجب أن يكون الرابط <code>https://</code> للخوادم البعيدة؛
                    يُسمح بـ<code>http://</code> فقط لـlocalhost أثناء التطوير (مثل <code>adb reverse</code>).
                  </small>
                  <button type="button" className="secondary-btn" onClick={saveServerUrl}>
                    <Save size={16} /> حفظ رابط الخادم
                  </button>
                </>
              )}

              {user && (
                <>
                  <Field label={`رمز الدخول دون إنترنت لحساب ${user.username}`} hint={hasLocalPin(user.username) ? "الرمز مضبوط على هذا الجهاز" : "لا يوجد رمز — لن يعمل الدخول دون إنترنت حتى ضبطه"}>
                    <div className="stack">
                      <TextInput
                        inputMode="numeric"
                        type="password"
                        value={pinDraft[0]}
                        onChange={(event) => setPinDraft([event.target.value.replace(/\D/g, "").slice(0, 4), pinDraft[1]])}
                        placeholder="رمز جديد (4 أرقام)"
                      />
                      <TextInput
                        inputMode="numeric"
                        type="password"
                        value={pinDraft[1]}
                        onChange={(event) => setPinDraft([pinDraft[0], event.target.value.replace(/\D/g, "").slice(0, 4)])}
                        placeholder="تأكيد الرمز"
                      />
                    </div>
                  </Field>
                  <div className="row-actions">
                    <button type="button" className="secondary-btn" onClick={savePin} disabled={offline || !pinDraft[0]}>
                      <KeyRound size={16} /> {hasLocalPin(user.username) ? "تغيير الرمز" : "ضبط الرمز"}
                    </button>
                    {hasLocalPin(user.username) && (
                      <button type="button" className="danger-btn" onClick={removePin} disabled={offline}>
                        <WifiOff size={16} /> مسح الرمز
                      </button>
                    )}
                  </div>
                  {pinStatus && <Alert tone="info">{pinStatus}</Alert>}
                </>
              )}
              <a className="secondary-btn" href={routePath("/about")}>
                <Smartphone size={16} /> دليل التطبيق
              </a>
              <button type="button" className="danger-btn" onClick={clearCache} disabled={busy}>
                <WifiOff size={16} /> مسح النسخة المحلية
              </button>
            </div>
          </section>

          {smsAvailable && (
            <section className="form-panel">
              <SectionTitle
                title="رسائل SMS من الجهاز"
                hint="إشعارات نصية من شريحتك عند انتقال الطلبات بين مراحل الاعتماد"
              />
              <div className="stack">
                <div className="chip-row">
                  <Badge tone={smsPerm.send ? "good" : "warn"} dot>
                    {smsPerm.send ? "إذن الرسائل ممنوح" : "إذن الرسائل غير ممنوح"}
                  </Badge>
                  <Badge tone="info">
                    {sims.length ? `${formatNumber(sims.length)} شريحة` : "لم تُكتشف شرائح"}
                  </Badge>
                </div>
                {!smsPerm.send && (
                  <button type="button" className="primary-btn" onClick={allowSms}>
                    <Smartphone size={16} /> السماح بإرسال الرسائل النصية
                  </button>
                )}
                <Field label="الشريحة المرسلة" hint="اختر الشريحة التي تُرسل منها الرسائل النصية">
                  <Select
                    value={String(simChoice)}
                    onChange={(event) => chooseSim(Number(event.target.value))}
                    options={[
                      { value: "-1", label: "الشريحة الافتراضية" },
                      ...sims.map((sim) => ({
                        value: String(sim.subscriptionId),
                        label: `${sim.slotIndex + 1} - ${sim.carrierName || sim.displayName || "شريحة"}`,
                      })),
                    ]}
                  />
                </Field>
                <Field label="رقم المستلم (تجربة)">
                  <TextInput
                    value={smsTo}
                    onChange={(event) => setSmsTo(event.target.value)}
                    inputMode="tel"
                    placeholder="777123456"
                  />
                </Field>
                <Field label="نص الرسالة">
                  <TextInput value={smsText} onChange={(event) => setSmsText(event.target.value)} />
                </Field>
                <div className="row-actions">
                  <button type="button" className="secondary-btn" onClick={sendTestSms} disabled={!smsPerm.send}>
                    إرسال رسالة تجريبية
                  </button>
                  {smsQueued > 0 && (
                    <button type="button" className="primary-btn" onClick={sendQueuedSms} disabled={!smsPerm.send}>
                      إرسال المعلّق ({formatNumber(smsQueued)})
                    </button>
                  )}
                </div>
                {smsStatus && <Alert tone="info">{smsStatus}</Alert>}
                <p className="muted small-text">
                  تُرسل الرسائل إلى أرقام الجوال المسجّلة في حسابات المستخدمين المعنيين — تأكد من تعبئتها من إدارة
                  النظام. قد تُحتسب الرسائل على شريحتك حسب مشغل الشبكة.
                </p>
              </div>
            </section>
          )}

          <section className="form-panel">
            <SectionTitle title="اختصارات" />
            <div className="stack">
              {can(user, "admin.users") && (
                <a className="secondary-btn" href={routePath("/users")}>
                  <UserRound size={16} /> إدارة المستخدمين
                </a>
              )}
              <a className="secondary-btn" href={routePath("/reports")}>
                <Settings2 size={16} /> مركز التقارير
              </a>
              <a className="secondary-btn" href={routePath("/housing")}>
                <Building2 size={16} /> إدارة السكن
              </a>
            </div>
          </section>
            </>
          )}

          {tab === "profile" && (
            <>
          {!data.settings && <EmptyState title="لا توجد إعدادات محفوظة" hint="ستُستخدم القيم الافتراضية" />}
          {data.settings && (
            <div className="settings-ok">
              <CheckCircle2 size={16} /> الإعدادات مطبّقة على {formatNumber(data.meta?.counts?.users || 0)} مستخدم
            </div>
          )}
            </>
          )}
      </div>
    </>
  );
}
