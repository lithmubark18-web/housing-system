"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Briefcase,
  Building2,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  FileText,
  Home,
  MessageCircle,
  RefreshCw,
  Save,
  UsersRound,
  XCircle,
} from "lucide-react";
import {
  attendanceExportPath,
  fetchTextFile,
  getAttendance,
  saveAttendance,
} from "@/lib/api";
import { downloadCsv, downloadSectionsXls, printReportSections, shareText } from "@/lib/export";
import { formatDate, formatDateTime, formatNumber, todayISO } from "@/lib/format";
import { useApp } from "@/lib/store";
import { EMERGENCY_LABELS, EMERGENCY_MODES } from "@/lib/emergency";
import type {
  AttendanceCompanyReport,
  AttendanceDailyReport,
  AttendanceDepartmentReport,
  AttendancePage,
  AttendanceRow,
  AttendanceWorkerReport,
  Bootstrap,
  EmergencyMode,
} from "@/lib/types";
import {
  Alert,
  Badge,
  EmptyState,
  ErrorNote,
  Field,
  Loader,
  PageHead,
  Pagination,
  Divider,
  SearchInput,
  SectionTitle,
  Select,
  StatCard,
  Tabs,
  TextInput,
} from "@/components/ui";
import { BarList, DonutChart } from "@/components/Charts";

type TabId = "record" | "report" | "dept";
type DraftMap = Record<string, { status: string; note: string }>;

const PAGE_SIZE = 50;
const DEFAULT_STATUSES = ["متواجد", "إجازة", "غائب", "غير متواجد"];
const DEFAULT_SHIFTS = ["الوردية الأولى", "الوردية الثانية", "الوردية الثالثة"];

const STATUS_TONES: Record<string, "good" | "warn" | "bad" | "muted"> = {
  "متواجد": "good",
  "غير متواجد": "bad",
  "إجازة": "warn",
  "غائب": "bad",
};

function statusTone(status: string): "good" | "warn" | "bad" | "muted" {
  return STATUS_TONES[status] || "muted";
}

function countByStatus(rows: AttendanceRow[], statuses: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const status of statuses) counts[status] = 0;
  for (const row of rows) {
    if (row.status in counts) counts[row.status] += 1;
    else if (row.status === "غير متواجد") counts["غير متواجد"] = (counts["غير متواجد"] || 0) + 1;
  }
  return counts;
}

function countByDuty(rows: Array<Pick<AttendanceRow, "dutyStatus">>): Record<string, number> {
  const counts: Record<string, number> = { "مداوم": 0, "إجازة": 0, "غير محدد": 0 };
  for (const row of rows) {
    const key = row.dutyStatus === "مداوم" || row.dutyStatus === "إجازة" ? row.dutyStatus : "غير محدد";
    counts[key] += 1;
  }
  return counts;
}

/* تصنيف المتواجدين في ملخص الإدارات حسب السكن الأصلي ونوع الخدمة والمرحلة */
type PresenceCategory = "القرى المجاورة" | "من الحديدة" | "من السكن" | "من الحديدة والسكن" | "أخرى";

const VILLAGE_HOME_CORES = ["ولي", "زحيفي", "ضبره", "صليف"];

function homeCore(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ـ/g, "")
    .replace(/\s+/g, " ")
    .replace(/^ال/, "");
}

const CATEGORY_COLORS: Record<PresenceCategory, string> = {
  "القرى المجاورة": "#0f9d68",
  "من الحديدة": "#e6a700",
  "من السكن": "#1769e0",
  "من الحديدة والسكن": "#f0782a",
  "أخرى": "#5b6b7c",
};

function classifyPresence(row: AttendanceRow, mode: EmergencyMode): PresenceCategory {
  const core = homeCore(row.homeLocation || "");
  if (VILLAGE_HOME_CORES.some((village) => core.includes(village))) return "القرى المجاورة";
  const isHodeidah = core.includes("حديده");
  const housingEntitled = (row.serviceType || "").trim() === "سكن";
  if (mode === "orange" || mode === "red") {
    if (isHodeidah || housingEntitled) return "من الحديدة والسكن";
    return "أخرى";
  }
  if (isHodeidah) {
    if (mode === "normal" && row.dutyStatus === "مداوم") return "من السكن";
    return "من الحديدة";
  }
  if (housingEntitled) return "من السكن";
  return "أخرى";
}

function dutyTone(status: string): "good" | "warn" | "muted" {
  if (status === "مداوم") return "good";
  if (status === "إجازة") return "warn";
  return "muted";
}

function reportWorker(row: AttendanceRow): AttendanceWorkerReport {
  return {
    residentId: row.residentId,
    name: row.name,
    employeeCode: row.employeeCode,
    department: row.department,
    location: row.location || "غير مسكن",
    isHoused: Boolean(row.isHoused),
    homeLocation: row.homeLocation || "",
    dutyStatus: row.dutyStatus || "",
    dutyLabel: row.dutyLabel || "",
    shift: row.shift || "",
    presence: row.presence || "",
    periodDays: row.periodDays || 0,
    presentDays: row.presentDays || 0,
    leaveDays: row.leaveDays || 0,
    absentDays: row.absentDays || 0,
    missingDays: row.missingDays || 0,
    notPresentDays: row.notPresentDays ?? row.missingDays ?? 0,
    status: row.status,
    note: row.note,
  };
}

function reportLocations(rows: AttendanceRow[], statuses: string[]) {
  const byLocation = new Map<string, AttendanceRow[]>();
  for (const row of rows) {
    const location = row.location || "غير مسكن";
    const list = byLocation.get(location);
    if (list) list.push(row);
    else byLocation.set(location, [row]);
  }
  return Array.from(byLocation.entries())
    .sort((a, b) => {
      const aNon = a[0] === "غير مسكن" ? 1 : 0;
      const bNon = b[0] === "غير مسكن" ? 1 : 0;
      return aNon - bNon || a[0].localeCompare(b[0], "ar");
    })
    .map(([location, locationRows]) => {
      const sample = locationRows[0];
      const workers = locationRows.map(reportWorker).sort((a, b) => a.name.localeCompare(b.name, "ar"));
      return {
        location,
        buildingName: sample.buildingName || "",
        roomName: sample.roomName || "",
        bedLabel: sample.bedLabel || "",
        isHoused: Boolean(sample.isHoused),
        total: locationRows.length,
        byStatus: countByStatus(locationRows, statuses),
        dutyByStatus: countByDuty(locationRows),
        workers,
      };
    });
}

/** تقرير مجمّع: الشركة ← الإدارة ← موقع السكن ← أسماء العمال (نفس ترتيب وتجميع الخادم). */
function buildReport(rows: AttendanceRow[], statuses: string[]): AttendanceDailyReport {
  const byCompany = new Map<string, AttendanceRow[]>();
  for (const row of rows) {
    const company = row.company || "غير محدد";
    const list = byCompany.get(company);
    if (list) list.push(row);
    else byCompany.set(company, [row]);
  }
  const companies: AttendanceCompanyReport[] = Array.from(byCompany.entries())
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], "ar"))
    .map(([company, companyRows]) => {
      const byDepartment = new Map<string, AttendanceRow[]>();
      for (const row of companyRows) {
        const department = row.department || "غير محدد";
        const list = byDepartment.get(department);
        if (list) list.push(row);
        else byDepartment.set(department, [row]);
      }
      const departments = Array.from(byDepartment.entries())
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], "ar"))
        .map(([department, departmentRows]) => ({
          department,
          total: departmentRows.length,
          byStatus: countByStatus(departmentRows, statuses),
          dutyByStatus: countByDuty(departmentRows),
          locations: reportLocations(departmentRows, statuses),
        }));
      const nonHousedRows = companyRows.filter((row) => !row.isHoused);
      return {
        company,
        total: companyRows.length,
        byStatus: countByStatus(companyRows, statuses),
        dutyByStatus: countByDuty(companyRows),
        locations: reportLocations(companyRows, statuses),
        departments,
        nonHousedTotal: nonHousedRows.length,
        nonHousedWorkers: nonHousedRows.map(reportWorker).sort((a, b) => a.name.localeCompare(b.name, "ar")),
      };
    });
  return {
    companies,
    totals: {
      total: rows.length,
      companies: companies.length,
      byStatus: countByStatus(rows, statuses),
      dutyByStatus: countByDuty(rows),
    },
  };
}

type OfflineResident = {
  id?: string;
  name?: string;
  employeeCode?: string;
  cardNumber?: string;
  jobTitle?: string;
  company?: string;
  department?: string;
  contractorId?: string | null;
  serviceType?: string;
  baseStatus?: string;
  buildingId?: string | null;
  roomId?: string | null;
  bedId?: string | null;
  buildingName?: string;
  roomName?: string;
  bedLabel?: string;
  hasHousing?: boolean;
  housingLevel?: string;
  location?: string;
  housing?: { buildingName?: string; roomName?: string; bedLabel?: string } | null;
  birthPlace?: string;
  originalHousing?: string;
  dutyCycleStart?: string | null;
  dutyWorkDays?: number;
  dutyRestDays?: number;
};

function offlinedutyStatus(resident: OfflineResident, day: string): string {
  const start = Date.parse(`${String(resident.dutyCycleStart || "").slice(0, 10)}T00:00:00`);
  const work = Number(resident.dutyWorkDays) || 0;
  const rest = Number(resident.dutyRestDays) || 0;
  const cycle = work + rest;
  if (!Number.isFinite(start) || cycle <= 0 || !day) return "";
  const on = Date.parse(`${day}T00:00:00`);
  if (!Number.isFinite(on)) return "";
  const position = Math.round((on - start) / 86400000) % cycle;
  return position >= 0 && position < work ? "مداوم" : "إجازة";
}

/** بناء صفحة تحضير للقراءة فقط من اللقطة المحفوظة (وضع دون إنترنت). */
function buildOfflinePage(data: Bootstrap | null, date: string): AttendancePage | null {
  if (!data) return null;
  const statuses =
    Array.isArray(data.attendanceStatuses) && data.attendanceStatuses.length
      ? data.attendanceStatuses
      : DEFAULT_STATUSES;
  const defaultStatus = "متواجد";
  const staff = data.meta?.role !== "contractor";
  const rawResidents: OfflineResident[] = staff
    ? ((data.residents || []) as OfflineResident[])
    : ((data.contractorPortal?.workers || []) as OfflineResident[]);
  const buildings = new Map((data.buildings || []).map((item) => [item.id, item]));
  const rooms = new Map((data.rooms || []).map((item) => [item.id, item]));
  const beds = new Map((data.beds || []).map((item) => [item.id, item]));
  const saved = new Map<string, NonNullable<Bootstrap["attendanceRecords"]>[number]>();
  for (const record of data.attendanceRecords || []) {
    if (!record || String(record.date || "").slice(0, 10) !== date) continue;
    saved.set(String(record.residentId || ""), record);
  }
  const rows: AttendanceRow[] = [];
  for (const resident of rawResidents) {
    const residentId = String(resident.id || "");
    if (!residentId) continue;
    const housing = resident.housing || null;
    const bed = resident.bedId ? beds.get(resident.bedId) : undefined;
    const room = resident.roomId ? rooms.get(resident.roomId) : bed ? rooms.get(bed.roomId) : undefined;
    const building = resident.buildingId
      ? buildings.get(resident.buildingId)
      : room
        ? buildings.get(room.buildingId)
        : undefined;
    const buildingName = housing?.buildingName || resident.buildingName || building?.name || "";
    const roomName = housing?.roomName || resident.roomName || room?.name || "";
    const bedLabel = housing?.bedLabel || resident.bedLabel || bed?.label || "";
    const hasBed = Boolean(resident.bedId || bed);
    const hasRoom = Boolean(resident.roomId || room);
    const hasBuilding = Boolean(resident.buildingId || building);
    const isHoused = Boolean(resident.hasHousing || hasBed || hasRoom || hasBuilding || housing);
    const housingLevel = resident.housingLevel || (hasBed ? "bed" : hasRoom ? "room" : hasBuilding ? "building" : housing ? "bed" : "none");
    const location = isHoused
      ? [buildingName, roomName, bedLabel].filter(Boolean).join(" • ") || resident.location || "غير مسكن"
      : "غير مسكن";
    const record = saved.get(residentId);
    const rawStatus = String(record?.status || "");
    const dutyStatus = offlinedutyStatus(resident, date);
    const suggestedStatus = dutyStatus === "إجازة" ? "غير متواجد" : defaultStatus;
    const status = record ? (statuses.includes(rawStatus) ? rawStatus : suggestedStatus) : suggestedStatus;
    rows.push({
      residentId,
      id: residentId,
      name: String(resident.name || ""),
      employeeCode: String(resident.employeeCode || ""),
      cardNumber: String(resident.cardNumber || ""),
      jobTitle: String(resident.jobTitle || ""),
      company: String(resident.company || "").trim() || "غير محدد",
      department: String(resident.department || ""),
      contractorId: resident.contractorId ?? null,
      serviceType: String(resident.serviceType || ""),
      baseStatus: String(resident.baseStatus || ""),
      homeLocation: String(resident.originalHousing || resident.birthPlace || ""),
      dutyStatus,
      suggestedStatus,
      shift: String(record?.shift || ""),
      housingLevel,
      dutyLabel:
        Number(resident.dutyWorkDays) || Number(resident.dutyRestDays)
          ? `${Number(resident.dutyWorkDays) || 0} / ${Number(resident.dutyRestDays) || 0}`
          : "",
      isHoused,
      isNonHoused: !isHoused,
      buildingId: resident.buildingId ?? (building ? building.id : null),
      roomId: resident.roomId ?? (room ? room.id : null),
      bedId: resident.bedId ?? (bed ? bed.id : null),
      buildingName,
      roomName,
      bedLabel,
      location,
      status,
      note: String(record?.note || ""),
      marked: Boolean(record),
      markedBy: String(record?.markedBy || ""),
      markedByUsername: String(record?.markedByUsername || ""),
      markedAt: String(record?.markedAt || ""),
    });
  }
  rows.sort(
    (a, b) =>
      a.company.localeCompare(b.company, "ar") ||
      Number(b.isHoused) - Number(a.isHoused) ||
      a.buildingName.localeCompare(b.buildingName, "ar") ||
      a.roomName.localeCompare(b.roomName, "ar") ||
      a.bedLabel.localeCompare(b.bedLabel, "ar") ||
      a.name.localeCompare(b.name, "ar"),
  );
  const byStatus = countByStatus(rows, statuses);
  const marked = rows.filter((row) => row.marked).length;
  const stamps = rows
    .map((row) => row.markedAt)
    .filter(Boolean)
    .sort();
  return {
    date,
    rows,
    items: rows,
    total: rows.length,
    summary: {
      total: rows.length,
      marked,
      unmarked: rows.length - marked,
      present: byStatus["متواجد"] || 0,
      onLeave: byStatus["إجازة"] || 0,
      absent: byStatus["غائب"] || 0,
      missing: byStatus["غير متواجد"] || 0,
      notPresent: byStatus["غير متواجد"] || 0,
    },
    byStatus,
    report: buildReport(rows, statuses),
    statuses,
    defaultStatus,
    restDefaultStatus: "غير متواجد",
    shifts: Array.isArray(data.settings?.attendanceShifts) && data.settings.attendanceShifts.length
      ? data.settings.attendanceShifts
      : DEFAULT_SHIFTS,
    canManage: false,
    scope: staff ? "all" : "contractor",
    updatedAt: stamps.length ? stamps[stamps.length - 1] : null,
  };
}

export default function AttendancePage() {
  const { data, user, offline, online, reload } = useApp();
  const [date, setDate] = useState(() => todayISO());
  const [page, setPage] = useState<AttendancePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [saveError, setSaveError] = useState("");
  const [tab, setTab] = useState<TabId>("record");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [companyFilter, setCompanyFilter] = useState("");
  const [pageNum, setPageNum] = useState(1);
  const [edits, setEdits] = useState<DraftMap>({});
  const [batchShift, setBatchShift] = useState("");
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [deptExpanded, setDeptExpanded] = useState<Record<string, boolean>>({});
  const [companyExpanded, setCompanyExpanded] = useState<Record<string, boolean>>({});
  const [periodFrom, setPeriodFrom] = useState(() => todayISO());
  const [periodTo, setPeriodTo] = useState(() => todayISO());
  const [rangePage, setRangePage] = useState<AttendancePage | null>(null);
  const [rangeLoading, setRangeLoading] = useState(false);
  const [rangeError, setRangeError] = useState("");
  const [presenceFilter, setPresenceFilter] = useState("");
  const [reportCompany, setReportCompany] = useState("");
  const [reportDepartment, setReportDepartment] = useState("");
  const [reportHousing, setReportHousing] = useState("");
  const [reportDuty, setReportDuty] = useState("");
  const rangeSeq = useRef(0);
  const dataRef = useRef<Bootstrap | null>(data);
  const requestSeq = useRef(0);
  const noticeTimer = useRef<number | null>(null);

  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  useEffect(
    () => () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    },
    [],
  );

  const announce = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 6000);
  }, []);

  const load = useCallback(
    async (targetDate: string, options?: { preserveEdits?: boolean; silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      const preserveEdits = Boolean(options?.preserveEdits);
      const seq = ++requestSeq.current;
      if (!silent) {
        setLoading(true);
        setLoadError("");
      }
      const offlineNow =
        offline || !online || (typeof navigator !== "undefined" && !navigator.onLine);
      if (offlineNow) {
        if (silent) return;
        const built = buildOfflinePage(dataRef.current, targetDate);
        if (seq !== requestSeq.current) return;
        setPage(built);
        if (!preserveEdits) setEdits({});
        setLoading(false);
        return;
      }
      try {
        const result = await getAttendance(targetDate);
        if (seq !== requestSeq.current) return;
        setPage(result);
        if (!preserveEdits) setEdits({});
      } catch (err) {
        if (seq !== requestSeq.current) return;
        if (silent) return;
        const built = buildOfflinePage(dataRef.current, targetDate);
        if (built) {
          setPage(built);
          if (!preserveEdits) setEdits({});
          setLoadError("تعذر الاتصال بالخادم — تُعرض نسخة محفوظة للقراءة فقط.");
        } else {
          setPage(null);
          setLoadError(err instanceof Error ? err.message : "تعذر تحميل التحضير");
        }
      } finally {
        if (!silent && seq === requestSeq.current) setLoading(false);
      }
    },
    [offline, online],
  );

  useEffect(() => {
    void load(date);
  }, [date, load]);

  useEffect(() => {
    setPageNum(1);
  }, [search, statusFilter, companyFilter, date]);

  const statuses = useMemo(
    () => (page?.statuses?.length ? page.statuses : DEFAULT_STATUSES),
    [page],
  );

  const connected =
    online && !offline && (typeof navigator === "undefined" || navigator.onLine);
  const editable = Boolean(page?.canManage) && connected;

  useEffect(() => {
    const options = page?.shifts || [];
    if (options.length && batchShift && !options.includes(batchShift)) {
      setBatchShift("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page?.shifts]);

  // مزامنة فورية: المزود العام يفحص مراجعة الحالة كل ~20 ثانية؛ عند تغيّرها
  // نعيد تحميل صفحة التحضير صامتاً مع الحفاظ على تعديلات المستخدم غير المحفوظة.
  const revision = data?.meta?.revision;
  const lastRevisionRef = useRef<number | null>(null);
  useEffect(() => {
    if (revision == null) return;
    if (lastRevisionRef.current == null) {
      lastRevisionRef.current = revision;
      return;
    }
    if (revision !== lastRevisionRef.current) {
      lastRevisionRef.current = revision;
      if (connected && !saving) {
        void load(date, { preserveEdits: true, silent: true });
      }
    }
  }, [revision, connected, saving, date, load]);

  useEffect(() => {
    const refreshOnFocus = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (connected && !saving) {
        void load(date, { preserveEdits: true, silent: true });
      }
    };
    document.addEventListener("visibilitychange", refreshOnFocus);
    window.addEventListener("focus", refreshOnFocus);
    return () => {
      document.removeEventListener("visibilitychange", refreshOnFocus);
      window.removeEventListener("focus", refreshOnFocus);
    };
  }, [connected, saving, date, load]);

  const liveRows = useMemo(() => {
    const rows = page?.rows || [];
    if (!Object.keys(edits).length) return rows;
    return rows.map((row) => {
      const edit = edits[row.residentId];
      return edit ? { ...row, status: edit.status, note: edit.note } : row;
    });
  }, [page, edits]);

  const summary = useMemo(() => {
    const byStatus = countByStatus(liveRows, statuses);
    let marked = 0;
    for (const row of liveRows) {
      if (row.marked || edits[row.residentId]) marked += 1;
    }
    return { total: liveRows.length, marked, byStatus };
  }, [liveRows, edits, statuses]);

  useEffect(() => {
    if (!periodFrom || !periodTo) return;
    const from = periodFrom <= periodTo ? periodFrom : periodTo;
    const to = periodFrom <= periodTo ? periodTo : periodFrom;
    if (from === date && to === date) {
      setRangePage(null);
      setRangeError("");
      setRangeLoading(false);
      return;
    }
    if (!connected) {
      setRangePage(null);
      setRangeError("فلتر الفترة يتطلب الاتصال بالخادم");
      return;
    }
    const seq = ++rangeSeq.current;
    setRangeLoading(true);
    setRangeError("");
    getAttendance(undefined, undefined, from, to)
      .then((result) => {
        if (seq !== rangeSeq.current) return;
        setRangePage(result);
      })
      .catch((err) => {
        if (seq !== rangeSeq.current) return;
        setRangePage(null);
        setRangeError(err instanceof Error ? err.message : "تعذر تحميل تقرير الفترة");
      })
      .finally(() => {
        if (seq === rangeSeq.current) setRangeLoading(false);
      });
  }, [periodFrom, periodTo, date, connected]);

  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const row of liveRows) {
      if (row.company) set.add(row.company);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "ar"));
  }, [liveRows]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return liveRows.filter((row) => {
      if (statusFilter && row.status !== statusFilter) return false;
      if (companyFilter && row.company !== companyFilter) return false;
      if (!needle) return true;
      return [row.name, row.employeeCode, row.cardNumber, row.company, row.department, row.jobTitle, row.location, row.homeLocation].some(
        (value) => String(value || "").toLowerCase().includes(needle),
      );
    });
  }, [liveRows, search, statusFilter, companyFilter]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(pageNum, pages);
  const pagedRows = useMemo(
    () => filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filtered, currentPage],
  );

  const reportStatuses = rangePage?.rangeMode ? ["متواجد", "غير متواجد"] : statuses;
  const rangeSourceRows = rangePage ? rangePage.rows : liveRows;

  const reportCompanyOptions = useMemo(() => {
    const set = new Set<string>();
    for (const row of rangeSourceRows) set.add(row.company || "غير محدد");
    return Array.from(set).sort((a, b) => a.localeCompare(b, "ar"));
  }, [rangeSourceRows]);

  const reportDepartmentOptions = useMemo(() => {
    const set = new Set<string>();
    for (const row of rangeSourceRows) {
      if (reportCompany && (row.company || "غير محدد") !== reportCompany) continue;
      set.add(row.department || "غير محدد");
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "ar"));
  }, [rangeSourceRows, reportCompany]);

  const reportHousingOptions = useMemo(() => {
    const set = new Set<string>();
    for (const row of rangeSourceRows) {
      const value = row.homeLocation || "غير محدد";
      if (reportCompany && (row.company || "غير محدد") !== reportCompany) continue;
      if (reportDepartment && (row.department || "غير محدد") !== reportDepartment) continue;
      set.add(value);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "ar"));
  }, [rangeSourceRows, reportCompany, reportDepartment]);

  const reportRows = useMemo(() => {
    return rangeSourceRows.filter((row) => {
      if (presenceFilter === "متواجد" && row.status !== "متواجد") return false;
      if (presenceFilter === "غير متواجد" && row.status === "متواجد") return false;
      if (reportCompany && (row.company || "غير محدد") !== reportCompany) return false;
      if (reportDepartment && (row.department || "غير محدد") !== reportDepartment) return false;
      if (reportHousing && (row.homeLocation || "غير محدد") !== reportHousing) return false;
      if (reportDuty) {
        const duty = row.dutyStatus === "مداوم" || row.dutyStatus === "إجازة" ? row.dutyStatus : "غير محدد";
        if (duty !== reportDuty) return false;
      }
      return true;
    });
  }, [rangeSourceRows, presenceFilter, reportCompany, reportDepartment, reportHousing, reportDuty]);

  const report = useMemo(() => buildReport(reportRows, reportStatuses), [reportRows, reportStatuses]);

  const summaryGroups = useMemo(
    () =>
      report.companies.map((company) => {
        const departments: AttendanceDepartmentReport[] =
          company.departments && company.departments.length
            ? company.departments
            : [
                {
                  department: "غير محدد",
                  total: company.total,
                  byStatus: company.byStatus,
                  dutyByStatus: company.dutyByStatus,
                  locations: company.locations,
                },
              ];
        const companyRows = reportRows.filter((row) => (row.company || "غير محدد") === company.company);
        return {
          company: company.company,
          total: company.total,
          byStatus: company.byStatus,
          dutyByStatus: company.dutyByStatus || countByDuty(companyRows),
          housed: companyRows.filter((row) => row.isHoused).length,
          departments: departments.map((department) => {
            const deptRows = companyRows.filter(
              (row) => (row.department || "غير محدد") === department.department,
            );
            return {
              department: department.department,
              total: department.total,
              byStatus: department.byStatus,
              dutyByStatus: department.dutyByStatus || countByDuty(deptRows),
              housed: deptRows.filter((row) => row.isHoused).length,
            };
          }),
        };
      }),
    [report, reportRows],
  );

  const emergencyMode: EmergencyMode = EMERGENCY_MODES.includes((data?.emergency?.mode || "normal") as EmergencyMode)
    ? ((data?.emergency?.mode || "normal") as EmergencyMode)
    : "normal";
  const deptCategoryOrder: PresenceCategory[] =
    emergencyMode === "orange" || emergencyMode === "red"
      ? ["القرى المجاورة", "من الحديدة والسكن", "أخرى"]
      : ["القرى المجاورة", "من الحديدة", "من السكن", "أخرى"];
  const deptRuleText =
    emergencyMode === "yellow"
      ? "المرحلة الصفراء: القرى المجاورة ثابتة في كل المراحل؛ أهل الحديدة يُصنّفون «من الحديدة»؛ مستحقو السكن (نوع الخدمة: سكن) يُصنّفون «من السكن»."
      : emergencyMode === "orange" || emergencyMode === "red"
        ? "المرحلة البرتقالية: القرى المجاورة ثابتة في كل المراحل؛ أهل الحديدة ومستحقو السكن يُدمجان في تصنيف واحد «من الحديدة والسكن»."
        : "المرحلة الطبيعية: القرى المجاورة ثابتة في كل المراحل؛ أهل الحديدة حسب الدوام الدوري — المداوم «من السكن» والراحة «من الحديدة»؛ ومستحقو السكن «من السكن».";

  const presentRows = useMemo(
    () => rangeSourceRows.filter((row) => row.status === "متواجد"),
    [rangeSourceRows],
  );

  const deptSummary = useMemo(() => {
    const byDepartment = new Map<
      string,
      {
        department: string;
        total: number;
        categories: Partial<Record<PresenceCategory, number>>;
        workers: Array<AttendanceRow & { category: PresenceCategory }>;
      }
    >();
    for (const row of presentRows) {
      const department = (row.department || "").trim() || "غير محدد";
      const category = classifyPresence(row, emergencyMode);
      const entry =
        byDepartment.get(department) || { department, total: 0, categories: {}, workers: [] };
      entry.total += 1;
      entry.categories[category] = (entry.categories[category] || 0) + 1;
      entry.workers.push({ ...row, category });
      byDepartment.set(department, entry);
    }
    const orderIndex = new Map(deptCategoryOrder.map((category, index) => [category, index]));
    return Array.from(byDepartment.values())
      .map((entry) => ({
        ...entry,
        workers: entry.workers.sort(
          (a, b) =>
            (orderIndex.get(a.category) ?? 99) - (orderIndex.get(b.category) ?? 99) ||
            a.name.localeCompare(b.name, "ar"),
        ),
      }))
      .sort((a, b) => b.total - a.total || a.department.localeCompare(b.department, "ar"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presentRows, emergencyMode]);

  const deptCategoryTotals = useMemo(() => {
    const totals: Partial<Record<PresenceCategory, number>> = {};
    for (const entry of deptSummary) {
      for (const [category, count] of Object.entries(entry.categories)) {
        totals[category as PresenceCategory] = (totals[category as PresenceCategory] || 0) + (count || 0);
      }
    }
    return totals;
  }, [deptSummary]);

  const companySummary = useMemo(() => {
    const byCompany = new Map<
      string,
      {
        company: string;
        total: number;
        categories: Partial<Record<PresenceCategory, number>>;
        departments: Array<{
          department: string;
          total: number;
          categories: Partial<Record<PresenceCategory, number>>;
        }>;
      }
    >();
    for (const row of presentRows) {
      const company = (row.company || "").trim() || "غير محدد";
      const department = (row.department || "").trim() || "غير محدد";
      const category = classifyPresence(row, emergencyMode);
      const companyEntry =
        byCompany.get(company) || { company, total: 0, categories: {}, departments: [] };
      companyEntry.total += 1;
      companyEntry.categories[category] = (companyEntry.categories[category] || 0) + 1;
      let deptEntry = companyEntry.departments.find((item) => item.department === department);
      if (!deptEntry) {
        deptEntry = { department, total: 0, categories: {} };
        companyEntry.departments.push(deptEntry);
      }
      deptEntry.total += 1;
      deptEntry.categories[category] = (deptEntry.categories[category] || 0) + 1;
      byCompany.set(company, companyEntry);
    }
    return Array.from(byCompany.values())
      .map((entry) => ({
        ...entry,
        departments: entry.departments.sort(
          (a, b) => b.total - a.total || a.department.localeCompare(b.department, "ar"),
        ),
      }))
      .sort((a, b) => b.total - a.total || a.company.localeCompare(b.company, "ar"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presentRows, emergencyMode]);

  const rangeLabel = rangePage?.rangeMode
    ? `${formatDate(rangePage.dateFrom || periodFrom)} إلى ${formatDate(rangePage.dateTo || periodTo)} (${formatNumber(rangePage.periodDays || 0)} يوم)`
    : "";

  function reportHeaderLines(rows: AttendanceRow[], scopeText: string): string[] {
    const counts = countByStatus(rows, reportStatuses);
    const housed = rows.filter((row) => row.isHoused).length;
    const shiftText =
      Array.from(new Set(rows.map((row) => (row.shift || "").trim()).filter(Boolean))).join("، ") ||
      batchShift ||
      "غير محددة بعد";
    const companyText = reportCompany || (scopeText && scopeText !== "كل العمال" ? scopeText : "جميع الشركات والجهات");
    const departmentText = reportDepartment || "جميع الإدارات";
    const userText = user?.name ? `${user.name}${user.username ? ` (${user.username})` : ""}` : user?.username || "—";
    return [
      data?.settings?.orgName || "إدارة السكن",
      rangePage?.rangeMode ? `الفترة: ${rangeLabel}` : `التاريخ: ${formatDate(date)}`,
      `الوردية: ${shiftText}`,
      `الشركة: ${companyText}`,
      `الإدارة: ${departmentText}`,
      `المستخدم: ${userText}`,
      `وقت التصدير: ${formatDateTime(new Date().toISOString())}`,
      `إجمالي العمال: ${formatNumber(rows.length)}`,
      `الحالات: ${reportStatuses.map((status) => `${status} ${formatNumber(counts[status] || 0)}`).join(" · ")}`,
      `مسكن: ${formatNumber(housed)} · غير مسكن: ${formatNumber(rows.length - housed)}`,
    ];
  }

  function exportWorkers(scopeLabel: string, filenameBase: string, rows: AttendanceRow[]) {
    const statusTotals = countByStatus(rows, reportStatuses);
    const dutyTotals = countByDuty(rows);
    const housed = rows.filter((row) => row.isHoused).length;
    const workerHeaders = [
      "الشركة/الجهة",
      "الإدارة",
      "الاسم",
      "الكود",
      "السكن",
      "السكن الأصلي",
      "الدوام الدوري",
      "دورة الدوام",
      "الوردية",
      "حالة التحضير",
      "ملخص الفترة",
      "ملاحظة",
    ];
    const sections = [
      {
        heading: `خلاصة — ${scopeLabel}`,
        headers: ["الإجمالي", ...reportStatuses, "مسكن", "غير مسكن", "مداوم (دوام)", "إجازة (دوام)", "بدون دورة"],
        rows: [
          [
            rows.length,
            ...reportStatuses.map((status) => statusTotals[status] || 0),
            housed,
            rows.length - housed,
            dutyTotals["مداوم"],
            dutyTotals["إجازة"],
            dutyTotals["غير محدد"],
          ],
        ],
      },
      {
        heading: "العمال",
        headers: workerHeaders,
        rows: rows.map((row) => [
          row.company || "غير محدد",
          row.department || "",
          row.name,
          row.employeeCode || row.cardNumber || "",
          row.isHoused ? row.location : "غير مسكن",
          row.homeLocation || "",
          row.dutyStatus || "—",
          row.dutyLabel || "",
          row.shift || "",
          row.status,
          rangePage?.rangeMode
            ? `متواجد ${row.presentDays || 0} · إجازة ${row.leaveDays || 0} · غائب ${row.absentDays || 0} · غير متواجد ${row.notPresentDays ?? row.missingDays ?? 0} من ${row.periodDays || 0}`
            : "",
          row.note || "",
        ]),
      },
    ];
    const meta = reportHeaderLines(rows, scopeLabel);
    downloadSectionsXls(
      `${filenameBase}-${rangePage?.rangeMode ? `${rangePage.dateFrom}-${rangePage.dateTo}` : date}.xls`,
      "تحضير",
      `تقرير تحضير المتواجدين — ${scopeLabel}`,
      meta,
      sections,
    );
    announce(`تم تصدير تقرير ${scopeLabel}`);
  }

  function exportPdf() {
    if (!report.companies.length) return;
    const companyRows = summaryGroups.map((group) => [
      group.company,
      group.total,
      ...reportStatuses.map((status) => group.byStatus[status] || 0),
      group.housed,
      group.total - group.housed,
      group.dutyByStatus["مداوم"] || 0,
      group.dutyByStatus["إجازة"] || 0,
      group.dutyByStatus["غير محدد"] || 0,
    ]);
    companyRows.push([
      "الإجمالي الكلي",
      report.totals.total,
      ...reportStatuses.map((status) => report.totals.byStatus[status] || 0),
      reportRows.filter((row) => row.isHoused).length,
      reportRows.filter((row) => !row.isHoused).length,
      report.totals.dutyByStatus?.["مداوم"] || 0,
      report.totals.dutyByStatus?.["إجازة"] || 0,
      report.totals.dutyByStatus?.["غير محدد"] || 0,
    ]);
    const deptRows: Array<Array<string | number>> = [];
    for (const group of summaryGroups) {
      for (const department of group.departments) {
        deptRows.push([
          group.company,
          department.department,
          department.total,
          ...reportStatuses.map((status) => department.byStatus[status] || 0),
          department.housed,
          department.total - department.housed,
          department.dutyByStatus["مداوم"] || 0,
          department.dutyByStatus["إجازة"] || 0,
          department.dutyByStatus["غير محدد"] || 0,
        ]);
      }
    }
    const workerRows = reportRows.map((row) => [
      row.company || "غير محدد",
      row.department || "—",
      row.name,
      row.employeeCode || row.cardNumber || "—",
      row.isHoused ? row.location : "غير مسكن",
      row.homeLocation || "—",
      row.dutyStatus || "—",
      row.dutyLabel || "—",
      row.shift || batchShift || "—",
      row.status,
      rangePage?.rangeMode
        ? `متواجد ${row.presentDays || 0} · إجازة ${row.leaveDays || 0} · غائب ${row.absentDays || 0} · غير متواجد ${row.notPresentDays ?? row.missingDays ?? 0} من ${row.periodDays || 0}`
        : "",
      row.note || "",
    ]);
    const summaryHeaders = [
      "الإجمالي",
      ...reportStatuses,
      "مسكن",
      "غير مسكن",
      "مداوم (دوام)",
      "إجازة (دوام)",
      "بدون دورة",
    ];
    const meta = reportHeaderLines(
      reportRows,
      [reportCompany ? `الشركة: ${reportCompany}` : "", reportDepartment ? `الإدارة: ${reportDepartment}` : ""].filter(Boolean).join(" · ") || "جميع الشركات والإدارات",
    );
    const ok = printReportSections(
      `تقرير التحضير المجمّع — ${rangePage?.rangeMode ? rangeLabel : formatDate(date)}`,
      meta,
      [
        { heading: "الخلاصة على مستوى الشركة", headers: ["الشركة / الجهة", ...summaryHeaders], rows: companyRows },
        { heading: "الخلاصة على مستوى الإدارة", headers: ["الشركة / الجهة", "الإدارة", ...summaryHeaders], rows: deptRows },
        {
          heading: "بيانات الموظفين",
          headers: [
            "الشركة / الجهة",
            "الإدارة",
            "الاسم",
            "الكود",
            "السكن",
            "السكن الأصلي",
            "الدوام الدوري",
            "دورة الدوام",
            "الوردية",
            "حالة التحضير",
            "ملخص الفترة",
            "ملاحظة",
          ],
          rows: workerRows,
        },
      ],
    );
    if (ok) announce("تم تجهيز تقرير PDF — اختر «حفظ كـ PDF» من نافذة الطباعة");
  }

  function exportCompany(companyName: string) {
    exportWorkers(
      companyName,
      `attendance-company-${companyName}`,
      reportRows.filter((row) => (row.company || "غير محدد") === companyName),
    );
  }

  function exportDepartment(companyName: string, departmentName: string) {
    exportWorkers(
      `${companyName} - ${departmentName}`,
      `attendance-dept-${companyName}-${departmentName}`,
      reportRows.filter(
        (row) =>
          (row.company || "غير محدد") === companyName &&
          (row.department || "غير محدد") === departmentName,
      ),
    );
  }

  function resetReportFilters() {
    setPresenceFilter("");
    setReportCompany("");
    setReportDepartment("");
    setReportHousing("");
    setReportDuty("");
    setPeriodFrom(date);
    setPeriodTo(date);
  }

  const dirtyCount = Object.keys(edits).length;

  function changeDate(next: string) {
    if (!next || next === date) return;
    if (dirtyCount && !window.confirm("لديك تغييرات غير محفوظة على التحضير — تغيير التاريخ سيتجاهلها. هل تريد المتابعة؟")) {
      return;
    }
    setEdits({});
    setNotice("");
    setSaveError("");
    setSearch("");
    setStatusFilter("");
    setCompanyFilter("");
    setPresenceFilter("");
    setReportCompany("");
    setReportDepartment("");
    setReportHousing("");
    setReportDuty("");
    setRangePage(null);
    setRangeError("");
    setPeriodFrom(next);
    setPeriodTo(next);
    setExpanded({});
    setPage(null);
    setDate(next);
  }

  function setRowEdit(row: AttendanceRow, patch: Partial<{ status: string; note: string }>) {
    if (!editable) return;
    setEdits((prev) => {
      const current = prev[row.residentId] || { status: row.status, note: row.note || "" };
      const next = { ...current, ...patch };
      const nextMap = { ...prev };
      if (next.status === row.status && next.note === (row.note || "")) {
        delete nextMap[row.residentId];
      } else {
        nextMap[row.residentId] = next;
      }
      return nextMap;
    });
    setSaveError("");
  }

  async function saveChanges() {
    if (!page || !editable) return;
    if ((page.shifts?.length || DEFAULT_SHIFTS.length) && !batchShift) {
      setSaveError("يرجى اختيار نوع الوردية قبل حفظ التحضير");
      return;
    }
    const records = Object.entries(edits).map(([residentId, value]) => ({
      residentId,
      status: value.status,
      note: (value.note || "").trim(),
    }));
    if (!records.length) return;
    setSaving(true);
    setSaveError("");
    try {
      const saved = await saveAttendance({ date: page.date, shift: batchShift || undefined, records });
      setPage(saved);
      setEdits({});
      announce(`تم حفظ تحضير ${formatNumber(records.length)} عامل بتاريخ ${formatDate(saved.date)}${batchShift ? ` ضمن ${batchShift}` : ""}`);
      await reload();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "تعذر حفظ التحضير");
    } finally {
      setSaving(false);
    }
  }

  async function exportCsv() {
    if (!connected || exporting || !page) return;
    setExporting(true);
    setSaveError("");
    try {
      const file = await fetchTextFile(attendanceExportPath(date, search.trim()));
      downloadCsv(`attendance-${date}.csv`, file.content);
      announce("تم تصدير سجل التحضير");
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "تعذر تصدير سجل التحضير");
    } finally {
      setExporting(false);
    }
  }

  function buildWhatsAppText(companyName?: string, departmentName?: string): string {
    const period = rangePage?.rangeMode ? rangeLabel : formatDate(date);
    const orgName = data?.settings?.orgName || "إدارة السكن";
    const statusSummary = (counts: Record<string, number>) =>
      reportStatuses.map((status) => `${status}: ${formatNumber(counts[status] || 0)}`).join(" · ");
    const housedTotal = reportRows.filter((row) => row.isHoused).length;
    const lines = [
      `${orgName} — تقرير الحضور اليومي`,
      `التاريخ: ${period}`,
      `الوردية: ${batchShift || Array.from(new Set(reportRows.map((row) => (row.shift || "").trim()).filter(Boolean))).join("، ") || "غير محددة"}`,
      `الشركة: ${companyName || reportCompany || "جميع الشركات والجهات"}`,
      `الإدارة: ${departmentName || reportDepartment || "جميع الإدارات"}`,
      `المستخدم: ${user?.name ? `${user.name}${user.username ? ` (${user.username})` : ""}` : user?.username || "—"}`,
      `وقت الإرسال: ${formatDateTime(new Date().toISOString())}`,
      `إجمالي العمال: ${formatNumber(report.totals.total)} في ${formatNumber(report.totals.companies)} شركة/جهة`,
      `الحالات: ${statusSummary(report.totals.byStatus)}`,
      `مسكن: ${formatNumber(housedTotal)} · غير مسكن: ${formatNumber(report.totals.total - housedTotal)}`,
      "",
    ];
    for (const group of summaryGroups) {
      if (companyName && group.company !== companyName) continue;
      lines.push(`■ ${group.company} — ${formatNumber(group.total)} عامل`);
      lines.push(`  ${statusSummary(group.byStatus)} · مسكن: ${formatNumber(group.housed)} · غير مسكن: ${formatNumber(group.total - group.housed)}`);
      for (const department of group.departments) {
        if (departmentName && department.department !== departmentName) continue;
        if (!companyName && !departmentName && group.departments.length <= 1) continue;
        lines.push(`  - ${department.department}: ${formatNumber(department.total)} عامل (${statusSummary(department.byStatus)})`);
      }
    }
    return lines.join("\n");
  }

  function shareReport(companyName?: string, departmentName?: string) {
    void shareText("تقرير الحضور", buildWhatsAppText(companyName, departmentName));
  }

  function deptReportMeta(): string[] {
    const shiftText =
      Array.from(new Set(presentRows.map((row) => (row.shift || "").trim()).filter(Boolean))).join("، ") ||
      batchShift ||
      "غير محددة";
    const userText = user?.name ? `${user.name}${user.username ? ` (${user.username})` : ""}` : user?.username || "—";
    return [
      data?.settings?.orgName || "إدارة السكن",
      rangePage?.rangeMode ? `الفترة: ${rangeLabel}` : `التاريخ: ${formatDate(date)}`,
      `المرحلة: ${EMERGENCY_LABELS[emergencyMode]}`,
      `الوردية: ${shiftText}`,
      `المستخدم: ${userText}`,
      `وقت التصدير: ${formatDateTime(new Date().toISOString())}`,
      `إجمالي المتواجدين: ${formatNumber(presentRows.length)} في ${formatNumber(deptSummary.length)} إدارة`,
      `التصنيفات: ${deptCategoryOrder.map((category) => `${category} ${formatNumber(deptCategoryTotals[category] || 0)}`).join(" · ")}`,
    ];
  }

  function deptWorkerRows(department: string) {
    const entry = deptSummary.find((item) => item.department === department);
    return (entry?.workers || []).map((worker) => [
      worker.name,
      worker.employeeCode || worker.cardNumber || "—",
      worker.category,
      worker.shift || batchShift || "—",
      worker.markedAt ? formatDateTime(worker.markedAt) : "افتراضي (لم يُرسل بعد)",
      worker.markedBy || worker.markedByUsername || "—",
    ]);
  }

  function exportDeptPdf() {
    if (!deptSummary.length) return;
    const summaryRows: Array<Array<string | number>> = deptSummary.map((entry) => [
      entry.department,
      ...deptCategoryOrder.map((category) => entry.categories[category] || 0),
      entry.total,
    ]);
    summaryRows.push([
      "الإجمالي الكلي",
      ...deptCategoryOrder.map((category) => deptCategoryTotals[category] || 0),
      presentRows.length,
    ]);
    const ok = printReportSections(
      `ملخص المتواجدين حسب الإدارات — ${rangePage?.rangeMode ? rangeLabel : formatDate(date)}`,
      deptReportMeta(),
      [
        {
          heading: "الخلاصة على مستوى الشركة",
          headers: ["الشركة / الجهة", ...deptCategoryOrder, "إجمالي المتواجدين"],
          rows: [
            ...companySummary.map((entry) => [
              entry.company,
              ...deptCategoryOrder.map((category) => entry.categories[category] || 0),
              entry.total,
            ]),
            [
              "الإجمالي الكلي",
              ...deptCategoryOrder.map((category) => deptCategoryTotals[category] || 0),
              presentRows.length,
            ],
          ],
        },
        {
          heading: `الخلاصة على مستوى الإدارة — ${EMERGENCY_LABELS[emergencyMode]}`,
          headers: ["الإدارة", ...deptCategoryOrder, "إجمالي المتواجدين"],
          rows: summaryRows,
        },
        ...deptSummary.map((entry) => ({
          heading: `الإدارة: ${entry.department} (${formatNumber(entry.total)} متواجد)`,
          headers: ["الاسم", "الكود", "التصنيف", "الوردية", "وقت الإرسال", "أرسله"],
          rows: deptWorkerRows(entry.department),
        })),
      ],
    );
    if (ok) announce("تم تجهيز ملخص الإدارات PDF — اختر «حفظ كـ PDF» من نافذة الطباعة");
  }

  function exportDeptExcel() {
    if (!deptSummary.length) return;
    downloadSectionsXls(
      `attendance-departments-${rangePage?.rangeMode ? `${rangePage.dateFrom}-${rangePage.dateTo}` : date}.xls`,
      "ملخص الإدارات",
      `ملخص المتواجدين حسب الإدارات — ${EMERGENCY_LABELS[emergencyMode]}`,
      deptReportMeta(),
      [
        {
          heading: "الخلاصة على مستوى الشركة",
          headers: ["الشركة / الجهة", ...deptCategoryOrder, "إجمالي المتواجدين"],
          rows: [
            ...companySummary.map((entry) => [
              entry.company,
              ...deptCategoryOrder.map((category) => entry.categories[category] || 0),
              entry.total,
            ]),
            [
              "الإجمالي الكلي",
              ...deptCategoryOrder.map((category) => deptCategoryTotals[category] || 0),
              presentRows.length,
            ],
          ],
        },
        {
          heading: "الخلاصة حسب الإدارة",
          headers: ["الإدارة", ...deptCategoryOrder, "إجمالي المتواجدين"],
          rows: [
            ...deptSummary.map((entry) => [
              entry.department,
              ...deptCategoryOrder.map((category) => entry.categories[category] || 0),
              entry.total,
            ]),
            [
              "الإجمالي الكلي",
              ...deptCategoryOrder.map((category) => deptCategoryTotals[category] || 0),
              presentRows.length,
            ],
          ],
        },
        ...deptSummary.map((entry) => ({
          heading: `العمال — ${entry.department}`,
          headers: ["الاسم", "الكود", "التصنيف", "الوردية", "وقت الإرسال", "أرسله"],
          rows: deptWorkerRows(entry.department),
        })),
      ],
    );
    announce("تم تصدير ملخص الإدارات");
  }

  function shareDeptSummary() {
    const lines = [
      `${data?.settings?.orgName || "إدارة السكن"} — ملخص المتواجدين حسب الإدارات`,
      `التاريخ: ${rangePage?.rangeMode ? rangeLabel : formatDate(date)}`,
      `المرحلة: ${EMERGENCY_LABELS[emergencyMode]}`,
      `الوردية: ${batchShift || Array.from(new Set(presentRows.map((row) => (row.shift || "").trim()).filter(Boolean))).join("، ") || "غير محددة"}`,
      `المستخدم: ${user?.name || user?.username || "—"}`,
      `وقت الإرسال: ${formatDateTime(new Date().toISOString())}`,
      `إجمالي المتواجدين: ${formatNumber(presentRows.length)} في ${formatNumber(deptSummary.length)} إدارة`,
      `التصنيفات: ${deptCategoryOrder.map((category) => `${category} ${formatNumber(deptCategoryTotals[category] || 0)}`).join(" · ")}`,
      "",
    ];
    lines.push("الشركات:");
    for (const entry of companySummary) {
      const counts = deptCategoryOrder
        .map((category) => `${category}: ${formatNumber(entry.categories[category] || 0)}`)
        .join(" · ");
      lines.push(`● ${entry.company} — متواجد ${formatNumber(entry.total)} (${counts})`);
    }
    lines.push("", "الإدارات:");
    for (const entry of deptSummary) {
      const counts = deptCategoryOrder
        .map((category) => `${category}: ${formatNumber(entry.categories[category] || 0)}`)
        .join(" · ");
      lines.push(`■ ${entry.department} — متواجد ${formatNumber(entry.total)} (${counts})`);
    }
    void shareText("ملخص المتواجدين حسب الإدارات", lines.join("\n"));
  }

  function toggleCompany(name: string) {
    setExpanded((prev) => ({ ...prev, [name]: !prev[name] }));
  }

  const expandedCount = report.companies.filter((item) => expanded[item.company]).length;
  const allExpanded = report.companies.length > 0 && expandedCount === report.companies.length;

  function toggleAllCompanies() {
    if (allExpanded) {
      setExpanded({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const item of report.companies) next[item.company] = true;
    setExpanded(next);
  }

  const scopeBits = [
    ...(page?.scopeCompanies?.length ? page.scopeCompanies : page?.scopeCompany ? [page.scopeCompany] : []),
    ...(page?.scopeDepartments?.length ? page.scopeDepartments : page?.scopeDepartment ? [page.scopeDepartment] : []),
  ];
  const scopeLabel =
    page?.scope === "department"
      ? scopeBits.length
        ? `نطاقك: ${scopeBits.join(" — ")}`
        : "نطاقك: عمال إدارتك فقط"
      : page?.scope === "contractor"
        ? "نطاقك: عمال متعهدك فقط"
        : page?.scope === "all"
          ? "النطاق: جميع العمال"
          : "";

  const today = todayISO();
  const isToday = date === today;
  const presentCount = summary.byStatus["متواجد"] || 0;
  const leaveCount = summary.byStatus["إجازة"] || 0;
  const absentCount = summary.byStatus["غائب"] || 0;
  const restCount = summary.byStatus["غير متواجد"] || 0;

  return (
    <>
      <PageHead
        eyebrow="التحضير اليومي"
        title="اعتماد تحضير المتواجدين"
        subtitle="سجل يومي لجميع العمال (المسكنين وغير المسكنين) — الافتراضي حسب الدوام الدوري: مداوم «متواجد» ويوم الراحة «غير متواجد» (قابل للتعديل)"
        actions={
          <div className="head-actions">
            <button type="button" className="secondary-btn" onClick={() => void load(date)} disabled={loading || saving}>
              <RefreshCw size={16} /> تحديث
            </button>
            <button
              type="button"
              className="secondary-btn"
              onClick={() => void exportCsv()}
              disabled={!connected || exporting || loading || !page || !page.total}
            >
              <Download size={16} /> {exporting ? "جارٍ التصدير..." : "تصدير CSV"}
            </button>
          </div>
        }
      />

      {notice && <Alert tone="success">{notice}</Alert>}
      {saveError && <Alert tone="danger">{saveError}</Alert>}
      <ErrorNote message={loadError} />
      {offline && <Alert tone="warning">وضع دون إنترنت: عرض فقط لنسخة محفوظة — التعديل والحفظ يتطلبان الاتصال.</Alert>}
      {!offline && !online && <Alert tone="warning">لا يوجد اتصال بالإنترنت: عرض فقط — التعديل والحفظ يتطلبان الاتصال.</Alert>}
      {page && !page.canManage && (
        <Alert tone="info">عرض فقط — لا تملك صلاحية تعديل التحضير (تتطلب صلاحية إدارة التحضير).</Alert>
      )}

      <section className="form-panel filters-panel attendance-date-panel">
        <div className="attendance-date-row">
          <Field label="تاريخ التحضير" hint={isToday ? "تحضير اليوم" : undefined}>
            <div className="attendance-date-control">
              <TextInput
                type="date"
                value={date}
                onChange={(event) => changeDate(event.target.value)}
                disabled={saving}
                dir="ltr"
              />
              <button
                type="button"
                className="secondary-btn"
                onClick={() => changeDate(today)}
                disabled={isToday || saving}
              >
                اليوم
              </button>
            </div>
          </Field>
          <Field label="نوع الوردية" required hint="اختيار إلزامي قبل حفظ التحضير — تُحفظ مع سجلات هذه الدفعة">
            <Select
              value={batchShift}
              onChange={(event) => setBatchShift(event.target.value)}
              options={(page?.shifts?.length ? page.shifts : DEFAULT_SHIFTS).map((shift) => ({ value: shift, label: shift }))}
              placeholder="اختر الوردية"
              disabled={!editable || saving}
              aria-label="نوع الوردية"
            />
          </Field>
          <div className="attendance-date-meta">
            {scopeLabel && <Badge tone="info">{scopeLabel}</Badge>}
            {page?.updatedAt && (
              <span className="muted small-text">آخر تسجيل: {formatDateTime(page.updatedAt)}</span>
            )}
          </div>
        </div>
      </section>

      {loading && !page ? (
        <Loader label="جارٍ تحميل سجل التحضير..." />
      ) : !page ? (
        <EmptyState
          title="تعذر تحميل سجل التحضير"
          hint="تحقق من الاتصال بالخادم ثم أعد المحاولة"
          action={
            <button type="button" className="primary-btn" onClick={() => void load(date)}>
              <RefreshCw size={16} /> إعادة المحاولة
            </button>
          }
        />
      ) : (
        <>
          <div className="stats-grid stats-grid-4">
            <StatCard
              icon={UsersRound}
              label="إجمالي العمال"
              value={formatNumber(summary.total)}
              hint={`${formatNumber(summary.marked)} مسجّل · ${formatNumber(Math.max(summary.total - summary.marked, 0))} افتراضي`}
            />
            <StatCard
              icon={CheckCircle2}
              label="متواجد"
              value={formatNumber(presentCount)}
              tone="success"
              hint="يشمل غير المسكنين"
            />
            <StatCard icon={Clock3} label="إجازة" value={formatNumber(leaveCount)} tone="warn" />
            <StatCard
              icon={XCircle}
              label="غير متواجد / غائب"
              value={formatNumber(restCount + absentCount)}
              tone="danger"
              hint={`${formatNumber(restCount)} غير متواجد (راحة دورية) · ${formatNumber(absentCount)} غائب`}
            />
          </div>

          <Tabs
            tabs={[
              { id: "record", label: "سجل التحضير", count: liveRows.length },
              { id: "report", label: "التقرير المجمّع", count: report.companies.length },
              { id: "dept", label: "ملخص الإدارات", count: deptSummary.length },
            ]}
            active={tab}
            onChange={(id) => setTab(id)}
          />

          {tab === "record" && (
            <>
              <section className="form-panel filters-panel">
                <div className="filters-row">
                  <SearchInput
                    value={search}
                    onChange={setSearch}
                    placeholder="بحث بالاسم أو الكود أو الشركة أو الموقع..."
                  />
                  <Select
                    value={statusFilter}
                    onChange={(event) => setStatusFilter(event.target.value)}
                    options={statuses.map((status) => ({ value: status, label: status }))}
                    placeholder="كل الحالات"
                  />
                  <Select
                    value={companyFilter}
                    onChange={(event) => setCompanyFilter(event.target.value)}
                    options={companies.map((company) => ({ value: company, label: company }))}
                    placeholder="كل الشركات"
                  />
                  {(search || statusFilter || companyFilter) && (
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => {
                        setSearch("");
                        setStatusFilter("");
                        setCompanyFilter("");
                      }}
                    >
                      إلغاء الفلاتر
                    </button>
                  )}
                </div>
                <div className="filters-foot">
                  <span>
                    عرض {formatNumber(filtered.length)} من أصل {formatNumber(liveRows.length)} عامل
                    {loading ? " · جارٍ التحديث..." : ""}
                  </span>
                  {dirtyCount > 0 && (
                    <span>
                      <strong>{formatNumber(dirtyCount)}</strong> تغيير غير محفوظ
                    </span>
                  )}
                </div>
              </section>

              {dirtyCount > 0 && (
                <div className="attendance-save-bar">
                  <span>
                    لديك <strong>{formatNumber(dirtyCount)}</strong> تغيير على تحضير {formatDate(date)}
                    {!batchShift && <strong> — اختر نوع الوردية أولاً للحفظ</strong>}
                    {batchShift && (
                      <>
                        {" "}ضمن <strong>{batchShift}</strong>
                      </>
                    )}
                  </span>
                  <div className="row-actions">
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => {
                        setEdits({});
                        setSaveError("");
                      }}
                      disabled={saving}
                    >
                      تراجع عن التغييرات
                    </button>
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={() => void saveChanges()}
                      disabled={saving || !editable || !batchShift}
                      title={!batchShift ? "اختر نوع الوردية قبل الحفظ" : undefined}
                    >
                      <Save size={16} /> {saving ? "جارٍ الحفظ..." : "حفظ التحضير"}
                    </button>
                  </div>
                </div>
              )}

              <section className="table-card">
                {pagedRows.length ? (
                  <div className="table-scroll">
                    <table className="residents-table attendance-table">
                      <thead>
                        <tr>
                          <th>العامل</th>
                          <th>الكود</th>
                          <th>الحالة</th>
                          <th>الشركة / الجهة</th>
                          <th>الموقع</th>
                          <th>السكن الأصلي</th>
                          <th>الدوام الدوري</th>
                          <th>ملاحظة</th>
                          <th>آخر تسجيل</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pagedRows.map((row) => {
                          const edit = edits[row.residentId];
                          const statusValue = edit?.status ?? row.status;
                          const noteValue = edit ? edit.note : row.note || "";
                          const changed = Boolean(edit);
                          return (
                            <tr key={row.residentId} className={changed ? "row-dirty" : undefined}>
                              <td>
                                <strong>{row.name || "—"}</strong>
                                {row.jobTitle && <small className="block-note">{row.jobTitle}</small>}
                              </td>
                              <td dir="ltr">{row.employeeCode || row.cardNumber || "—"}</td>
                              <td>
                                {editable ? (
                                  <Select
                                    className="attendance-status-select"
                                    value={statusValue}
                                    onChange={(event) => setRowEdit(row, { status: event.target.value })}
                                    options={statuses.map((status) => ({ value: status, label: status }))}
                                    aria-label={`حالة ${row.name}`}
                                  />
                                ) : (
                                  <Badge tone={statusTone(statusValue)}>{statusValue}</Badge>
                                )}
                                {!row.marked && row.suggestedStatus && statusValue === row.suggestedStatus && (
                                  <small className="block-note muted">افتراضي حسب الدوام</small>
                                )}
                              </td>
                              <td>
                                <span>{row.company || "غير محدد"}</span>
                                {row.department && <small className="block-note">{row.department}</small>}
                              </td>
                              <td>
                                {row.isHoused ? (
                                  <span>{row.location || "—"}</span>
                                ) : (
                                  <Badge tone="muted">غير مسكن</Badge>
                                )}
                              </td>
                              <td>{row.homeLocation || "—"}</td>
                              <td>
                                {row.dutyStatus ? (
                                  <span className="attendance-duty-cell">
                                    <Badge tone={dutyTone(row.dutyStatus)}>{row.dutyStatus}</Badge>
                                    {row.dutyLabel && <small className="muted">{row.dutyLabel}</small>}
                                    {row.shift && <small className="block-note muted">{row.shift}</small>}
                                  </span>
                                ) : (
                                  <span className="muted">—</span>
                                )}
                              </td>
                              <td>
                                {editable ? (
                                  <TextInput
                                    className="attendance-note-input"
                                    value={noteValue}
                                    onChange={(event) => setRowEdit(row, { note: event.target.value })}
                                    placeholder={statusValue === "متواجد" ? "ملاحظة (اختياري)" : "سبب الإجازة/الغياب..."}
                                    maxLength={300}
                                  />
                                ) : (
                                  <span className="muted">{noteValue || "—"}</span>
                                )}
                              </td>
                              <td>
                                {changed ? (
                                  <Badge tone="warn">غير محفوظ</Badge>
                                ) : row.markedAt ? (
                                  <>
                                    <small>{row.markedBy || row.markedByUsername || "—"}</small>
                                    <small className="block-note">{formatDateTime(row.markedAt)}</small>
                                  </>
                                ) : (
                                  <small className="muted">افتراضي</small>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState
                    title={liveRows.length ? "لا نتائج مطابقة للفلاتر" : "لا يوجد عمال ضمن نطاقك"}
                    hint={
                      liveRows.length
                        ? "جرّب تغيير البحث أو الحالة أو الشركة"
                        : "سيظهر العمال هنا تلقائياً حسب نطاق صلاحيتك"
                    }
                  />
                )}
              </section>
              <Pagination
                page={currentPage}
                pages={pages}
                total={filtered.length}
                onPage={setPageNum}
              />
            </>
          )}

          {tab === "report" && (
            <>
              <section className="form-panel filters-panel attendance-report-head">
                <div className="filters-row">
                  <div className="attendance-report-summary">
                    <strong>{formatNumber(report.totals.total)}</strong> عامل في{" "}
                    <strong>{formatNumber(report.totals.companies)}</strong> شركة/جهة
                  </div>
                  <div className="filters-spacer" />
                  {report.companies.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={exportPdf}
                        title="تصدير التقرير المجمّع PDF (خلاصة الشركات والإدارات والموظفين)"
                      >
                        <FileText size={16} /> تصدير PDF
                      </button>
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => shareReport()}
                        title="إرسال ملخص التقرير عبر واتساب"
                      >
                        <MessageCircle size={16} /> إرسال عبر واتساب
                      </button>
                      <button type="button" className="secondary-btn" onClick={toggleAllCompanies}>
                        {allExpanded ? "طي الكل" : "توسيع الكل"}
                      </button>
                    </>
                  )}
                </div>
                <div className="attendance-report-legend">
                  {reportStatuses.map((status) => (
                    <Badge key={status} tone={statusTone(status)} dot>
                      {status}: {formatNumber(report.totals.byStatus[status] || 0)}
                    </Badge>
                  ))}
                  {rangePage?.rangeMode && <Badge tone="info">الفترة: {rangeLabel}</Badge>}
                </div>
                <div className="filters-row attendance-report-filters">
                  <Field label="التواجد">
                    <Select
                      value={presenceFilter}
                      onChange={(event) => setPresenceFilter(event.target.value)}
                      options={[
                        { value: "متواجد", label: "متواجد" },
                        { value: "غير متواجد", label: "غير متواجد" },
                      ]}
                      placeholder="الكل"
                    />
                  </Field>
                  <Field label="من تاريخ">
                    <TextInput
                      type="date"
                      value={periodFrom}
                      onChange={(event) => setPeriodFrom(event.target.value)}
                      dir="ltr"
                    />
                  </Field>
                  <Field label="إلى تاريخ">
                    <TextInput
                      type="date"
                      value={periodTo}
                      onChange={(event) => setPeriodTo(event.target.value)}
                      dir="ltr"
                    />
                  </Field>
                  <Field label="الشركة / الجهة">
                    <Select
                      value={reportCompany}
                      onChange={(event) => {
                        setReportCompany(event.target.value);
                        setReportDepartment("");
                        setReportHousing("");
                      }}
                      options={reportCompanyOptions.map((company) => ({ value: company, label: company }))}
                      placeholder="كل الشركات"
                    />
                  </Field>
                  <Field label="الإدارة">
                    <Select
                      value={reportDepartment}
                      onChange={(event) => {
                        setReportDepartment(event.target.value);
                        setReportHousing("");
                      }}
                      options={reportDepartmentOptions.map((department) => ({ value: department, label: department }))}
                      placeholder="كل الإدارات"
                    />
                  </Field>
                  <Field label="السكن الأصلي">
                    <Select
                      value={reportHousing}
                      onChange={(event) => setReportHousing(event.target.value)}
                      options={reportHousingOptions.map((value) => ({ value, label: value }))}
                      placeholder="كل المناطق"
                    />
                  </Field>
                  <Field label="الدوام الدوري">
                    <Select
                      value={reportDuty}
                      onChange={(event) => setReportDuty(event.target.value)}
                      options={[
                        { value: "مداوم", label: "مداوم" },
                        { value: "إجازة", label: "إجازة" },
                        { value: "غير محدد", label: "بدون دورة" },
                      ]}
                      placeholder="الكل"
                    />
                  </Field>
                  <button type="button" className="secondary-btn attendance-reset-filters" onClick={resetReportFilters}>
                    إلغاء الفلاتر
                  </button>
                </div>
                {rangeLoading && <div className="muted small-text">جارٍ تحميل تقرير الفترة...</div>}
                {rangeError && <ErrorNote message={rangeError} />}
              </section>

              {report.companies.length === 0 ? (
                <EmptyState
                  title="لا توجد بيانات للتقرير"
                  hint={
                    rangeSourceRows.length
                      ? "لا توجد نتائج مطابقة للفلاتر — جرّب إلغاء الفلاتر"
                      : "لا يوجد عمال في هذه الفترة"
                  }
                />
              ) : (
                <>
                <section className="table-card attendance-summary-card">
                  <div className="table-scroll">
                    <table className="compact-table attendance-summary-table">
                      <thead>
                        <tr>
                          <th>الشركة / الجهة</th>
                          <th>الإدارة</th>
                          <th>الإجمالي</th>
                          {reportStatuses.map((status) => (
                            <th key={status}>{status}</th>
                          ))}
                          <th>مسكن</th>
                          <th>غير مسكن</th>
                          <th>مداوم (دوام)</th>
                          <th>إجازة (دوام)</th>
                          <th>بدون دورة</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summaryGroups.map((group) => (
                          <Fragment key={group.company}>
                            <tr className="attendance-summary-company">
                              <td colSpan={2}>{group.company}</td>
                              <td><strong>{formatNumber(group.total)}</strong></td>
                              {reportStatuses.map((status) => (
                                <td key={status}>{formatNumber(group.byStatus[status] || 0)}</td>
                              ))}
                              <td>{formatNumber(group.housed)}</td>
                              <td>{formatNumber(group.total - group.housed)}</td>
                              <td>{formatNumber(group.dutyByStatus["مداوم"] || 0)}</td>
                              <td>{formatNumber(group.dutyByStatus["إجازة"] || 0)}</td>
                              <td>{formatNumber(group.dutyByStatus["غير محدد"] || 0)}</td>
                            </tr>
                            {group.departments.map((department) => (
                              <tr key={`${group.company}-${department.department}`}>
                                <td className="muted">↳</td>
                                <td>{department.department}</td>
                                <td><strong>{formatNumber(department.total)}</strong></td>
                                {reportStatuses.map((status) => (
                                  <td key={status}>{formatNumber(department.byStatus[status] || 0)}</td>
                                ))}
                                <td>{formatNumber(department.housed)}</td>
                                <td>{formatNumber(department.total - department.housed)}</td>
                                <td>{formatNumber(department.dutyByStatus["مداوم"] || 0)}</td>
                                <td>{formatNumber(department.dutyByStatus["إجازة"] || 0)}</td>
                                <td>{formatNumber(department.dutyByStatus["غير محدد"] || 0)}</td>
                              </tr>
                            ))}
                          </Fragment>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <td colSpan={2}>الإجمالي الكلي</td>
                          <td><strong>{formatNumber(report.totals.total)}</strong></td>
                          {reportStatuses.map((status) => (
                            <td key={status}><strong>{formatNumber(report.totals.byStatus[status] || 0)}</strong></td>
                          ))}
                          <td><strong>{formatNumber(reportRows.filter((row) => row.isHoused).length)}</strong></td>
                          <td><strong>{formatNumber(reportRows.filter((row) => !row.isHoused).length)}</strong></td>
                          <td><strong>{formatNumber(report.totals.dutyByStatus?.["مداوم"] || 0)}</strong></td>
                          <td><strong>{formatNumber(report.totals.dutyByStatus?.["إجازة"] || 0)}</strong></td>
                          <td><strong>{formatNumber(report.totals.dutyByStatus?.["غير محدد"] || 0)}</strong></td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </section>
                <div className="attendance-report-list">
                  {report.companies.map((company) => {
                    const open = Boolean(expanded[company.company]);
                    const companyTone = company.byStatus["غير متواجد"] || company.byStatus["غائب"] ? "bad" : "info";
                    return (
                      <section key={company.company} className="table-card attendance-company-card">
                        <div className="attendance-company-head">
                          <button
                            type="button"
                            className="attendance-company-toggle"
                            onClick={() => toggleCompany(company.company)}
                            aria-expanded={open}
                          >
                            <span className={`attendance-company-chevron ${open ? "open" : ""}`}>
                              <ChevronDown size={18} />
                            </span>
                            <span className="attendance-company-title">
                              <Building2 size={17} />
                              <strong>{company.company}</strong>
                              <Badge tone={companyTone}>{formatNumber(company.total)} عامل</Badge>
                            </span>
                            <span className="attendance-company-stats">
                              {reportStatuses.map((status) => (
                                <span key={status} className={`attendance-chip status-chip-${statusTone(status)}`}>
                                  {status}: <b>{formatNumber(company.byStatus[status] || 0)}</b>
                                </span>
                              ))}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="secondary-btn attendance-export-btn"
                            onClick={() => shareReport(company.company)}
                            title={`إرسال تقرير ${company.company} عبر واتساب`}
                          >
                            <MessageCircle size={14} /> واتساب
                          </button>
                          <button
                            type="button"
                            className="secondary-btn attendance-export-btn"
                            onClick={() => exportCompany(company.company)}
                            title={`تصدير تقرير ${company.company} (Excel)`}
                          >
                            <Download size={14} /> تصدير الشركة
                          </button>
                        </div>
                        {open && (
                          <div className="attendance-company-body">
                            {(company.departments && company.departments.length
                              ? company.departments
                              : [
                                  {
                                    department: "غير محدد",
                                    total: company.total,
                                    byStatus: company.byStatus,
                                    locations: company.locations,
                                  },
                                ]
                            ).map((department) => (
                              <div key={department.department} className="attendance-dept-block">
                                <div className="attendance-dept-head">
                                  <span className="attendance-dept-title">
                                    <Briefcase size={15} />
                                    <strong>{department.department}</strong>
                                    <Badge tone="info">{formatNumber(department.total)} عامل</Badge>
                                  </span>
                                  <span className="attendance-company-stats">
                                    {reportStatuses.map((status) => (
                                      <span key={status} className={`attendance-chip status-chip-${statusTone(status)}`}>
                                        {status}: <b>{formatNumber(department.byStatus[status] || 0)}</b>
                                      </span>
                                    ))}
                                    <button
                                      type="button"
                                      className="secondary-btn attendance-export-btn"
                                      onClick={() => shareReport(company.company, department.department)}
                                      title={`إرسال تقرير ${department.department} عبر واتساب`}
                                    >
                                      <MessageCircle size={14} /> واتساب
                                    </button>
                                    <button
                                      type="button"
                                      className="secondary-btn attendance-export-btn"
                                      onClick={() => exportDepartment(company.company, department.department)}
                                      title={`تصدير تقرير ${department.department} (Excel)`}
                                    >
                                      <Download size={14} /> تصدير الإدارة
                                    </button>
                                  </span>
                                </div>
                                <div className="table-scroll">
                                  <table className="compact-table attendance-worker-table">
                                    <thead>
                                      <tr>
                                        <th>اسم العامل</th>
                                        <th>الكود</th>
                                        <th>السكن</th>
                                        <th>السكن الأصلي</th>
                                        <th>الدوام الدوري</th>
                                        <th>حالة التحضير</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {department.locations
                                        .flatMap((location) => location.workers || [])
                                        .map((worker, index) => (
                                          <tr key={`${worker.residentId}-${index}`} className="attendance-worker-row">
                                            <td>
                                              <strong>{worker.name || "—"}</strong>
                                            </td>
                                            <td dir="ltr">{worker.employeeCode || "—"}</td>
                                            <td>
                                              {worker.isHoused ? (
                                                <span className="attendance-location-cell">
                                                  <Home size={14} />
                                                  {worker.location || "—"}
                                                </span>
                                              ) : (
                                                <Badge tone="muted">غير مسكن</Badge>
                                              )}
                                            </td>
                                            <td>{worker.homeLocation || "—"}</td>
                                            <td>
                                              {worker.dutyStatus ? (
                                                <span className="attendance-duty-cell">
                                                  <Badge tone={dutyTone(worker.dutyStatus)}>{worker.dutyStatus}</Badge>
                                                  {worker.dutyLabel && (
                                                    <small className="muted">{worker.dutyLabel}</small>
                                                  )}
                                                </span>
                                              ) : (
                                                <span className="muted">—</span>
                                              )}
                                            </td>
                                            <td>
                                              {worker.periodDays ? (
                                                <div className="stack-cell">
                                                  <Badge tone={worker.status === "متواجد" ? "good" : "bad"}>
                                                    {worker.presence || worker.status}
                                                  </Badge>
                                                  <small className="muted">
                                                    متواجد {formatNumber(worker.presentDays || 0)} · إجازة {formatNumber(worker.leaveDays || 0)} · غائب {formatNumber(worker.absentDays || 0)} · غير متواجد {formatNumber(worker.notPresentDays ?? worker.missingDays ?? 0)} من {formatNumber(worker.periodDays || 0)}
                                                  </small>
                                                </div>
                                              ) : (
                                                <Badge tone={statusTone(worker.status)}>{worker.status}</Badge>
                                              )}
                                            </td>
                                          </tr>
                                        ))}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
                </>
              )}
            </>
          )}

          {tab === "dept" && (
            <>
              <section className="form-panel filters-panel attendance-report-head">
                <div className="filters-row">
                  <div className="attendance-report-summary">
                    <strong>{formatNumber(presentRows.length)}</strong> متواجد في{" "}
                    <strong>{formatNumber(deptSummary.length)}</strong> إدارة
                  </div>
                  <div className="filters-spacer" />
                  <Badge tone={emergencyMode === "normal" ? "info" : emergencyMode === "yellow" ? "warn" : "bad"} dot>
                    {EMERGENCY_LABELS[emergencyMode]}
                  </Badge>
                  <button type="button" className="secondary-btn" onClick={exportDeptPdf} disabled={!deptSummary.length}>
                    <FileText size={16} /> تصدير PDF
                  </button>
                  <button type="button" className="secondary-btn" onClick={exportDeptExcel} disabled={!deptSummary.length}>
                    <Download size={16} /> تصدير Excel
                  </button>
                  <button type="button" className="secondary-btn" onClick={shareDeptSummary} disabled={!deptSummary.length}>
                    <MessageCircle size={16} /> إرسال عبر واتساب
                  </button>
                </div>
                <div className="attendance-report-legend">
                  {deptCategoryOrder.map((category) => (
                    <Badge key={category} tone="info" dot>
                      {category}: {formatNumber(deptCategoryTotals[category] || 0)}
                    </Badge>
                  ))}
                  {rangePage?.rangeMode && <Badge tone="info">الفترة: {rangeLabel}</Badge>}
                </div>
                <Alert tone="info">{deptRuleText}</Alert>
              </section>

              {deptSummary.length === 0 ? (
                <EmptyState
                  title="لا يوجد متواجدون في هذا اليوم"
                  hint={rangeSourceRows.length ? "كل العمال غير متواجدين حسب التحضير الحالي" : "لا يوجد عمال ضمن نطاقك"}
                />
              ) : (
                <>
                  <div className="dash-grid">
                    <section className="form-panel">
                      <SectionTitle title="التوزيع حسب التصنيف" hint={EMERGENCY_LABELS[emergencyMode]} />
                      <DonutChart
                        data={deptCategoryOrder
                          .filter((category) => deptCategoryTotals[category])
                          .map((category) => ({
                            label: category,
                            value: deptCategoryTotals[category] || 0,
                            color: CATEGORY_COLORS[category],
                          }))}
                        centerLabel="متواجد"
                        centerValue={formatNumber(presentRows.length)}
                        size={170}
                        thickness={20}
                      />
                    </section>
                    <section className="form-panel">
                      <SectionTitle title="المتواجدون حسب الإدارة" hint="أكبر الإدارات عدداً" />
                      <BarList data={deptSummary.slice(0, 8).map((entry) => ({ label: entry.department, value: entry.total }))} />
                      <Divider label="حسب الشركة" />
                      <BarList data={companySummary.slice(0, 8).map((entry) => ({ label: entry.company, value: entry.total }))} />
                    </section>
                  </div>

                  <section className="table-card attendance-summary-card">
                    <div className="panel-title">
                      <div>
                        <h2>الملخص على مستوى الشركة</h2>
                        <span>إجمالي المتواجدين لكل شركة وتوزيعهم على التصنيفات — الإدارات التابعة عند التوسيع</span>
                      </div>
                    </div>
                    <div className="table-scroll">
                      <table className="compact-table attendance-summary-table">
                        <thead>
                          <tr>
                            <th>الشركة / الجهة</th>
                            {deptCategoryOrder.map((category) => (
                              <th key={category}>{category}</th>
                            ))}
                            <th>إجمالي المتواجدين</th>
                            <th>الإدارات</th>
                          </tr>
                        </thead>
                        <tbody>
                          {companySummary.map((entry) => {
                            const open = Boolean(companyExpanded[entry.company]);
                            return (
                              <tr key={entry.company}>
                                <td>
                                  <strong>{entry.company}</strong>
                                </td>
                                {deptCategoryOrder.map((category) => (
                                  <td key={category}>{formatNumber(entry.categories[category] || 0)}</td>
                                ))}
                                <td>
                                  <strong>{formatNumber(entry.total)}</strong>
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    className="secondary-btn small-btn"
                                    onClick={() =>
                                      setCompanyExpanded((prev) => ({ ...prev, [entry.company]: !prev[entry.company] }))
                                    }
                                    aria-expanded={open}
                                  >
                                    <ChevronDown size={14} /> {open ? "إخفاء" : "إظهار الإدارات"}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr>
                            <td>الإجمالي الكلي</td>
                            {deptCategoryOrder.map((category) => (
                              <td key={category}>
                                <strong>{formatNumber(deptCategoryTotals[category] || 0)}</strong>
                              </td>
                            ))}
                            <td>
                              <strong>{formatNumber(presentRows.length)}</strong>
                            </td>
                            <td></td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                    {companySummary
                      .filter((entry) => companyExpanded[entry.company])
                      .map((entry) => (
                        <div key={entry.company} className="attendance-company-body">
                          <div className="attendance-dept-head">
                            <span className="attendance-dept-title">
                              <Building2 size={15} />
                              <strong>{entry.company}</strong>
                              <Badge tone="info">{formatNumber(entry.departments.length)} إدارة</Badge>
                            </span>
                          </div>
                          <div className="table-scroll">
                            <table className="compact-table attendance-summary-table">
                              <thead>
                                <tr>
                                  <th>الإدارة</th>
                                  {deptCategoryOrder.map((category) => (
                                    <th key={category}>{category}</th>
                                  ))}
                                  <th>إجمالي المتواجدين</th>
                                </tr>
                              </thead>
                              <tbody>
                                {entry.departments.map((department) => (
                                  <tr key={department.department}>
                                    <td>{department.department}</td>
                                    {deptCategoryOrder.map((category) => (
                                      <td key={category}>{formatNumber(department.categories[category] || 0)}</td>
                                    ))}
                                    <td>
                                      <strong>{formatNumber(department.total)}</strong>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ))}
                  </section>

                  <section className="table-card attendance-summary-card">
                    <div className="panel-title">
                      <div>
                        <h2>الملخص على مستوى الإدارة</h2>
                        <span>عدد المتواجدين لكل إدارة وتوزيعهم على التصنيفات — الأسماء عند التوسيع</span>
                      </div>
                    </div>
                    <div className="table-scroll">
                      <table className="compact-table attendance-summary-table">
                        <thead>
                          <tr>
                            <th>الإدارة</th>
                            {deptCategoryOrder.map((category) => (
                              <th key={category}>{category}</th>
                            ))}
                            <th>إجمالي المتواجدين</th>
                            <th>الأسماء</th>
                          </tr>
                        </thead>
                        <tbody>
                          {deptSummary.map((entry) => {
                            const open = Boolean(deptExpanded[entry.department]);
                            return (
                              <tr key={entry.department}>
                                <td>
                                  <strong>{entry.department}</strong>
                                </td>
                                {deptCategoryOrder.map((category) => (
                                  <td key={category}>{formatNumber(entry.categories[category] || 0)}</td>
                                ))}
                                <td>
                                  <strong>{formatNumber(entry.total)}</strong>
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    className="secondary-btn small-btn"
                                    onClick={() =>
                                      setDeptExpanded((prev) => ({ ...prev, [entry.department]: !prev[entry.department] }))
                                    }
                                    aria-expanded={open}
                                  >
                                    <ChevronDown size={14} /> {open ? "إخفاء الأسماء" : "إظهار الأسماء"}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr>
                            <td>الإجمالي الكلي</td>
                            {deptCategoryOrder.map((category) => (
                              <td key={category}>
                                <strong>{formatNumber(deptCategoryTotals[category] || 0)}</strong>
                              </td>
                            ))}
                            <td>
                              <strong>{formatNumber(presentRows.length)}</strong>
                            </td>
                            <td></td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </section>

                  <div className="attendance-report-list">
                    {deptSummary
                      .filter((entry) => deptExpanded[entry.department])
                      .map((entry) => (
                        <section key={entry.department} className="table-card attendance-company-card">
                          <div className="attendance-company-head">
                            <span className="attendance-company-title">
                              <Briefcase size={17} />
                              <strong>{entry.department}</strong>
                              <Badge tone="good">{formatNumber(entry.total)} متواجد</Badge>
                            </span>
                            <span className="attendance-company-stats">
                              {deptCategoryOrder
                                .filter((category) => entry.categories[category])
                                .map((category) => (
                                  <span key={category} className="attendance-chip status-chip-info">
                                    {category}: <b>{formatNumber(entry.categories[category] || 0)}</b>
                                  </span>
                                ))}
                            </span>
                          </div>
                          <div className="attendance-company-body">
                            {deptCategoryOrder
                              .filter((category) => entry.workers.some((worker) => worker.category === category))
                              .map((category) => (
                                <div key={category} className="attendance-dept-block">
                                  <div className="attendance-dept-head">
                                    <span className="attendance-dept-title">
                                      <strong>{category}</strong>
                                      <Badge tone="info">
                                        {formatNumber(entry.workers.filter((worker) => worker.category === category).length)} متواجد
                                      </Badge>
                                    </span>
                                  </div>
                                  <div className="table-scroll">
                                    <table className="compact-table attendance-worker-table">
                                      <thead>
                                        <tr>
                                          <th>الاسم</th>
                                          <th>الكود</th>
                                          <th>الوردية</th>
                                          <th>وقت الإرسال</th>
                                          <th>أرسله</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {entry.workers
                                          .filter((worker) => worker.category === category)
                                          .map((worker) => (
                                            <tr key={worker.residentId} className="attendance-worker-row">
                                              <td>
                                                <strong>{worker.name || "—"}</strong>
                                                {worker.jobTitle && <small className="block-note">{worker.jobTitle}</small>}
                                              </td>
                                              <td dir="ltr">{worker.employeeCode || worker.cardNumber || "—"}</td>
                                              <td>{worker.shift || batchShift || "—"}</td>
                                              <td>
                                                {worker.markedAt ? (
                                                  formatDateTime(worker.markedAt)
                                                ) : (
                                                  <span className="muted">افتراضي (لم يُرسل بعد)</span>
                                                )}
                                              </td>
                                              <td>{worker.markedBy || worker.markedByUsername || "—"}</td>
                                            </tr>
                                          ))}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              ))}
                          </div>
                        </section>
                      ))}
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
