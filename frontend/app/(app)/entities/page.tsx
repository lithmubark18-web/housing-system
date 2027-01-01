"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Building2, Handshake, HardHat, RefreshCw, UsersRound } from "lucide-react";
import { getEntitiesDirectory } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import { useApp } from "@/lib/store";
import type { EntitiesDirectory } from "@/lib/types";
import {
  Alert,
  Badge,
  EmptyState,
  ErrorNote,
  Loader,
  PageHead,
  SearchInput,
  StatCard,
  Tabs,
} from "@/components/ui";

type TabId = "companies" | "contractors" | "subcontractors";

export default function EntitiesPage() {
  const { offline } = useApp();
  const [directory, setDirectory] = useState<EntitiesDirectory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<TabId>("companies");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await getEntitiesDirectory();
      setDirectory(result);
    } catch (err) {
      setDirectory(null);
      setError(err instanceof Error ? err.message : "تعذر تحميل دليل الشركات والجهات");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const needle = query.trim().toLowerCase();
  const companies = useMemo(
    () =>
      (directory?.companies || []).filter((company) => {
        if (!needle) return true;
        return [company.name, ...company.departments.map((item) => item.name), ...company.buildings.map((item) => item.name)]
          .join(" ")
          .toLowerCase()
          .includes(needle);
      }),
    [directory, needle],
  );
  const contractors = useMemo(
    () =>
      (directory?.contractors || []).filter((contractor) => {
        if (tab === "contractors" && contractor.kind === "subcontractor") return false;
        if (tab === "subcontractors" && contractor.kind !== "subcontractor") return false;
        if (!needle) return true;
        return [contractor.name, contractor.type || "", contractor.department || "", contractor.contactPhone || ""]
          .join(" ")
          .toLowerCase()
          .includes(needle);
      }),
    [directory, needle, tab],
  );

  const totals = directory?.totals;

  if (loading && !directory) return <Loader label="جارٍ تحميل الشركات والجهات..." />;

  return (
    <>
      <PageHead
        eyebrow="الجهات"
        title="الشركات والمتعهدون والمقاولون"
        subtitle="دليل شامل بجميع الشركات والجهات مع عدد العمال والتسكين والمباني"
        actions={
          <div className="head-actions">
            <button type="button" className="secondary-btn" onClick={() => void load()} disabled={loading}>
              <RefreshCw size={16} /> تحديث
            </button>
          </div>
        }
      />

      <ErrorNote message={error} />
      {offline && <Alert tone="warning">وضع دون إنترنت: دليل الجهات يحتاج الاتصال بالخادم.</Alert>}

      {totals && (
        <div className="stats-grid stats-grid-4">
          <StatCard icon={Building2} label="الشركات" value={formatNumber(totals.companies)} tone="primary" />
          <StatCard icon={Handshake} label="المتعهدون" value={formatNumber(totals.contractors)} tone="info" />
          <StatCard icon={HardHat} label="المقاولون" value={formatNumber(totals.subcontractors)} tone="warn" />
          <StatCard
            icon={UsersRound}
            label="العمال"
            value={formatNumber(totals.workers)}
            hint={`${formatNumber(totals.housedWorkers)} مسكّن`}
            tone="success"
          />
        </div>
      )}

      <section className="form-panel filters-panel">
        <div className="filters-row">
          <SearchInput value={query} onChange={setQuery} placeholder="بحث باسم الشركة أو المتعهد أو المقاول أو المبنى..." />
        </div>
      </section>

      <Tabs
        tabs={[
          { id: "companies", label: "الشركات", count: directory?.companies.length || 0 },
          { id: "contractors", label: "المتعهدون", count: totals?.contractors || 0 },
          { id: "subcontractors", label: "المقاولون", count: totals?.subcontractors || 0 },
        ]}
        active={tab}
        onChange={(id) => setTab(id)}
      />

      {tab === "companies" ? (
        companies.length ? (
          <section className="table-card">
            <div className="table-scroll">
              <table className="residents-table">
                <thead>
                  <tr>
                    <th>الشركة / الجهة</th>
                    <th>العمال</th>
                    <th>مسكّن</th>
                    <th>غير مسكن</th>
                    <th>على سرير</th>
                    <th>الإدارات</th>
                    <th>المباني</th>
                  </tr>
                </thead>
                <tbody>
                  {companies.map((company) => (
                    <tr key={company.name}>
                      <td><strong>{company.name}</strong></td>
                      <td>{formatNumber(company.workerCount)}</td>
                      <td><Badge tone="good">{formatNumber(company.housedCount)}</Badge></td>
                      <td><Badge tone={company.unhousedCount ? "warn" : "muted"}>{formatNumber(company.unhousedCount)}</Badge></td>
                      <td>{formatNumber(company.bedCount)}</td>
                      <td>
                        {company.departments.length ? (
                          <div className="chip-row">
                            {company.departments.map((department) => (
                              <Badge key={department.name} tone="info">
                                {department.name} · {formatNumber(department.count)}
                              </Badge>
                            ))}
                          </div>
                        ) : "—"}
                      </td>
                      <td>
                        {company.buildings.length ? (
                          <div className="chip-row">
                            {company.buildings.map((building) => (
                              <Badge key={building.name} tone="muted">
                                {building.name} · {formatNumber(building.count)}
                              </Badge>
                            ))}
                          </div>
                        ) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : (
          <EmptyState title="لا توجد شركات مطابقة" hint="جرّب تعديل كلمات البحث" />
        )
      ) : contractors.length ? (
        <section className="table-card">
          <div className="table-scroll">
            <table className="residents-table">
              <thead>
                <tr>
                  <th>الاسم</th>
                  <th>التصنيف</th>
                  <th>الإدارة</th>
                  <th>العمال</th>
                  <th>السعة</th>
                  <th>المباني</th>
                  <th>الجوال</th>
                  <th>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {contractors.map((contractor) => (
                  <tr key={contractor.id || contractor.name}>
                    <td><strong>{contractor.name}</strong></td>
                    <td>
                      <Badge tone={contractor.kind === "subcontractor" ? "warn" : "info"}>
                        {contractor.type || (contractor.kind === "subcontractor" ? "مقاول" : "متعهد")}
                      </Badge>
                    </td>
                    <td>{contractor.department || "—"}</td>
                    <td>{formatNumber(contractor.workerCount)}</td>
                    <td>{contractor.capacity ? formatNumber(contractor.capacity) : "—"}</td>
                    <td>
                      {contractor.buildingNames?.length ? (
                        <div className="chip-row">
                          {contractor.buildingNames.map((name) => (
                            <Badge key={name} tone="muted">{name}</Badge>
                          ))}
                        </div>
                      ) : "—"}
                    </td>
                    <td dir="ltr">{contractor.contactPhone || "—"}</td>
                    <td>
                      <Badge tone={contractor.status === "inactive" ? "bad" : "good"}>
                        {contractor.status === "inactive" ? "موقوف" : "نشط"}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <EmptyState title="لا توجد جهات مطابقة" hint="جرّب تعديل كلمات البحث أو التبويب" />
      )}
    </>
  );
}
