"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Download,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCog,
  UsersRound,
} from "lucide-react";
import {
  adminPermissions,
  createRole,
  createUser,
  deleteRole,
  deleteUser,
  fetchTextFile,
  resetUserPassword,
  updateRole,
  updateUser,
  usersCsvPath,
} from "@/lib/api";
import { downloadCsv } from "@/lib/export";
import { formatNumber, timeAgo, todayISO } from "@/lib/format";
import { can, roleLabel } from "@/lib/permissions";
import { useApp } from "@/lib/store";
import type { Role, User } from "@/lib/types";
import {
  Alert,
  Badge,
  Divider,
  EmptyState,
  ErrorNote,
  Field,
  Loader,
  Modal,
  MultiSelect,
  PageHead,
  SearchInput,
  Select,
  StatCard,
  Tabs,
  TextInput,
} from "@/components/ui";

type TabId = "users" | "roles";

const ROLE_PERMISSION_GROUPS: Record<string, string> = {
  dashboard: "لوحة المعلومات",
  residents: "السكان",
  housing: "السكن",
  operations: "المتابعة",
  requests: "الطلبات",
  contractors: "المتعهدون",
  attendance: "التحضير",
  reports: "التقارير",
  admin: "الإدارة",
  audit: "سجل العمليات",
};

const EMPTY_USER = {
  name: "",
  username: "",
  password: "",
  roleId: "r_housing",
  phone: "",
  contractorId: "",
  companyName: "",
  companyNames: [] as string[],
  department: "",
  departments: [] as string[],
  housingType: "",
  isActive: true,
  mustChangePassword: false,
};

const HOUSING_TYPE_OPTIONS = [
  { value: "internal", label: "السكن الداخلي" },
  { value: "external", label: "السكن الخارجي (سكن المقاولين)" },
];

/* إدارات المتعهدين — مطابقة لـ CONTRACTOR_DEPARTMENTS في الخادم */
const DEPARTMENT_OPTIONS = [
  { value: "إدارة الشؤون", label: "إدارة الشؤون" },
  { value: "إدارة التخطيط", label: "إدارة التخطيط" },
  { value: "إدارة التعبئة", label: "إدارة التعبئة" },
  { value: "إدارة الصيانة", label: "إدارة الصيانة" },
];

/** مفتاح مطابقة الإدارة (نفس منطق الخادم): يتجاهل الهمزات والتاء المربوطة وبادئة «إدارة». */
function departmentKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ـ/g, "")
    .replace(/\s+/g, " ")
    .replace(/^(اداره|الاداره|الادارة)\s+/, "");
}

export default function UsersPage() {
  const { data, user, offline, reload } = useApp();
  const canUsers = can(user, "admin.users");

  const tabs = useMemo<Array<{ id: TabId; label: string }>>(
    () => (canUsers ? [{ id: "users", label: "المستخدمون" }, { id: "roles", label: "الأدوار والصلاحيات" }] : []),
    [canUsers],
  );

  const [tab, setTab] = useState<TabId>(tabs[0]?.id || "users");
  const [highlight, setHighlight] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  /* ------------------------------- المستخدمون ------------------------------ */
  const [userQuery, setUserQuery] = useState("");
  const [userFormOpen, setUserFormOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [userDraft, setUserDraft] = useState({ ...EMPTY_USER });
  const [userFormError, setUserFormError] = useState("");

  const [resetTarget, setResetTarget] = useState<User | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetError, setResetError] = useState("");

  /* --------------------------------- الأدوار -------------------------------- */
  const [roleFormOpen, setRoleFormOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<Role | null>(null);
  const [roleDraft, setRoleDraft] = useState({ name: "", description: "", permissionIds: [] as string[] });
  const [roleFormError, setRoleFormError] = useState("");
  const [permissions, setPermissions] = useState<Array<{ id: string; label: string }>>([]);

  const roleOptions = useMemo(
    () => (data?.roles || []).map((role) => ({ value: role.id, label: role.name })),
    [data],
  );
  const contractorOptions = useMemo(
    () => (data?.contractors || []).map((contractor) => ({ value: contractor.id, label: contractor.name })),
    [data],
  );
  const contractorDepartments = useMemo(() => {
    const map = new Map<string, string>();
    for (const contractor of data?.contractors || []) {
      map.set(contractor.id, (contractor.department || "").trim());
    }
    return map;
  }, [data]);
  const contractorsByDepartment = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const contractor of data?.contractors || []) {
      const department = (contractor.department || "").trim();
      if (!department) continue;
      const list = map.get(department) || [];
      list.push(contractor.name);
      map.set(department, list);
    }
    return map;
  }, [data]);
  const departmentOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const option of DEPARTMENT_OPTIONS) seen.set(option.value, option.label);
    for (const contractor of data?.contractors || []) {
      const name = (contractor.department || "").trim();
      if (name && !seen.has(name)) seen.set(name, name);
    }
    for (const account of data?.users || []) {
      const name = (account.department || "").trim();
      if (name && !seen.has(name)) seen.set(name, name);
    }
    return Array.from(seen, ([value, label]) => ({ value, label }));
  }, [data]);
  const companyOptions = useMemo(() => {
    const contractorNames = new Set((data?.contractors || []).map((contractor) => (contractor.name || "").trim()));
    const seen = new Map<string, string>();
    for (const resident of data?.residents || []) {
      if (resident.contractorId) continue;
      const name = (resident.company || "").trim();
      if (!name || name === "زائر" || name === "غير محدد" || contractorNames.has(name)) continue;
      if (!seen.has(name)) seen.set(name, name);
    }
    for (const account of data?.users || []) {
      const names = [...(account.companyNames || []), account.companyName || ""];
      for (const rawName of names) {
        const name = rawName.trim();
        if (name && !seen.has(name)) seen.set(name, name);
      }
    }
    return Array.from(seen, ([value, label]) => ({ value, label }));
  }, [data]);
  /** إدارات كل شركة: تُجمع الإدارات المكررة باختلاف رسم الحروف (ة/ه، أ/ا...). */
  const departmentsByCompany = useMemo(() => {
    const map = new Map<string, Map<string, { label: string; count: number }>>();
    for (const resident of data?.residents || []) {
      if (resident.contractorId) continue;
      const company = (resident.company || "").trim();
      const raw = (resident.department || "").trim();
      if (!company || !raw) continue;
      const groups = map.get(company) || new Map<string, { label: string; count: number }>();
      const key = departmentKey(raw);
      if (!key) continue;
      const current = groups.get(key);
      if (current) current.count += 1;
      else groups.set(key, { label: raw, count: 1 });
      map.set(company, groups);
    }
    return map;
  }, [data]);
  const attendanceDepartmentOptions = useMemo(() => {
    const merged = new Map<string, { label: string; count: number }>();
    for (const company of userDraft.companyNames) {
      const groups = departmentsByCompany.get(company.trim());
      if (!groups) continue;
      for (const [key, item] of groups) {
        const existing = merged.get(key);
        if (existing) existing.count += item.count;
        else merged.set(key, { ...item });
      }
    }
    const options = Array.from(merged.values())
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "ar"))
      .map((item) => ({ value: item.label, label: item.label }));
    for (const selected of userDraft.departments) {
      if (selected && !options.some((option) => option.value === selected)) {
        options.push({ value: selected, label: selected });
      }
    }
    return options;
  }, [departmentsByCompany, userDraft.companyNames, userDraft.departments]);
  const departmentSelectOptions = useMemo(() => {
    if (userDraft.roleId === "r_dept_attendance") return attendanceDepartmentOptions;
    const current = userDraft.department.trim();
    if (current && !departmentOptions.some((option) => option.value === current)) {
      return [...departmentOptions, { value: current, label: current }];
    }
    return departmentOptions;
  }, [userDraft.roleId, userDraft.department, attendanceDepartmentOptions, departmentOptions]);
  const userCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const account of data?.users || []) {
      const key = account.roleId || "";
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [data]);

  const filteredUsers = useMemo(() => {
    const needle = userQuery.trim().toLowerCase();
    return (data?.users || []).filter((account) => {
      if (!needle) return true;
      return [account.name, account.username, account.phone, account.roleName, account.contractorName, account.department, account.companyName]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [data, userQuery]);

  const permissionGroups = useMemo(() => {
    const map = new Map<string, Array<{ id: string; label: string }>>();
    for (const permission of permissions) {
      const prefix = permission.id.split(".")[0];
      const list = map.get(prefix) || [];
      list.push(permission);
      map.set(prefix, list);
    }
    return Array.from(map.entries());
  }, [permissions]);

  useEffect(() => {
    if (!tabs.length) return;
    if (!tabs.some((item) => item.id === tab)) setTab(tabs[0].id);
  }, [tabs, tab]);

  // فتح تبويب أو مستخدم محدد من رابط خارجي (مثل البحث الشامل أو اختصارات الإعدادات).
  useEffect(() => {
    if (!tabs.length) return;
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("tab");
    if (wanted && tabs.some((item) => item.id === wanted)) setTab(wanted as TabId);
    const id = params.get("highlight");
    if (id) setHighlight(id);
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
    if (!canUsers) return;
    adminPermissions()
      .then((res) => setPermissions(res.items))
      .catch(() => setPermissions(data?.permissions || []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canUsers]);

  function notify(message: string) {
    setNotice(message);
    setError("");
    window.setTimeout(() => setNotice(""), 5000);
  }

  function fail(err: unknown) {
    setError(err instanceof Error ? err.message : "تعذر تنفيذ الإجراء");
  }

  /* -------------------------------- المستخدمون ------------------------------ */

  function openCreateUser() {
    setEditingUser(null);
    setUserDraft({ ...EMPTY_USER, roleId: roleOptions[0]?.value || "r_housing" });
    setUserFormError("");
    setUserFormOpen(true);
  }

  function openEditUser(account: User) {
    setEditingUser(account);
    setUserDraft({
      name: account.name || "",
      username: account.username || "",
      password: "",
      roleId: account.roleId || roleOptions[0]?.value || "r_housing",
      phone: account.phone || "",
      contractorId: account.contractorId || "",
      companyName: account.companyName || "",
      companyNames: account.companyNames?.length
        ? [...account.companyNames]
        : account.companyName
          ? [account.companyName]
          : [],
      department: account.department || contractorDepartments.get(account.contractorId || "") || "",
      departments: account.departments?.length
        ? [...account.departments]
        : account.department
          ? [account.department]
          : contractorDepartments.get(account.contractorId || "")
            ? [contractorDepartments.get(account.contractorId || "") as string]
            : [],
      housingType: account.housingType || "",
      isActive: account.isActive !== false,
      mustChangePassword: !!account.mustChangePassword,
    });
    setUserFormError("");
    setUserFormOpen(true);
  }

  async function saveUser() {
    if (!userDraft.name.trim()) return setUserFormError("الاسم مطلوب");
    if (!userDraft.username.trim()) return setUserFormError("اسم المستخدم مطلوب");
    if (!editingUser && userDraft.password.length < 6) return setUserFormError("كلمة المرور 6 أحرف على الأقل");
    if (editingUser && userDraft.password && userDraft.password.length < 6) return setUserFormError("كلمة المرور 6 أحرف على الأقل");
    if (userDraft.roleId === "r_contractor" && !userDraft.contractorId) return setUserFormError("اربط حساب المتعهد بمتعهد");
    if (userDraft.roleId === "r_dept_manager" && !userDraft.department) return setUserFormError("اختر إدارة مدير الإدارة");
    if (userDraft.roleId === "r_dept_attendance" && !userDraft.companyNames.length) {
      return setUserFormError("يرجى تحديد شركة واحدة على الأقل لمسؤول تحضير الإدارة");
    }
    if (userDraft.roleId === "r_dept_attendance" && !userDraft.departments.length) {
      return setUserFormError("يرجى تحديد الإدارة لمسؤول تحضير الإدارة");
    }
    if (userDraft.roleId === "r_housing" && userDraft.housingType !== "internal" && userDraft.housingType !== "external") {
      return setUserFormError("حدد نوع السكن لمراقب السكن — داخلي أو خارجي");
    }
    setBusy(true);
    setUserFormError("");
    try {
      const payload: Record<string, unknown> = {
        name: userDraft.name.trim(),
        username: userDraft.username.trim(),
        roleId: userDraft.roleId,
        phone: userDraft.phone.trim(),
        isActive: userDraft.isActive,
        mustChangePassword: userDraft.mustChangePassword,
        contractorId: userDraft.roleId === "r_contractor" ? userDraft.contractorId : null,
        department: userDraft.roleId === "r_dept_attendance"
          ? userDraft.departments[0] || ""
          : userDraft.department.trim(),
        housingType: userDraft.roleId === "r_housing" ? userDraft.housingType : null,
      };
      if (userDraft.roleId === "r_dept_attendance") {
        payload.companyNames = userDraft.companyNames;
        payload.companyName = userDraft.companyNames[0] || "";
        payload.departments = userDraft.departments;
      }
      if (userDraft.password) payload.password = userDraft.password;
      if (editingUser) await updateUser(editingUser.id, payload);
      else await createUser(payload);
      setUserFormOpen(false);
      await reload();
      notify(editingUser ? "تم تحديث بيانات المستخدم" : "تم إنشاء المستخدم");
    } catch (err) {
      setUserFormError(err instanceof Error ? err.message : "تعذر حفظ المستخدم");
    } finally {
      setBusy(false);
    }
  }

  async function removeUser(account: User) {
    if (!window.confirm(`حذف المستخدم ${account.username}؟ لا يمكن التراجع.`)) return;
    setBusy(true);
    try {
      await deleteUser(account.id);
      await reload();
      notify("تم حذف المستخدم");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function saveReset() {
    if (!resetTarget) return;
    if (resetPassword.length < 6) return setResetError("كلمة المرور 6 أحرف على الأقل");
    setBusy(true);
    setResetError("");
    try {
      await resetUserPassword(resetTarget.id, resetPassword);
      setResetTarget(null);
      setResetPassword("");
      await reload();
      notify("تم إعادة تعيين كلمة المرور");
    } catch (err) {
      setResetError(err instanceof Error ? err.message : "تعذر إعادة التعيين");
    } finally {
      setBusy(false);
    }
  }

  async function exportUsers() {
    setBusy(true);
    try {
      const file = await fetchTextFile(usersCsvPath());
      downloadCsv(`users-${todayISO()}.csv`, file.content);
      notify("تم تصدير المستخدمين");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  /* --------------------------------- الأدوار -------------------------------- */

  function openCreateRole() {
    setEditingRole(null);
    setRoleDraft({ name: "", description: "", permissionIds: [] });
    setRoleFormError("");
    setRoleFormOpen(true);
  }

  function openEditRole(role: Role) {
    setEditingRole(role);
    setRoleDraft({ name: role.name, description: role.description || "", permissionIds: role.permissionIds || [] });
    setRoleFormError("");
    setRoleFormOpen(true);
  }

  async function saveRole() {
    if (!roleDraft.name.trim()) return setRoleFormError("اسم الدور مطلوب");
    if (!roleDraft.permissionIds.length) return setRoleFormError("اختر صلاحية واحدة على الأقل");
    setBusy(true);
    setRoleFormError("");
    try {
      const payload = {
        name: roleDraft.name.trim(),
        description: roleDraft.description.trim(),
        permissionIds: roleDraft.permissionIds,
      };
      if (editingRole) await updateRole(editingRole.id, payload);
      else await createRole(payload);
      setRoleFormOpen(false);
      await reload();
      notify(editingRole ? "تم تحديث الدور" : "تم إنشاء الدور");
    } catch (err) {
      setRoleFormError(err instanceof Error ? err.message : "تعذر حفظ الدور");
    } finally {
      setBusy(false);
    }
  }

  async function removeRole(role: Role) {
    if (!window.confirm(`حذف الدور ${role.name}؟`)) return;
    setBusy(true);
    try {
      await deleteRole(role.id);
      await reload();
      notify("تم حذف الدور");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <Loader label="جارٍ تحميل المستخدمين..." />;

  if (!tabs.length) {
    return (
      <>
        <PageHead eyebrow="المستخدمون" title="غير مصرّح" />
        <Alert tone="warning">لا تملك صلاحية إدارة المستخدمين.</Alert>
      </>
    );
  }

  return (
    <>
      <PageHead
        eyebrow="المستخدمون"
        title="المستخدمون والأدوار"
        subtitle={`${formatNumber((data.users || []).length)} مستخدم · ${formatNumber((data.roles || []).length)} دور · ${formatNumber((data.users || []).filter((item) => item.isActive !== false).length)} حساب نشط`}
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

      {/* -------------------------------- المستخدمون ------------------------------ */}
      {tab === "users" && (
        <>
          <div className="stats-grid stats-grid-4">
            <StatCard icon={UsersRound} label="المستخدمون" value={formatNumber((data.users || []).length)} hint={`${formatNumber((data.users || []).filter((item) => item.isActive !== false).length)} نشط`} />
            <StatCard icon={ShieldCheck} label="مديرو النظام" value={formatNumber((data.users || []).filter((item) => item.roleId === "r_admin").length)} tone="warn" />
            <StatCard icon={UserCog} label="حسابات المتعهدين" value={formatNumber((data.users || []).filter((item) => item.roleId === "r_contractor").length)} tone="info" />
            <StatCard icon={KeyRound} label="بحاجة لتغيير كلمة المرور" value={formatNumber((data.users || []).filter((item) => item.mustChangePassword).length)} tone="danger" />
          </div>

          <section className="form-panel filters-panel">
            <div className="filters-row">
              <SearchInput value={userQuery} onChange={setUserQuery} placeholder="بحث بالاسم أو اسم المستخدم أو الجوال..." />
              <div className="filters-spacer" />
              <button type="button" className="secondary-btn" onClick={exportUsers} disabled={busy || offline}>
                <Download size={16} /> تصدير CSV
              </button>
              <button type="button" className="primary-btn" onClick={openCreateUser} disabled={offline}>
                <Plus size={16} /> مستخدم جديد
              </button>
            </div>
            <div className="filters-foot">
              <span>النتائج: <strong>{formatNumber(filteredUsers.length)}</strong> من {formatNumber((data.users || []).length)}</span>
            </div>
          </section>

          <section className="table-card">
            {filteredUsers.length ? (
              <div className="table-scroll">
                <table className="residents-table">
                  <thead>
                    <tr><th>المستخدم</th><th>اسم الدخول</th><th>الدور</th><th>الإدارة / الشركة</th><th>نوع السكن</th><th>الجوال</th><th>المتعهد / التابعون</th><th>آخر دخول</th><th>الحالة</th><th>إجراءات</th></tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((account) => (
                      <tr key={account.id} className={highlight === account.id ? "row-highlight" : ""}>
                        <td><strong>{account.name}</strong>{account.mustChangePassword && <small className="block-note warn-note">يجب تغيير كلمة المرور</small>}</td>
                        <td><code className="code-chip">{account.username}</code></td>
                        <td><Badge tone={account.roleId === "r_admin" ? "warn" : "info"}>{account.roleName || roleLabel(account.roleId, account.role)}</Badge></td>
                        <td>
                          {(account.departments?.length ? account.departments : account.department ? [account.department] : []).join("، ") || "—"}
                          {(account.companyNames?.length ? account.companyNames : account.companyName ? [account.companyName] : []).length > 0 && (
                            <small className="block-note">{(account.companyNames?.length ? account.companyNames : [account.companyName as string]).join("، ")}</small>
                          )}
                        </td>
                        <td>{account.roleId === "r_housing" ? <Badge tone={account.housingType === "external" ? "warn" : "good"}>{account.housingType === "external" ? "خارجي" : account.housingType === "internal" ? "داخلي" : "غير محدد"}</Badge> : "—"}</td>
                        <td>{account.phone || "—"}</td>
                        <td>
                          {account.roleId === "r_dept_manager" ? (() => {
                            const managed = contractorsByDepartment.get((account.department || "").trim()) || [];
                            return managed.length
                              ? <span title={managed.join("، ")}><Badge tone="info">{managed.length} متعهد/مقاول</Badge></span>
                              : "—";
                          })() : (account.contractorName || "—")}
                        </td>
                        <td>{account.lastLoginAt ? timeAgo(account.lastLoginAt) : "لم يدخل"}</td>
                        <td><Badge tone={account.isActive === false ? "bad" : "good"}>{account.isActive === false ? "معطّل" : "نشط"}</Badge></td>
                        <td>
                          <div className="row-actions">
                            <button type="button" className="icon-plain" title="تعديل" onClick={() => openEditUser(account)} disabled={offline}>
                              <Pencil size={16} />
                            </button>
                            <button type="button" className="icon-plain" title="إعادة تعيين كلمة المرور" onClick={() => { setResetTarget(account); setResetPassword(""); setResetError(""); }} disabled={offline}>
                              <KeyRound size={16} />
                            </button>
                            <button type="button" className="icon-plain danger" title="حذف" onClick={() => removeUser(account)} disabled={offline || busy || account.id === user?.id}>
                              <Trash2 size={16} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState title="لا يوجد مستخدمون مطابقون" hint="جرّب تغيير البحث" />
            )}
          </section>
        </>
      )}

      {/* -------------------------------- الأدوار -------------------------------- */}
      {tab === "roles" && (
        <>
          <div className="section-head-actions">
            <SectionIntro title="الأدوار والصلاحيات" hint="حدد الصلاحيات الدقيقة لكل دور — تُطبّق فوراً على المستخدمين" />
            <button type="button" className="primary-btn" onClick={openCreateRole} disabled={offline}>
              <Plus size={16} /> دور جديد
            </button>
          </div>

          <div className="roles-grid">
            {(data.roles || []).map((role) => (
              <article className="role-card" key={role.id}>
                <div className="role-card-head">
                  <div>
                    <h3>{role.name}</h3>
                    <p>{role.description || "بدون وصف"}</p>
                  </div>
                  <Badge tone={role.id === "r_admin" ? "warn" : "info"}>{formatNumber(userCounts.get(role.id) || 0)} مستخدم</Badge>
                </div>
                <div className="chip-row">
                  {(role.permissionIds || []).slice(0, 6).map((id) => (
                    <span className="mini-chip" key={id}>{permissions.find((permission) => permission.id === id)?.label || id}</span>
                  ))}
                  {(role.permissionIds || []).length > 6 && <span className="mini-chip">+{(role.permissionIds || []).length - 6}</span>}
                  {!(role.permissionIds || []).length && <span className="muted">لا توجد صلاحيات</span>}
                </div>
                <div className="row-actions">
                  <button type="button" className="secondary-btn" onClick={() => openEditRole(role)} disabled={offline}>
                    <Pencil size={15} /> تعديل
                  </button>
                  <button type="button" className="danger-btn" onClick={() => removeRole(role)} disabled={offline || busy || role.isSystem || role.id === "r_admin"}>
                    <Trash2 size={15} /> حذف
                  </button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}

      {/* ------------------------------ نموذج المستخدم ---------------------------- */}
      <Modal
        open={userFormOpen}
        title={editingUser ? "تعديل المستخدم" : "مستخدم جديد"}
        subtitle={editingUser ? editingUser.username : "أنشئ حساب دخول وحدد الدور والصلاحيات"}
        onClose={() => setUserFormOpen(false)}
        footer={
          <>
            <button type="button" className="secondary-btn" onClick={() => setUserFormOpen(false)}>إلغاء</button>
            <button type="button" className="primary-btn" onClick={saveUser} disabled={busy || offline}>
              {busy ? "جارٍ الحفظ..." : "حفظ"}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <Field label="الاسم الكامل" required>
            <TextInput value={userDraft.name} onChange={(event) => setUserDraft({ ...userDraft, name: event.target.value })} />
          </Field>
          <Field label="اسم المستخدم" required hint="أحرف إنجليزية/أرقام بدون مسافات">
            <TextInput value={userDraft.username} onChange={(event) => setUserDraft({ ...userDraft, username: event.target.value })} dir="ltr" />
          </Field>
          <Field label={editingUser ? "كلمة مرور جديدة (اختياري)" : "كلمة المرور"} required={!editingUser} hint="6 أحرف على الأقل">
            <TextInput type="password" value={userDraft.password} onChange={(event) => setUserDraft({ ...userDraft, password: event.target.value })} dir="ltr" />
          </Field>
          <Field label="الدور" required>
            <Select value={userDraft.roleId} onChange={(event) => setUserDraft({ ...userDraft, roleId: event.target.value })} options={roleOptions} />
          </Field>
          {userDraft.roleId === "r_housing" && (
            <Field
              label="نوع السكن"
              required
              hint="داخلي: كل السكنات ما عدا سكن المقاولين · خارجي: سكن المقاولين فقط"
            >
              <Select
                value={userDraft.housingType}
                onChange={(event) => setUserDraft({ ...userDraft, housingType: event.target.value })}
                options={HOUSING_TYPE_OPTIONS}
                placeholder="اختر نوع السكن..."
              />
            </Field>
          )}
          <Field label="الجوال">
            <TextInput value={userDraft.phone} onChange={(event) => setUserDraft({ ...userDraft, phone: event.target.value })} dir="ltr" />
          </Field>
          {userDraft.roleId === "r_contractor" && (
            <Field label="المتعهد المرتبط" required>
              <Select
                value={userDraft.contractorId}
                onChange={(event) => {
                  const contractorId = event.target.value;
                  setUserDraft({
                    ...userDraft,
                    contractorId,
                    department: contractorDepartments.get(contractorId) || userDraft.department,
                  });
                }}
                options={contractorOptions}
                placeholder="اختر المتعهد..."
              />
            </Field>
          )}
          {userDraft.roleId === "r_dept_attendance" && (
            <Field
              label="الشركات"
              required
              hint="اختيار متعدد — تظهر إدارات الشركات المختارة ويحضّر المستخدم عمال إداراته في هذه الشركات فقط"
            >
              <MultiSelect
                options={companyOptions}
                selected={userDraft.companyNames}
                onChange={(values) =>
                  setUserDraft((prev) => {
                    const allowedKeys = new Set<string>();
                    for (const company of values) {
                      const groups = departmentsByCompany.get(company.trim());
                      if (groups) for (const key of groups.keys()) allowedKeys.add(key);
                    }
                    const departments = prev.departments.filter((name) => allowedKeys.has(departmentKey(name)));
                    return {
                      ...prev,
                      companyNames: values,
                      companyName: values[0] || "",
                      departments,
                      department: departments[0] || "",
                    };
                  })
                }
                placeholder="اختر شركة أو أكثر..."
                emptyLabel="لا توجد شركات متاحة"
              />
            </Field>
          )}
          <Field
            label={userDraft.roleId === "r_dept_attendance" ? "الإدارات" : "الإدارة"}
            required={userDraft.roleId === "r_dept_manager" || userDraft.roleId === "r_dept_attendance"}
            hint={
              userDraft.roleId === "r_dept_manager"
                ? "يرى مدير الإدارة طلبات متعهدي إدارته فقط"
                : userDraft.roleId === "r_dept_attendance"
                  ? "اختيار متعدد — يسجّل مسؤول التحضير حضور عمال إداراته في الشركات المحددة فقط — الشركة والإدارة إلزاميتان"
                  : userDraft.roleId === "r_contractor"
                    ? "تُدار من تبويب المتعهدين — تغيير إدارة المتعهد يحدّث الحساب تلقائياً"
                    : "ربط الحساب بإدارة (اختياري)"
            }
          >
            {userDraft.roleId === "r_dept_attendance" ? (
              <MultiSelect
                options={attendanceDepartmentOptions}
                selected={userDraft.departments}
                onChange={(values) =>
                  setUserDraft((prev) => ({ ...prev, departments: values, department: values[0] || "" }))
                }
                placeholder="اختر إدارة أو أكثر..."
                emptyLabel="اختر شركة أولاً لتظهر إداراتها"
              />
            ) : (
              <Select
                value={userDraft.department}
                onChange={(event) => setUserDraft({ ...userDraft, department: event.target.value })}
                options={departmentSelectOptions}
                placeholder="اختر الإدارة..."
                disabled={userDraft.roleId === "r_contractor"}
              />
            )}
          </Field>
          {userDraft.roleId === "r_dept_manager" && (
            <Field label="المتعهدون والمقاولون التابعون" hint="ربط تلقائي: يتبع هذا المدير كل متعهدي ومقاولي الإدارة المحددة">
              <div className="chip-row">
                {(contractorsByDepartment.get(userDraft.department) || []).length ? (
                  (contractorsByDepartment.get(userDraft.department) || []).map((name) => (
                    <Badge key={name} tone="info">{name}</Badge>
                  ))
                ) : (
                  <span className="muted">لا يوجد متعهدون أو مقاولون في هذه الإدارة</span>
                )}
              </div>
            </Field>
          )}
          <label className="check-item check-row full">
            <input type="checkbox" checked={userDraft.isActive} onChange={(event) => setUserDraft({ ...userDraft, isActive: event.target.checked })} />
            <span><strong>حساب نشط</strong><small>يمكن للمستخدم تسجيل الدخول</small></span>
          </label>
          <label className="check-item check-row full">
            <input type="checkbox" checked={userDraft.mustChangePassword} onChange={(event) => setUserDraft({ ...userDraft, mustChangePassword: event.target.checked })} />
            <span><strong>إلزام تغيير كلمة المرور</strong><small>سيُطلب من المستخدم تعيين كلمة مرور جديدة عند أول دخول</small></span>
          </label>
        </div>
        {userFormError && <Alert tone="danger">{userFormError}</Alert>}
      </Modal>

      {/* ---------------------------- إعادة تعيين كلمة المرور ---------------------- */}
      <Modal
        open={!!resetTarget}
        title="إعادة تعيين كلمة المرور"
        subtitle={resetTarget ? `${resetTarget.name} — ${resetTarget.username}` : undefined}
        onClose={() => setResetTarget(null)}
        footer={
          <>
            <button type="button" className="secondary-btn" onClick={() => setResetTarget(null)}>إلغاء</button>
            <button type="button" className="primary-btn" onClick={saveReset} disabled={busy || offline}>
              <KeyRound size={16} /> إعادة التعيين
            </button>
          </>
        }
      >
        <Field label="كلمة المرور الجديدة" required hint="6 أحرف على الأقل — سيُطلب تغييرها عند الدخول">
          <TextInput type="password" value={resetPassword} onChange={(event) => setResetPassword(event.target.value)} dir="ltr" />
        </Field>
        {resetError && <Alert tone="danger">{resetError}</Alert>}
      </Modal>

      {/* -------------------------------- نموذج الدور ---------------------------- */}
      <Modal
        open={roleFormOpen}
        title={editingRole ? "تعديل الدور" : "دور جديد"}
        subtitle="اختر الصلاحيات التي يمنحها هذا الدور"
        onClose={() => setRoleFormOpen(false)}
        wide
        footer={
          <>
            <button type="button" className="secondary-btn" onClick={() => setRoleFormOpen(false)}>إلغاء</button>
            <button type="button" className="primary-btn" onClick={saveRole} disabled={busy || offline}>
              {busy ? "جارٍ الحفظ..." : "حفظ"}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <Field label="اسم الدور" required>
            <TextInput value={roleDraft.name} onChange={(event) => setRoleDraft({ ...roleDraft, name: event.target.value })} />
          </Field>
          <Field label="الوصف">
            <TextInput value={roleDraft.description} onChange={(event) => setRoleDraft({ ...roleDraft, description: event.target.value })} />
          </Field>
        </div>
        <Divider label={`الصلاحيات (${roleDraft.permissionIds.length})`} />
        <div className="permission-groups">
          {permissionGroups.map(([prefix, items]) => (
            <div className="permission-group" key={prefix}>
              <div className="permission-group-head">
                <strong>{ROLE_PERMISSION_GROUPS[prefix] || prefix}</strong>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    const allSelected = items.every((item) => roleDraft.permissionIds.includes(item.id));
                    setRoleDraft({
                      ...roleDraft,
                      permissionIds: allSelected
                        ? roleDraft.permissionIds.filter((id) => !items.some((item) => item.id === id))
                        : Array.from(new Set([...roleDraft.permissionIds, ...items.map((item) => item.id)])),
                    });
                  }}
                >
                  {items.every((item) => roleDraft.permissionIds.includes(item.id)) ? "إلغاء الكل" : "تحديد الكل"}
                </button>
              </div>
              <div className="permission-list">
                {items.map((permission) => (
                  <label key={permission.id} className="check-item check-row">
                    <input
                      type="checkbox"
                      checked={roleDraft.permissionIds.includes(permission.id)}
                      onChange={(event) => {
                        setRoleDraft({
                          ...roleDraft,
                          permissionIds: event.target.checked
                            ? [...roleDraft.permissionIds, permission.id]
                            : roleDraft.permissionIds.filter((id) => id !== permission.id),
                        });
                      }}
                    />
                    <span><strong>{permission.label}</strong><small>{permission.id}</small></span>
                  </label>
                ))}
              </div>
            </div>
          ))}
          {!permissionGroups.length && <EmptyState title="لا توجد صلاحيات متاحة" />}
        </div>
        {roleFormError && <Alert tone="danger">{roleFormError}</Alert>}
      </Modal>
    </>
  );
}

function SectionIntro({ title, hint }: { title: string; hint?: string }) {
  return (
    <div>
      <h2 className="section-inline-title">{title}</h2>
      {hint && <p className="muted">{hint}</p>}
    </div>
  );
}
