import { downloadTable, printTableReport } from "./export";
import { formatDate, formatDateTime, requestTypeLabel, stageLabel, todayISO } from "./format";
import type { ContractorRequest, HousingRequest } from "./types";

export type ExportKind = "excel" | "pdf";

/* ---------------------------------------------------------------------------
   تصدير طلبات المتعهدين وطلبات السكن — نفس الأعمدة في كل التبويبات وفي
   بوابة المتعهد، مع كل الصفوف التي جلبتها القائمة (بغض النظر عن الصفحات).
   يعمل على الويب وفي تطبيق الجوال: إكسل يُفتح ببرنامج جداول، وPDF يُطبع
   أو يُحفظ من نافذة الطباعة في أندرويد.
   --------------------------------------------------------------------------- */

export const CONTRACTOR_REQUEST_HEADERS = [
  "رقم الطلب",
  "العامل",
  "رقم البطاقة",
  "المسمى",
  "نوع الطلب",
  "المرحلة",
  "المتعهد",
  "الإدارة",
  "العمر",
  "تاريخ الميلاد",
  "مكان الميلاد",
  "كود مراقب الزوار",
  "كود مراقب السكن",
  "السرير",
  "الغرفة",
  "سبب الطلب",
  "ملاحظات المراجعة",
  "أنشئ بواسطة",
  "تاريخ الإنشاء",
  "آخر مراجعة",
  "رقم النموذج",
];

export function contractorRequestRow(request: ContractorRequest): Array<string | number> {
  const bed = [request.bedLabel, request.roomName].filter(Boolean).join(" · ");
  return [
    request.id || "",
    request.workerName || "",
    request.workerCardNumber || "",
    request.jobTitle || "",
    request.typeLabel || requestTypeLabel(request.requestType),
    request.stageLabel || stageLabel(request.stage),
    request.contractorName || request.contractor?.name || "",
    request.contractor?.department || "",
    request.workerAge ?? "",
    request.workerBirthDate ? formatDate(request.workerBirthDate) : "",
    request.workerBirthPlace || "",
    request.employeeCode || "",
    request.housingCode || "",
    bed,
    request.roomName || "",
    request.reason || "",
    request.reviewNotes || "",
    request.submittedBy || "",
    formatDateTime(request.createdAt),
    request.reviewedAt ? formatDateTime(request.reviewedAt) : "",
    request.formNo || "",
  ];
}

export function exportContractorRequests(
  requests: ContractorRequest[],
  kind: ExportKind,
  options: { title: string; filter: string; prefix: string },
): number {
  const rows = requests.map(contractorRequestRow);
  const meta = [`التصفية: ${options.filter}`, `عدد الطلبات: ${requests.length}`, `تاريخ التصدير: ${formatDate(todayISO())}`];
  const filename = `${options.prefix}-${todayISO()}.${kind === "excel" ? "xls" : "pdf"}`;
  if (kind === "excel") {
    downloadTable("طلبات المتعهدين", filename, CONTRACTOR_REQUEST_HEADERS, rows, options.title);
  } else {
    printTableReport(options.title, meta, CONTRACTOR_REQUEST_HEADERS, rows);
  }
  return rows.length;
}

export const HOUSING_REQUEST_HEADERS = [
  "رقم الطلب",
  "نوع الطلب",
  "الساكن",
  "كود الساكن",
  "التفاصيل",
  "الأولوية",
  "الحالة",
  "أنشئ بواسطة",
  "تاريخ الإنشاء",
  "آخر مراجعة",
  "راجع بواسطة",
  "ملاحظات المراجعة",
];

export function housingRequestRow(request: HousingRequest): Array<string | number> {
  return [
    request.id || "",
    request.requestType || "",
    request.residentName || "",
    request.employeeCode || "",
    request.details || "",
    request.priority || "عادي",
    request.status || "",
    request.createdBy || "",
    formatDateTime(request.createdAt),
    request.reviewedAt ? formatDateTime(request.reviewedAt) : "",
    request.reviewedBy || "",
    request.reviewNotes || "",
  ];
}

export function exportHousingRequests(
  requests: HousingRequest[],
  kind: ExportKind,
  options: { title: string; filter: string; prefix: string },
): number {
  const rows = requests.map(housingRequestRow);
  const meta = [`التصفية: ${options.filter}`, `عدد الطلبات: ${requests.length}`, `تاريخ التصدير: ${formatDate(todayISO())}`];
  const filename = `${options.prefix}-${todayISO()}.${kind === "excel" ? "xls" : "pdf"}`;
  if (kind === "excel") {
    downloadTable("طلبات السكن", filename, HOUSING_REQUEST_HEADERS, rows, options.title);
  } else {
    printTableReport(options.title, meta, HOUSING_REQUEST_HEADERS, rows);
  }
  return rows.length;
}
