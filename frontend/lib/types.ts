export type Role = {
  id: string;
  name: string;
  description?: string;
  isSystem?: boolean;
  permissionIds?: string[];
  userCount?: number;
  createdAt?: string;
};

export type User = {
  id: string;
  name: string;
  username: string;
  role: string;
  roleId: string | null;
  roleName?: string;
  phone?: string;
  contractorId?: string | null;
  contractorName?: string;
  companyName?: string;
  companyNames?: string[];
  department?: string;
  departments?: string[];
  housingType?: string | null;
  isActive?: boolean;
  mustChangePassword?: boolean;
  permissions?: string[];
  permissionMap?: Record<string, boolean>;
  lastLoginAt?: string;
};

export type Building = {
  id: string;
  name: string;
  location?: string;
  roomIds?: string[];
  notes?: string;
  housingType?: "internal" | "external";
  createdAt?: string;
};

export type Room = {
  id: string;
  name: string;
  buildingId: string;
  bedIds?: string[];
  floor?: string;
  notes?: string;
  createdAt?: string;
  buildingName?: string;
  bedCount?: number;
  occupiedCount?: number;
  freeCount?: number;
};

export type Bed = {
  id: string;
  label: string;
  roomId: string;
  createdAt?: string;
  roomName?: string;
  buildingId?: string;
  buildingName?: string;
  occupied?: boolean;
  residentId?: string | null;
  residentName?: string;
  employeeCode?: string;
};

export type Resident = {
  id: string;
  employeeCode: string;
  visitorCode?: string;
  housingCode?: string;
  codesMatch?: boolean | null;
  codeNote?: string;
  name: string;
  jobTitle?: string;
  company?: string;
  department?: string;
  shift?: string;
  rotation?: string;
  serviceType?: string;
  baseStatus?: string;
  manualStatus?: string | null;
  buildingId?: string | null;
  roomId?: string | null;
  bedId?: string | null;
  checkInDate?: string | null;
  leaveUntil?: string | null;
  phone?: string;
  shiftTable?: string;
  dutyCycleStart?: string | null;
  dutyWorkDays?: number;
  dutyRestDays?: number;
  contractorId?: string | null;
  gender?: string;
  transportType?: string;
  departureTime?: string;
  cardNumber?: string;
  birthDate?: string | null;
  birthPlace?: string;
  originalHousing?: string;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
  isAssigned?: boolean;
  hasHousing?: boolean;
  housingLevel?: "bed" | "room" | "building" | "none" | string;
  buildingName?: string;
  roomName?: string;
  bedLabel?: string;
  location?: string;
  attendanceStatus?: string;
  dutyStatus?: string;
  dutyInfo?: { status: string; day: number | null; cycle: number };
  isHousingService?: boolean;
  age?: number | null;
  dutyLabel?: string;
  onRemovalCall?: boolean;
  housing?: {
    buildingName: string;
    roomName: string;
    bedLabel: string;
    buildingId?: string | null;
    housingType?: "internal" | "external";
  } | null;
};

export type HousingRequest = {
  id: string;
  requestType: string;
  residentId?: string | null;
  residentName: string;
  employeeCode?: string;
  details: string;
  priority?: string;
  status: string;
  createdAt: string;
  createdBy?: string;
  reviewedAt?: string | null;
  reviewNotes?: string;
  reviewedBy?: string;
};

export type ContractorStats = {
  workerCount: number;
  capacity: number;
  freeQuota: number;
  physicalBeds: number;
  occupiedBeds: number;
  freePhysicalBeds: number;
  occupancyPercent: number;
  buildings: number;
  pendingRequests: number;
};

export type Contractor = {
  id: string;
  name: string;
  contractorType?: string;
  contractorClass?: string;
  department?: string;
  contactPhone?: string;
  contactEmail?: string;
  status?: string;
  buildingIds?: string[];
  buildingNames?: string[];
  bedQuota?: number;
  notes?: string;
  stats?: ContractorStats;
  createdAt?: string;
};

export type ContractorRequest = {
  id: string;
  contractorId: string;
  contractorName: string;
  requestType: "new_worker" | "remove_worker";
  workerName: string;
  employeeCode?: string;
  housingCode?: string;
  jobTitle?: string;
  workerCardNumber?: string;
  workerBirthDate?: string | null;
  workerBirthPlace?: string;
  buildingId?: string | null;
  bedId?: string | null;
  reason?: string;
  stage: "department" | "housing" | "security" | "visitor" | "done" | "rejected";
  createdAt: string;
  departmentApprover?: string;
  housingApprover?: string;
  securityApprover?: string;
  visitorApprover?: string;
  reviewedAt?: string | null;
  reviewNotes?: string;
  submittedBy?: string;
  history?: Array<{ at: string; action: string; stage: string; by: string; notes?: string }>;
  contractor?: { id: string; name: string; department?: string };
  stageLabel?: string;
  isAdd?: boolean;
  isPending?: boolean;
  typeLabel?: string;
  workerAge?: number | null;
  bedLabel?: string;
  roomName?: string;
  formNo?: string;
  workerHousing?: string;
  housingLabel?: string;
  isHoused?: boolean;
  isNonHoused?: boolean;
  targetResidentId?: string | null;
  previousExclusions?: Array<{ at: string; contractorId?: string; contractorName?: string; contractor?: string; reason?: string; notes?: string }>;
};

export type Guest = {
  id: string;
  name: string;
  cardNumber: string;
  birthDate?: string;
  birthPlace?: string;
  fromPlace?: string;
  department?: string;
  approvalBy?: string;
  visitPurpose?: string;
  startDate?: string;
  days?: number;
  endDate?: string;
  status: "staying" | "extended" | "ended" | string;
  statusLabel?: string;
  formNo?: string | null;
  notes?: string;
  extensions?: Array<{
    at: string;
    days: number;
    reason?: string;
    approvalBy?: string;
    sameHousing?: boolean;
    newBedId?: string | null;
    newBedLabel?: string;
    by?: string;
  }>;
  createdAt?: string;
  createdBy?: string;
  endedAt?: string;
  endedBy?: string;
  endReason?: string;
  housing?: {
    bedId?: string | null;
    bedLabel: string;
    roomId?: string | null;
    roomName: string;
    buildingId?: string | null;
    buildingName: string;
    housingType: "internal" | "external";
  } | null;
};

export type ContractorWorker = {
  id: string;
  contractorId: string;
  fullName?: string;
  name?: string;
  company?: string;
  jobTitle?: string;
  employeeCode?: string;
  visitorCode?: string;
  housingCode?: string;
  codesMatch?: boolean | null;
  codeNote?: string;
  status?: string;
  gateStatus?: string;
  awarenessStatus?: string;
  buildingId?: string | null;
  roomId?: string | null;
  bedId?: string | null;
  cardNumber?: string;
  birthDate?: string | null;
  birthPlace?: string;
  age?: number | null;
  location?: string;
  attendanceStatus?: string;
  baseStatus?: string;
  onRemovalCall?: boolean;
  housing?: {
    buildingName: string;
    roomName: string;
    bedLabel: string;
    housingType: "internal" | "external";
  } | null;
};

export type Rotation = {
  id: string;
  bedId: string;
  outgoingResidentId: string;
  incomingResidentId: string;
  scheduledFor: string;
  status: string;
  createdAt?: string;
  createdBy?: string;
  executedAt?: string | null;
  cancelledAt?: string;
  bedLabel?: string;
  roomName?: string;
  buildingName?: string;
  outgoingName?: string;
  incomingName?: string;
};

export type Notification = {
  id: string;
  title: string;
  body?: string;
  kind?: string;
  permission?: string | null;
  link?: string;
  createdAt: string;
  actorName?: string;
  read?: boolean;
};

export type AuditEntry = {
  id: string;
  at: string;
  actorId?: string | null;
  actorName?: string;
  actorUsername?: string;
  action: string;
  entity: string;
  entityId?: string;
  details?: Record<string, unknown>;
};

export type Settings = {
  orgName?: string;
  orgSubtitle?: string;
  buildingLabel?: string;
  defaultPageSize?: number;
  lowVacancyThreshold?: number;
  notifyOnRequestStage?: boolean;
  notifyOnLowVacancy?: boolean;
  requireEmployeeCode?: boolean;
  minWorkerAge?: number;
  smsTemplates?: { stage?: string; done?: string; rejected?: string };
  portals?: { guests?: boolean; employees?: boolean; contractors?: boolean; subcontractors?: boolean };
  features?: Record<string, boolean>;
  attendanceShifts?: string[];
  lookups?: {
    companies?: string[];
    departments?: string[];
    jobTitles?: string[];
    dutyTypes?: string[];
    shiftTables?: string[];
    originalHousings?: string[];
    serviceTypes?: string[];
    transportTypes?: string[];
    inactiveCompanies?: string[];
  };
};

export type Bootstrap = {
  schemaVersion: number;
  generatedAt: string;
  user: User;
  buildings: Building[];
  rooms: Room[];
  beds: Bed[];
  residents: Resident[];
  requests: HousingRequest[];
  users: User[];
  contractors: Contractor[];
  contractorWorkers: ContractorWorker[];
  contractorRequests: ContractorRequest[];
  roles: Role[];
  rotations: Rotation[];
  settings: Settings;
  permissions: Array<{ id: string; label: string }>;
  notifications: Notification[];
  auditLog?: AuditEntry[];
  tree?: BuildingTree[];
  contractorPortal?: ContractorPortal | null;
  portalClosed?: boolean;
  smsContacts?: Array<{ id: string; name: string; phone: string; department?: string }>;
  attendanceRecords?: AttendanceRecord[];
  attendanceStatuses?: string[];
  emergencyStages?: EmergencyStage[];
  emergencyModes?: EmergencyMode[];
  emergency?: EmergencyState | null;
  meta: {
    mode: string;
    serverTime: string;
    version: string;
    counts: Record<string, number>;
    pendingCounts: Record<string, number>;
    role: "staff" | "contractor";
    revision?: number;
    canViewAudit?: boolean;
    canManageUsers?: boolean;
    canManageSettings?: boolean;
  };
};

export type BuildingTree = Building & {
  rooms: Array<Room & { beds: Bed[] }>;
  roomCount: number;
  bedCount: number;
  occupiedCount: number;
  freeCount: number;
  occupancyPercent: number;
  residentCount: number;
};

export type ContractorPortal = {
  contractor: Contractor;
  workers: Resident[];
  registeredWorkers: ContractorWorker[];
  requests: ContractorRequest[];
};

export type Dashboard = {
  generatedAt: string;
  date: string;
  totals: Record<string, number>;
  requestStages: Record<string, number>;
  contractorRequestStages: Record<string, number>;
  housingRequestStatuses: Record<string, number>;
  requestStagesLabels: Record<string, string>;
  monthlyRequests: Array<{ month: string; count: number }>;
  buildings: BuildingTree[];
  contractors: Array<{
    id: string;
    name: string;
    type?: string;
    workerCount: number;
    capacity: number;
    freeQuota: number;
    physicalBeds: number;
    occupiedBeds: number;
    freePhysicalBeds: number;
    occupancyPercent: number;
    buildings: number;
    pendingRequests: number;
  }>;
  attendance: {
    byCompany: GroupRow[];
    byBuilding: GroupRow[];
    byDepartment: GroupRow[];
    byService: GroupRow[];
    byGender: GroupRow[];
  };
  recentActivity: AuditEntry[];
};

export type GroupRow = {
  label: string;
  total: number;
  present: number;
  away: number;
  leave: number;
  absent: number;
  assigned: number;
  unassigned: number;
  percent: number;
};

export type ListResponse<T> = {
  items: T[];
  total: number;
  page?: number;
  pageSize?: number;
  pages?: number;
};

export type AttendanceReport = {
  date: string;
  groupBy: string;
  total: number;
  rows: GroupRow[];
  summary: Record<string, number>;
};

/* --------------------- تحضير المتواجدين اليومي (v2.3) --------------------- */

export type AttendanceStatus = "متواجد" | "إجازة" | "غائب" | "غير متواجد";

export type AttendanceStatusCounts = Record<string, number>;

export type AttendanceSummary = {
  total: number;
  marked: number;
  unmarked: number;
  present: number;
  onLeave: number;
  absent: number;
  missing: number;
  notPresent?: number;
};

export type AttendanceWorkerReport = {
  residentId: string;
  name: string;
  employeeCode: string;
  department: string;
  location?: string;
  isHoused?: boolean;
  shift?: string;
  homeLocation?: string;
  dutyStatus?: string;
  dutyLabel?: string;
  presence?: string;
  periodDays?: number;
  presentDays?: number;
  leaveDays?: number;
  absentDays?: number;
  missingDays?: number;
  notPresentDays?: number;
  status: string;
  note: string;
};

export type AttendanceLocationReport = {
  location: string;
  buildingName: string;
  roomName: string;
  bedLabel: string;
  isHoused: boolean;
  total: number;
  byStatus: AttendanceStatusCounts;
  dutyByStatus?: AttendanceStatusCounts;
  workers?: AttendanceWorkerReport[];
};

export type AttendanceDepartmentReport = {
  department: string;
  total: number;
  byStatus: AttendanceStatusCounts;
  dutyByStatus?: AttendanceStatusCounts;
  locations: AttendanceLocationReport[];
};

export type AttendanceCompanyReport = {
  company: string;
  total: number;
  byStatus: AttendanceStatusCounts;
  dutyByStatus?: AttendanceStatusCounts;
  locations: AttendanceLocationReport[];
  departments?: AttendanceDepartmentReport[];
  nonHousedTotal?: number;
  nonHousedWorkers?: AttendanceWorkerReport[];
};

export type AttendanceDailyReport = {
  companies: AttendanceCompanyReport[];
  totals: { total: number; companies: number; byStatus: AttendanceStatusCounts; dutyByStatus?: AttendanceStatusCounts };
};

export type AttendanceRow = {
  residentId: string;
  id: string;
  name: string;
  employeeCode: string;
  cardNumber: string;
  jobTitle: string;
  company: string;
  department: string;
  contractorId?: string | null;
  serviceType: string;
  baseStatus: string;
  homeLocation: string;
  dutyStatus: string;
  dutyLabel?: string;
  suggestedStatus?: string;
  shift?: string;
  housingLevel?: "bed" | "room" | "building" | "none" | string;
  isHoused: boolean;
  isNonHoused: boolean;
  buildingId?: string | null;
  roomId?: string | null;
  bedId?: string | null;
  buildingName: string;
  roomName: string;
  bedLabel: string;
  location: string;
  presence?: string;
  periodDays?: number;
  presentDays?: number;
  leaveDays?: number;
  absentDays?: number;
  missingDays?: number;
  notPresentDays?: number;
  status: string;
  note: string;
  marked: boolean;
  markedBy: string;
  markedByUsername: string;
  markedAt: string;
};

export type AttendancePage = {
  date: string;
  dateFrom?: string;
  dateTo?: string;
  periodDays?: number;
  rangeMode?: boolean;
  rows: AttendanceRow[];
  items: AttendanceRow[];
  total: number;
  summary: AttendanceSummary;
  byStatus: AttendanceStatusCounts;
  report: AttendanceDailyReport;
  statuses: string[];
  defaultStatus: string;
  restDefaultStatus?: string;
  shifts?: string[];
  canManage: boolean;
  scope: "all" | "department" | "contractor" | string;
  scopeCompany?: string;
  scopeCompanies?: string[];
  scopeDepartment?: string;
  scopeDepartments?: string[];
  updatedAt?: string | null;
};

export type AttendanceRecord = {
  id?: string;
  date: string;
  residentId: string;
  status: string;
  shift?: string;
  note?: string;
  markedBy?: string;
  markedByUsername?: string;
  markedById?: string;
  markedAt?: string;
};

/* ------------------------- دليل الشركات والجهات ------------------------- */

export type EntityCompany = {
  name: string;
  workerCount: number;
  housedCount: number;
  unhousedCount: number;
  bedCount: number;
  departments: Array<{ name: string; count: number }>;
  buildings: Array<{ name: string; count: number }>;
};

export type EntityContractor = {
  id?: string;
  name: string;
  type?: string;
  kind: "contractor" | "subcontractor" | string;
  department?: string;
  status?: string;
  contactPhone?: string;
  contactEmail?: string;
  workerCount: number;
  capacity?: number;
  buildingNames?: string[];
};

export type EntitiesDirectory = {
  companies: EntityCompany[];
  contractors: EntityContractor[];
  totals: {
    companies: number;
    contractors: number;
    subcontractors: number;
    workers: number;
    housedWorkers: number;
  };
  generatedAt?: string;
};

/* ---------------------------- وضع الطوارئ (v2.3) --------------------------- */

export type EmergencyMode = "normal" | "yellow" | "orange" | "red";

export type EmergencyStage = {
  id?: string;
  mode: EmergencyMode;
  effectiveFrom: string;
  notes?: string;
  createdBy?: string | null;
  createdByName?: string;
  createdAt?: string;
  updatedBy?: string | null;
  updatedByName?: string;
  updatedAt?: string;
};

export type EmergencyHistoryItem = {
  id?: string | null;
  mode: EmergencyMode;
  modeLabel: string;
  effectiveFrom: string;
  notes: string;
  createdBy?: string | null;
  createdByName: string;
  createdAt: string;
  updatedBy?: string | null;
  updatedByName: string;
  updatedAt: string;
  isFuture: boolean;
  isCurrent: boolean;
};

export type EmergencyState = {
  date: string;
  mode: EmergencyMode;
  label: string;
  description: string;
  effectiveFrom?: string | null;
  history: EmergencyHistoryItem[];
  labels: Record<string, string>;
  descriptions: Record<string, string>;
  modes: EmergencyMode[];
  updated_at?: string | null;
};

export type DutyReport = {
  date: string;
  rows: Array<{
    id: string;
    name: string;
    employeeCode: string;
    company: string;
    department: string;
    shift: string;
    building: string;
    room: string;
    status: string;
    workDays: number;
    restDays: number;
    cycleStart: string;
  }>;
  onDuty: DutyReport["rows"];
  onLeave: DutyReport["rows"];
  summary: Record<string, number>;
};
