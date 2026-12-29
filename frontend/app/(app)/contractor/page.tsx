"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BedDouble,
  Building2,
  CheckCircle2,
  ClipboardList,
  DoorOpen,
  Download,
  FilePlus2,
  FileText,
  Home,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  UsersRound,
  XCircle,
} from "lucide-react";
import { createContractorRequest, getContractorPortal, updateContractorRequest } from "@/lib/api";
import { downloadTable, printTableReport } from "@/lib/export";
import { exportContractorRequests, type ExportKind } from "@/lib/requestExport";
import { formatDate, formatDateTime, formatNumber, formatPercent, stageLabel, statusTone, timeAgo, todayISO, ageFrom } from "@/lib/format";
import { printOfficialRequestForm } from "@/lib/officialForm";
import { can } from "@/lib/permissions";
import { useApp } from "@/lib/store";
import type { ContractorPortal, ContractorRequest } from "@/lib/types";
import {
  Alert,
  Badge,
  EmptyState,
  ErrorNote,
  Field,
  InfoGrid,
  Loader,
  Modal,
  PageHead,
  Progress,
  Select,
  StatCard,
  Tabs,
  TextArea,
  TextInput,
  occupancyTone,
} from "@/components/ui";

type TabId = "workers" | "registered" | "requests" | "done" | "rejected";

const EMPTY_REQUEST = {
  requestType: "new_worker",
  workerName: "",
  jobTitle: "",
  workerCardNumber: "",
  workerBirthDate: "",
  workerBirthPlace: "",
  reason: "",
  workerHousing: "مسكن",
};

const WORKER_HOUSING_OPTIONS = [
  { value: "مسكن", label: "مسكن" },
  { value: "غير مسكن", label: "غير مسكن" },
];

function isNonHousedRequest(request: ContractorRequest | null | undefined): boolean {
  if (!request || request.requestType !== "new_worker") return false;
  return Boolean(request.isNonHoused) || request.workerHousing === "غير مسكن" || request.housingLabel === "غير مسكن";
}

export default function ContractorPortalPage() {
  const { data, user, offline, reload } = useApp();
  const [portal, setPortal] = useState<ContractorPortal | null>(data?.contractorPortal || null);
  const [tab, setTab] = useState<TabId>("workers");
  const [loading, setLoading] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  const [draft, setDraft] = useState({ ...EMPTY_REQUEST });
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<ContractorRequest | null>(null);
  const [editTarget, setEditTarget] = useState<ContractorRequest | null>(null);
  const [editDraft, setEditDraft] = useState({ ...EMPTY_REQUEST });
  const [editError, setEditError] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [workerQuery, setWorkerQuery] = useState("");
  const [workerStatus, setWorkerStatus] = useState("");
  const [registeredQuery, setRegisteredQuery] = useState("");
  const [registeredStatus, setRegisteredStatus] = useState("");
  const [exporting, setExporting] = useState(false);

  const canRequest = can(user, "contractor.portal") || can(user, "contractors.manage");

  const load = useCallback(async () => {
    if (offline) return;
    const params = new URLSearchParams(window.location.search);
    const id = params.get("id") || user?.contractorId || data?.contractorPortal?.contractor.id;
    if (!id) {
      setPortal(data?.contractorPortal || null);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const result = await getContractorPortal(id);
      setPortal(result);
    } catch (err) {
      if (!data?.contractorPortal) setError(err instanceof Error ? err.message : "تعذر تحميل بيانات المتعهد");
      else setPortal(data.contractorPortal);
    } finally {
      setLoading(false);
    }
  }, [offline, user?.contractorId, data?.contractorPortal]);

  useEffect(() => {
    if (!offline) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stats = portal?.contractor.stats;

  const workers = useMemo(() => portal?.workers || [], [portal]);
  const registered = useMemo(() => portal?.registeredWorkers || [], [portal]);
  const requests = useMemo(
    () => (portal?.requests || []).slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
    [portal],
  );

  // العمال المسكّنون المتاحون للاستبعاد — يُستثنى من عليه استدعاء/استبعاد معلّق من القائمة.
  const removableWorkers = useMemo(() => workers.filter((worker) => !worker.onRemovalCall), [workers]);

  const filteredWorkers = useMemo(() => {
    const needle = workerQuery.trim().toLowerCase();
    return workers.filter((worker) => {
      if (workerStatus && (worker.attendanceStatus || worker.baseStatus || "") !== workerStatus) return false;
      if (!needle) return true;
      return [worker.name, worker.cardNumber, worker.jobTitle, worker.employeeCode, worker.location]
        .some((value) => String(value || "").toLowerCase().includes(needle));
    });
  }, [workers, workerQuery, workerStatus]);

  const filteredRegistered = useMemo(() => {
    const needle = registeredQuery.trim().toLowerCase();
    return registered.filter((worker) => {
      if (registeredStatus && (worker.status || "") !== registeredStatus) return false;
      if (!needle) return true;
      return [worker.fullName, worker.cardNumber, worker.jobTitle, worker.employeeCode, worker.birthPlace, worker.location]
        .some((value) => String(value || "").toLowerCase().includes(needle));
    });
  }, [registered, registeredQuery, registeredStatus]);

  const workerStatusOptions = useMemo(() => {
    const values = new Set<string>();
    workers.forEach((worker) => {
      const label = worker.attendanceStatus || worker.baseStatus;
      if (label) values.add(label);
    });
    return Array.from(values).map((value) => ({ value, label: value }));
  }, [workers]);

  const registeredStatusOptions = useMemo(() => {
    const labels: Record<string, string> = { assigned: "مسكّن", removed: "مستبعد", registered: "مسجّل" };
    const values = new Set<string>();
    registered.forEach((worker) => { if (worker.status) values.add(worker.status); });
    return Array.from(values).map((value) => ({ value, label: labels[value] || value }));
  }, [registered]);

  const pending = requests.filter((request) => request.stage !== "done" && request.stage !== "rejected");
  const doneRequests = requests.filter((request) => request.stage === "done");
  const rejectedRequests = requests.filter((request) => request.stage === "rejected");
  const assignedRegistered = registered.filter((worker) => worker.status === "assigned").length;
  const removedRegistered = registered.filter((worker) => worker.status === "removed").length;

  function notify(message: string) {
    setNotice(message);
    setError("");
    window.setTimeout(() => setNotice(""), 5000);
  }

  async function submitRequest() {
    if (!portal) return;
    if (!draft.workerName.trim()) {
      setFormError("اسم العامل مطلوب");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      await createContractorRequest({
        contractorId: portal.contractor.id,
        requestType: draft.requestType,
        workerName: draft.workerName.trim(),
        jobTitle: draft.jobTitle.trim() || undefined,
        workerCardNumber: draft.workerCardNumber.trim() || undefined,
        workerBirthDate: draft.workerBirthDate || undefined,
        workerBirthPlace: draft.workerBirthPlace.trim() || undefined,
        reason: draft.reason.trim() || undefined,
        ...(draft.requestType === "new_worker" ? { workerHousing: draft.workerHousing || "مسكن" } : {}),
      });
      setRequestOpen(false);
      setDraft({ ...EMPTY_REQUEST });
      await reload();
      await load();
      notify("تم إرسال الطلب للاعتماد");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "تعذر إرسال الطلب");
    } finally {
      setSaving(false);
    }
  }

  function canEdit(request: ContractorRequest | null): boolean {
    return !!request && canRequest && !offline && request.stage === "department";
  }

  function openEdit(request: ContractorRequest) {
    setEditTarget(request);
    setEditDraft({
      requestType: request.requestType,
      workerName: request.workerName || "",
      jobTitle: request.jobTitle || "",
      workerCardNumber: request.workerCardNumber || "",
      workerBirthDate: request.workerBirthDate ? String(request.workerBirthDate).slice(0, 10) : "",
      workerBirthPlace: request.workerBirthPlace || "",
      reason: request.reason || "",
      workerHousing:
        request.requestType === "new_worker"
          ? isNonHousedRequest(request)
            ? "غير مسكن"
            : "مسكن"
          : "مسكن",
    });
    setEditError("");
  }

  async function submitEdit() {
    if (!editTarget) return;
    if (!editDraft.workerName.trim()) {
      setEditError("اسم العامل مطلوب");
      return;
    }
    if (editTarget.requestType === "new_worker") {
      if (!editDraft.workerCardNumber.trim()) {
        setEditError("رقم البطاقة مطلوب");
        return;
      }
      if (!editDraft.workerBirthDate) {
        setEditError("تاريخ الميلاد مطلوب");
        return;
      }
      if (!editDraft.workerBirthPlace.trim()) {
        setEditError("مكان الميلاد مطلوب");
        return;
      }
    }
    setEditSaving(true);
    setEditError("");
    try {
      await updateContractorRequest(editTarget.id, {
        requestType: editTarget.requestType,
        workerName: editDraft.workerName.trim(),
        jobTitle: editDraft.jobTitle.trim() || undefined,
        workerCardNumber: editDraft.workerCardNumber.trim() || undefined,
        workerBirthDate: editDraft.workerBirthDate || undefined,
        workerBirthPlace: editDraft.workerBirthPlace.trim() || undefined,
        reason: editDraft.reason.trim() || undefined,
        ...(editTarget.requestType === "new_worker"
          ? { workerHousing: editDraft.workerHousing || "مسكن" }
          : {}),
      });
      setEditTarget(null);
      await reload();
      await load();
      notify("تم تحديث بيانات الطلب");
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "تعذر تحديث الطلب");
    } finally {
      setEditSaving(false);
    }
  }

  function runRequestExport(kind: ExportKind) {
    if (!portal || exporting) return;
    const rows = tab === "requests" ? pending : tab === "done" ? doneRequests : rejectedRequests;
    const label = tab === "requests" ? "الطلبات الجارية" : tab === "done" ? "المكتملة" : "المستبعدون/المرفوضون";
    setExporting(true);
    try {
      const count = exportContractorRequests(rows, kind, {
        title: `${label} — ${portal.contractor.name}`,
        filter: `${label} · ${portal.contractor.name}`,
        prefix: `contractor-requests-${tab}`,
      });
      notify(`تم تصدير ${formatNumber(count)} طلب ${kind === "excel" ? "إلى إكسل" : "إلى PDF"}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تصدير الطلبات");
    } finally {
      setExporting(false);
    }
  }

  /** يعرض أكواد العامل في عمود كود مراقب السكن، مع الإبقاء على كود مراقب الزوار إن اختلف. */
  function housingCodeCell(worker: { visitorCode?: string; employeeCode?: string; housingCode?: string }): string {
    const visitor = worker.visitorCode || worker.employeeCode || "";
    const housing = worker.housingCode || "";
    if (housing && visitor && housing !== visitor) return `${housing} / ${visitor}`;
    return housing || visitor || "";
  }

  const workerExportHeaders = ["العامل", "المسمى", "رقم البطاقة", "تاريخ الميلاد", "العمر", "مكان الميلاد", "كود مراقب الزوار", "كود مراقب السكن", "اسم السكن", "الغرفة", "السرير", "الحالة"];
  const registeredExportHeaders = ["الاسم", "المسمى", "رقم البطاقة", "كود مراقب الزوار", "كود مراقب السكن", "تاريخ الميلاد", "العمر", "مكان الميلاد", "الحالة", "البوابة", "السكن"];

  function exportWorkers(kind: "excel" | "pdf") {
    if (!portal) return;
    const rows = filteredWorkers.map((worker) => [
      worker.name || "",
      worker.jobTitle || "",
      worker.cardNumber || "",
      worker.birthDate ? formatDate(worker.birthDate) : "",
      worker.age ?? ageFrom(worker.birthDate) ?? "",
      worker.birthPlace || "",
      "",
      housingCodeCell(worker),
      worker.housing?.buildingName || "",
      worker.housing?.roomName || "",
      worker.housing?.bedLabel || "",
      worker.attendanceStatus || worker.baseStatus || "",
    ]);
    const meta = [`المتعهد: ${portal.contractor.name}`, `عدد العمال: ${formatNumber(rows.length)}`, `تاريخ التصدير: ${formatDate(todayISO())}`];
    if (kind === "excel") {
      downloadTable("العمال المسكون", `contractor-workers-${todayISO()}.xls`, workerExportHeaders, rows, `العمال المسكونون — ${portal.contractor.name}`);
    } else {
      printTableReport(`العمال المسكونون — ${portal.contractor.name}`, meta, workerExportHeaders, rows);
    }
  }

  function exportRegistered(kind: "excel" | "pdf") {
    if (!portal) return;
    const rows = filteredRegistered.map((worker) => [
      worker.fullName || "",
      worker.jobTitle || "",
      worker.cardNumber || "",
      "",
      housingCodeCell(worker),
      worker.birthDate ? formatDate(worker.birthDate) : "",
      worker.age ?? ageFrom(worker.birthDate) ?? "",
      worker.birthPlace || "",
      worker.status === "assigned" ? "مسكّن" : worker.status === "removed" ? "مستبعد" : worker.status === "registered" ? "مسجّل" : worker.status || "",
      worker.gateStatus === "approved" ? "معتمد" : worker.gateStatus || "",
      worker.location || "غير مسكن",
    ]);
    const meta = [`المتعهد: ${portal.contractor.name}`, `عدد العمال: ${formatNumber(rows.length)}`, `تاريخ التصدير: ${formatDate(todayISO())}`];
    if (kind === "excel") {
      downloadTable("سجل العمال", `contractor-register-${todayISO()}.xls`, registeredExportHeaders, rows, `سجل العمال — ${portal.contractor.name}`);
    } else {
      printTableReport(`سجل العمال — ${portal.contractor.name}`, meta, registeredExportHeaders, rows);
    }
  }

  if (!data) return <Loader label="جارٍ تحميل بوابة المتعهد..." />;

  if (!portal) {
    return (
      <>
        <PageHead eyebrow="بوابة المتعهد" title="بوابة المتعهد" subtitle="متابعة العمالة والطلبات" />
        {error && <ErrorNote message={error} />}
        <EmptyState
          title={data.portalClosed ? "البوابة مغلقة حالياً" : "لا يوجد متعهد مرتبط بهذا الحساب"}
          hint={
            data.portalClosed
              ? "أُغلقت بوابة المتعهدين/المقاولين من مدير النظام مؤقتاً — تواصل معه لإعادة فتحها"
              : "تواصل مع مدير النظام لربط حسابك بمتعهد، أو افتح البوابة من صفحة المتعهدين"
          }
        />
      </>
    );
  }

  return (
    <>
      <PageHead
        eyebrow="بوابة المتعهد"
        title={portal.contractor.name}
        subtitle={`${portal.contractor.department ? `${portal.contractor.department} · ` : ""}${formatNumber(stats?.workerCount || 0)} عامل · ${formatNumber(stats?.freeQuota || 0)} شاغر تعاقدي · ${formatNumber(pending.length)} طلب معلّق`}
        actions={
          <div className="head-actions">
            <button type="button" className="secondary-btn" onClick={() => load()} disabled={loading || offline}>
              <RefreshCw size={16} /> تحديث
            </button>
            {canRequest && (
              <button type="button" className="primary-btn" onClick={() => { setDraft({ ...EMPTY_REQUEST }); setFormError(""); setRequestOpen(true); }} disabled={offline}>
                <Plus size={16} /> طلب جديد
              </button>
            )}
          </div>
        }
      />

      {notice && <Alert tone="success">{notice}</Alert>}
      <ErrorNote message={error} />
      {offline && <Alert tone="warning">وضع دون إنترنت: عرض فقط للبيانات المحفوظة.</Alert>}

      <div className="stats-grid stats-grid-4">
        <StatCard icon={UsersRound} label="عمال المتعهد" value={formatNumber(stats?.workerCount || workers.length)} hint={`${formatNumber(portal.contractor.bedQuota || 0)} سعة`} />
        <StatCard icon={BedDouble} label="الشاغر التعاقدي" value={formatNumber(stats?.freeQuota || 0)} tone={(stats?.freeQuota || 0) > 0 ? "success" : "danger"} />
        <StatCard icon={Building2} label="الإشغال" value={formatPercent(stats?.occupancyPercent || 0)} hint={`${formatNumber(stats?.freePhysicalBeds || 0)} سرير شاغر فعلي`} tone={occupancyTone(stats?.occupancyPercent || 0)} />
        <StatCard icon={ClipboardList} label="طلبات معلّقة" value={formatNumber(pending.length)} hint={`${formatNumber(doneRequests.length)} مكتمل · ${formatNumber(rejectedRequests.length)} مستبعد`} tone="warn" />
      </div>

      <section className="form-panel quota-panel">
        <div>
          <span>استهلاك السعة</span>
          <strong>{formatNumber(stats?.workerCount || 0)} / {formatNumber(stats?.capacity || 0)}</strong>
        </div>
        <Progress value={stats?.occupancyPercent || 0} tone={occupancyTone(stats?.occupancyPercent || 0)} />
        <small>المباني: {(portal.contractor.buildingNames || []).join("، ") || "لم تُحدد"}</small>
      </section>

      <Tabs
        tabs={[
          { id: "workers", label: "العمال المسكّنون", count: workers.length },
          { id: "registered", label: "سجل العمال", count: registered.length },
          { id: "requests", label: "الطلبات الجارية", count: pending.length },
          { id: "done", label: "المكتملة", count: doneRequests.length },
          { id: "rejected", label: "المستبعدون/المرفوضون", count: rejectedRequests.length },
        ]}
        active={tab}
        onChange={(id) => setTab(id)}
      />

      {tab === "workers" && (
        <>
          <section className="form-panel filters-panel">
            <div className="filters-row">
              <TextInput placeholder="بحث بالاسم أو البطاقة أو الموقع..." value={workerQuery} onChange={(event) => setWorkerQuery(event.target.value)} />
              <Select value={workerStatus} onChange={(event) => setWorkerStatus(event.target.value)} options={workerStatusOptions} placeholder="كل الحالات" />
              <div className="filters-spacer" />
              <div className="filters-foot inline">
                <button type="button" className="secondary-btn" onClick={() => exportWorkers("excel")} disabled={!filteredWorkers.length}>
                  <Download size={16} /> إكسل
                </button>
                <button type="button" className="secondary-btn" onClick={() => exportWorkers("pdf")} disabled={!filteredWorkers.length}>
                  <FileText size={16} /> PDF
                </button>
              </div>
            </div>
          </section>
          <section className="table-card">
            {filteredWorkers.length ? (
              <div className="table-scroll">
                <table className="residents-table">
                  <thead>
                    <tr><th>العامل</th><th>المسمى</th><th>البطاقة</th><th>تاريخ الميلاد</th><th>العمر</th><th>مكان الميلاد</th><th>اسم السكن</th><th>الغرفة</th><th>السرير</th><th>الحالة</th><th>كود مراقب الزوار</th><th>كود مراقب السكن</th></tr>
                  </thead>
                  <tbody>
                    {filteredWorkers.map((worker) => (
                      <tr key={worker.id}>
                        <td><strong>{worker.name}</strong><small className="block-note">{worker.company}</small></td>
                        <td>{worker.jobTitle || "—"}</td>
                        <td>{worker.cardNumber || "—"}</td>
                        <td>{worker.birthDate ? formatDate(worker.birthDate) : "—"}</td>
                        <td>{worker.age ?? ageFrom(worker.birthDate) ?? "—"}</td>
                        <td>{worker.birthPlace || "—"}</td>
                        <td>{worker.housing?.buildingName || "غير مسكن"}</td>
                        <td>{worker.housing?.roomName || "—"}</td>
                        <td>{worker.housing?.bedLabel || "—"}</td>
                        <td><Badge tone={statusTone(worker.attendanceStatus || worker.baseStatus)}>{worker.attendanceStatus || worker.baseStatus || "—"}</Badge></td>
                        <td>—</td>
                        <td>{housingCodeCell(worker) || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title={workers.length ? "لا نتائج مطابقة للفلترة" : "لا يوجد عمال مسكّنون"} hint={workers.length ? "غيّر كلمات البحث أو الحالة" : "قدّم طلب إضافة عامل لبدء التسكين"} />
            )}
          </section>
        </>
      )}

      {tab === "registered" && (
        <>
          <div className="stats-grid stats-grid-4">
            <StatCard icon={UsersRound} label="العمال المسكّنون" value={formatNumber(workers.length)} tone="success" hint="الموجودون فعلياً في السكن" />
            <StatCard icon={ClipboardList} label="سجل العمال" value={formatNumber(registered.length)} tone="primary" hint={`${formatNumber(assignedRegistered)} مسكّن · ${formatNumber(removedRegistered)} مستبعد`} />
            <StatCard icon={FileText} label="الطلبات الجارية" value={formatNumber(pending.length)} tone="warn" hint="بانتظار استكمال الاعتمادات" />
            <StatCard icon={CheckCircle2} label="المكتملة" value={formatNumber(doneRequests.length)} tone="success" hint="طلبات منتهية بالاعتماد" />
            <StatCard icon={XCircle} label="المستبعدون/المرفوضون" value={formatNumber(rejectedRequests.length)} tone="danger" hint="طلبات مرفوضة" />
          </div>
          <section className="form-panel filters-panel">
            <div className="filters-row">
              <TextInput placeholder="بحث بالاسم أو البطاقة أو الكود..." value={registeredQuery} onChange={(event) => setRegisteredQuery(event.target.value)} />
              <Select value={registeredStatus} onChange={(event) => setRegisteredStatus(event.target.value)} options={registeredStatusOptions} placeholder="كل الحالات" />
              <div className="filters-spacer" />
              <div className="filters-foot inline">
                <button type="button" className="secondary-btn" onClick={() => exportRegistered("excel")} disabled={!filteredRegistered.length}>
                  <Download size={16} /> إكسل
                </button>
                <button type="button" className="secondary-btn" onClick={() => exportRegistered("pdf")} disabled={!filteredRegistered.length}>
                  <FileText size={16} /> PDF
                </button>
              </div>
            </div>
          </section>
          <section className="table-card">
            {filteredRegistered.length ? (
              <div className="table-scroll">
                <table className="residents-table">
                  <thead>
                    <tr><th>الاسم</th><th>المسمى</th><th>البطاقة</th><th>كود مراقب الزوار</th><th>كود مراقب السكن</th><th>تاريخ الميلاد</th><th>العمر</th><th>مكان الميلاد</th><th>الحالة</th><th>البوابة</th><th>السكن</th></tr>
                  </thead>
                  <tbody>
                    {filteredRegistered.map((worker) => (
                      <tr key={worker.id}>
                        <td><strong>{worker.fullName}</strong></td>
                        <td>{worker.jobTitle || "—"}</td>
                        <td>{worker.cardNumber || "—"}</td>
                        <td>—</td>
                        <td>{housingCodeCell(worker) || "—"}</td>
                        <td>{worker.birthDate ? formatDate(worker.birthDate) : "—"}</td>
                        <td>{worker.age ?? ageFrom(worker.birthDate) ?? "—"}</td>
                        <td>{worker.birthPlace || "—"}</td>
                        <td>
                          <Badge tone={statusTone(worker.status)}>
                            {worker.status === "assigned" ? "مسكّن" : worker.status === "removed" ? "مستبعد" : worker.status === "registered" ? "مسجّل" : worker.status || "—"}
                          </Badge>
                          {worker.onRemovalCall && <small className="block-note warn-note">استدعاء قيد الإجراء</small>}
                        </td>
                        <td><Badge tone={worker.gateStatus === "approved" ? "good" : "muted"}>{worker.gateStatus === "approved" ? "معتمد" : worker.gateStatus || "—"}</Badge></td>
                        <td>{worker.location || "غير مسكن"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title={registered.length ? "لا نتائج مطابقة للفلترة" : "لا يوجد سجل عمال"} hint={registered.length ? "غيّر كلمات البحث أو الحالة" : "يُسجّل العمال تلقائياً عند اعتماد طلبات الإضافة"} />
            )}
          </section>
        </>
      )}

      {(tab === "requests" || tab === "done" || tab === "rejected") && (
        <>
          <section className="form-panel filters-panel">
            <div className="filters-row">
              <span className="muted">تصدير كل طلبات هذا التبويب ({formatNumber(tab === "requests" ? pending.length : tab === "done" ? doneRequests.length : rejectedRequests.length)})</span>
              <div className="filters-spacer" />
              <div className="filters-foot inline">
                <button type="button" className="secondary-btn" onClick={() => runRequestExport("excel")} disabled={exporting}>
                  <Download size={16} /> {exporting ? "جارٍ التصدير..." : "إكسل"}
                </button>
                <button type="button" className="secondary-btn" onClick={() => runRequestExport("pdf")} disabled={exporting}>
                  <FileText size={16} /> PDF
                </button>
              </div>
            </div>
          </section>
          <section className="table-card">
          {(tab === "requests" ? pending : tab === "done" ? doneRequests : rejectedRequests).length ? (
            <div className="table-scroll">
              <table className="residents-table">
                <thead>
                  <tr><th>العامل</th><th>النوع</th><th>المرحلة</th><th>السرير</th><th>أنشئ</th><th>إجراءات</th></tr>
                </thead>
                <tbody>
                  {(tab === "requests" ? pending : tab === "done" ? doneRequests : rejectedRequests).map((request) => (
                    <tr key={request.id}>
                      <td>
                        <strong>{request.workerName}</strong>
                        <small className="block-note">{request.workerCardNumber || request.jobTitle || "—"}</small>
                        {tab === "rejected" && request.reviewNotes && <small className="block-note">سبب الرفض: {request.reviewNotes}</small>}
                      </td>
                      <td>
                        <Badge tone={request.requestType === "new_worker" ? "info" : "warn"}>{request.typeLabel || (request.requestType === "new_worker" ? "إضافة عامل" : "استبعاد عامل")}</Badge>
                        {isNonHousedRequest(request) && <small className="block-note">غير مسكن</small>}
                      </td>
                      <td><Badge tone={statusTone(request.stage)} dot>{request.stageLabel || stageLabel(request.stage)}</Badge></td>
                      <td>
                        {isNonHousedRequest(request)
                          ? <Badge tone="muted">غير مسكن</Badge>
                          : request.bedLabel
                            ? `${request.bedLabel}${request.roomName ? ` · ${request.roomName}` : ""}`
                            : "—"}
                      </td>
                      <td>{timeAgo(request.createdAt)}</td>
                      <td>
                        <div className="row-actions">
                          <button type="button" className="secondary-btn small-btn" onClick={() => setDetail(request)}>تفاصيل</button>
                          {tab === "requests" && canEdit(request) && (
                            <button type="button" className="secondary-btn small-btn" onClick={() => openEdit(request)}>
                              <Pencil size={14} /> تعديل
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState
              title={tab === "requests" ? "لا توجد طلبات جارية" : tab === "done" ? "لا توجد طلبات مكتملة" : "لا يوجد مستبعدون/مرفوضون"}
              hint={tab === "requests" && canRequest ? "قدّم طلب إضافة أو استبعاد عامل" : undefined}
              action={tab === "requests" && canRequest && !offline ? <button type="button" className="primary-btn" onClick={() => setRequestOpen(true)}><FilePlus2 size={16} /> طلب جديد</button> : undefined}
            />
          )}
        </section>
        </>
      )}

      {/* ------------------------------- طلب جديد ------------------------------- */}
      <Modal
        open={requestOpen}
        title="طلب جديد"
        subtitle={portal.contractor.name}
        onClose={() => setRequestOpen(false)}
        wide
        footer={
          <>
            <button type="button" className="secondary-btn" onClick={() => setRequestOpen(false)}>إلغاء</button>
            <button type="button" className="primary-btn" onClick={submitRequest} disabled={saving || offline}>
              <FilePlus2 size={16} /> {saving ? "جارٍ الإرسال..." : "إرسال الطلب"}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <Field label="نوع الطلب" required>
            <Select
              value={draft.requestType}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  requestType: event.target.value,
                  workerName: "",
                  workerCardNumber: "",
                  workerBirthDate: "",
                  workerBirthPlace: "",
                  workerHousing: "مسكن",
                })
              }
              options={[
                { value: "new_worker", label: "إضافة عامل" },
                { value: "remove_worker", label: "استبعاد عامل" },
              ]}
            />
          </Field>
          {draft.requestType === "new_worker" && (
            <Field label="خيار السكن" required hint="«غير مسكن» لا يستهلك شاغراً تعاقدياً ولا يحتاج اعتماد السكن">
              <Select
                value={draft.workerHousing}
                onChange={(event) => setDraft({ ...draft, workerHousing: event.target.value })}
                options={WORKER_HOUSING_OPTIONS}
              />
            </Field>
          )}
          {draft.requestType === "remove_worker" && (
            <Field label="اختر العامل">
              <Select
                value=""
                onChange={(event) => {
                  const worker = workers.find((item) => item.id === event.target.value);
                  if (!worker) return;
                  setDraft({
                    ...draft,
                    workerName: worker.name,
                    workerCardNumber: worker.cardNumber || "",
                    jobTitle: worker.jobTitle || "",
                  });
                }}
                placeholder="اختر من العمال المسكّنين..."
                options={removableWorkers.map((worker) => ({ value: worker.id, label: worker.name }))}
              />
            </Field>
          )}
          <Field label="اسم العامل" required>
            <TextInput value={draft.workerName} onChange={(event) => setDraft({ ...draft, workerName: event.target.value })} />
          </Field>
          <Field label="المسمى الوظيفي">
            <TextInput value={draft.jobTitle} onChange={(event) => setDraft({ ...draft, jobTitle: event.target.value })} />
          </Field>
          <Field label="رقم البطاقة" required={draft.requestType === "new_worker"}>
            <TextInput value={draft.workerCardNumber} onChange={(event) => setDraft({ ...draft, workerCardNumber: event.target.value })} />
          </Field>
          <Field label="تاريخ الميلاد" required={draft.requestType === "new_worker"}>
            <TextInput type="date" value={draft.workerBirthDate} onChange={(event) => setDraft({ ...draft, workerBirthDate: event.target.value })} />
          </Field>
          <Field label="مكان الميلاد" required={draft.requestType === "new_worker"}>
            <TextInput value={draft.workerBirthPlace} onChange={(event) => setDraft({ ...draft, workerBirthPlace: event.target.value })} />
          </Field>
          <Field label="سبب الطلب / ملاحظات" className="full">
            <TextArea rows={3} value={draft.reason} onChange={(event) => setDraft({ ...draft, reason: event.target.value })} />
          </Field>
        </div>
        {draft.requestType === "new_worker" && draft.workerHousing === "غير مسكن" && (
          <Alert tone="info">
            العامل غير المسكن لا يستهلك الشاغر التعاقدي — يُعتمد الطلب من الإدارة ثم الأمن ثم الزوار مباشرة دون مرحلة السكن.
          </Alert>
        )}
        {draft.requestType === "new_worker" && draft.workerHousing !== "غير مسكن" && (stats?.freeQuota || 0) <= 0 && (
          <Alert tone="warning">
            لا يوجد شاغر تعاقدي متبقٍ — لن يُقبل طلب إضافة عامل مسكن جديد حتى تتوفر سعة. يمكنك اختيار «غير مسكن» لإرسال الطلب دون شاغر.
          </Alert>
        )}
        {formError && <Alert tone="danger">{formError}</Alert>}
      </Modal>

      {/* ------------------------------ تعديل الطلب ------------------------------ */}
      <Modal
        open={!!editTarget}
        title="تعديل الطلب"
        subtitle={editTarget ? `${editTarget.typeLabel || (editTarget.requestType === "new_worker" ? "إضافة عامل" : "استبعاد عامل")} — ${portal.contractor.name}` : undefined}
        onClose={() => setEditTarget(null)}
        wide
        footer={
          <>
            <button type="button" className="secondary-btn" onClick={() => setEditTarget(null)}>إلغاء</button>
            <button type="button" className="primary-btn" onClick={submitEdit} disabled={editSaving || offline}>
              <Pencil size={16} /> {editSaving ? "جارٍ الحفظ..." : "حفظ التعديلات"}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <Field label="اسم العامل" required>
            <TextInput value={editDraft.workerName} onChange={(event) => setEditDraft({ ...editDraft, workerName: event.target.value })} />
          </Field>
          <Field label="المسمى الوظيفي">
            <TextInput value={editDraft.jobTitle} onChange={(event) => setEditDraft({ ...editDraft, jobTitle: event.target.value })} />
          </Field>
          {editTarget?.requestType === "new_worker" && (
            <Field label="خيار السكن" required hint="«غير مسكن» لا يستهلك شاغراً تعاقدياً ولا يحتاج اعتماد السكن">
              <Select
                value={editDraft.workerHousing}
                onChange={(event) => setEditDraft({ ...editDraft, workerHousing: event.target.value })}
                options={WORKER_HOUSING_OPTIONS}
              />
            </Field>
          )}
          <Field label="رقم البطاقة" required={editTarget?.requestType === "new_worker"}>
            <TextInput value={editDraft.workerCardNumber} onChange={(event) => setEditDraft({ ...editDraft, workerCardNumber: event.target.value })} />
          </Field>
          {editTarget?.requestType === "new_worker" && (
            <>
              <Field label="تاريخ الميلاد" required>
                <TextInput type="date" value={editDraft.workerBirthDate} onChange={(event) => setEditDraft({ ...editDraft, workerBirthDate: event.target.value })} />
              </Field>
              <Field label="مكان الميلاد" required>
                <TextInput value={editDraft.workerBirthPlace} onChange={(event) => setEditDraft({ ...editDraft, workerBirthPlace: event.target.value })} />
              </Field>
            </>
          )}
          <Field label="سبب الطلب / ملاحظات" className="full">
            <TextArea rows={3} value={editDraft.reason} onChange={(event) => setEditDraft({ ...editDraft, reason: event.target.value })} />
          </Field>
        </div>
        {editTarget?.requestType === "new_worker" && editDraft.workerHousing === "غير مسكن" && (
          <Alert tone="info">العامل غير المسكن يُعتمد من الإدارة ثم الأمن ثم الزوار مباشرة دون مرحلة السكن.</Alert>
        )}
        <Alert tone="info">يمكن تعديل بيانات الطلب إلى أن يعتمده مدير الإدارة — بعد الاعتماد لا يُسمح بالتعديل.</Alert>
        {editError && <Alert tone="danger">{editError}</Alert>}
      </Modal>

      {/* -------------------------------- التفاصيل ------------------------------- */}
      <Modal
        open={!!detail}
        title="تفاصيل الطلب"
        subtitle={detail ? detail.workerName : undefined}
        onClose={() => setDetail(null)}
        footer={
          <>
            <button type="button" className="secondary-btn" onClick={() => setDetail(null)}>إغلاق</button>
            {canEdit(detail) && (
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  const target = detail;
                  setDetail(null);
                  if (target) openEdit(target);
                }}
                disabled={offline}
              >
                <Pencil size={16} /> تعديل الطلب
              </button>
            )}
            <button
              type="button"
              className="secondary-btn"
              onClick={() => detail && printOfficialRequestForm(detail)}
              disabled={!detail}
            >
              <Printer size={16} /> النموذج الرسمي
            </button>
          </>
        }
      >
        {detail && (() => {
          const nonHoused = isNonHousedRequest(detail);
          return (
          <div className="stack-lg">
            <InfoGrid
              items={[
                { label: "رقم الطلب", value: detail.id },
                { label: "النوع", value: detail.typeLabel || (detail.requestType === "new_worker" ? "إضافة عامل" : "استبعاد عامل") },
                { label: "المرحلة", value: <Badge tone={statusTone(detail.stage)}>{detail.stageLabel || stageLabel(detail.stage)}</Badge> },
                ...(detail.requestType === "new_worker"
                  ? [{ label: "نوع السكن", value: nonHoused ? <Badge tone="muted">غير مسكن</Badge> : "مسكن" }]
                  : []),
                { label: "رقم البطاقة", value: detail.workerCardNumber || "—" },
                { label: "كود مراقب الزوار", value: detail.employeeCode ? detail.employeeCode : "يُدخله مراقب الزوار عند الاعتماد" },
                {
                  label: "كود مراقب السكن",
                  value: nonHoused
                    ? "غير مطلوب (عامل غير مسكن)"
                    : detail.housingCode
                      ? detail.housingCode
                      : "يُدخله مراقب السكن عند الاعتماد",
                },
                {
                  label: "حالة الأكواد",
                  value:
                    detail.employeeCode && detail.housingCode
                      ? detail.employeeCode === detail.housingCode
                        ? "الأكواد مطابقة"
                        : "الأكواد مختلفة"
                      : "—",
                },
                { label: "تاريخ الميلاد", value: detail.workerBirthDate ? formatDate(detail.workerBirthDate) : "—" },
                { label: "مكان الميلاد", value: detail.workerBirthPlace || "—" },
                {
                  label: "السكن المحدد",
                  value: nonHoused
                    ? "غير مسكن"
                    : detail.bedLabel
                      ? `${detail.bedLabel}${detail.roomName ? ` · ${detail.roomName}` : ""}`
                      : "يظهر بعد اكتمال الاعتمادات",
                },
                { label: "تاريخ الإنشاء", value: formatDateTime(detail.createdAt) },
                { label: "آخر مراجعة", value: detail.reviewedAt ? formatDateTime(detail.reviewedAt) : "—" },
              ]}
            />
            {detail.reviewNotes && <Alert tone={detail.stage === "rejected" ? "danger" : "info"}>{detail.reviewNotes}</Alert>}
            {detail.formNo && <small className="muted">رقم النموذج الرسمي للطلب: {detail.formNo}</small>}
            {Array.isArray(detail.previousExclusions) && detail.previousExclusions.length > 0 && (
              <Alert tone="warning">
                <strong>تنبيه:</strong> هذا العامل له استبعاد سابق — راجع التفاصيل:
                <ul style={{ margin: "6px 0 0", paddingRight: 16 }}>
                  {detail.previousExclusions.map((exclusion, index) => (
                    <li key={`${exclusion.at}-${index}`}>
                      {exclusion.contractor || "متعهد"} · {exclusion.at ? formatDate(exclusion.at) : "تاريخ غير محدد"} · السبب: {exclusion.reason}
                    </li>
                  ))}
                </ul>
              </Alert>
            )}
            <div>
              <h3 className="sub-title">مسار الطلب</h3>
              <div className="stage-stepper">
                {(() => {
                  const order = detail.requestType === "new_worker" && !nonHoused
                    ? ["department", "security", "visitor", "housing", "done"]
                    : ["department", "security", "visitor", "done"];
                  const currentIndex = detail.stage === "rejected" ? -1 : order.indexOf(detail.stage);
                  return order.map((step) => {
                    const stepIndex = order.indexOf(step);
                    const active = detail.stage === step;
                    const passed = detail.stage === "done" ? true : currentIndex > stepIndex;
                    return (
                      <div key={step} className={`stage-step ${active ? "active" : ""} ${passed ? "passed" : ""} ${detail.stage === "rejected" ? "rejected" : ""}`}>
                        <span>{passed ? <CheckCircle2 size={15} /> : step === "housing" ? <Home size={15} /> : step === "security" ? <ShieldCheck size={15} /> : step === "done" ? <CheckCircle2 size={15} /> : <DoorOpen size={15} />}</span>
                        <small>{stageLabel(step)}</small>
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
            {detail.history?.length ? (
              <ul className="timeline">
                {detail.history.map((entry, index) => (
                  <li key={`${entry.at}-${index}`}>
                    <span className={`timeline-dot ${entry.action === "rejected" ? "bad" : ""}`} />
                    <div>
                      <strong>{entry.by || "النظام"}</strong>
                      <p>{entry.action === "approved" ? "اعتماد" : entry.action === "rejected" ? "رفض" : entry.action === "updated" ? "تعديل" : "إرسال"} · {stageLabel(entry.stage)}</p>
                      {entry.notes && <p className="muted">{entry.notes}</p>}
                      <small>{formatDateTime(entry.at)}</small>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          );
        })()}
      </Modal>
    </>
  );
}
