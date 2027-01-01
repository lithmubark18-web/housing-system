"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  AlertTriangle,
  Bell,
  BookOpen,
  Building2,
  ChartColumn,
  CheckCheck,
  ClipboardCheck,
  ClipboardList,
  Clock,
  CloudUpload,
  Handshake,
  LayoutDashboard,
  LogOut,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  UserRound,
  UsersRound,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { backendBaseUrl } from "@/lib/offlineStore";
import { globalSearch, type SearchGroupItem } from "@/lib/api";
import { routePath } from "@/lib/nav";
import { can, canAny, roleLabel } from "@/lib/permissions";
import { useApp } from "@/lib/store";
import { timeAgo } from "@/lib/format";
import {
  EMERGENCY_DESCRIPTIONS,
  EMERGENCY_EVENT,
  EMERGENCY_LABELS,
  emergencyMode,
  writeEmergencyCache,
} from "@/lib/emergency";
import { syncEmergencyMode } from "@/lib/emergencySync";
import type { EmergencyMode } from "@/lib/types";

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  permission?: string;
  any?: string[];
  portal?: "guests" | "employees" | "contractors";
};

const NAV_ITEMS: NavItem[] = [
  { href: "/dashboard", label: "لوحة المعلومات", icon: LayoutDashboard, permission: "dashboard.view" },
  { href: "/residents", label: "السكان والموظفون", icon: UsersRound, permission: "residents.view", portal: "employees" },
  { href: "/housing", label: "السكن والأسرّة", icon: Building2, permission: "housing.view" },
  { href: "/operations", label: "المتابعة والحضور", icon: ClipboardList, permission: "operations.view" },
  { href: "/attendance", label: "التحضير", icon: ClipboardCheck, any: ["attendance.view", "attendance.manage"] },
  {
    href: "/requests",
    label: "الطلبات والاعتمادات",
    icon: ShieldCheck,
    any: [
      "requests.supervise",
      "requests.department",
      "requests.security",
      "requests.visitor",
      "requests.housing_internal",
      "requests.housing_external",
    ],
  },
  { href: "/contractors", label: "المتعهدون", icon: Handshake, any: ["contractors.manage", "contractors.view", "housing.view"], portal: "contractors" },
  { href: "/entities", label: "الشركات والجهات", icon: Building2, any: ["contractors.manage", "contractors.view", "reports.view"] },
  { href: "/guests", label: "بوابة الزوار", icon: UserRound, any: ["guests.view", "guests.manage"], portal: "guests" },
  { href: "/reports", label: "التقارير والتحليلات", icon: ChartColumn, permission: "reports.view" },
  { href: "/admin", label: "إدارة النظام", icon: Settings, any: ["admin.settings", "admin.backup", "audit.view"] },
  { href: "/users", label: "المستخدمون", icon: UsersRound, permission: "admin.users" },
  { href: "/about", label: "الدليل", icon: BookOpen },
];

const GROUP_LABELS: Record<string, string> = {
  residents: "السكان",
  housing: "السكن",
  contractors: "المتعهدون",
  requests: "الطلبات",
  users: "المستخدمون",
};

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { user, data, notifications, unread, offline, serverReachable, online, pending, syncedAt, replayNow, refresh, reload, logout, readAll, markRead } = useApp();
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [clock, setClock] = useState<Date | null>(null);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [results, setResults] = useState<Record<string, SearchGroupItem[]>>({});
  const [searching, setSearching] = useState(false);
  const [emergency, setEmergency] = useState<EmergencyMode>("normal");
  const searchRef = useRef<HTMLDivElement | null>(null);
  const notifyRef = useRef<HTMLDivElement | null>(null);

  const nav = useMemo(() => {
    const portals = data?.settings?.portals || {};
    const contractorPortalsOpen =
      portals.contractors !== false || portals.subcontractors !== false;
    const portalOpen = (item: NavItem) => {
      if (!item.portal) return true;
      if (item.portal === "contractors") return contractorPortalsOpen;
      return portals[item.portal] !== false;
    };
    const items = NAV_ITEMS.filter(portalOpen).filter((item) => {
      if (!user) return false;
      if (item.permission) return can(user, item.permission);
      if (item.any) return canAny(user, item.any);
      return true;
    });
    const isPureContractor = can(user, "contractor.portal") && !can(user, "dashboard.view");
    if (isPureContractor) {
      const portalItem = contractorPortalsOpen
        ? [{ href: "/contractor", label: "بوابة المتعهد", icon: Handshake }]
        : [];
      const attendanceItem = contractorPortalsOpen
        ? [{ href: "/attendance", label: "التحضير", icon: ClipboardCheck }]
        : [];
      return [...portalItem, ...attendanceItem, { href: "/about", label: "الدليل", icon: BookOpen }];
    }
    return items;
  }, [user, data?.settings?.portals]);

  // معلومات البنية التحتية (نوع التخزين/عنوان الخادم) لمدير النظام فقط.
  const isAdminView = can(user, "admin.users") || can(user, "admin.settings");
  // البحث الشامل لا يظهر إلا لمن يملك صلاحية عرض أحد أنواع البيانات القابلة للبحث.
  const canSearch = canAny(user, [
    "residents.view",
    "residents.manage",
    "housing.view",
    "housing.manage",
    "contractors.manage",
    "contractors.view",
    "reports.view",
    "requests.supervise",
    "requests.department",
    "requests.security",
    "requests.visitor",
    "requests.housing_internal",
    "requests.housing_external",
    "admin.users",
  ]);

  const pendingRequests = data?.meta?.pendingCounts?.total || 0;
  const serverHost = useMemo(() => {
    try {
      return new URL(backendBaseUrl() || "").host || "";
    } catch {
      return "";
    }
  }, []);

  useEffect(() => {
    setNotificationsOpen(false);
    setSearchOpen(false);
  }, [pathname]);

  const navActive = (href: string) =>
    pathname === href || pathname === `${href}/` || pathname.startsWith(`${href}/`);

  // ساعة الهيدر — دقة الدقيقة وتتحدّث كل 10 ثوانٍ فقط للحفاظ على خفة الواجهة.
  useEffect(() => {
    const tick = () => setClock(new Date());
    tick();
    const timer = window.setInterval(tick, 10000);
    return () => window.clearInterval(timer);
  }, []);

  const clockTime = clock
    ? clock.toLocaleTimeString("ar-EG-u-nu-latn", { hour: "2-digit", minute: "2-digit", hour12: true })
    : "";
  const clockDate = clock
    ? clock.toLocaleDateString("ar-EG-u-nu-latn", { weekday: "short", day: "numeric", month: "long" })
    : "";
  const lastSyncLabel = syncedAt
    ? `آخر مزامنة ${new Date(syncedAt).toLocaleTimeString("ar-EG-u-nu-latn", { hour: "2-digit", minute: "2-digit" })}`
    : "لم تتم مزامنة بعد";
  const appVersion = data?.meta?.version || "2.4.1";
  const onlineNow = online && !offline;

  // وضع الطوارئ: يُحدَّث من بيانات الخادم ومن النسخة المحفوظة، ويُزامَن دورياً كل دقيقة.
  useEffect(() => {
    const state = data?.emergency;
    if (state && typeof state === "object" && Array.isArray(state.history)) {
      writeEmergencyCache(state.history, state.updated_at ?? null);
    }
    setEmergency(emergencyMode());
  }, [data?.emergency]);

  useEffect(() => {
    const refreshFromCache = () => setEmergency(emergencyMode());
    refreshFromCache();
    window.addEventListener(EMERGENCY_EVENT, refreshFromCache);
    window.addEventListener("storage", refreshFromCache);
    const onOnline = () => {
      void syncEmergencyMode(true);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void syncEmergencyMode();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    void syncEmergencyMode(true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void syncEmergencyMode();
    }, 60_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(EMERGENCY_EVENT, refreshFromCache);
      window.removeEventListener("storage", refreshFromCache);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (searchRef.current && !searchRef.current.contains(target)) setSearchOpen(false);
      if (notifyRef.current && !notifyRef.current.contains(target)) setNotificationsOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  useEffect(() => {
    const term = search.trim();
    if (term.length < 2) {
      setResults({});
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const result = await globalSearch(term, 6);
        if (!cancelled) {
          setResults(result.groups || {});
          setSearchOpen(true);
        }
      } catch {
        if (!cancelled) setResults({});
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 320);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search]);

  const toggleNotifications = async () => {
    const next = !notificationsOpen;
    setNotificationsOpen(next);
    if (next) await refresh(true);
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="brand-mini">
            <Building2 size={21} />
          </div>
          <div className="brand-id">
            <span className="brand-title-row">
              <strong>إدارة السكن</strong>
              {clock && (
                <span className="brand-clock" title={`${clockTime} — ${clockDate}`}>
                  <Clock size={11} />
                  <span className="brand-clock-body">
                    <span className="brand-clock-time">{clockTime}</span>
                    <span className="brand-clock-date">{clockDate}</span>
                  </span>
                </span>
              )}
            </span>
            <span className="brand-sub">
              <span className="brand-version">نسخة {appVersion}</span>
              <span className="brand-last-sync">{lastSyncLabel}</span>
            </span>
          </div>
        </div>

        <nav>
          {nav.map(({ href, label, icon: Icon }) => {
            const active = navActive(href);
            return (
              <a key={href} href={routePath(href)} className={active ? "nav-link active" : "nav-link"}>
                <Icon size={19} />
                <span>{label}</span>
                {href === "/requests" && pendingRequests > 0 && <b className="nav-count">{pendingRequests}</b>}
              </a>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="user-chip">
            <div className="avatar">{(user?.name || "؟").slice(0, 1)}</div>
            <div>
              <strong>{user?.name || "المستخدم"}</strong>
              <small>{roleLabel(user?.roleId, user?.roleName)}</small>
            </div>
          </div>
          <div className={`mode-chip ${offline ? "offline" : ""}`} title={isAdminView ? `الخادم: ${serverHost}` : undefined}>
            <span className="live-dot" />
            {offline
              ? serverReachable
                ? "الخادم متاح · أعد الدخول للمزامنة"
                : "وضع دون إنترنت"
              : isAdminView
                ? `متصل · ${data?.meta?.mode === "postgres" ? "PostgreSQL" : "محلي"} · ${serverHost}`
                : "متصل بالخادم"}
            {pending > 0 ? ` · ${pending} معلّق` : ""}
          </div>
          <button type="button" className="logout-link" onClick={logout}>
            <LogOut size={18} /> خروج
          </button>
        </div>
      </aside>

      <main className="main-content">
        <div className="topbar">
          {clock && (
            <span className="topbar-clock" title={`${clockTime} — ${clockDate}`}>
              <Clock size={13} />
              <span className="topbar-clock-time">{clockTime}</span>
              <span className="topbar-clock-date">{clockDate}</span>
            </span>
          )}

          {user && (
            <div className="topbar-userdate" title={`${user.name || ""} — ${roleLabel(user.roleId, user.roleName)}${clockDate ? ` — ${clockDate}` : ""}`}>
              <span className="avatar">{(user.name || "؟").slice(0, 1)}</span>
              <span className="topbar-userdate-body">
                <strong>{user.name || user.username}</strong>
                <small>
                  {roleLabel(user.roleId, user.roleName)}
                  {clockDate ? ` · ${clockDate}` : ""}
                </small>
              </span>
            </div>
          )}

          <span className="topbar-version" title={`نسخة التطبيق ${appVersion}`}>
            v{appVersion}
          </span>

          {canSearch && (
          <div className="topbar-search" ref={searchRef}>
            <Search size={17} />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onFocus={() => search.trim().length >= 2 && setSearchOpen(true)}
              placeholder="بحث شامل: ساكن، مبنى، متعهد، طلب..."
            />
            {searching && <span className="mini-spinner" />}
            {searchOpen && search.trim().length >= 2 && (
              <div className="search-results">
                {Object.keys(results).length === 0 && !searching && <div className="search-empty">لا توجد نتائج مطابقة</div>}
                {Object.entries(results).map(([group, items]) => (
                  <div key={group} className="search-group">
                    <small>{GROUP_LABELS[group] || group}</small>
                    {items.map((item) => (
                      <a key={`${group}-${item.id}`} href={routePath(item.href)} onClick={() => setSearchOpen(false)}>
                        <strong>{item.title}</strong>
                        {item.subtitle && <span>{item.subtitle}</span>}
                      </a>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
          )}

          <div className="topbar-actions">
            <span
              className={onlineNow ? "net-chip online" : "net-chip offline"}
              title={onlineNow ? "متصل بالخادم" : offline ? "تعذر الاتصال بالخادم — نسخة محفوظة للقراءة" : "لا يوجد اتصال بالإنترنت"}
            >
              {onlineNow ? <Wifi size={14} /> : <WifiOff size={14} />}
              <span>{onlineNow ? "متصل" : "محلي"}</span>
            </span>
            <button
              type="button"
              className="sync-btn"
              onClick={() => void replayNow()}
              title={`${lastSyncLabel}${pending > 0 ? ` — ${pending} إجراء بانتظار المزامنة` : ""}`}
            >
              <CloudUpload size={16} />
              <span>مزامنة</span>
              {pending > 0 && <b className="sync-count">{pending > 99 ? "99+" : pending}</b>}
            </button>
            <button type="button" className="topbar-icon" onClick={() => refresh(true)} title="تحديث البيانات">
              <RefreshCw size={18} />
            </button>
            <div className="notify-wrap" ref={notifyRef}>
              <button type="button" className="topbar-icon" onClick={toggleNotifications} title="الإشعارات">
                <Bell size={18} />
                {unread > 0 && <b className="dot-badge">{unread > 99 ? "99+" : unread}</b>}
              </button>
              {notificationsOpen && (
                <div className="notify-panel">
                  <div className="notify-head">
                    <strong>الإشعارات</strong>
                    {unread > 0 && (
                      <button type="button" onClick={() => readAll()} className="link-btn">
                        <CheckCheck size={15} /> قراءة الكل
                      </button>
                    )}
                  </div>
                  <div className="notify-list">
                    {!notifications.length && <div className="search-empty">لا توجد إشعارات</div>}
                    {notifications.slice(0, 25).map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        className={`notify-item ${item.read ? "" : "unread"}`}
                        onClick={() => {
                          if (!item.read) markRead(item.id);
                          if (item.link) window.location.assign(routePath(item.link));
                        }}
                      >
                        <div>
                          <strong>{item.title}</strong>
                          {item.body && <span>{item.body}</span>}
                          <small>{timeAgo(item.createdAt)}</small>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="topbar-user">
              <div className="avatar">{(user?.name || "؟").slice(0, 1)}</div>
              <div>
                <strong>{user?.name}</strong>
                <small>{roleLabel(user?.roleId, user?.roleName)}</small>
                <span aria-hidden="true" />
              </div>
              <button
                type="button"
                className="icon-plain danger"
                title="تسجيل الخروج"
                aria-label="تسجيل الخروج"
                onClick={() => logout()}
              >
                <LogOut size={14} />
              </button>
            </div>
          </div>
        </div>

        {(!online || offline) && (
          <div className="offline-banner">
            <WifiOff size={16} />
            <span>
              {offline
                ? serverReachable
                  ? "الخادم متاح الآن — الجلسة الحالية محلية (دخول عبر PIN) بلا توكن. أعد تسجيل الدخول لبيانات حية ومزامنة، أو تابع بوضع القراءة فقط."
                  : "تعذر الاتصال بالخادم — أنت تستعرض نسخة محفوظة للقراءة فقط. عدّل البيانات عبر الشبكة."
                : "لا يوجد اتصال بالإنترنت — ستُعرض البيانات المحفوظة عند التحديث."}
            </span>
            {offline && serverReachable && (
              <button type="button" className="link-btn" onClick={() => logout()}>
                إعادة تسجيل الدخول
              </button>
            )}
            <button type="button" className="link-btn" onClick={() => reload()}>
              إعادة المحاولة
            </button>
            <button type="button" className="link-btn" onClick={() => logout()}>
              <LogOut size={14} /> خروج
            </button>
          </div>
        )}

        {emergency !== "normal" && (
          <div className={`emergency-banner emergency-${emergency}`} role="status">
            <AlertTriangle size={18} />
            <div>
              <strong>{EMERGENCY_LABELS[emergency]}</strong>
              <span>{EMERGENCY_DESCRIPTIONS[emergency]}</span>
            </div>
          </div>
        )}

        {children}

        <footer className="app-footer">
          <span>نظام إدارة سكن الموظفين · الإصدار {appVersion}</span>
          <span className="app-credit">
            تصميم وتطوير: الغيث لتصميم وتطوير التطبيقات والأنظمة ·{" "}
            <a href="https://alghaithapp.netlify.app/ar" target="_blank" rel="noopener noreferrer" dir="ltr">
              alghaithapp.netlify.app/ar
            </a>
          </span>
          <span>{data?.meta?.serverTime ? `وقت الخادم: ${timeAgo(data.meta.serverTime)}` : ""}</span>
        </footer>
      </main>
      <nav className="bottom-nav" aria-label="التنقل الرئيسي">
        {nav.map(({ href, label, icon: Icon }) => {
          const active = navActive(href);
          return (
            <a key={href} href={routePath(href)} className={active ? "nav-item active" : "nav-item"} aria-current={active ? "page" : undefined}>
              <Icon size={19} />
              <span>{label}</span>
            </a>
          );
        })}
      </nav>
    </div>
  );
}
