"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  Download,
  FileJson,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  UsersRound,
} from "lucide-react";
import {
  adminAudit,
  clearAudit,
  getBackup,
  getDiagnostics,
  importState,
  restoreBackup,
  type Diagnostics,
} from "@/lib/api";
import { downloadContent } from "@/lib/export";
import { formatDate, formatDateTime, formatNumber, timeAgo, todayISO } from "@/lib/format";
import { routePath } from "@/lib/nav";
import { can } from "@/lib/permissions";
import { useApp } from "@/lib/store";
import type { AuditEntry } from "@/lib/types";
import SystemSettings from "@/components/SystemSettings";
import {
  Alert,
  Badge,
  EmptyState,
  ErrorNote,
  InfoGrid,
  Loader,
  PageHead,
  Pagination,
  SearchInput,
  Select,
  StatCard,
  Tabs,
} from "@/components/ui";

type TabId = "settings" | "audit" | "backup" | "diagnostics";

const ENTITY_OPTIONS = [
  { value: "", label: "كل الكيانات" },
  { value: "user", label: "المستخدمون" },
  { value: "role", label: "الأدوار" },
  { value: "resident", label: "السكان" },
  { value: "building", label: "المباني" },
  { value: "room", label: "الغرف" },
  { value: "bed", label: "الأسرّة" },
  { value: "contractor", label: "المتعهدون" },
  { value: "request", label: "طلبات السكن" },
  { value: "contractor_request", label: "طلبات المتعهدين" },
  { value: "settings", label: "الإعدادات" },
  { value: "system", label: "النظام" },
  { value: "audit", label: "السجل" },
];

export default function AdminPage() {
  const { data, user, offline, online, reload } = useApp();
  const canSettings = can(user, "admin.settings");
  const canAudit = can(user, "audit.view");
  const canBackup = can(user, "admin.backup");

  const tabs = useMemo(() => {
    const list: Array<{ id: TabId; label: string }> = [];
    if (canSettings) list.push({ id: "settings", label: "الإعدادات" });
    if (canAudit) list.push({ id: "audit", label: "سجل العمليات" });
    if (canBackup) list.push({ id: "backup", label: "النسخ الاحتياطي" });
    if (canSettings) list.push({ id: "diagnostics", label: "التشخيص" });
    return list;
  }, [canAudit, canBackup, canSettings]);

  const [tab, setTab] = useState<TabId>(tabs[0]?.id || "audit");
  // يبقى تبويب الإعدادات محمّلاً بعد أول زيارة حتى لا تضيع التعديلات غير المحفوظة عند تبديل التبويبات.
  const [settingsVisited, setSettingsVisited] = useState(tab === "settings");
  useEffect(() => {
    if (tab === "settings") setSettingsVisited(true);
  }, [tab]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  /* ------------------------------ سجل العمليات ----------------------------- */
  const [auditRows, setAuditRows] = useState<AuditEntry[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [auditPages, setAuditPages] = useState(1);
  const [auditQuery, setAuditQuery] = useState("");
  const [auditEntity, setAuditEntity] = useState("");
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState("");

  /* ------------------------------- النسخ الاحتياطي ---------------------------- */
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [diagError, setDiagError] = useState("");
  const [restoreFile, setRestoreFile] = useState("");
  const [restorePayload, setRestorePayload] = useState<Record<string, unknown> | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!tabs.length) return;
    if (!tabs.some((item) => item.id === tab)) setTab(tabs[0].id);
  }, [tabs, tab]);

  // فتح تبويب محدد من رابط خارجي، مع تحويل روابط «المستخدمين» القديمة إلى صفحتهم المستقلة.
  useEffect(() => {
    if (!tabs.length) return;
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("tab");
    if (wanted === "users" || wanted === "roles") {
      const query = new URLSearchParams();
      query.set("tab", wanted);
      const highlight = params.get("highlight");
      if (highlight) query.set("highlight", highlight);
      window.location.replace(routePath(`/users?${query.toString()}`));
      return;
    }
    if (wanted && tabs.some((item) => item.id === wanted)) setTab(wanted as TabId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs]);

  /** تغيير التبويب مع تحديث الرابط حتى تبقى القائمة الرئيسية متزامنة. */
  function selectTab(id: TabId) {
    setTab(id);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", id);
      window.history.replaceState(null, "", url.toString());
      window.dispatchEvent(new Event("hs:locationchange"));
    } catch {
      /* تجاهل */
    }
  }

  useEffect(() => {
    if (tab !== "audit" || !canAudit || !online || offline) return;
    let cancelled = false;
    setAuditLoading(true);
    adminAudit({ q: auditQuery, entity: auditEntity, page: auditPage, pageSize: 40 })
      .then((res) => {
        if (cancelled) return;
        setAuditRows(res.items || res.data || []);
        setAuditTotal(res.total);
        setAuditPages(res.pages || Math.max(1, Math.ceil(res.total / 40)));
        setAuditError("");
      })
      .catch((err) => {
        if (!cancelled) setAuditError(err instanceof Error ? err.message : "تعذر تحميل السجل");
      })
      .finally(() => {
        if (!cancelled) setAuditLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, canAudit, online, offline, auditQuery, auditEntity, auditPage]);

  useEffect(() => {
    if ((tab !== "diagnostics" && tab !== "backup") || !canSettings || !online || offline) return;
    let cancelled = false;
    getDiagnostics()
      .then((res) => {
        if (!cancelled) {
          setDiagnostics(res);
          setDiagError("");
        }
      })
      .catch((err) => {
        if (!cancelled) setDiagError(err instanceof Error ? err.message : "تعذر تحميل التشخيص");
      });
    return () => {
      cancelled = true;
    };
  }, [tab, canSettings, online, offline]);

  function notify(message: string) {
    setNotice(message);
    setError("");
    window.setTimeout(() => setNotice(""), 5000);
  }

  function fail(err: unknown) {
    setError(err instanceof Error ? err.message : "تعذر تنفيذ الإجراء");
  }

  /* ------------------------------- سجل العمليات ----------------------------- */

  async function clearLog() {
    if (!window.confirm("مسح سجل العمليات بالكامل؟ لا يمكن التراجع.")) return;
    setBusy(true);
    try {
      const res = await clearAudit();
      setAuditRows([]);
      setAuditTotal(0);
      await reload();
      notify(`تم مسح ${formatNumber(res.deleted)} سجلاً`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  /* ------------------------------- النسخ الاحتياطي ---------------------------- */

  async function downloadBackup() {
    setBusy(true);
    try {
      const payload = await getBackup();
      downloadContent(`housing-backup-${todayISO()}.json`, JSON.stringify(payload, null, 2), "application/json", false);
      notify("تم تنزيل النسخة الاحتياطية");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function readFile(file: File): Promise<Record<string, unknown> | null> {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object") throw new Error("الملف لا يحتوي كائناً صالحاً");
      return parsed as Record<string, unknown>;
    } catch (err) {
      setError(err instanceof Error ? `تعذر قراءة الملف: ${err.message}` : "تعذر قراءة الملف");
      return null;
    }
  }

  async function onRestoreFile(file: File) {
    const parsed = await readFile(file);
    if (!parsed) return;
    setRestoreFile(file.name);
    setRestorePayload(parsed);
  }

  async function confirmRestore() {
    if (!restorePayload) return;
    const confirmText = window.prompt("اكتب RESTORE لتأكيد استعادة النسخة الاحتياطية:");
    if (!confirmText || confirmText.trim().toUpperCase() !== "RESTORE") {
      setError("ألغيت الاستعادة — يجب كتابة RESTORE");
      return;
    }
    setBusy(true);
    try {
      const result = await restoreBackup(restorePayload, "RESTORE");
      setRestorePayload(null);
      setRestoreFile("");
      await reload();
      notify(result.message || "تمت الاستعادة");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function onImportFile(file: File) {
    const parsed = await readFile(file);
    if (!parsed) return;
    if (!window.confirm("استيراد ملف حالة كامل؟ سيستبدل البيانات الحالية.")) return;
    setBusy(true);
    try {
      const result = await importState(parsed);
      await reload();
      notify(`تم الاستيراد — ${formatNumber(result.counts.residents || 0)} ساكن`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
      if (importRef.current) importRef.current.value = "";
    }
  }

  if (!data) return <Loader label="جارٍ تحميل الإدارة..." />;

  if (!tabs.length) {
    return (
      <>
        <PageHead eyebrow="إدارة النظام" title="غير مصرّح" />
        <Alert tone="warning">لا تملك صلاحية الوصول إلى إدارة النظام.</Alert>
      </>
    );
  }

  return (
    <>
      <PageHead
        eyebrow="إدارة النظام"
        title="الإعدادات والبيانات"
        subtitle={`الإعدادات العامة وسجل العمليات والنسخ الاحتياطي والتشخيص · ${formatNumber(data.meta?.counts?.audit || 0)} عملية مسجلة · ${data.meta?.mode === "postgres" ? "PostgreSQL" : "تخزين محلي"}`}
        actions={
          <div className="head-actions">
            <button type="button" className="secondary-btn" onClick={() => reload()} disabled={busy}>
              <RefreshCw size={16} /> تحديث
            </button>
          </div>
        }
      />

      {notice && <Alert tone="success">{notice}</Alert>}
      <ErrorNote message={error} />
      {offline && <Alert tone="warning">وضع دون إنترنت: عرض فقط، والإجراءات معطلة.</Alert>}

      <Tabs tabs={tabs.map((item) => ({ ...item }))} active={tab} onChange={selectTab} />

      {/* -------------------------------- الإعدادات ------------------------------- */}
      {canSettings && settingsVisited && (
        <div hidden={tab !== "settings"}>
          <SystemSettings />
        </div>
      )}

      {/* ------------------------------ سجل العمليات ----------------------------- */}
      {tab === "audit" && (
        <>
          <section className="form-panel filters-panel">
            <div className="filters-row">
              <SearchInput value={auditQuery} onChange={(value) => { setAuditQuery(value); setAuditPage(1); }} placeholder="بحث في السجل..." />
              <Select
                value={auditEntity}
                onChange={(event) => { setAuditEntity(event.target.value); setAuditPage(1); }}
                options={ENTITY_OPTIONS}
              />
              <div className="filters-spacer" />
              <button type="button" className="danger-btn" onClick={clearLog} disabled={offline || busy || !auditTotal}>
                <Trash2 size={16} /> مسح السجل
              </button>
            </div>
            <div className="filters-foot">
              <span>الإجمالي: <strong>{formatNumber(auditTotal)}</strong> عملية</span>
            </div>
          </section>

          {auditError && <ErrorNote message={auditError} />}
          {auditLoading ? (
            <Loader label="جارٍ تحميل السجل..." />
          ) : (
            <section className="table-card">
              {auditRows.length ? (
                <div className="table-scroll">
                  <table className="compact-table">
                    <thead>
                      <tr><th>الوقت</th><th>المستخدم</th><th>الإجراء</th><th>الكيان</th><th>المعرّف</th><th>التفاصيل</th></tr>
                    </thead>
                    <tbody>
                      {auditRows.map((entry) => (
                        <tr key={entry.id}>
                          <td><span title={formatDateTime(entry.at)}>{formatDate(entry.at)}</span><small className="block-note">{timeAgo(entry.at)}</small></td>
                          <td><strong>{entry.actorName || entry.actorUsername || "النظام"}</strong></td>
                          <td><span className="code-chip">{entry.action}</span></td>
                          <td>{entry.entity}</td>
                          <td>{entry.entityId || "—"}</td>
                          <td><small className="muted wrap-text">{entry.details ? JSON.stringify(entry.details) : "—"}</small></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState title="لا توجد عمليات مسجّلة" hint="ستظهر العمليات هنا بمجرد تنفيذ إجراءات" />
              )}
              <Pagination page={auditPage} pages={auditPages} total={auditTotal} onPage={setAuditPage} />
            </section>
          )}
        </>
      )}

      {/* ----------------------------- النسخ الاحتياطي ---------------------------- */}
      {tab === "backup" && (
        <>
          <div className="dash-grid">
            <section className="form-panel">
              <div className="panel-title">
                <div>
                  <h2>تنزيل نسخة احتياطية</h2>
                  <span>ملف JSON يحتوي كل البيانات والإعدادات والمستخدمين</span>
                </div>
                <DatabaseBackup size={22} />
              </div>
              <p className="muted">
                أنشئ نسخة كاملة قبل أي تعديل كبير. يمكن استعادتها لاحقاً أو استخدامها في بيئة أخرى.
              </p>
              <div className="row-actions">
                <button type="button" className="primary-btn" onClick={downloadBackup} disabled={busy || offline}>
                  <Download size={16} /> تنزيل النسخة ({formatNumber(data.meta?.counts?.residents || 0)} ساكن)
                </button>
              </div>
            </section>

            <section className="form-panel">
              <div className="panel-title">
                <div>
                  <h2>استعادة نسخة احتياطية</h2>
                  <span>يستبدل البيانات الحالية بالكامل — يتطلب تأكيد RESTORE</span>
                </div>
                <Upload size={22} />
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) onRestoreFile(file);
                  event.target.value = "";
                }}
              />
              <p className="muted">اختر ملف نسخة احتياطية بصيغة JSON. تحقق من التاريخ والحجم قبل الاستعادة.</p>
              <div className="row-actions">
                <button type="button" className="secondary-btn" onClick={() => fileRef.current?.click()} disabled={busy || offline}>
                  <FileJson size={16} /> اختيار ملف
                </button>
                {restorePayload && (
                  <button type="button" className="danger-btn" onClick={confirmRestore} disabled={busy || offline}>
                    <Upload size={16} /> استعادة {restoreFile}
                  </button>
                )}
              </div>
              {restorePayload && (
                <Alert tone="warning">
                  سيتم استبدال البيانات الحالية بمحتوى الملف. تأكد من وجود نسخة حديثة قبل المتابعة.
                </Alert>
              )}
            </section>
          </div>

          <section className="form-panel">
            <div className="panel-title">
              <div>
                <h2>استيراد ملف حالة (Seed)</h2>
                <span>لاستيراد بيانات خام من نظام سابق — يُستبدل المخزن بالكامل</span>
              </div>
              <Upload size={22} />
            </div>
            <input
              ref={importRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onImportFile(file);
                event.target.value = "";
              }}
            />
            <div className="row-actions">
              <button type="button" className="secondary-btn" onClick={() => importRef.current?.click()} disabled={busy || offline}>
                <Upload size={16} /> اختيار ملف Seed
              </button>
            </div>
          </section>

          <section className="form-panel">
            <div className="panel-title">
              <div>
                <h2>أحجام البيانات الحالية</h2>
                <span>{data.meta?.mode === "postgres" ? "PostgreSQL / Supabase" : "تخزين JSON محلي"}</span>
              </div>
            </div>
            <InfoGrid
              items={Object.entries(data.meta?.counts || {}).map(([key, value]) => ({ label: key, value: formatNumber(value) }))}
            />
          </section>
        </>
      )}

      {/* -------------------------------- التشخيص -------------------------------- */}
      {tab === "diagnostics" && (
        <>
          {diagError && <ErrorNote message={diagError} />}
          {diagnostics ? (
            <>
              <div className="stats-grid stats-grid-4">
                <StatCard icon={CheckCircle2} label="الإصدار" value={diagnostics.version} hint={diagnostics.app} />
                <StatCard icon={ShieldCheck} label="البيئة" value={diagnostics.environment} tone="info" />
                <StatCard icon={UsersRound} label="السكان" value={formatNumber(diagnostics.counts.residents || 0)} tone="success" />
                <StatCard icon={AlertTriangle} label="تحذيرات أمنية" value={formatNumber(diagnostics.securityWarnings.length)} tone={diagnostics.securityWarnings.length ? "danger" : "muted"} />
              </div>
              {diagnostics.securityWarnings.length > 0 && (
                <Alert tone="danger">
                  <strong>تحذيرات:</strong> {diagnostics.securityWarnings.join(" · ")}
                </Alert>
              )}
              <div className="dash-grid">
                <section className="form-panel">
                  <div className="panel-title"><div><h2>حالة المخزن</h2><span>وقت الخادم: {formatDateTime(diagnostics.serverTime)}</span></div></div>
                  <InfoGrid
                    items={Object.entries(diagnostics.store || {}).map(([key, value]) => ({
                      label: key,
                      value: typeof value === "boolean" ? (value ? "نعم" : "لا") : typeof value === "object" ? JSON.stringify(value) : String(value),
                    }))}
                  />
                </section>
                <section className="form-panel">
                  <div className="panel-title"><div><h2>أعداد البيانات</h2></div></div>
                  <InfoGrid items={Object.entries(diagnostics.counts || {}).map(([key, value]) => ({ label: key, value: formatNumber(value) }))} />
                </section>
              </div>
              <section className="form-panel">
                <div className="panel-title"><div><h2>خصائص وميزات مفعّلة</h2></div></div>
                <div className="chip-row">
                  {Object.entries(diagnostics.features || {}).map(([key, value]) => (
                    <Badge key={key} tone={value ? "good" : "muted"}>{value ? "✓ " : "✕ "}{key}</Badge>
                  ))}
                  {!Object.keys(diagnostics.features || {}).length && <span className="muted">لا توجد خصائص مخصصة</span>}
                </div>
              </section>
            </>
          ) : (
            <Loader label="جارٍ تحميل التشخيص..." />
          )}
        </>
      )}
    </>
  );
}
