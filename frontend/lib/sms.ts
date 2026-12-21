import { getCachedSnapshot, uuid } from "./offlineStore";
import type { Bootstrap, ContractorRequest, User } from "./types";

/* ---------------------------------------------------------------------------
   رسائل SMS تُرسل من جهاز المستخدم نفسه عبر شريحة يختارها (Android SmsManager).
   - لا يعمل الإرسال إلا داخل تطبيق الجوال وبعد منح إذن الرسائل النصية.
   - الرسائل التي تعذر إرسالها تُحفظ في طابور محلي وتُعاد عند توفر الإذن.
   - في المتصفح تُظهر الدوال "غير متاح" بهدوء دون أي أثر.
   --------------------------------------------------------------------------- */

export type SimInfo = {
  subscriptionId: number;
  slotIndex: number;
  carrierName: string;
  displayName: string;
};

export type SmsPermission = { send: boolean; phone: boolean };

type HousingBridge = {
  smsSupported?: () => boolean;
  smsPermission?: () => string;
  requestSmsPermission?: () => void;
  listSims?: () => string;
  sendSms?: (subscriptionId: number, phone: string, message: string, callbackId: string) => void;
};

function bridge(): HousingBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as { HousingApp?: HousingBridge }).HousingApp;
  return candidate ?? null;
}

export function smsSupported(): boolean {
  try {
    return bridge()?.smsSupported?.() === true;
  } catch {
    return false;
  }
}

export function smsPermission(): SmsPermission {
  try {
    const parsed = JSON.parse(bridge()?.smsPermission?.() || "{}") as Partial<SmsPermission>;
    return { send: parsed.send === true, phone: parsed.phone === true };
  } catch {
    return { send: false, phone: false };
  }
}

/** يطلب إذن الرسائل النصية ويعيد النتيجة بعد رد المستخدم. */
export function requestSmsPermission(): Promise<SmsPermission> {
  const current = bridge();
  if (!current?.requestSmsPermission) return Promise.resolve(smsPermission());
  return new Promise((resolve) => {
    const target = window as unknown as {
      __housingSmsPermission?: (send: boolean, phone: boolean) => void;
    };
    const timer = window.setTimeout(() => {
      delete target.__housingSmsPermission;
      resolve(smsPermission());
    }, 60000);
    target.__housingSmsPermission = (send: boolean, phone: boolean) => {
      window.clearTimeout(timer);
      delete target.__housingSmsPermission;
      resolve({ send, phone });
    };
    current.requestSmsPermission!();
  });
}

/** الشرائح النشطة على الجهاز (تتطلب إذن قراءة حالة الهاتف لتظهر الأسماء). */
export function listSims(): SimInfo[] {
  try {
    const parsed = JSON.parse(bridge()?.listSims?.() || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.subscriptionId === "number")
      .map((item) => ({
        subscriptionId: Number(item.subscriptionId),
        slotIndex: Number(item.slotIndex ?? 0),
        carrierName: String(item.carrierName || ""),
        displayName: String(item.displayName || ""),
      }));
  } catch {
    return [];
  }
}

/* ----------------------------- إرسال الرسالة ----------------------------- */

const pendingSms = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
let dispatcherReady = false;

function ensureDispatcher() {
  if (dispatcherReady || typeof window === "undefined") return;
  dispatcherReady = true;
  const target = window as unknown as {
    __housingSmsResult?: (id: string, ok: boolean, error: string) => void;
  };
  target.__housingSmsResult = (id: string, ok: boolean, error: string) => {
    const entry = pendingSms.get(id);
    if (!entry) return;
    pendingSms.delete(id);
    if (ok) entry.resolve();
    else entry.reject(new Error(error || "فشل إرسال الرسالة النصية"));
  };
}

export function sendSms(subscriptionId: number, phone: string, message: string): Promise<void> {
  ensureDispatcher();
  const current = bridge();
  if (!current?.sendSms) {
    return Promise.reject(new Error("إرسال الرسائل النصية غير متاح على هذا الجهاز"));
  }
  return new Promise((resolve, reject) => {
    const id = uuid();
    const timer = window.setTimeout(() => {
      pendingSms.delete(id);
      reject(new Error("انتهت مهلة إرسال الرسالة النصية"));
    }, 120000);
    pendingSms.set(id, {
      resolve: () => {
        window.clearTimeout(timer);
        resolve();
      },
      reject: (error: Error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    });
    try {
      current.sendSms!(subscriptionId, phone, message, id);
    } catch (error) {
      window.clearTimeout(timer);
      pendingSms.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/* ----------------------------- اختيار الشريحة ----------------------------- */

const KEY_SIM = "hs_sms_sim";

export type SimChoice = { subscriptionId: number; slotIndex: number; label: string };

export function selectedSim(): SimChoice | null {
  if (typeof window === "undefined") return null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY_SIM) || "null") as SimChoice | null;
    if (parsed && typeof parsed.subscriptionId === "number") return parsed;
  } catch {
    /* تجاهل */
  }
  return null;
}

export function saveSelectedSim(choice: SimChoice | null) {
  if (typeof window === "undefined") return;
  if (!choice) window.localStorage.removeItem(KEY_SIM);
  else window.localStorage.setItem(KEY_SIM, JSON.stringify(choice));
}

/* ------------------------------ طابور الإرسال ----------------------------- */

const KEY_QUEUE = "hs_sms_queue";
const MAX_QUEUE = 100;

export type QueuedSms = {
  id: string;
  phone: string;
  message: string;
  createdAt: string;
  attempts: number;
};

export function smsQueue(): QueuedSms[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY_QUEUE) || "[]");
    return Array.isArray(parsed) ? (parsed as QueuedSms[]) : [];
  } catch {
    return [];
  }
}

function saveQueue(list: QueuedSms[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(KEY_QUEUE, JSON.stringify(list.slice(0, MAX_QUEUE)));
  } catch {
    /* التخزين ممتلئ */
  }
}

/** يضيف رسالة للطابور؛ يعيد false إذا كان الطابور ممتلئاً أو مكرراً. */
export function enqueueSms(phone: string, message: string): boolean {
  const list = smsQueue();
  if (list.some((item) => item.phone === phone && item.message === message)) return true;
  if (list.length >= MAX_QUEUE) return false;
  list.push({ id: uuid(), phone, message, createdAt: new Date().toISOString(), attempts: 0 });
  saveQueue(list);
  return true;
}

/** يرسل ما في الطابور عند توفر الإذن؛ يعيد عدد ما أُرسل. */
export async function flushSmsQueue(): Promise<number> {
  if (!smsSupported() || !smsPermission().send) return 0;
  const subscriptionId = selectedSim()?.subscriptionId ?? -1;
  let sent = 0;
  const list = smsQueue();
  while (list.length) {
    const item = list[0];
    try {
      await sendSms(subscriptionId, item.phone, item.message);
      list.shift();
      saveQueue(list);
      sent += 1;
    } catch {
      item.attempts = (Number(item.attempts) || 0) + 1;
      saveQueue(list);
      break;
    }
  }
  return sent;
}

/* ------------------------------ تحديد المستلمين ---------------------------- */

const STAGE_PERMISSION: Record<string, string> = {
  department: "requests.department",
  security: "requests.security",
  visitor: "requests.visitor",
};

const STAGE_LABEL: Record<string, string> = {
  department: "مدير الإدارة",
  security: "مشرف الأمن",
  visitor: "مراقب الزوار",
  housing: "مراقب السكن",
  done: "مكتمل",
  rejected: "مرفوض",
};

function normalizeText(value: unknown): string {
  return String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** يطبّع رقم الهاتف ويستخدمه فقط إن كان رقماً معقولاً. */
export function normalizePhone(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  let phone = raw.replace(/[\s\-().]/g, "");
  if (phone.startsWith("00")) phone = "+" + phone.slice(2);
  if (!/^\+?\d{6,15}$/.test(phone)) return "";
  return phone;
}

function permissionsOf(user: User): string[] {
  return Array.isArray(user.permissions) ? user.permissions : [];
}

function contractorHousingKind(request: ContractorRequest, bootstrap: Bootstrap): "internal" | "external" | null {
  const contractorId = request.contractor?.id ?? (request as unknown as { contractorId?: string }).contractorId;
  const contractor = (bootstrap.contractors || []).find((item) => String(item.id) === String(contractorId));
  const kinds = new Set<string>();
  for (const buildingId of contractor?.buildingIds || []) {
    const building = (bootstrap.buildings || []).find((item) => String(item.id) === String(buildingId));
    kinds.add(building?.housingType === "external" ? "external" : "internal");
  }
  return kinds.size === 1 ? (Array.from(kinds)[0] as "internal" | "external") : null;
}

/** المستخدمون المعنيون باعتماد الطلب في مرحلته الحالية (ممن لديهم رقم هاتف). */
export function stageRecipients(request: ContractorRequest, bootstrap: Bootstrap): User[] {
  const stage = String(request.stage || "");
  const users = (bootstrap.users || []).filter(
    (user) => user.isActive !== false && normalizePhone(user.phone),
  );
  if (stage === "department") {
    const department = normalizeText(request.contractor?.department);
    return users.filter(
      (user) =>
        permissionsOf(user).includes("requests.department") &&
        (!department || normalizeText(user.department) === department),
    );
  }
  if (stage === "housing") {
    const kind = contractorHousingKind(request, bootstrap);
    const permission = kind ? `requests.housing_${kind}` : "";
    return users.filter((user) => {
      const perms = permissionsOf(user);
      if (permission) return perms.includes(permission);
      return perms.includes("requests.housing_internal") || perms.includes("requests.housing_external");
    });
  }
  const permission = STAGE_PERMISSION[stage];
  return permission ? users.filter((user) => permissionsOf(user).includes(permission)) : [];
}

/** حسابات المتعهد المرتبطة بالطلب (ممن لديهم رقم هاتف). */
export function contractorRecipients(request: ContractorRequest, bootstrap: Bootstrap): User[] {
  const contractorId = request.contractor?.id ?? (request as unknown as { contractorId?: string }).contractorId;
  return (bootstrap.users || []).filter(
    (user) =>
      user.isActive !== false &&
      normalizePhone(user.phone) &&
      String(user.contractorId || "") === String(contractorId),
  );
}

/* -------------------------------- نصوص الرسائل ---------------------------- */

const DEFAULT_TEMPLATES: Record<"stage" | "done" | "rejected", string> = {
  stage:
    "الأخ {stageLabel}، يرجى اعتماد {requestType} للعامل {workerName}{workerCodePart}، عدد الأسرّة المتاحة {freeBeds} سرير، إجمالي عدد العمال {totalWorkers} عامل.",
  done:
    "تم اكتمال طلبك للعامل {workerName}. عدد الأسرّة المتاحة لديك {freeBeds} سرير، وإجمالي عمالك {totalWorkers} عامل.",
  rejected: "تم رفض طلب العامل {workerName} في مرحلة {stageLabel}. السبب: {reason}",
};

/** يستبدل {المتغيرات} في قالب الرسالة؛ يترك أي متغير غير معروف كما هو ليظهر الخطأ للمدير. */
export function renderTemplate(template: string, vars: Record<string, string | number>): string {
  return String(template || "").replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
  );
}

function templateFor(bootstrap: Bootstrap, kind: "stage" | "done" | "rejected"): string {
  const value = bootstrap.settings?.smsTemplates?.[kind];
  return typeof value === "string" && value.trim() ? value : DEFAULT_TEMPLATES[kind];
}

function contractorStatsFor(request: ContractorRequest, bootstrap: Bootstrap) {
  const contractorId =
    request.contractor?.id ?? (request as unknown as { contractorId?: string }).contractorId;
  const fromList = (bootstrap.contractors || []).find(
    (item) => String(item.id) === String(contractorId),
  );
  const portalContractor = bootstrap.contractorPortal?.contractor;
  const contractor =
    fromList ||
    (portalContractor && String(portalContractor.id) === String(contractorId)
      ? portalContractor
      : undefined);
  const stats = contractor?.stats;
  return {
    capacity: Number(stats?.capacity ?? 0),
    freeBeds: Number(stats?.freeQuota ?? 0),
    totalWorkers: Number(stats?.workerCount ?? 0),
    physicalBeds: Number(stats?.physicalBeds ?? 0),
    freePhysicalBeds: Number(stats?.freePhysicalBeds ?? 0),
  };
}

function messageVars(
  request: ContractorRequest,
  bootstrap: Bootstrap,
): Record<string, string | number> {
  const workerName = String(request.workerName || "").trim();
  const parts = workerName.split(/\s+/).filter(Boolean);
  const workerCode = String(request.employeeCode || request.workerCardNumber || "").trim();
  return {
    workerName,
    workerFirst: parts[0] || "",
    workerLast: parts.length > 1 ? parts[parts.length - 1] : "",
    workerCode,
    workerCodePart: workerCode ? `، رقم كوده ${workerCode}` : "",
    requestType: request.requestType === "remove_worker" ? "استبعاد عامل" : "إضافة عامل",
    stage: String(request.stage || ""),
    stageLabel: STAGE_LABEL[request.stage] || String(request.stage || ""),
    contractor: request.contractor?.name || request.contractorName || "",
    department: request.contractor?.department || "",
    requestId: String(request.id || ""),
    formNo: String(request.formNo || ""),
    reason: String(request.reviewNotes || ""),
    bedLabel: String(request.bedLabel || ""),
    ...contractorStatsFor(request, bootstrap),
  };
}

/** نص الرسالة للمرحلة/الاكتمال/الرفض حسب قالب مدير النظام. */
export function smsMessage(
  request: ContractorRequest,
  bootstrap: Bootstrap,
  kind: "stage" | "done" | "rejected",
): string {
  return renderTemplate(templateFor(bootstrap, kind), messageVars(request, bootstrap));
}

/* ------------------------------- منع التكرار ------------------------------ */

const KEY_SENT = "hs_sms_sent";
const SENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function sentMap(): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY_SENT) || "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

function alreadySent(key: string): boolean {
  const at = sentMap()[key];
  return typeof at === "number" && Date.now() - at < SENT_TTL_MS;
}

function markSent(keys: string[]) {
  if (typeof window === "undefined" || !keys.length) return;
  const map = sentMap();
  const now = Date.now();
  for (const key of keys) map[key] = now;
  const compact = Object.entries(map)
    .filter(([, at]) => now - Number(at) < SENT_TTL_MS)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 500);
  try {
    window.localStorage.setItem(KEY_SENT, JSON.stringify(Object.fromEntries(compact)));
  } catch {
    /* تجاهل */
  }
}

/* -------------------------------- نقطة الدخول ----------------------------- */

export type RequestSmsEvent = "created" | "approved" | "rejected";

/**
 * يرسل SMS (أو يضعه في الطابور) عند انتقال طلب متعهد:
 * - created: للمعتمدين في المرحلة الأولى.
 * - approved: للمعتمدين في المرحلة التالية، أو للمتعهد عند الاكتمال.
 * - rejected: للمتعهد مع سبب الرفض.
 */
export async function notifyRequestSms(request: ContractorRequest, event: RequestSmsEvent): Promise<void> {
  if (!request || !request.id || !request.stage) return;
  if (!smsSupported()) return;
  const bootstrap = getCachedSnapshot()?.bootstrap;
  if (!bootstrap) return;

  const targets: Array<{ user: User; message: string; tag: string }> = [];
  if (event === "rejected") {
    const message = smsMessage(request, bootstrap, "rejected");
    for (const user of contractorRecipients(request, bootstrap)) {
      targets.push({ user, message, tag: "rejected" });
    }
  } else if (event === "approved" && request.stage === "done") {
    const message = smsMessage(request, bootstrap, "done");
    for (const user of contractorRecipients(request, bootstrap)) {
      targets.push({ user, message, tag: "done" });
    }
  } else {
    const message = smsMessage(request, bootstrap, "stage");
    for (const user of stageRecipients(request, bootstrap)) {
      targets.push({ user, message, tag: String(request.stage) });
    }
    // جهاز المتعهد لا يحمل قائمة المستخدمين؛ يستخدم جهات الاتصال المرسلة مع بوابته.
    if (!targets.length && event === "created") {
      for (const contact of bootstrap.smsContacts || []) {
        targets.push({
          user: { id: contact.id, name: contact.name, phone: contact.phone } as unknown as User,
          message,
          tag: "created",
        });
      }
    }
  }
  if (!targets.length) return;

  const subscriptionId = selectedSim()?.subscriptionId ?? -1;
  const canSend = smsPermission().send;
  for (const target of targets) {
    const key = `${request.id}|${target.tag}|${target.user.id}`;
    if (alreadySent(key)) continue;
    const phone = normalizePhone(target.user.phone);
    if (!phone) continue;
    if (!canSend) {
      if (enqueueSms(phone, target.message)) markSent([key]);
      continue;
    }
    try {
      await sendSms(subscriptionId, phone, target.message);
      markSent([key]);
    } catch {
      if (enqueueSms(phone, target.message)) markSent([key]);
    }
  }
}
