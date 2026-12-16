import fs from "fs";
import path from "path";
import crypto from "crypto";
import {
  getRequestFirebaseIdToken,
  fsRestGetDoc,
  fsRestListCollection,
  fsRestSetDoc,
  fsRestDeleteDoc,
  fsRestQueryEq,
} from "./firestoreRest";
import {
  isFirestoreEnabled,
  isSheetsEnabled,
  isAuthoritativeSheetReady,
  getAuthoritativeSheetSnapshot,
  isMemberInAuthoritativeSheetSnapshot,
  hasMemberEverBeenSeenInSheet,
  markPendingReconcile,
  getSyncModeState,
  getPublicSyncMode,
  applyRemoteSyncModeState,
  applyRemoteSyncModeStateDetailed,
  clearPendingReconcile,
  removePendingReconcileIds,
} from "./syncMode";

// 1. Load centralized configuration from firebase-applet-config.json
const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
const rawConfig = fs.readFileSync(configPath, "utf-8");
export const firebaseAppletConfig = JSON.parse(rawConfig);

export const firestoreDb: any = null;
const FS_PROJECT_ID: string = firebaseAppletConfig.projectId || "";
const FS_DATABASE_ID: string = firebaseAppletConfig.firestoreDatabaseId || "(default)";

const quotaFlagPath = path.resolve(process.cwd(), "server/data/firestore_quota.flag");

function isQuotaExhaustedPersisted(): boolean {
  if (fs.existsSync(quotaFlagPath)) {
    try {
      const content = fs.readFileSync(quotaFlagPath, "utf-8").trim();
      const today = new Date().toISOString().slice(0, 10);
      if (content === today) {
        return true;
      } else {
        try { fs.unlinkSync(quotaFlagPath); } catch (e) {}
        return false;
      }
    } catch (e) {
      return false;
    }
  }
  return false;
}

function setQuotaExhaustedPersisted() {
  try {
    if (!fs.existsSync(path.dirname(quotaFlagPath))) {
      fs.mkdirSync(path.dirname(quotaFlagPath), { recursive: true });
    }
    const today = new Date().toISOString().slice(0, 10);
    fs.writeFileSync(quotaFlagPath, today, "utf-8");
  } catch (e) {}
}

let serverFirestoreQuotaExhausted = isQuotaExhaustedPersisted();

export function handleServerFirestoreError(err: any, context: string) {
  if (!err) return;
  const msg = String(err.message || err || "").toLowerCase();
  const code = String(err.code || "").toLowerCase();
  if (
    code === "8" ||
    code.includes("resource-exhausted") ||
    msg.includes("quota") ||
    msg.includes("resource_exhausted") ||
    msg.includes("resource-exhausted") ||
    msg.includes("free daily")
  ) {
    if (!serverFirestoreQuotaExhausted) {
      serverFirestoreQuotaExhausted = true;
      setQuotaExhaustedPersisted();
      console.warn(`[${context}] Firestore daily free quota reached. Server seamlessly operating in local JSON database mode.`);
    }
  } else if (code.includes("permission-denied") || msg.includes("permission")) {
    // Expected when the current caller lacks Firestore rule privilege for this collection; local JSON fallback remains authoritative.
  } else {
    console.warn(`[${context}] Firestore notice:`, err?.message || err);
  }
}

export function isServerFirestoreAvailable(): boolean {
  if (!isFirestoreEnabled()) return false;
  return Boolean(FS_PROJECT_ID && getRequestFirebaseIdToken() && !serverFirestoreQuotaExhausted);
}

export const TRUSTED_OWNER_EMAIL = "deodatusmaliti2@gmail.com";

// Local JSON fallback stores for offline/unprovisioned Firestore state
const membersJsonPath = path.resolve(process.cwd(), "server/data/members.json");
const usersJsonPath = path.resolve(process.cwd(), "server/data/users.json");
const submissionsJsonPath = path.resolve(process.cwd(), "server/data/submissions.json");
const logsJsonPath = path.resolve(process.cwd(), "server/data/logs.json");
const deletedIdsJsonPath = path.resolve(process.cwd(), "server/data/deleted_ids.json");
const rootDeletedIdsJsonPath = path.resolve(process.cwd(), "data/deleted_ids.json");
const contactsJsonPath = path.resolve(process.cwd(), "server/data/contacts.json");
const rootContactsJsonPath = path.resolve(process.cwd(), "data/contacts.json");
const branchesJsonPath = path.resolve(process.cwd(), "server/data/branches.json");
const rootBranchesJsonPath = path.resolve(process.cwd(), "data/branches.json");
const deletedBranchesJsonPath = path.resolve(process.cwd(), "server/data/deleted_branches.json");

const clanDataJsonPath = path.resolve(process.cwd(), "siara-maina-clan-data.json");
const rootMembersJsonPath = path.resolve(process.cwd(), "data/members.json");

function readJsonFile(filePath: string): any[] {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf-8"));
    }
  } catch (e) {}
  return [];
}

function writeJsonFile(filePath: string, data: any) {
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
  } catch (e) {}
}

export function syncClanDataFiles(membersList: any[]) {
  const activeOnly = Array.isArray(membersList) ? membersList.filter(m => m && !m.deleted && m.active !== false) : [];
  try {
    writeJsonFile(membersJsonPath, activeOnly);
    writeJsonFile(rootMembersJsonPath, activeOnly);
    writeJsonFile(clanDataJsonPath, activeOnly);
  } catch (e) {}
}

export interface DeletedRecordEntry {
  id: string;
  clanMemberNumber?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  nameKey?: string;
  deletedAt: string;
  deletedBy?: string;
  sheetConfirmedDeletedAt?: string;
}

export function getDeletedRegistry(): DeletedRecordEntry[] {
  const fromServer = readJsonFile(deletedIdsJsonPath);
  const fromRoot = readJsonFile(rootDeletedIdsJsonPath);
  const map = new Map<string, DeletedRecordEntry>();
  [...fromServer, ...fromRoot].forEach(entry => {
    if (entry && entry.id) {
      map.set(String(entry.id).trim(), entry);
    }
  });
  return Array.from(map.values());
}

export function recordDeletion(id: string, member?: any, deletedBy: string = "system") {
  if (!id) return;
  const list = getDeletedRegistry();
  const idStr = String(id).trim();
  const normIdStr = normalizeCanonicalIdKey(idStr);
  const rawClan = String(member?.clanMemberNumber || member?.clan_member_number || "").trim().toUpperCase();
  const clanNum =
    /^CLAN/i.test(rawClan) || (/^[0-9]+$/.test(rawClan) && !rawClan.includes("MALITI") && !rawClan.includes("SIARA"))
      ? rawClan.replace(/\s+/g, "-")
      : "";
  const email = String(member?.email || "").trim().toLowerCase();
  const firstName = String(member?.firstName || member?.first_name || "").trim();
  const lastName = String(member?.lastName || member?.last_name || "").trim();
  const fnLower = firstName.toLowerCase();
  const lnLower = lastName.toLowerCase();
  const nameKey = (fnLower && lnLower) ? `${fnLower}_${lnLower}` : "";

  const exists = list.some(d => {
    if (!d) return false;
    const dId = String(d.id || "").trim();
    const dClan = String(d.clanMemberNumber || "").trim().toUpperCase().replace(/\s+/g, "-");
    const dEmail = String(d.email || "").trim().toLowerCase();
    return (
      dId === idStr ||
      (normIdStr && normalizeCanonicalIdKey(dId) === normIdStr) ||
      (clanNum && dClan === clanNum) ||
      (email && dEmail === email)
    );
  });
  if (!exists) {
    list.push({
      id: idStr,
      clanMemberNumber: clanNum || undefined,
      email: email || undefined,
      firstName: firstName || undefined,
      lastName: lastName || undefined,
      nameKey: nameKey || undefined,
      deletedAt: new Date().toISOString(),
      deletedBy
    });
    writeJsonFile(deletedIdsJsonPath, list);
    writeJsonFile(rootDeletedIdsJsonPath, list);
  }

  // Also purge ONLY the exact deleted member (by ID, explicit Clan Member Number, or Email) from members.json
  // NEVER purge distinct active members who happen to share the same firstName + lastName!
  const members = readJsonFile(membersJsonPath);
  const filtered = members.filter((m: any) => {
    if (!m) return false;
    const mId = String(m.id || m.recordId || "").trim();
    const mNormId = normalizeCanonicalIdKey(mId);
    const mRawClan = String(m.clanMemberNumber || "").trim().toUpperCase();
    const mClan =
      /^CLAN/i.test(mRawClan) || (/^[0-9]+$/.test(mRawClan) && !mRawClan.includes("MALITI") && !mRawClan.includes("SIARA"))
        ? mRawClan.replace(/\s+/g, "-")
        : "";
    const mEmail = String(m.email || "").trim().toLowerCase();

    if (mId && (mId === idStr || (normIdStr && mNormId === normIdStr))) return false;
    if (clanNum && mClan && mClan === clanNum) return false;
    if (email && mEmail && mEmail === email) return false;
    return true;
  });
  writeJsonFile(membersJsonPath, filtered);
}

export function markDeletionConfirmedOnSheet(ids: string[]) {
  if (!Array.isArray(ids) || ids.length === 0) return;
  const idSet = new Set(ids.map((s) => String(s || "").trim()).filter(Boolean));
  if (idSet.size === 0) return;
  const list = getDeletedRegistry();
  const nowIso = new Date().toISOString();
  let modified = false;
  list.forEach((d) => {
    if (d && d.id && idSet.has(String(d.id).trim())) {
      d.sheetConfirmedDeletedAt = nowIso;
      modified = true;
    }
  });
  if (modified) {
    writeJsonFile(deletedIdsJsonPath, list);
    writeJsonFile(rootDeletedIdsJsonPath, list);
  }
}

export function unrecordDeletion(id: string, member?: any) {
  if (!id && !member) return;
  const list = getDeletedRegistry();
  const idStr = String(id || "").trim();
  const clanStr = String(member?.clanMemberNumber || member?.clan_member_number || "").trim().toUpperCase();
  const emailStr = String(member?.email || "").trim().toLowerCase();
  const fnLower = String(member?.firstName || member?.first_name || "").trim().toLowerCase();
  const lnLower = String(member?.lastName || member?.last_name || "").trim().toLowerCase();
  const nameKey = fnLower && lnLower ? `${fnLower}_${lnLower}` : "";

  const filtered = list.filter((d) => {
    if (!d) return false;
    if (idStr && (d.id === idStr || d.clanMemberNumber === idStr)) return false;
    if (clanStr && d.clanMemberNumber && d.clanMemberNumber.toUpperCase() === clanStr) return false;
    if (emailStr && d.email && d.email.toLowerCase() === emailStr) return false;
    if (nameKey && d.nameKey && d.nameKey === nameKey) return false;
    return true;
  });
  if (filtered.length !== list.length) {
    writeJsonFile(deletedIdsJsonPath, filtered);
    writeJsonFile(rootDeletedIdsJsonPath, filtered);
  }
}

export function isMemberIdDeleted(
  id?: string,
  clanNum?: string,
  email?: string,
  _firstName?: string,
  _lastName?: string
): boolean {
  const list = getDeletedRegistry();
  const idStr = String(id || "").trim();
  const rawClan = String(clanNum || "").trim().toUpperCase();
  const clanStr =
    /^CLAN/i.test(rawClan) || (/^[0-9]+$/.test(rawClan) && !rawClan.includes("MALITI")) ? rawClan : "";
  const emailStr = String(email || "").trim().toLowerCase();
  const now = Date.now();

  return list.some((d) => {
    if (!d) return false;
    const deletedMs = d.deletedAt ? new Date(d.deletedAt).getTime() : 0;
    const confirmedMs = d.sheetConfirmedDeletedAt ? new Date(d.sheetConfirmedDeletedAt).getTime() : 0;

    // Once Google Sheets has confirmed row removal and the 20s stale-read grace window has elapsed,
    // allow the user to intentionally re-add the person on Google Sheets (or Ctrl+Z undo) without permanent blocking.
    if (confirmedMs > 0 && now - confirmedMs > 20000) {
      return false;
    }

    const idMatches = Boolean(idStr && d.id && String(d.id).trim() === idStr);
    const dClan = String(d.clanMemberNumber || "").trim().toUpperCase();
    const clanMatches = Boolean(clanStr && dClan && dClan === clanStr);
    const emailMatches = Boolean(emailStr && d.email && String(d.email).trim().toLowerCase() === emailStr);

    if (idMatches || clanMatches || emailMatches) {
      // Block re-import of deleted members for 24 hours to prevent background sync resurrection/duplication
      return !deletedMs || now - deletedMs < 24 * 60 * 60 * 1000;
    }
    return false;
  });
}

export interface ClanMemberRecord {
  id: string;
  recordId: string;
  clanMemberNumber?: string;
  firstName: string;
  middleName?: string;
  lastName: string;
  sex?: string;
  branchType?: string;
  honorific?: string;
  dob?: string;
  placeOfBirth?: string;
  birthPeriod?: string;
  deceased: boolean;
  lifeStatus?: string;
  dod?: string;
  ageCategory?: string;
  deathAge?: string;
  causeOfDeath?: string;
  fatherId?: string;
  motherId?: string;
  spouseId?: string;
  siblingIds?: string[];
  maritalStatus?: string;
  education?: string;
  course?: string;
  employment?: string;
  occupation?: string;
  organization?: string;
  religion?: string;
  denomination?: string;
  phone?: string;
  whatsapp?: string;
  email?: string;
  location?: string;
  photoFile?: string;
  narrative?: string;
  photo?: string;
  storedPhoto?: string;
  version: number;
  active: boolean;
  deleted: boolean;
  deletedAt?: string | null;
  createdBy: string;
  lastModifiedBy: string;
  createdAt: string;
  updatedAt: string;
  submissionId?: string;
}

export interface AppUserProfile {
  uid: string;
  email: string;
  displayName: string;
  role: "admin" | "editor" | "viewer";
  branch?: string;
  approved: boolean;
  active: boolean;
  pendingRoleAssignment?: boolean;
  registeredRemotely?: boolean;
  createdAt: string;
  lastLoginAt: string;
}

export interface ActivityLogEntry {
  id: string;
  eventType: string;
  action: string;
  actorEmail: string;
  actorUid?: string;
  actorRole?: string;
  targetId?: string;
  details?: string;
  timestamp: string;
}

export interface ContactInquiry {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  recipientEmail: string;
  status: "unread" | "read" | "replied";
  emailDispatched: boolean;
  emailDispatchChannel?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface GenealogyBranchRecord {
  id: string;
  name: string;
  parentBranchId: string;
  tier: "foundational" | "primary" | "sub-branch" | "house" | "collateral";
  rootAncestorId: string;
  color: string;
  originRegion: string;
  foundingEra: string;
  description: string;
  sortOrder: number;
  isCore: boolean;
  active: boolean;
  createdBy?: string;
  createdByEmail?: string;
  updatedBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export const CORE_GENEALOGY_BRANCHES_SERVER: GenealogyBranchRecord[] = [
  {
    id: "heritage",
    name: "Foundational Ancestry",
    parentBranchId: "",
    tier: "foundational",
    rootAncestorId: "ngowi1",
    color: "#d97706",
    originRegion: "Marangu Moye, Kilimanjaro",
    foundingEra: "c. 1800s",
    description:
      "Foundational ancestral lineage beginning with NGOWI I (Mkamba Aliyetokea Marangu Moye) and early clan forebears.",
    sortOrder: 0,
    isCore: true,
    active: true,
  },
  {
    id: "siara",
    name: "Siara Branch",
    parentBranchId: "heritage",
    tier: "primary",
    rootAncestorId: "siara",
    color: "#0284c7",
    originRegion: "Kilimanjaro, Tanzania & Diaspora",
    foundingEra: "Early 1900s",
    description:
      "Primary lineage descending from James Siara, encompassing multiple generational households across East Africa and abroad.",
    sortOrder: 10,
    isCore: true,
    active: true,
  },
  {
    id: "maliti",
    name: "Maliti Family",
    parentBranchId: "siara",
    tier: "sub-branch",
    rootAncestorId: "josephMaliti",
    color: "#0d9488",
    originRegion: "Kilimanjaro, Tanzania & Diaspora",
    foundingEra: "Mid-1900s",
    description:
      "Distinguished family sub-branch within the Siara lineage descending from Joseph Maliti.",
    sortOrder: 20,
    isCore: true,
    active: true,
  },
  {
    id: "maina",
    name: "Maina Branch",
    parentBranchId: "heritage",
    tier: "primary",
    rootAncestorId: "maina",
    color: "#e11d48",
    originRegion: "Kilimanjaro, Tanzania & Beyond",
    foundingEra: "Early 1900s",
    description:
      "Primary lineage descending from Maina, preserving collateral family histories and descendants.",
    sortOrder: 30,
    isCore: true,
    active: true,
  },
  {
    id: "masaki",
    name: "Masaki Branch",
    parentBranchId: "heritage",
    tier: "primary",
    rootAncestorId: "member-1788457645229",
    color: "#7c3aed",
    originRegion: "Kilimanjaro & Regional Diaspora",
    foundingEra: "Early 1900s",
    description:
      "Lineage of the Masaki branch documented within the SiaraMaina clan records.",
    sortOrder: 40,
    isCore: true,
    active: true,
  },
];

const CORE_BRANCH_ID_SET = new Set(CORE_GENEALOGY_BRANCHES_SERVER.map((b) => b.id));
const VALID_BRANCH_TIERS = new Set(["foundational", "primary", "sub-branch", "house", "collateral"]);

function slugifyServerBranchId(input: any): string {
  return String(input || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_\-\s]+/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
}

function sanitizeServerBranchColor(hex: any, fallback = "#15803d"): string {
  const clean = String(hex || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
    return ("#" + clean[1] + clean[1] + clean[2] + clean[2] + clean[3] + clean[3]).toLowerCase();
  }
  return fallback;
}

export function sanitizeBranchRecord(raw: any): GenealogyBranchRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const id = slugifyServerBranchId(raw.id || raw.key || raw.slug || "");
  if (!id || !/^[a-zA-Z0-9_\-]+$/.test(id)) return null;
  const coreDefault = CORE_GENEALOGY_BRANCHES_SERVER.find((b) => b.id === id);
  const name = String(raw.name || (coreDefault ? coreDefault.name : id)).trim().slice(0, 120);
  if (!name) return null;
  const rawTier = String(raw.tier || (coreDefault ? coreDefault.tier : "sub-branch")).toLowerCase().trim();
  const tier = (VALID_BRANCH_TIERS.has(rawTier) ? rawTier : "sub-branch") as GenealogyBranchRecord["tier"];
  let parentBranchId = slugifyServerBranchId(
    raw.parentBranchId !== undefined ? raw.parentBranchId : coreDefault ? coreDefault.parentBranchId : ""
  );
  if (parentBranchId === id) parentBranchId = "";
  const sortNum = Number(raw.sortOrder);

  const out: GenealogyBranchRecord = {
    id,
    name,
    parentBranchId: parentBranchId.slice(0, 64),
    tier,
    rootAncestorId: String(
      raw.rootAncestorId !== undefined ? raw.rootAncestorId : coreDefault ? coreDefault.rootAncestorId : ""
    )
      .trim()
      .slice(0, 128),
    color: sanitizeServerBranchColor(raw.color || (coreDefault ? coreDefault.color : "#15803d")),
    originRegion: String(
      raw.originRegion !== undefined ? raw.originRegion : coreDefault ? coreDefault.originRegion : ""
    )
      .trim()
      .slice(0, 200),
    foundingEra: String(
      raw.foundingEra !== undefined ? raw.foundingEra : coreDefault ? coreDefault.foundingEra : ""
    )
      .trim()
      .slice(0, 80),
    description: String(
      raw.description !== undefined ? raw.description : coreDefault ? coreDefault.description : ""
    )
      .trim()
      .slice(0, 2000),
    sortOrder:
      Number.isFinite(sortNum) && sortNum >= 0 && sortNum <= 9999
        ? Math.round(sortNum)
        : coreDefault
          ? coreDefault.sortOrder
          : 100,
    isCore: CORE_BRANCH_ID_SET.has(id) ? true : Boolean(raw.isCore),
    active: raw.active !== false,
  };
  if (raw.createdBy) out.createdBy = String(raw.createdBy).slice(0, 128);
  if (raw.createdByEmail) out.createdByEmail = String(raw.createdByEmail).toLowerCase().trim().slice(0, 254);
  if (raw.updatedBy) out.updatedBy = String(raw.updatedBy).toLowerCase().trim().slice(0, 254);
  if (raw.createdAt) out.createdAt = String(raw.createdAt).slice(0, 64);
  if (raw.updatedAt) out.updatedAt = String(raw.updatedAt).slice(0, 64);
  return out;
}

export function computeBranchesDataHash(branches: GenealogyBranchRecord[]): string {
  const normalized = (Array.isArray(branches) ? branches : [])
    .filter((b) => b && b.id && b.active !== false)
    .map((b) =>
      [
        b.id,
        b.name,
        b.parentBranchId || "",
        b.tier || "",
        b.rootAncestorId || "",
        b.color || "",
        b.originRegion || "",
        b.foundingEra || "",
        b.sortOrder ?? 100,
        b.updatedAt || "",
      ].join("|")
    )
    .sort()
    .join("\n");
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

function getDeletedBranchesMap(): Map<string, number> {
  const map = new Map<string, number>();
  const list = readJsonFile(deletedBranchesJsonPath);
  if (Array.isArray(list)) {
    for (const item of list) {
      if (item && item.id) {
        const id = slugifyServerBranchId(item.id);
        const ts = item.deletedAt ? Date.parse(String(item.deletedAt)) || 0 : 0;
        if (id && !CORE_BRANCH_ID_SET.has(id)) {
          map.set(id, ts);
        }
      }
    }
  }
  return map;
}

function recordBranchDeletion(branchId: string, deletedBy = "system") {
  const id = slugifyServerBranchId(branchId);
  if (!id || CORE_BRANCH_ID_SET.has(id)) return;
  const list = readJsonFile(deletedBranchesJsonPath).filter((x: any) => x && slugifyServerBranchId(x.id) !== id);
  list.push({ id, deletedAt: new Date().toISOString(), deletedBy });
  writeJsonFile(deletedBranchesJsonPath, list.slice(-200));
}

function unrecordBranchDeletion(branchId: string) {
  const id = slugifyServerBranchId(branchId);
  if (!id) return;
  const list = readJsonFile(deletedBranchesJsonPath);
  const filtered = list.filter((x: any) => x && slugifyServerBranchId(x.id) !== id);
  if (filtered.length !== list.length) {
    writeJsonFile(deletedBranchesJsonPath, filtered);
  }
}

function readLocalBranchesMerged(): GenealogyBranchRecord[] {
  const deletedMap = getDeletedBranchesMap();
  const byId = new Map<string, GenealogyBranchRecord>();
  CORE_GENEALOGY_BRANCHES_SERVER.forEach((b) => byId.set(b.id, { ...b }));
  const rootList = readJsonFile(rootBranchesJsonPath);
  const serverList = readJsonFile(branchesJsonPath);
  const allRaw = [...(Array.isArray(rootList) ? rootList : []), ...(Array.isArray(serverList) ? serverList : [])];
  for (const raw of allRaw) {
    const norm = sanitizeBranchRecord(raw);
    if (!norm || norm.active === false) continue;
    const deletedTs = deletedMap.get(norm.id);
    if (deletedTs !== undefined) {
      const updatedTs = norm.updatedAt ? Date.parse(norm.updatedAt) || 0 : 0;
      if (!updatedTs || updatedTs <= deletedTs) continue;
    }
    const existing = byId.get(norm.id);
    if (!existing) {
      byId.set(norm.id, norm);
    } else {
      const exMs = existing.updatedAt ? Date.parse(existing.updatedAt) || 0 : 0;
      const inMs = norm.updatedAt ? Date.parse(norm.updatedAt) || 0 : 0;
      if (inMs >= exMs || (!existing.updatedAt && norm.updatedAt)) {
        byId.set(norm.id, norm);
      }
    }
  }
  return Array.from(byId.values()).sort((a, b) =>
    a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.name.localeCompare(b.name)
  );
}

function writeLocalBranchesFiles(branches: GenealogyBranchRecord[]) {
  const clean = (Array.isArray(branches) ? branches : [])
    .map((b) => sanitizeBranchRecord(b))
    .filter((b): b is GenealogyBranchRecord => Boolean(b && b.active !== false))
    .sort((a, b) => (a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.name.localeCompare(b.name)));
  writeJsonFile(branchesJsonPath, clean);
  writeJsonFile(rootBranchesJsonPath, clean);
}

const SHEET_ALIAS_KEYS_TO_STRIP = new Set([
  "Member ID",
  "MemberID",
  "Record ID",
  "Clan Member Number",
  "First Name",
  "Middle Name",
  "Last Name",
  "Photo",
  "Photo URL",
  "Passport-Style Image",
  "Sibling Profiles",
  "_sheetRowHint",
  "_needsIdWriteback",
  "_rawHadBlankId",
]);

const OPTIONAL_STRING_FIELDS = new Set([
  "recordId",
  "clanMemberNumber",
  "firstName",
  "middleName",
  "lastName",
  "sex",
  "branchType",
  "honorific",
  "dob",
  "placeOfBirth",
  "birthPeriod",
  "lifeStatus",
  "dod",
  "ageCategory",
  "deathAge",
  "causeOfDeath",
  "fatherId",
  "motherId",
  "spouseId",
  "maritalStatus",
  "education",
  "course",
  "employment",
  "occupation",
  "organization",
  "religion",
  "denomination",
  "phone",
  "whatsapp",
  "email",
  "location",
  "photoFile",
  "narrative",
  "photo",
  "storedPhoto",
  "photoUrl",
  "createdBy",
  "createdByEmail",
  "addedBy",
  "userId",
  "lastModifiedBy",
  "createdAt",
  "updatedAt",
  "submissionId",
]);

export function sanitizeMemberId(rawId: string): string {
  const cleaned = String(rawId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_\-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned;
}

export function toFirestoreMemberDocId(rawId: string): string {
  const s = String(rawId || "").trim();
  if (!s) return "";
  if (/^CLAN\s+\d+$/i.test(s)) {
    return s.replace(/\s+/g, "-").toUpperCase();
  }
  return sanitizeMemberId(s) || s;
}

export function sanitizeForFirestore(obj: any): any {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeForFirestore);
  const clean: any = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (SHEET_ALIAS_KEYS_TO_STRIP.has(k) || k.startsWith("_")) continue;
    if (OPTIONAL_STRING_FIELDS.has(k)) {
      if (v === null) {
        clean[k] = "";
      } else {
        clean[k] = String(v);
      }
      continue;
    }
    if (k === "deceased" || k === "active" || k === "deleted") {
      clean[k] = Boolean(v);
      continue;
    }
    if (k === "siblingIds") {
      clean[k] = Array.isArray(v) ? v.map((s) => String(s || "").trim()).filter(Boolean) : [];
      continue;
    }
    clean[k] = (v && typeof v === "object" && !Array.isArray(v)) ? sanitizeForFirestore(v) : v;
  }
  if (typeof clean.id === "string" && clean.id && (/^CLAN\s+\d+$/i.test(clean.id) || /\s/.test(clean.id))) {
    const safeId = toFirestoreMemberDocId(clean.id);
    if (safeId) {
      clean.id = safeId;
      if (Object.prototype.hasOwnProperty.call(clean, "recordId")) {
        clean.recordId = safeId;
      }
    }
  } else if (typeof clean.recordId === "string" && clean.recordId && (/^CLAN\s+\d+$/i.test(clean.recordId) || /\s/.test(clean.recordId))) {
    const safeRecId = toFirestoreMemberDocId(clean.recordId);
    if (safeRecId) {
      clean.recordId = safeRecId;
    }
  }
  return clean;
}

export function generateStableMemberId(raw: any): string {
  if (raw.id && String(raw.id).trim()) return String(raw.id).trim();
  if (raw.recordId && String(raw.recordId).trim()) return String(raw.recordId).trim();
  const fn = String(raw.firstName || raw.first_name || "").trim().toLowerCase();
  const mn = String(raw.middleName || raw.middle_name || "").trim().toLowerCase();
  const ln = String(raw.lastName || raw.last_name || "").trim().toLowerCase();
  const branch = String(raw.branchType || raw.branch || "heritage").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  const phone = String(raw.phone || raw.mobile || "").replace(/\D/g, "");
  const dob = String(raw.dob || "").trim().replace(/[^a-z0-9]/gi, "");

  const parts = [fn, mn, ln, branch, phone, dob].filter(Boolean);
  const slug = parts.join("-").replace(/[^a-z0-9\-]/g, "").slice(0, 40);
  return `rec_${slug || "member_" + Date.now()}`;
}

export function deduplicateMembersList(list: ClanMemberRecord[]): ClanMemberRecord[] {
  if (!Array.isArray(list)) return [];
  const idMap = new Map<string, ClanMemberRecord>();
  const clanMap = new Map<string, ClanMemberRecord>();
  const emailMap = new Map<string, ClanMemberRecord>();
  const cleaned: ClanMemberRecord[] = [];

  list.forEach(m => {
    if (!m) return;
    const mId = String(m.id || m.recordId || "").trim();
    const rawClan = String(m.clanMemberNumber || "").trim().toUpperCase();
    const isExplicitClanNum = /^CLAN/i.test(rawClan) || (/^[0-9]+$/.test(rawClan) && !rawClan.includes("MALITI") && !rawClan.includes("SIARA"));
    const clanNum = isExplicitClanNum ? rawClan : "";
    const emailKey = String(m.email || "").trim().toLowerCase();

    let existing: ClanMemberRecord | null = null;
    if (mId && idMap.has(mId)) existing = idMap.get(mId)!;
    else if (clanNum && clanMap.has(clanNum)) existing = clanMap.get(clanNum)!;
    else if (emailKey && emailMap.has(emailKey)) existing = emailMap.get(emailKey)!;

    if (existing) {
      Object.keys(m).forEach(k => {
        const val = (m as any)[k];
        if (val !== undefined && val !== "" && val !== null && val !== "Not Recorded") {
          if (!(existing as any)[k] || (existing as any)[k] === "Not Recorded") {
            (existing as any)[k] = val;
          }
        }
      });
    } else {
      if (mId) idMap.set(mId, m);
      if (clanNum) clanMap.set(clanNum, m);
      if (emailKey) emailMap.set(emailKey, m);
      cleaned.push(m);
    }
  });

  return cleaned;
}

function normalizeCanonicalIdKey(val: any): string {
  return String(val || "").trim().replace(/\s+/g, "-").toLowerCase();
}

function parseRecordTimestampMs(rec: any): number {
  if (!rec) return 0;
  const raw = rec.updatedAt || rec.lastModified || rec.createdAt || "";
  if (!raw) return 0;
  const ms = Date.parse(String(raw));
  return Number.isNaN(ms) ? 0 : ms;
}

function pickNewerMemberRecord(
  localRec: ClanMemberRecord | null | undefined,
  remoteRec: ClanMemberRecord | null | undefined
): ClanMemberRecord {
  if (!localRec) return remoteRec as ClanMemberRecord;
  if (!remoteRec) return localRec;

  const localMs = parseRecordTimestampMs(localRec);
  const remoteMs = parseRecordTimestampMs(remoteRec);

  // Strictly newer timestamp always wins so stale Firestore docs never revert fresh local/Sheet edits
  if (localMs > remoteMs) return localRec;
  if (remoteMs > localMs) return remoteRec;

  const localVer = Number(localRec.version || 0);
  const remoteVer = Number(remoteRec.version || 0);
  if (remoteVer > localVer) return remoteRec;
  return localRec;
}

function normalizeBranchDisplayLabel(val: any): string {
  const s = String(val || "").trim();
  const map: Record<string, string> = {
    heritage: "Foundational Ancestry",
    siara: "Siara Branch",
    maina: "Maina Branch",
    maliti: "Maliti Family",
  };
  return map[s.toLowerCase()] || s;
}

function normalizeRelText(val: any): string {
  return String(val || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[.,;:'"`]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function stripHonorificPrefix(text: string): string {
  return String(text || "")
    .trim()
    .replace(/^(?:mzee|dr|prof|rev|fr|sr|eng|hon|chief|mr|mrs|ms|miss|mama|baba)\.?\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

const FUZZY_NAME_MATCH_THRESHOLD = 0.75;
const EXACT_ONLY_SHORT_TOKENS = /^(?:i|ii|iii|iv|v|vi|vii|viii|ix|x|jr|sr)$/;

function damerauLevenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function isOrderedSubsequence(shorter: string, longer: string): boolean {
  let si = 0;
  for (let li = 0; li < longer.length && si < shorter.length; li++) {
    if (shorter[si] === longer[li]) si++;
  }
  return si === shorter.length;
}

export function computeFuzzyTokenSimilarity(aRaw: string, bRaw: string): number {
  const a = String(aRaw || "").trim().toLowerCase();
  const b = String(bRaw || "").trim().toLowerCase();
  if (!a || !b) return 0;
  if (a === b) return 1;
  // Never fuzzy-match Roman numerals (I vs II) or 1-2 char tokens
  if (a.length <= 2 || b.length <= 2 || EXACT_ONLY_SHORT_TOKENS.test(a) || EXACT_ONLY_SHORT_TOKENS.test(b)) {
    return 0;
  }
  const maxLen = Math.max(a.length, b.length);
  const dist = damerauLevenshteinDistance(a, b);
  let sim = 1 - dist / maxLen;

  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter.length >= 4 && shorter.slice(0, 2) === longer.slice(0, 2)) {
    if (longer.startsWith(shorter)) {
      const prefixSim = Math.min(0.97, 0.72 + 0.25 * (shorter.length / longer.length));
      if (prefixSim > sim) sim = prefixSim;
    } else if (shorter.length / longer.length >= 0.55 && isOrderedSubsequence(shorter, longer)) {
      const subseqSim = Math.min(0.92, 0.62 + 0.28 * (shorter.length / longer.length));
      if (subseqSim > sim) sim = subseqSim;
    }
  }
  return Math.max(0, Math.min(1, sim));
}

function scoreOrderedTokenSequence(qTokens: string[], targetTokens: string[]): number {
  if (qTokens.length === 0 || qTokens.length !== targetTokens.length) return 0;
  let sum = 0;
  for (let i = 0; i < qTokens.length; i++) {
    const qt = qTokens[i];
    const tt = targetTokens[i];
    if (!qt || !tt) return 0;
    let s = 0;
    if (qt === tt) {
      s = 1;
    } else if (qt.length === 1 && !EXACT_ONLY_SHORT_TOKENS.test(tt) && tt.startsWith(qt)) {
      s = 0.85;
    } else {
      s = computeFuzzyTokenSimilarity(qt, tt);
    }
    if (s < 0.55) return 0;
    sum += s;
  }
  const avgTok = sum / qTokens.length;
  const qStr = qTokens.join(" ");
  const tStr = targetTokens.join(" ");
  const strSim = 1 - damerauLevenshteinDistance(qStr, tStr) / Math.max(qStr.length, tStr.length);
  return Math.max(0, Math.min(1, Math.max(avgTok, strSim)));
}

function scoreUnorderedTokenSubset(qTokens: string[], targetTokens: string[]): number {
  if (qTokens.length === 0 || targetTokens.length < qTokens.length) return 0;
  const pairs: Array<{ qi: number; ti: number; s: number }> = [];
  for (let qi = 0; qi < qTokens.length; qi++) {
    const qt = qTokens[qi];
    for (let ti = 0; ti < targetTokens.length; ti++) {
      const tt = targetTokens[ti];
      let s = 0;
      if (qt === tt) {
        s = 1;
      } else if (qt.length === 1 && !EXACT_ONLY_SHORT_TOKENS.test(tt) && tt.startsWith(qt)) {
        s = 0.85;
      } else {
        s = computeFuzzyTokenSimilarity(qt, tt);
      }
      if (s >= 0.55) {
        pairs.push({ qi, ti, s });
      }
    }
  }
  pairs.sort((a, b) => b.s - a.s);
  const usedQ = new Set<number>();
  const usedT = new Set<number>();
  let sum = 0;
  for (const p of pairs) {
    if (usedQ.has(p.qi) || usedT.has(p.ti)) continue;
    usedQ.add(p.qi);
    usedT.add(p.ti);
    sum += p.s;
    if (usedQ.size === qTokens.length) break;
  }
  if (usedQ.size !== qTokens.length) return 0;
  return Math.max(0, Math.min(1, sum / qTokens.length));
}

export function resolveMemberRelationReference(
  rawVal: any,
  membersPool: any[],
  options?: {
    selfMember?: any;
    roleHint?: "father" | "mother" | "spouse" | "sibling" | string;
    onlyWhenActiveMatch?: boolean;
  }
): string {
  const rawStr = String(rawVal || "").trim();
  if (!rawStr) return "";

  const pool = Array.isArray(membersPool)
    ? membersPool.filter((m) => {
        if (!m) return false;
        if (options?.onlyWhenActiveMatch !== false && (m.deleted || m.active === false)) return false;
        return Boolean(m.id || m.recordId);
      })
    : [];

  if (pool.length === 0) {
    const bracketMatch = rawStr.match(/\[([^\]]+)\]/);
    return bracketMatch && bracketMatch[1] ? bracketMatch[1].trim() : rawStr;
  }

  const selfId = String(options?.selfMember?.id || options?.selfMember?.recordId || "").trim();
  const selfNormId = selfId ? normalizeCanonicalIdKey(selfId) : "";
  const isSelf = (m: any): boolean => {
    if (!selfId) return false;
    const mid = String(m.id || m.recordId || "").trim();
    if (!mid) return false;
    return mid === selfId || (selfNormId !== "" && normalizeCanonicalIdKey(mid) === selfNormId);
  };

  const matchByIdOrClan = (token: string): string | null => {
    const clean = String(token || "").trim();
    if (!clean) return null;
    const cleanLower = clean.toLowerCase();
    const normClean = normalizeCanonicalIdKey(clean);

    for (const m of pool) {
      if (isSelf(m)) continue;
      const mid = String(m.id || "").trim();
      const mrid = String(m.recordId || "").trim();
      if (
        mid === clean ||
        mrid === clean ||
        mid.toLowerCase() === cleanLower ||
        mrid.toLowerCase() === cleanLower ||
        (normClean &&
          (normalizeCanonicalIdKey(mid) === normClean || normalizeCanonicalIdKey(mrid) === normClean))
      ) {
        return mid || mrid;
      }
    }

    const clanKeys = new Set<string>();
    clanKeys.add(cleanLower);
    clanKeys.add(cleanLower.replace(/[-\s]+/g, " "));
    clanKeys.add(cleanLower.replace(/[-\s]+/g, "-"));
    clanKeys.add(cleanLower.replace(/[-\s]+/g, ""));
    if (/^\d{1,6}$/.test(clean)) {
      const padded = clean.padStart(6, "0");
      clanKeys.add(`clan ${padded}`);
      clanKeys.add(`clan-${padded}`);
      clanKeys.add(`clan${padded}`);
      clanKeys.add(padded);
    } else {
      const clanNumMatch = cleanLower.match(/^clan[\s\-_]*0*(\d{1,6})$/i);
      if (clanNumMatch) {
        const padded = clanNumMatch[1].padStart(6, "0");
        clanKeys.add(`clan ${padded}`);
        clanKeys.add(`clan-${padded}`);
        clanKeys.add(`clan${padded}`);
      }
    }

    for (const m of pool) {
      if (isSelf(m)) continue;
      const cnum = String(m.clanMemberNumber || "").trim().toLowerCase();
      if (!cnum) continue;
      const cnumSpace = cnum.replace(/[-\s]+/g, " ");
      const cnumCompact = cnum.replace(/[-\s]+/g, "");
      if (clanKeys.has(cnum) || clanKeys.has(cnumSpace) || clanKeys.has(cnumCompact)) {
        return String(m.id || m.recordId).trim();
      }
    }
    return null;
  };

  let candidateText = rawStr;
  const bracketMatch = rawStr.match(/\[([^\]]+)\]/);
  if (bracketMatch && bracketMatch[1]) {
    const inside = bracketMatch[1].trim();
    const matchedInside = matchByIdOrClan(inside);
    if (matchedInside) return matchedInside;
    const prefix = rawStr.slice(0, rawStr.indexOf("[")).trim();
    if (prefix) candidateText = prefix;
    else candidateText = inside;
  } else {
    const parenMatch = rawStr.match(/\(([^)]+)\)\s*$/);
    if (parenMatch && parenMatch[1]) {
      const insideParen = parenMatch[1].trim();
      const matchedParen = matchByIdOrClan(insideParen);
      if (matchedParen) return matchedParen;
      const prefixParen = rawStr.slice(0, rawStr.lastIndexOf("(")).trim();
      if (prefixParen) candidateText = prefixParen;
    }
  }

  const directMatch = matchByIdOrClan(candidateText) || (candidateText !== rawStr ? matchByIdOrClan(rawStr) : null);
  if (directMatch) return directMatch;

  const pickFromCandidates = (cands: any[]): string | null => {
    const filtered = cands.filter((m) => !isSelf(m));
    if (filtered.length === 0) return null;
    if (filtered.length === 1) return String(filtered[0].id || filtered[0].recordId).trim();

    let narrowed = filtered;
    const role = String(options?.roleHint || "").toLowerCase().trim();
    const selfSex = String(options?.selfMember?.sex || "").toLowerCase().trim();

    if (role === "father") {
      const males = narrowed.filter((m) => String(m.sex || "").toLowerCase().trim() === "male");
      if (males.length === 1) return String(males[0].id || males[0].recordId).trim();
      if (males.length > 0 && males.length < narrowed.length) narrowed = males;
    } else if (role === "mother") {
      const females = narrowed.filter((m) => String(m.sex || "").toLowerCase().trim() === "female");
      if (females.length === 1) return String(females[0].id || females[0].recordId).trim();
      if (females.length > 0 && females.length < narrowed.length) narrowed = females;
    } else if (role === "spouse" && (selfSex === "male" || selfSex === "female")) {
      const targetSex = selfSex === "male" ? "female" : "male";
      const opp = narrowed.filter((m) => String(m.sex || "").toLowerCase().trim() === targetSex);
      if (opp.length === 1) return String(opp[0].id || opp[0].recordId).trim();
      if (opp.length > 0 && opp.length < narrowed.length) narrowed = opp;
    }

    const selfLn = normalizeRelText(options?.selfMember?.lastName);
    if ((role === "father" || role === "sibling") && selfLn) {
      const sameLast = narrowed.filter((m) => normalizeRelText(m.lastName) === selfLn);
      if (sameLast.length === 1) return String(sameLast[0].id || sameLast[0].recordId).trim();
      if (sameLast.length > 0 && sameLast.length < narrowed.length) narrowed = sameLast;
    }

    // Family-context disambiguation when multiple clan members share the same name
    const selfM = options?.selfMember;
    if (selfM && narrowed.length > 1) {
      const findInPoolById = (refId: any) => {
        const cleanRef = String(refId || "").trim();
        if (!cleanRef) return null;
        const normRef = normalizeCanonicalIdKey(cleanRef);
        return (
          pool.find((pm) => {
            const pid = String(pm.id || pm.recordId || "").trim();
            return pid === cleanRef || (normRef && normalizeCanonicalIdKey(pid) === normRef);
          }) || null
        );
      };
      if (role === "father" && selfM.motherId) {
        const motherRec = findInPoolById(selfM.motherId);
        const motherSpouseNorm = motherRec && motherRec.spouseId ? normalizeCanonicalIdKey(String(motherRec.spouseId)) : "";
        if (motherSpouseNorm) {
          const spouseHits = narrowed.filter((m) => normalizeCanonicalIdKey(String(m.id || m.recordId || "")) === motherSpouseNorm);
          if (spouseHits.length === 1) return String(spouseHits[0].id || spouseHits[0].recordId).trim();
        }
      } else if (role === "mother" && selfM.fatherId) {
        const fatherRec = findInPoolById(selfM.fatherId);
        const fatherSpouseNorm = fatherRec && fatherRec.spouseId ? normalizeCanonicalIdKey(String(fatherRec.spouseId)) : "";
        if (fatherSpouseNorm) {
          const spouseHits = narrowed.filter((m) => normalizeCanonicalIdKey(String(m.id || m.recordId || "")) === fatherSpouseNorm);
          if (spouseHits.length === 1) return String(spouseHits[0].id || spouseHits[0].recordId).trim();
        }
      }
      if ((role === "father" || role === "mother") && Array.isArray(selfM.siblingIds) && selfM.siblingIds.length > 0) {
        const parentField = role === "father" ? "fatherId" : "motherId";
        const sibParentNorms = new Set<string>();
        for (const sRef of selfM.siblingIds) {
          const sRec = findInPoolById(sRef);
          if (sRec && sRec[parentField]) sibParentNorms.add(normalizeCanonicalIdKey(String(sRec[parentField])));
        }
        if (sibParentNorms.size > 0) {
          const sibParentHits = narrowed.filter((m) => sibParentNorms.has(normalizeCanonicalIdKey(String(m.id || m.recordId || ""))));
          if (sibParentHits.length === 1) return String(sibParentHits[0].id || sibParentHits[0].recordId).trim();
        }
      }
      if (role === "sibling" && (selfM.fatherId || selfM.motherId)) {
        const selfFNorm = selfM.fatherId ? normalizeCanonicalIdKey(String(selfM.fatherId)) : "";
        const selfMNorm = selfM.motherId ? normalizeCanonicalIdKey(String(selfM.motherId)) : "";
        const sharedParentHits = narrowed.filter((m) => {
          const mf = m.fatherId ? normalizeCanonicalIdKey(String(m.fatherId)) : "";
          const mm = m.motherId ? normalizeCanonicalIdKey(String(m.motherId)) : "";
          return (selfFNorm && mf === selfFNorm) || (selfMNorm && mm === selfMNorm);
        });
        if (sharedParentHits.length === 1) return String(sharedParentHits[0].id || sharedParentHits[0].recordId).trim();
      }
    }

    return null;
  };

  const tryNameResolution = (queryRaw: string, allowFuzzy: boolean): { id: string | null; ambiguous: boolean } => {
    const q = normalizeRelText(queryRaw);
    if (!q) return { id: null, ambiguous: false };

    const nonSelfPool = pool.filter((m) => !isSelf(m));

    if (!allowFuzzy) {
      // Tier A: Full 3-part name (first + middle + last) or canonical fullName
      const tierA = nonSelfPool.filter((m) => {
        const fn = normalizeRelText(m.firstName);
        const mn = normalizeRelText(m.middleName);
        const ln = normalizeRelText(m.lastName);
        const full3 = [fn, mn, ln].filter(Boolean).join(" ");
        const altFull = normalizeRelText(m.fullName);
        return (full3 && full3 === q) || (altFull && altFull === q);
      });
      const resA = pickFromCandidates(tierA);
      if (resA) return { id: resA, ambiguous: false };
      if (tierA.length > 1) return { id: null, ambiguous: true };

      // Tier B: first + last OR first + middle
      const tierB = nonSelfPool.filter((m) => {
        const fn = normalizeRelText(m.firstName);
        const mn = normalizeRelText(m.middleName);
        const ln = normalizeRelText(m.lastName);
        const firstLast = fn && ln ? `${fn} ${ln}` : "";
        const firstMiddle = fn && mn ? `${fn} ${mn}` : "";
        return (firstLast && firstLast === q) || (firstMiddle && firstMiddle === q);
      });
      const resB = pickFromCandidates(tierB);
      if (resB) return { id: resB, ambiguous: false };
      if (tierB.length > 1) return { id: null, ambiguous: true };

      // Tier C: middle + last
      const tierC = nonSelfPool.filter((m) => {
        const mn = normalizeRelText(m.middleName);
        const ln = normalizeRelText(m.lastName);
        const middleLast = mn && ln ? `${mn} ${ln}` : "";
        return middleLast && middleLast === q;
      });
      const resC = pickFromCandidates(tierC);
      if (resC) return { id: resC, ambiguous: false };
      if (tierC.length > 1) return { id: null, ambiguous: true };

      // Tier D: firstName only (e.g., "Deodatus", "Ngowi I", "Mremi")
      const tierD = nonSelfPool.filter((m) => {
        const fn = normalizeRelText(m.firstName);
        return fn && fn === q;
      });
      const resD = pickFromCandidates(tierD);
      if (resD) return { id: resD, ambiguous: false };
      if (tierD.length > 1) return { id: null, ambiguous: true };

      // Tier E: middleName only or lastName only if unique
      const tierE = nonSelfPool.filter((m) => {
        const mn = normalizeRelText(m.middleName);
        const ln = normalizeRelText(m.lastName);
        return (mn && mn === q) || (ln && ln === q);
      });
      const resE = pickFromCandidates(tierE);
      if (resE) return { id: resE, ambiguous: false };
      if (tierE.length > 1) return { id: null, ambiguous: true };

      // Tier F1: Positional middle-initial match (e.g., "Deodatus V. Maliti" -> Deodatus Vincent Maliti)
      const qTokens = q.split(/\s+/).filter(Boolean);
      if (qTokens.length === 3) {
        const tierMidInit = nonSelfPool.filter((m) => {
          const fn = normalizeRelText(m.firstName);
          const mn = normalizeRelText(m.middleName);
          const ln = normalizeRelText(m.lastName);
          return Boolean(
            fn && mn && ln &&
            fn === qTokens[0] &&
            (mn === qTokens[1] || (qTokens[1].length === 1 && mn.startsWith(qTokens[1]))) &&
            ln === qTokens[2]
          );
        });
        const resMidInit = pickFromCandidates(tierMidInit);
        if (resMidInit) return { id: resMidInit, ambiguous: false };
        if (tierMidInit.length > 1) return { id: null, ambiguous: true };
      }

      // Tier F2: Reordered tokens (e.g., "Maliti Deodatus")
      if (qTokens.length >= 2) {
        const tierF = nonSelfPool.filter((m) => {
          const nameTokens = [m.firstName, m.middleName, m.lastName, m.fullName]
            .map((p) => normalizeRelText(p))
            .filter(Boolean)
            .join(" ")
            .split(/\s+/)
            .filter(Boolean);
          if (nameTokens.length === 0) return false;
          return qTokens.every((qt) =>
            nameTokens.some((nt) => nt === qt || (qt.length === 1 && nt.startsWith(qt)))
          );
        });
        if (tierF.length > 1) {
          const fnLnMatched = tierF.filter((m) => {
            const flTokens = [m.firstName, m.lastName]
              .map((p) => normalizeRelText(p))
              .filter(Boolean)
              .join(" ")
              .split(/\s+/)
              .filter(Boolean);
            return flTokens.length >= 2 && qTokens.every((qt) => flTokens.some((nt) => nt === qt));
          });
          if (fnLnMatched.length > 0 && fnLnMatched.length < tierF.length) {
            const resFnLn = pickFromCandidates(fnLnMatched);
            if (resFnLn) return { id: resFnLn, ambiguous: false };
            if (fnLnMatched.length > 1) return { id: null, ambiguous: true };
          }
        }
        const resF = pickFromCandidates(tierF);
        if (resF) return { id: resF, ambiguous: false };
        if (tierF.length > 1) return { id: null, ambiguous: true };
      }

      return { id: null, ambiguous: false };
    }

    // Tier G: Fuzzy Name Similarity (>= 75%) for typo-tolerant association
    // (e.g., "Deonatu Vicent Malt" -> "Deodatus Vincent Maliti", "Vicent"/"vince"/"Vice" -> "Vincent")
    const qTokens = q.split(/\s+/).filter(Boolean);
    if (qTokens.length === 0) return { id: null, ambiguous: false };

    const evaluateFuzzyBucket = (
      scored: Array<{ member: any; score: number }>
    ): { id: string | null; ambiguous: boolean } => {
      const valid = scored.filter((item) => item.score >= FUZZY_NAME_MATCH_THRESHOLD);
      if (valid.length === 0) return { id: null, ambiguous: false };
      valid.sort((a, b) => b.score - a.score);
      const topScore = valid[0].score;
      const topCands = valid.filter((item) => topScore - item.score <= 0.035).map((item) => item.member);
      const picked = pickFromCandidates(topCands);
      if (picked) return { id: picked, ambiguous: false };
      return { id: null, ambiguous: topCands.length > 1 };
    };

    if (qTokens.length >= 3) {
      // G1: Positional full-name match ([first, middle, last] or fullName)
      const g1 = nonSelfPool.map((m) => {
        const fn = normalizeRelText(m.firstName);
        const mn = normalizeRelText(m.middleName);
        const ln = normalizeRelText(m.lastName);
        const parts3 = [fn, mn, ln].filter(Boolean).join(" ").split(/\s+/).filter(Boolean);
        const altParts = normalizeRelText(m.fullName).split(/\s+/).filter(Boolean);
        let best = 0;
        if (parts3.length === qTokens.length) best = Math.max(best, scoreOrderedTokenSequence(qTokens, parts3));
        if (altParts.length === qTokens.length) best = Math.max(best, scoreOrderedTokenSequence(qTokens, altParts));
        if (parts3.length > qTokens.length) {
          best = Math.max(best, scoreOrderedTokenSequence(qTokens, parts3.slice(0, qTokens.length)));
        }
        return { member: m, score: best };
      });
      const rG1 = evaluateFuzzyBucket(g1);
      if (rG1.id || rG1.ambiguous) return rG1;

      // G2: Unordered / subset token match
      const g2 = nonSelfPool.map((m) => {
        const allToks = [m.firstName, m.middleName, m.lastName, m.fullName]
          .map((p) => normalizeRelText(p))
          .filter(Boolean)
          .join(" ")
          .split(/\s+/)
          .filter(Boolean);
        const uniqToks = Array.from(new Set(allToks));
        return { member: m, score: scoreUnorderedTokenSubset(qTokens, uniqToks) };
      });
      const rG2 = evaluateFuzzyBucket(g2);
      if (rG2.id || rG2.ambiguous) return rG2;
    } else if (qTokens.length === 2) {
      // G1: Ordered [first, last], [first, middle], or leading two tokens of firstName (e.g. "Ngow I")
      const g1 = nonSelfPool.map((m) => {
        const fn = normalizeRelText(m.firstName);
        const mn = normalizeRelText(m.middleName);
        const ln = normalizeRelText(m.lastName);
        const fnToks = fn ? fn.split(/\s+/).filter(Boolean) : [];
        let best = 0;
        if (fn && ln && fnToks.length === 1) best = Math.max(best, scoreOrderedTokenSequence(qTokens, [fn, ln]));
        if (fn && mn && fnToks.length === 1) best = Math.max(best, scoreOrderedTokenSequence(qTokens, [fn, mn]));
        if (fnToks.length >= 2) best = Math.max(best, scoreOrderedTokenSequence(qTokens, [fnToks[0], fnToks[1]]));
        if (fnToks.length >= 1 && ln) best = Math.max(best, scoreOrderedTokenSequence(qTokens, [fnToks[0], ln]));
        return { member: m, score: best };
      });
      const rG1 = evaluateFuzzyBucket(g1);
      if (rG1.id || rG1.ambiguous) return rG1;

      // G2: Ordered [middle, last]
      const g2 = nonSelfPool.map((m) => {
        const mn = normalizeRelText(m.middleName);
        const ln = normalizeRelText(m.lastName);
        return { member: m, score: mn && ln ? scoreOrderedTokenSequence(qTokens, [mn, ln]) : 0 };
      });
      const rG2 = evaluateFuzzyBucket(g2);
      if (rG2.id || rG2.ambiguous) return rG2;

      // G3a: Reordered [first, last] (e.g. "Malt Deonatu" -> Deodatus Vincent Maliti over Victor Deodatus Maliti)
      const g3fl = nonSelfPool.map((m) => {
        const fn = normalizeRelText(m.firstName);
        const ln = normalizeRelText(m.lastName);
        const flToks = [fn, ln].filter(Boolean).join(" ").split(/\s+/).filter(Boolean);
        return { member: m, score: flToks.length >= 2 ? scoreUnorderedTokenSubset(qTokens, Array.from(new Set(flToks))) : 0 };
      });
      const rG3fl = evaluateFuzzyBucket(g3fl);
      if (rG3fl.id || rG3fl.ambiguous) return rG3fl;

      // G3b: Reordered 2-token subset across all name parts
      const g3 = nonSelfPool.map((m) => {
        const allToks = [m.firstName, m.middleName, m.lastName, m.fullName]
          .map((p) => normalizeRelText(p))
          .filter(Boolean)
          .join(" ")
          .split(/\s+/)
          .filter(Boolean);
        const uniqToks = Array.from(new Set(allToks));
        return { member: m, score: scoreUnorderedTokenSubset(qTokens, uniqToks) };
      });
      const rG3 = evaluateFuzzyBucket(g3);
      if (rG3.id || rG3.ambiguous) return rG3;
    } else if (q.length >= 3) {
      // Single-word fuzzy match (e.g. "Vicent", "vince", "Vice", "Deonatu", "Monical", "Mrem")
      // G1: firstName (or single-word fullName)
      const g1 = nonSelfPool.map((m) => {
        const fn = normalizeRelText(m.firstName);
        const fnFirstTok = fn ? fn.split(/\s+/)[0] : "";
        const alt = normalizeRelText(m.fullName);
        let best = 0;
        if (fn && !fn.includes(" ")) best = Math.max(best, computeFuzzyTokenSimilarity(q, fn));
        else if (fnFirstTok) best = Math.max(best, computeFuzzyTokenSimilarity(q, fnFirstTok));
        if (alt && !alt.includes(" ")) best = Math.max(best, computeFuzzyTokenSimilarity(q, alt));
        return { member: m, score: best };
      });
      const rG1 = evaluateFuzzyBucket(g1);
      if (rG1.id || rG1.ambiguous) return rG1;

      // G2: middleName or lastName if unique
      const g2 = nonSelfPool.map((m) => {
        const mn = normalizeRelText(m.middleName);
        const ln = normalizeRelText(m.lastName);
        const sMn = mn && !mn.includes(" ") ? computeFuzzyTokenSimilarity(q, mn) : 0;
        const sLn = ln && !ln.includes(" ") ? computeFuzzyTokenSimilarity(q, ln) : 0;
        return { member: m, score: Math.max(sMn, sLn) };
      });
      const rG2 = evaluateFuzzyBucket(g2);
      if (rG2.id || rG2.ambiguous) return rG2;
    }

    return { id: null, ambiguous: false };
  };

  // Phase 1: Exact name matching (with and without honorific prefix)
  const exactMatch = tryNameResolution(candidateText, false);
  if (exactMatch.id) return exactMatch.id;

  const strippedText = stripHonorificPrefix(candidateText);
  const hasStrippedDiff = Boolean(strippedText && strippedText.toLowerCase() !== candidateText.toLowerCase());
  if (!exactMatch.ambiguous && hasStrippedDiff) {
    const exactStripped = tryNameResolution(strippedText, false);
    if (exactStripped.id) return exactStripped.id;
    if (exactStripped.ambiguous) {
      if (bracketMatch && bracketMatch[1]) return bracketMatch[1].trim();
      return rawStr;
    }
  }

  // Phase 2: Fuzzy name similarity matching (>= 75%) when exact match found no candidate
  if (!exactMatch.ambiguous) {
    const fuzzyQuery = hasStrippedDiff ? strippedText : candidateText;
    const fuzzyMatch = tryNameResolution(fuzzyQuery, true);
    if (fuzzyMatch.id) return fuzzyMatch.id;
  }

  if (bracketMatch && bracketMatch[1]) {
    return bracketMatch[1].trim();
  }
  return rawStr;
}

export function resolveRelationReferencesInPool<T extends Record<string, any>>(
  membersList: T[],
  options?: {
    referencePool?: any[];
    onlyWhenActiveMatch?: boolean;
    onResolvedMutation?: (rec: T) => void;
  }
): T[] {
  if (!Array.isArray(membersList) || membersList.length === 0) return membersList;
  const pool =
    Array.isArray(options?.referencePool) && options.referencePool.length > 0
      ? options.referencePool
      : membersList;

  for (const m of membersList) {
    if (!m || m.deleted || m.active === false) continue;
    const selfId = String(m.id || m.recordId || "").trim();
    const selfNorm = selfId ? normalizeCanonicalIdKey(selfId) : "";
    let changed = false;

    const roles: Array<{ field: "fatherId" | "motherId" | "spouseId"; roleHint: "father" | "mother" | "spouse" }> = [
      { field: "fatherId", roleHint: "father" },
      { field: "motherId", roleHint: "mother" },
      { field: "spouseId", roleHint: "spouse" },
    ];

    for (const { field, roleHint } of roles) {
      const raw = (m as any)[field];
      if (!raw || typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const resolved = resolveMemberRelationReference(trimmed, pool, {
        selfMember: m,
        roleHint,
        onlyWhenActiveMatch: options?.onlyWhenActiveMatch,
      });
      if (resolved && resolved !== trimmed) {
        if (selfId && (resolved === selfId || (selfNorm && normalizeCanonicalIdKey(resolved) === selfNorm))) {
          continue;
        }
        (m as any)[field] = resolved;
        changed = true;
      }
    }

    if (Array.isArray((m as any).siblingIds) && (m as any).siblingIds.length > 0) {
      const nextSibs: string[] = [];
      const seenSib = new Set<string>();
      for (const sRaw of (m as any).siblingIds) {
        const sTrim = String(sRaw || "").trim();
        if (!sTrim) continue;
        const resolved = resolveMemberRelationReference(sTrim, pool, {
          selfMember: m,
          roleHint: "sibling",
          onlyWhenActiveMatch: options?.onlyWhenActiveMatch,
        });
        if (!resolved) continue;
        if (selfId && (resolved === selfId || (selfNorm && normalizeCanonicalIdKey(resolved) === selfNorm))) continue;
        if (!seenSib.has(resolved)) {
          seenSib.add(resolved);
          nextSibs.push(resolved);
        }
      }
      const prevSibs = (m as any).siblingIds.map((x: any) => String(x || "").trim());
      if (
        nextSibs.length !== prevSibs.length ||
        nextSibs.some((val, i) => val !== prevSibs[i])
      ) {
        (m as any).siblingIds = nextSibs;
        changed = true;
      }
    }

    if (changed && options?.onResolvedMutation) {
      options.onResolvedMutation(m);
    }
  }

  return membersList;
}

let onNewerFirestoreRecordsCb: ((records: ClanMemberRecord[]) => void) | null = null;
// Server-side Firestore collection list TTL cache to prevent scanning every member/branch doc on every /api/db/pulse & /api/members request
const FIRESTORE_LIST_CACHE_TTL_MS = 120_000;
let lastFirestoreMembersScanAt = 0;
let lastFirestoreBranchesScanAt = 0;

export const dbEngine = {
  invalidateFirestoreReadCaches: () => {
    lastFirestoreMembersScanAt = 0;
    lastFirestoreBranchesScanAt = 0;
  },

  setOnNewerFirestoreRecordsCb: (cb: (records: ClanMemberRecord[]) => void) => {
    onNewerFirestoreRecordsCb = cb;
  },

  // Fetch members with soft-delete filter and resilient JSON fallback
  getMembers: async (includeDeleted = false, options?: { forceFirestoreRead?: boolean }): Promise<ClanMemberRecord[]> => {
    const deletedList = getDeletedRegistry();
    const deletedIds = new Set(deletedList.map(d => d.id).filter(Boolean));
    const deletedClans = new Set(deletedList.map(d => d.clanMemberNumber).filter(Boolean));
    const deletedEmails = new Set(deletedList.map(d => d.email).filter(Boolean));

    const readActiveLocal = (): ClanMemberRecord[] => {
      const local = readJsonFile(membersJsonPath);
      const filtered = local.filter((m: any) => {
        if (!m) return false;
        const fn = String(m.firstName || "").trim().toLowerCase();
        const ln = String(m.lastName || "").trim().toLowerCase();
        const mClan = m.clanMemberNumber;
        const mEmail = m.email;
        if (fn === "by" && !ln && !mClan && !mEmail) return false;
        if (!includeDeleted) {
          if (m.deleted || m.active === false) return false;
          const mId = m.id || m.recordId;
          if (isMemberIdDeleted(mId, mClan, mEmail)) return false;
        }
        return true;
      });
      const deduped = deduplicateMembersList(filtered);
      return resolveRelationReferencesInPool(deduped, { onlyWhenActiveMatch: true });
    };

    if (!isServerFirestoreAvailable()) {
      return readActiveLocal();
    }

    // Quota efficiency: avoid scanning the full Firestore members collection on every /api/db/pulse or /api/members call.
    // Local JSON stays synchronously updated on every server write & Google Sheet sync, and browsers receive live updates via onSnapshot + SSE.
    const nowForCache = Date.now();
    if (!includeDeleted && !options?.forceFirestoreRead && lastFirestoreMembersScanAt > 0 && (nowForCache - lastFirestoreMembersScanAt) < FIRESTORE_LIST_CACHE_TTL_MS) {
      return readActiveLocal();
    }

    try {
      const idToken = getRequestFirebaseIdToken();
      if (!idToken) throw new Error("No authenticated Firebase token for request");
      const docs = await fsRestListCollection(FS_PROJECT_ID, FS_DATABASE_ID, "members", idToken);
      lastFirestoreMembersScanAt = Date.now();
      const localList = readActiveLocal();
      const mergedByNormId = new Map<string, ClanMemberRecord>();

      localList.forEach((m) => {
        const key = normalizeCanonicalIdKey(m.id || m.recordId);
        if (key) mergedByNormId.set(key, m);
      });

      const modeState = getSyncModeState();
      const pendingFsDeletes = new Set((modeState.pendingFirestoreDeletedIds || []).map((s) => String(s || "").trim()).filter(Boolean));
      const pendingFsUpserts = new Set((modeState.pendingFirestoreMemberIds || []).map((s) => normalizeCanonicalIdKey(s)).filter(Boolean));
      const useSheetAuthority = !includeDeleted && isSheetsEnabled() && !modeState.pendingReconcileToSheets && isAuthoritativeSheetReady();
      const staleFirestoreIds: string[] = [];
      const newerFromFirestore: ClanMemberRecord[] = [];
      const nowMs = Date.now();

      const parsedRemoteEntries: Array<{ mId: string; key: string; data: any; item: ClanMemberRecord; isDeletedInRegistry: boolean; hadRawRelChange: boolean }> = [];

      docs.forEach(({ id: docId, data }) => {
        if (data && docId !== "test-connection-check") {
          const mId = docId;
          const mClan = String(data.clanMemberNumber || data.clan_member_number || "").trim().toUpperCase();
          const mEmail = String(data.email || "").trim().toLowerCase();
          const fn = String(data.firstName || data.first_name || "").trim().toLowerCase();
          const ln = String(data.lastName || data.last_name || "").trim().toLowerCase();
          if (fn === "by" && !ln && !mClan && !mEmail) return;

          const isPendingFsDelete = pendingFsDeletes.has(mId);
          const isDeletedInRegistry = isPendingFsDelete || deletedIds.has(mId) || (mClan && deletedClans.has(mClan)) || (mEmail && deletedEmails.has(mEmail));

          const item: ClanMemberRecord = {
            ...(data as any),
            id: docId,
            recordId: data.recordId || docId,
            version: typeof data.version === "number" ? data.version : 1,
            active: data.active !== false && !data.deleted && !isDeletedInRegistry,
            deleted: data.deleted === true || isDeletedInRegistry,
            deceased: Boolean(data.deceased),
          };
          if (includeDeleted || !item.deleted) {
            const key = normalizeCanonicalIdKey(mId);
            if (key) {
              parsedRemoteEntries.push({ mId, key, data, item, isDeletedInRegistry, hadRawRelChange: false });
            }
          }
        }
      });

      const relResolutionPool = deduplicateMembersList([
        ...localList,
        ...parsedRemoteEntries.filter((e) => !e.item.deleted).map((e) => e.item),
      ]);
      parsedRemoteEntries.forEach((entry) => {
        if (entry.item.deleted) return;
        resolveRelationReferencesInPool([entry.item], {
          referencePool: relResolutionPool,
          onlyWhenActiveMatch: true,
          onResolvedMutation: () => {
            entry.hadRawRelChange = true;
          },
        });
      });

      parsedRemoteEntries.forEach(({ mId, key, data, item, isDeletedInRegistry, hadRawRelChange }) => {
        const mClan = String(data.clanMemberNumber || data.clan_member_number || "").trim().toUpperCase();
        const mEmail = String(data.email || "").trim().toLowerCase();
        const existingLocal = mergedByNormId.get(key);
        // Do NOT resurrect stale Cloud Firestore docs that were previously on Google Sheets and deleted there;
        // however, DO keep & push UP human-created Firestore docs that were NEVER yet synced to Google Sheets!
        if (!existingLocal && useSheetAuthority) {
          const inLiveSheet = isMemberInAuthoritativeSheetSnapshot({
            id: mId,
            recordId: data.recordId || mId,
            clanMemberNumber: mClan,
            email: mEmail,
            firstName: data.firstName || data.first_name || "",
            middleName: data.middleName || data.middle_name || "",
            lastName: data.lastName || data.last_name || "",
          });
          if (!inLiveSheet) {
            const seenInSheetBefore = hasMemberEverBeenSeenInSheet({
              id: mId,
              recordId: data.recordId || mId,
              clanMemberNumber: mClan,
              email: mEmail,
            });
            const createdMs = data.createdAt ? new Date(data.createdAt).getTime() : 0;
            const updatedMs = data.updatedAt ? new Date(data.updatedAt).getTime() : 0;
            const touchMs = Math.max(createdMs || 0, updatedMs || 0);
            const actor = String(data.updatedBy || data.lastModifiedBy || data.createdBy || data.createdByEmail || "").toLowerCase().trim();
            const isSystemDoc = !actor || actor === "server_autosync" || actor === "google_sheets_sync" || actor === "google_sheets_autosync";
            const isRecentUnsyncedHumanDoc = Boolean(
              !seenInSheetBefore &&
              !isDeletedInRegistry &&
              (data._pendingSheetSync || (!isSystemDoc && touchMs > 0 && (nowMs - touchMs) < 14 * 24 * 60 * 60 * 1000) || (createdMs > 0 && (nowMs - createdMs) < 45000))
            );
            if (!isRecentUnsyncedHumanDoc) {
              staleFirestoreIds.push(mId);
              return;
            }
          }
        }
        let winner = pickNewerMemberRecord(existingLocal, item);
        const compareKeys = [
          "firstName", "middleName", "lastName", "clanMemberNumber", "branchType", "sex",
          "honorific", "dob", "birthPeriod", "placeOfBirth", "dod", "deathAge", "causeOfDeath",
          "fatherId", "motherId", "spouseId", "maritalStatus", "education", "course",
          "employment", "occupation", "organization", "religion", "denomination",
          "phone", "whatsapp", "email", "location", "narrative", "deceased"
        ];
        const differsOnFields = (a: any, b: any): boolean => {
          if (compareKeys.some((ck) => String(a?.[ck] ?? "") !== String(b?.[ck] ?? ""))) return true;
          const aSibs = Array.isArray(a?.siblingIds) ? a.siblingIds.map((s: any) => String(s || "").trim()).filter(Boolean).sort().join("|") : "";
          const bSibs = Array.isArray(b?.siblingIds) ? b.siblingIds.map((s: any) => String(s || "").trim()).filter(Boolean).sort().join("|") : "";
          return aSibs !== bSibs;
        };

        if (winner === item && existingLocal) {
          const localMs = parseRecordTimestampMs(existingLocal);
          const remoteMs = parseRecordTimestampMs(item);
          const sheetSyncedAtMs = useSheetAuthority ? (getAuthoritativeSheetSnapshot().syncedAt || 0) : 0;
          const sheetFreshBoundMs = Math.max(localMs, sheetSyncedAtMs);
          const remoteActor = String((item as any).updatedBy || (item as any).lastModifiedBy || "").toLowerCase().trim();
          const remoteIsSystemOrReconcile = !remoteActor || remoteActor === "server_autosync" || remoteActor === "google_sheets_sync" || remoteActor === "google_sheets_autosync" || remoteActor === "firestore_sheet_reconcile";
          const localSibs = Array.isArray((existingLocal as any).siblingIds) ? (existingLocal as any).siblingIds : [];
          const remoteSibs = Array.isArray((item as any).siblingIds) ? (item as any).siblingIds : [];
          const localSibsKey = localSibs.map((s: any) => String(s || "").trim()).filter(Boolean).sort().join("|");
          const remoteSibsKey = remoteSibs.map((s: any) => String(s || "").trim()).filter(Boolean).sort().join("|");
          const sheetRelDiffers = Boolean(
            String(existingLocal.fatherId || "").trim() !== String(item.fatherId || "").trim() ||
            String(existingLocal.motherId || "").trim() !== String(item.motherId || "").trim() ||
            String(existingLocal.spouseId || "").trim() !== String(item.spouseId || "").trim() ||
            localSibsKey !== remoteSibsKey
          );
          const anyFieldDiffers = sheetRelDiffers || differsOnFields(existingLocal, item);
          const sheetIsAuthoritativeOverFs = Boolean(
            pendingFsUpserts.has(key) ||
            (useSheetAuthority && anyFieldDiffers && (
              remoteIsSystemOrReconcile ||
              remoteMs <= sheetFreshBoundMs + 5000
            ))
          );
          if (sheetIsAuthoritativeOverFs) {
            winner = existingLocal;
            markPendingReconcile("firestore", "upsert", existingLocal.id || mId);
          } else if (!remoteIsSystemOrReconcile && remoteMs > sheetFreshBoundMs + 5000) {
            if (anyFieldDiffers) {
              newerFromFirestore.push(item);
            } else if (hadRawRelChange) {
              markPendingReconcile("firestore", "upsert", existingLocal.id || mId);
            }
          } else if (hadRawRelChange) {
            markPendingReconcile("firestore", "upsert", existingLocal.id || mId);
          }
        } else if (winner === existingLocal && existingLocal) {
          if (hadRawRelChange || differsOnFields(existingLocal, item)) {
            markPendingReconcile("firestore", "upsert", existingLocal.id || mId);
          }
        } else if (winner === item && !existingLocal) {
          newerFromFirestore.push(item);
        }
        mergedByNormId.set(key, winner);
      });

      if (staleFirestoreIds.length > 0) {
        markPendingReconcile("firestore", "delete", staleFirestoreIds);
      }
      if (newerFromFirestore.length > 0 && !includeDeleted && isSheetsEnabled() && !modeState.pendingReconcileToSheets && onNewerFirestoreRecordsCb) {
        try { onNewerFirestoreRecordsCb(newerFromFirestore); } catch {}
      }

      const finalDeduplicated = resolveRelationReferencesInPool(
        deduplicateMembersList(Array.from(mergedByNormId.values())),
        { onlyWhenActiveMatch: true }
      );
      if (!includeDeleted) {
        writeJsonFile(membersJsonPath, finalDeduplicated);
      }
      return finalDeduplicated;
    } catch (err) {
      handleServerFirestoreError(err, "getMembers");
      return readActiveLocal();
    }
  },

  getMember: async (id: string, clanMemberNumber?: string): Promise<ClanMemberRecord | null> => {
    const cleanId = String(id || "").trim();
    const normCleanId = normalizeCanonicalIdKey(cleanId);
    const cleanClan = String(clanMemberNumber || "").trim().toUpperCase();
    if (!cleanId && !cleanClan) return null;

    const local = readJsonFile(membersJsonPath);
    let localMatch: ClanMemberRecord | null = null;
    if (cleanId) {
      localMatch =
        local.find(
          (m: any) =>
            m &&
            (m.id === cleanId ||
              m.recordId === cleanId ||
              (normCleanId &&
                (normalizeCanonicalIdKey(m.id) === normCleanId ||
                  normalizeCanonicalIdKey(m.recordId) === normCleanId)))
        ) || null;
    }
    if (!localMatch && cleanClan) {
      localMatch =
        local.find(
          (m: any) => m && String(m.clanMemberNumber || "").trim().toUpperCase() === cleanClan
        ) || null;
    }

    let remoteMatch: ClanMemberRecord | null = null;
    try {
      const idToken = getRequestFirebaseIdToken();
      if (cleanId && isServerFirestoreAvailable() && idToken) {
        const data = await fsRestGetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", cleanId, idToken);
        if (data) {
          remoteMatch = {
            ...(data as any),
            id: cleanId,
            recordId: data.recordId || cleanId,
            version: typeof data.version === "number" ? data.version : 1,
            active: data.active !== false && !data.deleted,
            deleted: data.deleted === true,
            deceased: Boolean(data.deceased),
          };
        }
      }
    } catch (err) {
      handleServerFirestoreError(err, "getMember");
    }

    if (localMatch && remoteMatch) {
      return pickNewerMemberRecord(localMatch, remoteMatch);
    }
    return localMatch || remoteMatch;
  },

  // Helper: extract clean member ID/text from raw string or "Name [ID]" format
  extractMemberRefId: (val: any): string => {
    if (!val) return "";
    const s = String(val).trim();
    const match = s.match(/\[([^\]]+)\]/);
    if (match && match[1]) return match[1].trim();
    return s;
  },

  resolveMemberRelationRef: (
    rawVal: any,
    membersPool: any[],
    options?: {
      selfMember?: any;
      roleHint?: "father" | "mother" | "spouse" | "sibling" | string;
    }
  ): string => {
    return resolveMemberRelationReference(rawVal, membersPool, options);
  },

  // Helper: normalize siblingIds input into a clean, deduplicated array of member IDs (excluding self)
  normalizeSiblingIds: (raw: any, selfId?: string, membersPool?: any[], selfMember?: any): string[] => {
    let list: any[] = [];
    if (Array.isArray(raw)) {
      list = raw;
    } else if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed) {
        if (trimmed.startsWith("[")) {
          try {
            const parsed = JSON.parse(trimmed);
            list = Array.isArray(parsed) ? parsed : [trimmed];
          } catch {
            list = trimmed.split(/[;,\r\n]+/);
          }
        } else {
          list = trimmed.split(/[;,\r\n]+/);
        }
      }
    }

    const cleanSelf = selfId ? dbEngine.extractMemberRefId(selfId) : "";
    const cleanSelfNorm = normalizeCanonicalIdKey(cleanSelf);
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of list) {
      let resolved = Array.isArray(membersPool) && membersPool.length > 0
        ? resolveMemberRelationReference(item, membersPool, { selfMember, roleHint: "sibling" })
        : dbEngine.extractMemberRefId(item);
      if (!resolved) continue;
      if (cleanSelf && (resolved === cleanSelf || (cleanSelfNorm && normalizeCanonicalIdKey(resolved) === cleanSelfNorm))) continue;
      if (!seen.has(resolved)) {
        seen.add(resolved);
        result.push(resolved);
      }
    }
    return result;
  },

  // Authoritative bidirectional synchronization of sibling links across Firestore and local JSON mirrors
  syncBidirectionalSiblingLinks: async (
    memberId: string,
    desiredSiblingIds: string[],
    userEmail: string
  ): Promise<ClanMemberRecord[]> => {
    const cleanMemberId = dbEngine.extractMemberRefId(memberId);
    if (!cleanMemberId) return [];

    const now = new Date().toISOString();
    const desiredSet = new Set(dbEngine.normalizeSiblingIds(desiredSiblingIds, cleanMemberId));

    // Read all active local records (and merge with Firestore if available)
    const localList = readJsonFile(membersJsonPath);
    const allMembersMap = new Map<string, ClanMemberRecord>();

    if (Array.isArray(localList)) {
      for (const m of localList) {
        if (m && (m.id || m.recordId)) {
          const idKey = String(m.id || m.recordId).trim();
          allMembersMap.set(idKey, m);
        }
      }
    }

    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken) {
      try {
        const docs = await fsRestListCollection(FS_PROJECT_ID, FS_DATABASE_ID, "members", idToken);
        docs.forEach(({ id: docId, data }) => {
          if (!data || data.deleted || data.active === false) return;
          const idKey = String(docId || data.id || data.recordId || "").trim();
          if (idKey) {
            const normKey = normalizeCanonicalIdKey(idKey);
            let matchedKey = idKey;
            let existingLocal = allMembersMap.get(idKey);
            if (!existingLocal && normKey) {
              for (const [k, v] of allMembersMap.entries()) {
                if (normalizeCanonicalIdKey(k) === normKey) {
                  matchedKey = k;
                  existingLocal = v;
                  break;
                }
              }
            }
            const fsCandidate: ClanMemberRecord = { ...(data as any), id: idKey, recordId: idKey };
            allMembersMap.set(matchedKey, pickNewerMemberRecord(existingLocal, fsCandidate));
          }
        });
      } catch (err) {
        handleServerFirestoreError(err, "syncBidirectionalSiblingLinks:read");
      }
    }

    const affectedSiblings: ClanMemberRecord[] = [];
    const updatedAllMembers: ClanMemberRecord[] = [];

    for (const [otherId, otherRecord] of allMembersMap.entries()) {
      if (!otherRecord) continue;

      if (otherId === cleanMemberId || otherRecord.id === cleanMemberId) {
        updatedAllMembers.push(otherRecord);
        continue;
      }

      if (otherRecord.deleted || otherRecord.active === false) {
        updatedAllMembers.push(otherRecord);
        continue;
      }

      const currentCleanSiblings = dbEngine.normalizeSiblingIds(otherRecord.siblingIds, otherId);
      const currentlyLinksMember = currentCleanSiblings.includes(cleanMemberId);
      const shouldLinkMember = desiredSet.has(otherId);

      if (shouldLinkMember && !currentlyLinksMember) {
        const nextSiblings = [...currentCleanSiblings, cleanMemberId];
        const updatedOther: ClanMemberRecord = {
          ...otherRecord,
          id: otherRecord.id || otherId,
          recordId: otherRecord.recordId || otherRecord.id || otherId,
          siblingIds: nextSiblings,
          version: (Number(otherRecord.version) || 1) + 1,
          lastModifiedBy: userEmail || "system",
          updatedAt: now,
        };
        affectedSiblings.push(updatedOther);
        updatedAllMembers.push(updatedOther);
      } else if (!shouldLinkMember && currentlyLinksMember) {
        const nextSiblings = currentCleanSiblings.filter((sid) => sid !== cleanMemberId);
        const updatedOther: ClanMemberRecord = {
          ...otherRecord,
          id: otherRecord.id || otherId,
          recordId: otherRecord.recordId || otherRecord.id || otherId,
          siblingIds: nextSiblings,
          version: (Number(otherRecord.version) || 1) + 1,
          lastModifiedBy: userEmail || "system",
          updatedAt: now,
        };
        affectedSiblings.push(updatedOther);
        updatedAllMembers.push(updatedOther);
      } else {
        updatedAllMembers.push(otherRecord);
      }
    }

    if (affectedSiblings.length > 0) {
      // Persist updated sibling records to Firestore when caller token is present
      const idToken = getRequestFirebaseIdToken();
      if (isServerFirestoreAvailable() && idToken) {
        try {
          for (const sib of affectedSiblings) {
            const safeSibId = toFirestoreMemberDocId(sib.id);
            if (safeSibId) {
              await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", safeSibId, sanitizeForFirestore(sib), idToken, true);
            }
          }
        } catch (err) {
          handleServerFirestoreError(err, "syncBidirectionalSiblingLinks:write");
        }
      }

      // Persist to all local JSON mirrors
      syncClanDataFiles(updatedAllMembers);
    }

    return affectedSiblings;
  },

  // Reliable member addition with submissionId idempotency and resilient local JSON fallback
  addMember: async (
    rawBody: any,
    userEmail: string,
    submissionId?: string
  ): Promise<{
    member: ClanMemberRecord;
    isDuplicateRetry: boolean;
    affectedSiblings: ClanMemberRecord[];
    updatedSpouse: ClanMemberRecord | null;
    firestoreSynced: boolean;
    firestoreError?: string;
  }> => {
    const now = new Date().toISOString();
    const subId = submissionId || rawBody.submissionId || null;

    const cleanCNum = String(rawBody.clanMemberNumber || rawBody.clan_member_number || "").trim();
    const explicitId = rawBody["Member ID"] || rawBody["MemberID"] || rawBody["Record ID"] || rawBody.id || rawBody.recordId || "";
    const safeExplicit = explicitId && !String(explicitId).startsWith("sheet_") ? sanitizeMemberId(String(explicitId)) : "";
    const safeClanSlug = cleanCNum ? sanitizeMemberId(cleanCNum) : "";
    const memberId = safeExplicit
      ? safeExplicit
      : (safeClanSlug ? `rec-clan-${safeClanSlug}` : ("rec-" + Date.now() + "-" + crypto.randomBytes(4).toString("hex")));

    const existingPoolForRefs = readJsonFile(membersJsonPath).filter(
      (m: any) => m && !m.deleted && m.active !== false
    );
    const selfStubForRefs = {
      id: memberId,
      recordId: memberId,
      firstName: String(rawBody.firstName || rawBody.first_name || "").trim(),
      middleName: String(rawBody.middleName || rawBody.middle_name || "").trim(),
      lastName: String(rawBody.lastName || rawBody.last_name || "").trim(),
      sex: String(rawBody.sex || rawBody.gender || "").trim(),
      branchType: String(rawBody.branchType || rawBody.branch_type || "").trim(),
    };

    // Normalize sibling array (resolve ID, Clan Member Number, or Member Name; no self-reference, deduplicated)
    const siblingIds = dbEngine.normalizeSiblingIds(rawBody.siblingIds, memberId, existingPoolForRefs, selfStubForRefs);

    const newRecord: ClanMemberRecord = {
      id: memberId,
      recordId: memberId,
      clanMemberNumber: cleanCNum,
      firstName: selfStubForRefs.firstName,
      middleName: selfStubForRefs.middleName,
      lastName: selfStubForRefs.lastName,
      sex: selfStubForRefs.sex,
      branchType: selfStubForRefs.branchType,
      honorific: String(rawBody.honorific || "").trim(),
      dob: String(rawBody.dob || rawBody.date_of_birth || "").trim(),
      placeOfBirth: String(rawBody.placeOfBirth || rawBody.place_of_birth || "").trim(),
      birthPeriod: String(rawBody.birthPeriod || rawBody.birth_period || "").trim(),
      deceased: rawBody.deceased === true || rawBody.deceased === "true" || rawBody.deceased === 1,
      lifeStatus: (function() {
        const isDec = rawBody.deceased === true || rawBody.deceased === "true" || rawBody.deceased === 1 || String(rawBody.lifeStatus || rawBody["Life Status"] || "").trim().toLowerCase() === "deceased";
        if (isDec) return "Deceased";
        if (Object.prototype.hasOwnProperty.call(rawBody, "lifeStatus") || Object.prototype.hasOwnProperty.call(rawBody, "Life Status")) {
          const rawLs = String(rawBody.lifeStatus ?? rawBody["Life Status"] ?? "").trim();
          return rawLs.toLowerCase() === "not recorded" ? "" : rawLs;
        }
        return "";
      })(),
      dod: String(rawBody.dod || rawBody.date_of_death || "").trim(),
      ageCategory: String(rawBody.ageCategory || rawBody.age_category || "").trim(),
      deathAge: rawBody.deathAge != null ? String(rawBody.deathAge) : "",
      causeOfDeath: String(rawBody.causeOfDeath || rawBody.cause_of_death || "").trim(),
      fatherId: resolveMemberRelationReference(rawBody.fatherId || rawBody.father_id || "", existingPoolForRefs, { selfMember: selfStubForRefs, roleHint: "father" }),
      motherId: resolveMemberRelationReference(rawBody.motherId || rawBody.mother_id || "", existingPoolForRefs, { selfMember: selfStubForRefs, roleHint: "mother" }),
      spouseId: resolveMemberRelationReference(rawBody.spouseId || rawBody.spouse_id || "", existingPoolForRefs, { selfMember: selfStubForRefs, roleHint: "spouse" }),
      siblingIds,
      maritalStatus: String(rawBody.maritalStatus || rawBody.marital_status || "").trim(),
      education: String(rawBody.education || "").trim(),
      course: String(rawBody.course || "").trim(),
      employment: String(rawBody.employment || "").trim(),
      occupation: String(rawBody.occupation || "").trim(),
      organization: String(rawBody.organization ?? rawBody.employer ?? "").trim(),
      religion: String(rawBody.religion || "").trim(),
      denomination: String(rawBody.denomination || "").trim(),
      phone: String(rawBody.phone || rawBody.mobile || "").trim(),
      whatsapp: String(rawBody.whatsapp || "").trim(),
      email: String(rawBody.email || "").trim(),
      location: String(rawBody.location ?? rawBody.residence ?? rawBody.address ?? "").trim(),
      photoFile: String(rawBody.photoFile || "").trim(),
      narrative: String(rawBody.narrative ?? rawBody.biography ?? rawBody.historicalLocation ?? rawBody.bio ?? "").trim(),
      photo: String(rawBody.storedPhoto || rawBody.photo || rawBody.photoFile || "").trim(),
      storedPhoto: String(rawBody.storedPhoto || rawBody.photo || "").trim(),
      version: 1,
      active: true,
      deleted: false,
      deletedAt: null,
      createdBy: String((rawBody as any)._authorUid || userEmail || "system").trim(),
      lastModifiedBy: userEmail || "system",
      createdAt: now,
      updatedAt: now,
      submissionId: subId || "",
    };
    const normalizedCreatorEmail = String(userEmail || "").toLowerCase().trim();
    const normalizedCreatorUid = String((rawBody as any)._authorUid || "").trim();
    if (normalizedCreatorEmail) {
      (newRecord as any).createdByEmail = normalizedCreatorEmail;
      (newRecord as any).addedBy = normalizedCreatorEmail;
    }
    if (normalizedCreatorUid) {
      (newRecord as any).userId = normalizedCreatorUid;
    }
    // Keep legacy display aliases aligned in local JSON
    (newRecord as any).employer = newRecord.organization || "";
    (newRecord as any).residence = newRecord.location || "";
    (newRecord as any).historicalLocation = newRecord.narrative || "";
    (newRecord as any).biography = newRecord.narrative || "";
    (newRecord as any).courseOfStudy = newRecord.course || "";
    (newRecord as any).employmentStatus = newRecord.employment || "";
    (newRecord as any).pob = newRecord.placeOfBirth || "";
    (newRecord as any).familyClan = newRecord.branchType || "";

    // Clear any prior deletion tombstone if this member is being intentionally added/re-added
    unrecordDeletion(memberId, newRecord);

    let firestoreSynced = false;
    let firestoreError: string | undefined;
    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken) {
      try {
        await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", memberId, sanitizeForFirestore(newRecord), idToken, false);
        firestoreSynced = true;
        if (subId) {
          await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "submissions", subId, {
            memberId,
            createdAt: now,
            createdBy: userEmail,
          }, idToken, true);
        }
      } catch (err: any) {
        firestoreError = err?.message || String(err);
        handleServerFirestoreError(err, "addMember");
      }
    } else if (!isFirestoreEnabled()) {
      markPendingReconcile("firestore", "upsert", memberId);
    }

    // Always persist to local JSON store as resilient backup
    const local = readJsonFile(membersJsonPath);
    const idx = local.findIndex((m: any) => m && (m.id === memberId || m.recordId === memberId));
    if (idx >= 0) {
      local[idx] = newRecord;
    } else {
      local.unshift(newRecord);
    }

    // Bidirectional spouse link on add
    let updatedSpouse: ClanMemberRecord | null = null;
    if (newRecord.spouseId) {
      const spouseRefId = dbEngine.extractMemberRefId(newRecord.spouseId);
      const spIdx = local.findIndex((m: any) => m && (m.id === spouseRefId || m.recordId === spouseRefId));
      if (spIdx >= 0 && local[spIdx].spouseId !== memberId) {
        local[spIdx] = {
          ...local[spIdx],
          spouseId: memberId,
          version: (Number(local[spIdx].version) || 1) + 1,
          lastModifiedBy: userEmail || "system",
          updatedAt: now,
        };
        updatedSpouse = local[spIdx];
        if (isServerFirestoreAvailable() && idToken) {
          try {
            await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", updatedSpouse.id, sanitizeForFirestore(updatedSpouse), idToken, true);
          } catch (err) {
            handleServerFirestoreError(err, "addMember:spouseSync");
          }
        }
      }
    }

    writeJsonFile(membersJsonPath, local);
    syncClanDataFiles(local);

    // Enforce bidirectional sibling links across all selected siblings
    const affectedSiblings = siblingIds.length > 0
      ? await dbEngine.syncBidirectionalSiblingLinks(memberId, siblingIds, userEmail)
      : [];

    return { member: newRecord, isDuplicateRetry: false, affectedSiblings, updatedSpouse, firestoreSynced, firestoreError };
  },

  // Detailed update with Firestore status, bidirectional spouse & sibling sync, and resilient upsert
  updateMemberDetailed: async (
    id: string,
    updates: any,
    userEmail: string,
    _expectedVersion?: number
  ): Promise<{
    member: ClanMemberRecord;
    firestoreSynced: boolean;
    firestoreError?: string;
    updatedSpouse: ClanMemberRecord | null;
    affectedSiblings: ClanMemberRecord[];
  }> => {
    const now = new Date().toISOString();
    const incomingClan = String(updates?.clanMemberNumber || updates?.clan_member_number || "").trim();
    let existing: ClanMemberRecord | null = null;
    try {
      existing = await dbEngine.getMember(id, incomingClan);
    } catch (e) {}

    const canonicalId = existing?.id || sanitizeMemberId(id) || ("rec-" + Date.now() + "-" + crypto.randomBytes(4).toString("hex"));

    const hasSiblingUpdate = Boolean(updates && Object.prototype.hasOwnProperty.call(updates, "siblingIds"));
    const normalizedUpdates: Record<string, any> = {};
    for (const [k, v] of Object.entries(updates || {})) {
      if (v === undefined) continue;
      if (SHEET_ALIAS_KEYS_TO_STRIP.has(k) || k.startsWith("_")) continue;
      normalizedUpdates[k] = v;
    }

    const existingPoolForUpdate = readJsonFile(membersJsonPath).filter(
      (m: any) => m && !m.deleted && m.active !== false
    );
    const selfRefCtx = {
      id: canonicalId,
      recordId: canonicalId,
      firstName: normalizedUpdates.firstName ?? existing?.firstName ?? "",
      middleName: normalizedUpdates.middleName ?? existing?.middleName ?? "",
      lastName: normalizedUpdates.lastName ?? existing?.lastName ?? "",
      sex: normalizedUpdates.sex ?? existing?.sex ?? "",
      branchType: normalizedUpdates.branchType ?? existing?.branchType ?? "",
    };

    if (hasSiblingUpdate) {
      normalizedUpdates.siblingIds = dbEngine.normalizeSiblingIds(updates.siblingIds, canonicalId, existingPoolForUpdate, selfRefCtx);
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "fatherId") && normalizedUpdates.fatherId) {
      normalizedUpdates.fatherId = resolveMemberRelationReference(normalizedUpdates.fatherId, existingPoolForUpdate, { selfMember: selfRefCtx, roleHint: "father" });
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "motherId") && normalizedUpdates.motherId) {
      normalizedUpdates.motherId = resolveMemberRelationReference(normalizedUpdates.motherId, existingPoolForUpdate, { selfMember: selfRefCtx, roleHint: "mother" });
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "spouseId") && normalizedUpdates.spouseId) {
      normalizedUpdates.spouseId = resolveMemberRelationReference(normalizedUpdates.spouseId, existingPoolForUpdate, { selfMember: selfRefCtx, roleHint: "spouse" });
    }

    // Preserve existing clanMemberNumber if incoming is blank or placeholder
    const rawIncomingClan = String(normalizedUpdates.clanMemberNumber || "").trim();
    if ((!rawIncomingClan || rawIncomingClan === "Assigned when saved" || rawIncomingClan.startsWith("Assigned")) && existing?.clanMemberNumber) {
      normalizedUpdates.clanMemberNumber = existing.clanMemberNumber;
    }

    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "deceased")) {
      normalizedUpdates.deceased =
        normalizedUpdates.deceased === true ||
        normalizedUpdates.deceased === "true" ||
        normalizedUpdates.deceased === 1;
      if (normalizedUpdates.deceased && !Object.prototype.hasOwnProperty.call(normalizedUpdates, "lifeStatus")) {
        normalizedUpdates.lifeStatus = "Deceased";
      }
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "lifeStatus")) {
      const cleanLs = String(normalizedUpdates.lifeStatus ?? "").trim();
      normalizedUpdates.lifeStatus = cleanLs.toLowerCase() === "not recorded" ? "" : cleanLs;
      if (cleanLs.toLowerCase() === "deceased") normalizedUpdates.deceased = true;
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "deathAge")) {
      normalizedUpdates.deathAge = normalizedUpdates.deathAge != null ? String(normalizedUpdates.deathAge) : "";
    }

    // Keep photo aliases aligned when photo is updated
    if (
      Object.prototype.hasOwnProperty.call(normalizedUpdates, "photo") ||
      Object.prototype.hasOwnProperty.call(normalizedUpdates, "storedPhoto") ||
      Object.prototype.hasOwnProperty.call(normalizedUpdates, "photoUrl")
    ) {
      const resolvedPhoto = String(
        normalizedUpdates.photo ?? normalizedUpdates.storedPhoto ?? normalizedUpdates.photoUrl ?? ""
      ).trim();
      normalizedUpdates.photo = resolvedPhoto;
      normalizedUpdates.storedPhoto = resolvedPhoto;
      normalizedUpdates.photoUrl = resolvedPhoto;
    }

    const baseRecord: ClanMemberRecord = existing || {
      id: canonicalId,
      recordId: canonicalId,
      firstName: String(normalizedUpdates.firstName || "").trim(),
      lastName: String(normalizedUpdates.lastName || "").trim(),
      deceased: Boolean(normalizedUpdates.deceased),
      version: 0,
      active: true,
      deleted: false,
      deletedAt: null,
      createdBy: String(normalizedUpdates.createdBy || userEmail || "system"),
      lastModifiedBy: userEmail || "system",
      createdAt: String(normalizedUpdates.createdAt || now),
      updatedAt: now,
    };

    // Keep legacy display aliases aligned whenever canonical fields are edited
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "organization")) {
      normalizedUpdates.employer = String(normalizedUpdates.organization ?? "");
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "location")) {
      normalizedUpdates.residence = String(normalizedUpdates.location ?? "");
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "narrative")) {
      normalizedUpdates.historicalLocation = String(normalizedUpdates.narrative ?? "");
      normalizedUpdates.biography = String(normalizedUpdates.narrative ?? "");
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "course")) {
      normalizedUpdates.courseOfStudy = String(normalizedUpdates.course ?? "");
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "employment")) {
      normalizedUpdates.employmentStatus = String(normalizedUpdates.employment ?? "");
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "placeOfBirth")) {
      normalizedUpdates.pob = String(normalizedUpdates.placeOfBirth ?? "");
    }
    if (Object.prototype.hasOwnProperty.call(normalizedUpdates, "branchType")) {
      normalizedUpdates.familyClan = normalizeBranchDisplayLabel(normalizedUpdates.branchType ?? "");
    }

    const updatedRecord: ClanMemberRecord = {
      ...baseRecord,
      ...normalizedUpdates,
      id: canonicalId,
      recordId: canonicalId,
      createdAt: baseRecord.createdAt || now,
      active: true,
      deleted: false,
      version: (Number(baseRecord.version) || 0) + 1,
      lastModifiedBy: userEmail || "system",
      updatedAt: now,
    };
    // Lock creator attribution strictly to existing record metadata so editors cannot hijack ownership
    if (existing) {
      if ((existing as any).createdBy !== undefined) (updatedRecord as any).createdBy = (existing as any).createdBy;
      else delete (updatedRecord as any).createdBy;
      if ((existing as any).createdByEmail !== undefined) (updatedRecord as any).createdByEmail = (existing as any).createdByEmail;
      else delete (updatedRecord as any).createdByEmail;
      if ((existing as any).addedBy !== undefined) (updatedRecord as any).addedBy = (existing as any).addedBy;
      else delete (updatedRecord as any).addedBy;
      if ((existing as any).userId !== undefined) (updatedRecord as any).userId = (existing as any).userId;
      else delete (updatedRecord as any).userId;
    } else {
      updatedRecord.createdBy = baseRecord.createdBy || userEmail || "system";
    }

    // Ensure edited member is never shadowed by a stale tombstone
    unrecordDeletion(canonicalId, updatedRecord);

    let firestoreSynced = false;
    let firestoreError: string | undefined;
    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken) {
      try {
        const safeCanonicalId = toFirestoreMemberDocId(canonicalId);
        await fsRestSetDoc(
          FS_PROJECT_ID,
          FS_DATABASE_ID,
          "members",
          safeCanonicalId,
          sanitizeForFirestore(updatedRecord),
          idToken,
          true
        );
        firestoreSynced = true;
      } catch (err: any) {
        firestoreError = err?.message || String(err);
        handleServerFirestoreError(err, "updateMember");
      }
    } else if (!isFirestoreEnabled()) {
      markPendingReconcile("firestore", "upsert", canonicalId);
    }

    const local = readJsonFile(membersJsonPath);
    const idx = local.findIndex(
      (m: any) =>
        m &&
        (m.id === canonicalId ||
          m.recordId === canonicalId ||
          (id && (m.id === id || m.recordId === id)) ||
          (updatedRecord.clanMemberNumber &&
            String(m.clanMemberNumber || "").trim().toUpperCase() ===
              String(updatedRecord.clanMemberNumber).trim().toUpperCase()))
    );
    if (idx >= 0) {
      local[idx] = updatedRecord;
    } else {
      local.unshift(updatedRecord);
    }

    // Bidirectional spouse link synchronization
    let updatedSpouse: ClanMemberRecord | null = null;
    if (updatedRecord.spouseId) {
      const spouseRefId = dbEngine.extractMemberRefId(updatedRecord.spouseId);
      if (spouseRefId && spouseRefId !== canonicalId) {
        const spIdx = local.findIndex((m: any) => m && (m.id === spouseRefId || m.recordId === spouseRefId));
        if (spIdx >= 0 && local[spIdx].spouseId !== canonicalId) {
          local[spIdx] = {
            ...local[spIdx],
            spouseId: canonicalId,
            version: (Number(local[spIdx].version) || 1) + 1,
            lastModifiedBy: userEmail || "system",
            updatedAt: now,
          };
          updatedSpouse = local[spIdx];
          if (isServerFirestoreAvailable() && idToken) {
            try {
              const safeSpouseId = toFirestoreMemberDocId(updatedSpouse.id);
              await fsRestSetDoc(
                FS_PROJECT_ID,
                FS_DATABASE_ID,
                "members",
                safeSpouseId,
                sanitizeForFirestore(updatedSpouse),
                idToken,
                true
              );
            } catch (err) {
              handleServerFirestoreError(err, "updateMember:spouseSync");
            }
          }
        }
      }
    }

    writeJsonFile(membersJsonPath, local);
    syncClanDataFiles(local);

    // Enforce bidirectional sibling links whenever siblingIds is included in the update
    let affectedSiblings: ClanMemberRecord[] = [];
    if (hasSiblingUpdate) {
      affectedSiblings = await dbEngine.syncBidirectionalSiblingLinks(
        canonicalId,
        updatedRecord.siblingIds || [],
        userEmail
      );
    }

    return { member: updatedRecord, firestoreSynced, firestoreError, updatedSpouse, affectedSiblings };
  },

  // Backward-compatible updateMember wrapper
  updateMember: async (
    id: string,
    updates: any,
    userEmail: string,
    expectedVersion?: number
  ): Promise<ClanMemberRecord> => {
    const result = await dbEngine.updateMemberDetailed(id, updates, userEmail, expectedVersion);
    return result.member;
  },

  softDeleteMember: async (id: string, userEmail: string): Promise<ClanMemberRecord> => {
    const now = new Date().toISOString();
    let existing: ClanMemberRecord | null = null;
    try {
      existing = await dbEngine.getMember(id);
    } catch (e) {}

    recordDeletion(id, existing, userEmail);

    const updatedRecord: ClanMemberRecord = existing ? {
      ...existing,
      deleted: true,
      active: false,
      deletedAt: now,
      lastModifiedBy: userEmail || "system",
      updatedAt: now,
    } : {
      id: id,
      recordId: id,
      firstName: "Deleted",
      lastName: "Member",
      deleted: true,
      active: false,
      deletedAt: now,
      lastModifiedBy: userEmail || "system",
      updatedAt: now,
      createdAt: now,
      version: 1,
      deceased: false,
    };

    const idToken = getRequestFirebaseIdToken();
    const safeDeleteDocId = toFirestoreMemberDocId(id);
    if (isServerFirestoreAvailable() && idToken && safeDeleteDocId) {
      try {
        await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", safeDeleteDocId, sanitizeForFirestore(updatedRecord), idToken, true);
      } catch (err) {
        handleServerFirestoreError(err, "softDeleteMember");
      }
    } else if (!isFirestoreEnabled()) {
      markPendingReconcile("firestore", "delete", safeDeleteDocId || id);
    }

    const local = readJsonFile(membersJsonPath);
    const filteredLocal = local.filter((m: any) => m && m.id !== id && m.recordId !== id);
    writeJsonFile(membersJsonPath, filteredLocal);
    syncClanDataFiles(filteredLocal);

    // Clean up bidirectional sibling pointers to the deleted member
    await dbEngine.syncBidirectionalSiblingLinks(id, [], userEmail);

    return updatedRecord;
  },

  restoreMember: async (id: string, userEmail: string): Promise<ClanMemberRecord> => {
    const now = new Date().toISOString();
    let existing: ClanMemberRecord | null = null;
    try {
      existing = await dbEngine.getMember(id);
    } catch (e) {}

    if (!existing) {
      throw new Error(`Member with ID "${id}" was not found.`);
    }

    unrecordDeletion(id, existing);

    const restoredRecord: ClanMemberRecord = {
      ...existing,
      deleted: false,
      active: true,
      deletedAt: null,
      lastModifiedBy: userEmail || "system",
      updatedAt: now,
    };

    const idToken = getRequestFirebaseIdToken();
    const safeRestoreDocId = toFirestoreMemberDocId(id);
    if (isServerFirestoreAvailable() && idToken && safeRestoreDocId) {
      try {
        await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", safeRestoreDocId, sanitizeForFirestore(restoredRecord), idToken, true);
      } catch (err) {
        handleServerFirestoreError(err, "restoreMember");
      }
    } else if (!isFirestoreEnabled()) {
      markPendingReconcile("firestore", "upsert", safeRestoreDocId || id);
    }

    const local = readJsonFile(membersJsonPath);
    const idx = local.findIndex((m: any) => m.id === id || m.recordId === id);
    if (idx >= 0) {
      local[idx] = restoredRecord;
    } else {
      local.push(restoredRecord);
    }
    writeJsonFile(membersJsonPath, local);
    syncClanDataFiles(local);

    if (Array.isArray(restoredRecord.siblingIds) && restoredRecord.siblingIds.length > 0) {
      await dbEngine.syncBidirectionalSiblingLinks(id, restoredRecord.siblingIds, userEmail);
    }

    return restoredRecord;
  },

  permanentDeleteMember: async (id: string, userEmail: string): Promise<void> => {
    const now = new Date().toISOString();
    let memberToPurge = await dbEngine.getMember(id);
    if (!memberToPurge) {
      const all = await dbEngine.getMembers(true);
      memberToPurge = all.find(m => m.id === id || m.recordId === id) || null;
    }
    recordDeletion(id, memberToPurge, userEmail);

    const idToken = getRequestFirebaseIdToken();
    const safePurgeDocId = toFirestoreMemberDocId(id);
    if (isServerFirestoreAvailable() && idToken && safePurgeDocId) {
      try {
        await fsRestDeleteDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", safePurgeDocId, idToken);
      } catch (err) {
        handleServerFirestoreError(err, "permanentDeleteMember");
      }
    } else {
      markPendingReconcile("firestore", "delete", safePurgeDocId || id);
    }

    const local = readJsonFile(membersJsonPath);
    const filtered = local.filter((m: any) => m.id !== id && m.recordId !== id);
    writeJsonFile(membersJsonPath, filtered);
    syncClanDataFiles(filtered);

    // Clean up bidirectional sibling pointers to the permanently deleted member
    await dbEngine.syncBidirectionalSiblingLinks(id, [], userEmail);
  },

  deleteMember: async (id: string, userEmail: string): Promise<void> => {
    await dbEngine.softDeleteMember(id, userEmail);
  },

  importMembersBatch: async (
    incomingList: any[],
    userEmail: string
  ): Promise<{ added: number; updated: number; skippedRecentEdits: number; members: ClanMemberRecord[]; mutatedMembers: ClanMemberRecord[]; reciprocalUnlinkedMembers?: ClanMemberRecord[] }> => {
    let added = 0;
    let updated = 0;
    let skippedRecentEdits = 0;
    const mutatedMembersMap = new Map<string, ClanMemberRecord>();
    const currentList = await dbEngine.getMembers(true);

    const map = new Map<string, ClanMemberRecord>();
    const normIdMap = new Map<string, ClanMemberRecord>();
    const clanNumMap = new Map<string, ClanMemberRecord>();
    const emailMap = new Map<string, ClanMemberRecord>();
    const nameMap = new Map<string, ClanMemberRecord>();
    const singleNameMap = new Map<string, ClanMemberRecord>();

    function registerMemberInMaps(m: ClanMemberRecord) {
      const idKey = m.id || m.recordId;
      if (idKey) {
        map.set(idKey, m);
        const normKey = normalizeCanonicalIdKey(idKey);
        if (normKey) normIdMap.set(normKey, m);
      }

      const rawClan = String(m.clanMemberNumber || "").trim().toUpperCase();
      const isExplicitClanNum = /^CLAN/i.test(rawClan) || (/^[0-9]+$/.test(rawClan) && !rawClan.includes("MALITI") && !rawClan.includes("SIARA") && !rawClan.includes("MAINA"));
      const cNum = isExplicitClanNum ? rawClan : "";
      if (cNum) clanNumMap.set(cNum, m);

      const em = String(m.email || "").trim().toLowerCase();
      if (em) emailMap.set(em, m);

      const fn = String(m.firstName || "").trim().toLowerCase();
      const ln = String(m.lastName || "").trim().toLowerCase();
      const mn = String(m.middleName || "").trim().toLowerCase();

      if (fn && ln) {
        if (mn) nameMap.set(`${fn}_${mn}_${ln}`, m);
        else nameMap.set(`${fn}_${ln}`, m);
      } else if (fn) {
        singleNameMap.set(fn, m);
      }
    }

    currentList.forEach((m) => registerMemberInMaps(m));

    const explicitSpouseChanges = new Map<string, { prevNorm: string; nextRaw: string }>();
    const explicitSiblingChanges = new Map<string, { prevNorms: Set<string> }>();

    for (const raw of incomingList) {
      const rawId = String(raw.id || raw.recordId || "").trim();
      const normRawId = normalizeCanonicalIdKey(rawId);
      const fn = String(raw.firstName || raw.first_name || "").trim().toLowerCase();
      const ln = String(raw.lastName || raw.last_name || "").trim().toLowerCase();
      const mn = String(raw.middleName || raw.middle_name || "").trim().toLowerCase();
      const rawClan = String(raw.clanMemberNumber || raw.clan_member_number || "").trim().toUpperCase();
      const isExplicitClanNum = /^CLAN/i.test(rawClan) || (/^[0-9]+$/.test(rawClan) && !rawClan.includes("MALITI") && !rawClan.includes("SIARA") && !rawClan.includes("MAINA"));
      const clanNum = isExplicitClanNum ? rawClan : "";
      const email = String(raw.email || "").trim().toLowerCase();
      const nKey = fn ? (mn ? `${fn}_${mn}_${ln}` : `${fn}_${ln}`) : "";

      // Strict filter: a member record MUST have at least one name (first, middle, or last) to be created or reported as a new member
      if (!fn && !mn && !ln) {
        continue;
      }
      if (fn === "by" && !ln && !clanNum && !email) {
        continue;
      }

      const isAutoSyncCall =
        userEmail === "server_autosync" ||
        userEmail === "google_sheets_sync" ||
        userEmail === "google_sheets_autosync" ||
        raw.isAutoSync === true;
      if (!isAutoSyncCall && (raw.forceImport === true || raw.allowReimport === true)) {
        if (rawId) unrecordDeletion(rawId);
        if (clanNum) unrecordDeletion(clanNum);
        if (email) unrecordDeletion(email);
        if (nKey) unrecordDeletion(nKey);
      } else if (isMemberIdDeleted(rawId, clanNum, email, fn, ln)) {
        continue; // Never re-import deleted member during active deletion propagation
      }

      let existing: ClanMemberRecord | undefined = undefined;
      if (rawId && map.has(rawId)) {
        existing = map.get(rawId);
      } else if (normRawId && normIdMap.has(normRawId)) {
        existing = normIdMap.get(normRawId);
      } else if (clanNum && clanNumMap.has(clanNum)) {
        existing = clanNumMap.get(clanNum);
      } else if (email && emailMap.has(email)) {
        existing = emailMap.get(email);
      } else if (fn && ln) {
        const byFullName = (mn ? nameMap.get(`${fn}_${mn}_${ln}`) : undefined) || nameMap.get(`${fn}_${ln}`);
        if (byFullName && (!rawId || (!map.has(rawId) && !normIdMap.has(normRawId)))) {
          existing = byFullName;
        }
      } else if (!rawId && !clanNum && !email && fn && !ln) {
        existing = singleNameMap.get(fn);
      }

      const safeClanSlug = clanNum ? sanitizeMemberId(clanNum) : "";
      const resolvedTargetId =
        rawId && !rawId.startsWith("sheet_")
          ? sanitizeMemberId(rawId) || rawId
          : (safeClanSlug ? `rec-clan-${safeClanSlug}` : ("rec-" + Date.now() + "-" + crypto.randomBytes(3).toString("hex").slice(0, 5)));
      const targetRecord = existing || {
        id: resolvedTargetId,
        recordId: resolvedTargetId,
        clanMemberNumber: String(raw.clanMemberNumber || "").trim(),
        firstName: String(raw.firstName || "").trim(),
        middleName: String(raw.middleName || "").trim(),
        lastName: String(raw.lastName || "").trim(),
        sex: String(raw.sex || "").trim(),
        branchType: String(raw.branchType || "").trim(),
        honorific: String(raw.honorific || "").trim(),
        dob: String(raw.dob || "").trim(),
        placeOfBirth: String(raw.placeOfBirth || "").trim(),
        birthPeriod: String(raw.birthPeriod || "").trim(),
        deceased: Boolean(raw.deceased),
        lifeStatus: raw.lifeStatus !== undefined ? String(raw.lifeStatus).trim() : (raw.deceased ? "Deceased" : ""),
        dod: String(raw.dod || "").trim(),
        ageCategory: String(raw.ageCategory || "").trim(),
        deathAge: raw.deathAge != null ? String(raw.deathAge) : "",
        causeOfDeath: String(raw.causeOfDeath || "").trim(),
        fatherId: String(raw.fatherId || "").trim(),
        motherId: String(raw.motherId || "").trim(),
        spouseId: String(raw.spouseId || "").trim(),
        siblingIds: Array.isArray(raw.siblingIds) ? raw.siblingIds : [],
        maritalStatus: String(raw.maritalStatus || "").trim(),
        education: String(raw.education || "").trim(),
        course: String(raw.course || "").trim(),
        employment: String(raw.employment || "").trim(),
        occupation: String(raw.occupation || "").trim(),
        organization: String(raw.organization || "").trim(),
        religion: String(raw.religion || "").trim(),
        denomination: String(raw.denomination || "").trim(),
        phone: String(raw.phone || "").trim(),
        whatsapp: String(raw.whatsapp || "").trim(),
        email: String(raw.email || "").trim(),
        location: String(raw.location || "").trim(),
        photoFile: String(raw.photoFile || "").trim(),
        narrative: String(raw.narrative || "").trim(),
        photo: String(raw.photo || "").trim(),
        storedPhoto: String(raw.storedPhoto || "").trim(),
        version: 1,
        active: true,
        deleted: false,
        deletedAt: null,
        createdBy: userEmail,
        ...(userEmail && userEmail.includes("@") ? { createdByEmail: userEmail.toLowerCase().trim(), addedBy: userEmail.toLowerCase().trim() } : {}),
        lastModifiedBy: userEmail,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      if (existing) {
        // Protect in-flight/just-saved app profiles (short 4s window) from being overwritten by an overlapping Sheet read;
        // report skippedRecentEdits so serverSyncSheetToApp does NOT cache the Sheet hash and retries immediately on the next poll
        if (isAutoSyncCall && existing.updatedAt) {
          const modifiedBy = String(existing.lastModifiedBy || "").toLowerCase();
          const isRecentAppEdit =
            modifiedBy !== "server_autosync" &&
            modifiedBy !== "google_sheets_sync" &&
            modifiedBy !== "google_sheets_autosync";
          const updatedAgeMs = Date.now() - new Date(existing.updatedAt).getTime();
          if (isRecentAppEdit && updatedAgeMs >= 0 && updatedAgeMs < 4000) {
            skippedRecentEdits++;
            continue;
          }
        }
        let isChanged = false;

        // Photo preservation safeguard: if incoming sheet row has no photo data, preserve existing photo
        const rawHasPhoto = Boolean(
          (raw.photo && String(raw.photo).trim()) ||
          (raw.storedPhoto && String(raw.storedPhoto).trim()) ||
          (raw.photoUrl && String(raw.photoUrl).trim()) ||
          (raw.photoFile && String(raw.photoFile).trim())
        );
        const existingHasPhoto = Boolean(
          (existing.photo && String(existing.photo).trim()) ||
          (existing.storedPhoto && String(existing.storedPhoto).trim()) ||
          (existing.photoUrl && String(existing.photoUrl).trim()) ||
          (existing.photoFile && String(existing.photoFile).trim())
        );

        if (!rawHasPhoto && existingHasPhoto) {
          raw.photo = existing.photo || existing.storedPhoto || existing.photoUrl || "";
          raw.storedPhoto = existing.storedPhoto || existing.photo || "";
          raw.photoUrl = existing.photoUrl || existing.photo || "";
          raw.photoFile = existing.photoFile || "";
        }

        const photoKeys = new Set(["photo", "storedPhoto", "photoUrl", "photoFile"]);
        const metaKeys = new Set([
          "id",
          "recordId",
          "createdAt",
          "updatedAt",
          "createdBy",
          "createdByEmail",
          "addedBy",
          "userId",
          "lastModifiedBy",
          "version",
          "active",
          "deleted",
          "deletedAt",
          "isAutoSync",
          "forceImport",
          "allowReimport",
          "_needsIdWriteback",
          "_rawHadBlankId",
        ]);

        const prevSpouseRawBefore = String(existing.spouseId || "").trim();
        const prevSpouseNormBefore = prevSpouseRawBefore ? normalizeCanonicalIdKey(prevSpouseRawBefore) : "";
        const prevSibsNormBefore = new Set<string>(
          (Array.isArray(existing.siblingIds) ? existing.siblingIds : [])
            .map((v: any) => normalizeCanonicalIdKey(String(v || "").trim()))
            .filter(Boolean)
        );

        Object.keys(raw).forEach((k) => {
          if (metaKeys.has(k) || k.startsWith("_")) return;
          const incomingVal = raw[k];
          if (incomingVal === undefined || incomingVal === null) return;

          if (Array.isArray(incomingVal)) {
            const cleanIncoming = Array.from(new Set(incomingVal.map((v: any) => String(v || "").trim()).filter(Boolean))).sort();
            const existingArr = Array.isArray((existing as any)[k])
              ? Array.from(new Set((existing as any)[k].map((v: any) => String(v || "").trim()).filter(Boolean))).sort()
              : [];
            if (JSON.stringify(cleanIncoming) !== JSON.stringify(existingArr)) {
              // Allow Google Sheets autosync to both update AND clear siblingIds when edited/cleared on Sheet
              (existing as any)[k] = cleanIncoming;
              isChanged = true;
            }
            return;
          }

          // Allow clearing editable non-photo fields when explicitly updated on Google Sheets,
          // while never wiping photos or non-autosync empty fields.
          if (incomingVal === "") {
            if (isAutoSyncCall && !photoKeys.has(k) && typeof (existing as any)[k] === "string" && (existing as any)[k] !== "") {
              // Only clear explicitly editable contact/bio/name/relation fields when cleared on Google Sheets
              const clearableSheetFields = new Set([
                "middleName",
                "lastName",
                "honorific",
                "dob",
                "birthPeriod",
                "placeOfBirth",
                "dod",
                "deathAge",
                "causeOfDeath",
                "fatherId",
                "motherId",
                "spouseId",
                "maritalStatus",
                "education",
                "course",
                "employment",
                "occupation",
                "organization",
                "religion",
                "denomination",
                "phone",
                "whatsapp",
                "email",
                "location",
                "narrative",
              ]);
              if (clearableSheetFields.has(k)) {
                (existing as any)[k] = "";
                isChanged = true;
              }
            }
            return;
          }

          if ((existing as any)[k] !== incomingVal) {
            (existing as any)[k] = incomingVal;
            isChanged = true;
          }
        });

        // Strip legacy relation alias properties whenever canonical relation keys are synced so old names/IDs never resurrect
        const clearLegacyAliases = (keys: string[]) => {
          keys.forEach((ak) => {
            if (ak in (existing as any)) {
              delete (existing as any)[ak];
              isChanged = true;
            }
          });
        };
        if ("fatherId" in raw) clearLegacyAliases(["father", "fatherName", "Father Profile"]);
        if ("motherId" in raw) clearLegacyAliases(["mother", "motherName", "Mother Profile"]);
        if ("spouseId" in raw) clearLegacyAliases(["spouse", "spouseName", "Spouse Profile"]);
        if ("siblingIds" in raw) clearLegacyAliases(["siblings", "siblingNames", "Sibling Profiles"]);

        if (existing.id) {
          const eNorm = normalizeCanonicalIdKey(existing.id);
          if (eNorm && "spouseId" in raw) {
            const nextSpRaw = String(existing.spouseId || "").trim();
            const nextSpNorm = nextSpRaw ? normalizeCanonicalIdKey(nextSpRaw) : "";
            if (prevSpouseNormBefore !== nextSpNorm) {
              explicitSpouseChanges.set(eNorm, { prevNorm: prevSpouseNormBefore, nextRaw: nextSpRaw });
            }
          }
          if (eNorm && "siblingIds" in raw) {
            const nextSibsArr = Array.isArray(existing.siblingIds)
              ? existing.siblingIds.map((v: any) => String(v || "").trim()).filter(Boolean)
              : [];
            const nextSibsNormSet = new Set(nextSibsArr.map((v: string) => normalizeCanonicalIdKey(v)).filter(Boolean));
            const anySibDiff = prevSibsNormBefore.size !== nextSibsNormSet.size ||
              Array.from(prevSibsNormBefore).some((s) => !nextSibsNormSet.has(s));
            if (anySibDiff) {
              explicitSiblingChanges.set(eNorm, { prevNorms: prevSibsNormBefore });
            }
          }
        }

        if (isChanged) {
          // Keep legacy display aliases aligned with canonical fields
          (existing as any).employer = String(existing.organization ?? "");
          (existing as any).residence = String(existing.location ?? "");
          (existing as any).pob = String(existing.placeOfBirth ?? "");
          (existing as any).courseOfStudy = String(existing.course ?? "");
          (existing as any).employmentStatus = String(existing.employment ?? "");
          (existing as any).historicalLocation = String(existing.narrative ?? "");
          (existing as any).biography = String(existing.narrative ?? "");
          (existing as any).familyClan = normalizeBranchDisplayLabel(existing.branchType ?? "");
          updated++;
          existing.version = (Number(existing.version) || 1) + 1;
          existing.updatedAt = new Date().toISOString();
          existing.lastModifiedBy = userEmail;
          registerMemberInMaps(existing);
          if (existing.id) mutatedMembersMap.set(existing.id, existing);
        }
      } else {
        added++;
        const targetId = targetRecord.id;
        targetRecord.recordId = targetId;
        const tIdKey = targetRecord.id || targetRecord.recordId;
        if (tIdKey) {
          map.set(tIdKey, targetRecord as ClanMemberRecord);
          mutatedMembersMap.set(tIdKey, targetRecord as ClanMemberRecord);
        }
        registerMemberInMaps(targetRecord as ClanMemberRecord);
      }
    }

    // server_autosync record pruning disabled to prevent accidental deletion of newly added members
    if (false && userEmail === "server_autosync") {
      const incomingIds = new Set(incomingList.map(r => String(r.id || r.recordId || "").trim()).filter(Boolean));
      const incomingClans = new Set(incomingList.map(r => String(r.clanMemberNumber || "").trim().toUpperCase()).filter(Boolean));
      const incomingEmails = new Set(incomingList.map(r => String(r.email || "").trim().toLowerCase()).filter(Boolean));
      const incomingNames = new Set(incomingList.map(r => {
        const fn = String(r.firstName || "").trim().toLowerCase();
        const ln = String(r.lastName || "").trim().toLowerCase();
        const mn = String(r.middleName || "").trim().toLowerCase();
        return fn && ln ? (mn ? `${fn}_${mn}_${ln}` : `${fn}_${ln}`) : "";
      }).filter(Boolean));

      if (incomingList.length >= 1) {
        currentList.forEach(m => {
          const mFn = String(m.firstName || "").trim().toLowerCase();
          const mLn = String(m.lastName || "").trim().toLowerCase();
          const mMn = String(m.middleName || "").trim().toLowerCase();
          const mNameKey = mFn && mLn ? (mMn ? `${mFn}_${mMn}_${mLn}` : `${mFn}_${mLn}`) : "";

          const inIncoming = (m.id && incomingIds.has(m.id)) ||
                             (m.clanMemberNumber && incomingClans.has(m.clanMemberNumber.toUpperCase())) ||
                             (m.email && incomingEmails.has(m.email.toLowerCase())) ||
                             (mNameKey && incomingNames.has(mNameKey));
          if (!inIncoming && !m.deleted) {
            m.deleted = true;
            m.active = false;
            m.deletedAt = new Date().toISOString();
            recordDeletion(m.id, m, "google_sheets_sync");
            registerMemberInMaps(m);
          }
        });
      }
    }

    // Resolve any name/clanMemberNumber/bracketed references in fatherId, motherId, spouseId, and siblingIds across the full merged clan list
    const preResolvedList = Array.from(map.values());
    const resolvedFinalList = resolveRelationReferencesInPool(preResolvedList, {
      onResolvedMutation: (mutatedRec) => {
        const alreadyCounted = Boolean(mutatedRec.id && mutatedMembersMap.has(mutatedRec.id));
        mutatedRec.version = (Number(mutatedRec.version) || 1) + 1;
        mutatedRec.updatedAt = new Date().toISOString();
        mutatedRec.lastModifiedBy = userEmail;
        if (mutatedRec.id) mutatedMembersMap.set(mutatedRec.id, mutatedRec);
        if (!alreadyCounted) updated++;
      },
    });
    // Unlink removed/changed spouse and sibling reciprocals, then symmetrize active Sheet spouse links cleanly
    const resolvedByNormId = new Map<string, ClanMemberRecord>();
    resolvedFinalList.forEach((m) => {
      if (!m || m.deleted || m.active === false) return;
      const mk = normalizeCanonicalIdKey(m.id || m.recordId || "");
      if (mk) resolvedByNormId.set(mk, m);
    });

    const reciprocalUnlinkedMap = new Map<string, ClanMemberRecord>();
    const unlinkedSpousePairs = new Set<string>();

    explicitSpouseChanges.forEach((info, aNorm) => {
      const aRec = resolvedByNormId.get(aNorm);
      const nextSpNorm = aRec && aRec.spouseId ? normalizeCanonicalIdKey(aRec.spouseId) : "";
      if (info.prevNorm && info.prevNorm !== nextSpNorm) {
        unlinkedSpousePairs.add(`${aNorm}|${info.prevNorm}`);
        unlinkedSpousePairs.add(`${info.prevNorm}|${aNorm}`);
        const oldSpRec = resolvedByNormId.get(info.prevNorm);
        const oldSpChange = explicitSpouseChanges.get(info.prevNorm);
        const oldSpNewlyLinkedA = Boolean(
          oldSpChange && oldSpRec && normalizeCanonicalIdKey(oldSpRec.spouseId || "") === aNorm && oldSpChange.prevNorm !== aNorm
        );
        if (oldSpRec && oldSpRec.id && !oldSpNewlyLinkedA && normalizeCanonicalIdKey(oldSpRec.spouseId || "") === aNorm) {
          oldSpRec.spouseId = "";
          delete (oldSpRec as any).spouse;
          delete (oldSpRec as any).spouseName;
          delete (oldSpRec as any)["Spouse Profile"];
          oldSpRec.version = (Number(oldSpRec.version) || 1) + 1;
          oldSpRec.updatedAt = new Date().toISOString();
          oldSpRec.lastModifiedBy = userEmail;
          mutatedMembersMap.set(oldSpRec.id, oldSpRec);
          reciprocalUnlinkedMap.set(oldSpRec.id, oldSpRec);
          updated++;
        }
      }
    });

    explicitSiblingChanges.forEach((info, aNorm) => {
      const aRec = resolvedByNormId.get(aNorm);
      const currentSibNorms = new Set<string>(
        (Array.isArray(aRec?.siblingIds) ? aRec!.siblingIds : [])
          .map((s: any) => normalizeCanonicalIdKey(String(s || "").trim()))
          .filter(Boolean)
      );
      info.prevNorms.forEach((prevSibNorm) => {
        if (!prevSibNorm || currentSibNorms.has(prevSibNorm)) return;
        const oldSibRec = resolvedByNormId.get(prevSibNorm);
        if (!oldSibRec || !oldSibRec.id || !Array.isArray(oldSibRec.siblingIds)) return;
        const oldSibChange = explicitSiblingChanges.get(prevSibNorm);
        const oldSibNewlyAddedA = Boolean(
          oldSibChange &&
          !oldSibChange.prevNorms.has(aNorm) &&
          oldSibRec.siblingIds.some((s: any) => normalizeCanonicalIdKey(String(s || "").trim()) === aNorm)
        );
        if (oldSibNewlyAddedA) return;
        const filtered = oldSibRec.siblingIds.filter(
          (s: any) => normalizeCanonicalIdKey(String(s || "").trim()) !== aNorm
        );
        if (filtered.length !== oldSibRec.siblingIds.length) {
          oldSibRec.siblingIds = filtered;
          delete (oldSibRec as any).siblings;
          delete (oldSibRec as any).siblingNames;
          delete (oldSibRec as any)["Sibling Profiles"];
          oldSibRec.version = (Number(oldSibRec.version) || 1) + 1;
          oldSibRec.updatedAt = new Date().toISOString();
          oldSibRec.lastModifiedBy = userEmail;
          mutatedMembersMap.set(oldSibRec.id, oldSibRec);
          reciprocalUnlinkedMap.set(oldSibRec.id, oldSibRec);
          updated++;
        }
      });
    });

    resolvedFinalList.forEach((m) => {
      if (!m || m.deleted || m.active === false || !m.spouseId || !m.id) return;
      const mNorm = normalizeCanonicalIdKey(m.id);
      const spNorm = normalizeCanonicalIdKey(m.spouseId);
      if (!mNorm || !spNorm || unlinkedSpousePairs.has(`${mNorm}|${spNorm}`)) return;
      const spRec = resolvedByNormId.get(spNorm);
      if (spRec && spRec.id && spRec.id !== m.id && !spRec.spouseId) {
        if (explicitSpouseChanges.has(spNorm)) return;
        spRec.spouseId = m.id;
        spRec.version = (Number(spRec.version) || 1) + 1;
        spRec.updatedAt = new Date().toISOString();
        spRec.lastModifiedBy = userEmail;
        mutatedMembersMap.set(spRec.id, spRec);
        updated++;
      }
    });
    const reciprocalUnlinkedMembers = Array.from(reciprocalUnlinkedMap.values());
    const finalList = resolvedFinalList;
    writeJsonFile(membersJsonPath, finalList);
    syncClanDataFiles(finalList);

    const idToken = getRequestFirebaseIdToken();
    const mutatedList = Array.from(mutatedMembersMap.values());
    if (mutatedList.length > 0) {
      if (idToken && isServerFirestoreAvailable()) {
        try {
          // Only write genuinely added/updated individual member docs to Firestore (saves >95% write units vs monolithic ledger!)
          for (const m of mutatedList) {
            const safeMId = toFirestoreMemberDocId(m.id || m.recordId);
            if (!safeMId) continue;
            await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", safeMId, sanitizeForFirestore(m), idToken, true);
          }
        } catch (err: any) {
          handleServerFirestoreError(err, "importMembersBatch");
          markPendingReconcile("firestore", "upsert", mutatedList.map((m) => toFirestoreMemberDocId(m.id || m.recordId)).filter(Boolean));
        }
      } else {
        markPendingReconcile("firestore", "upsert", mutatedList.map((m) => toFirestoreMemberDocId(m.id || m.recordId)).filter(Boolean));
      }
    }

    return { added, updated, skippedRecentEdits, members: finalList, mutatedMembers: mutatedList, reciprocalUnlinkedMembers };
  },

  // Lossless catch-up reconciliation into Cloud Firestore when Firestore is re-enabled after being paused
  reconcileActiveMembersToFirestore: async (options?: { fullDiff?: boolean }): Promise<{ ok: boolean; upserted: number; deleted: number; pulledFromFirestore?: number; skipped?: string }> => {
    const idToken = getRequestFirebaseIdToken();
    if (!isFirestoreEnabled()) return { ok: false, upserted: 0, deleted: 0, skipped: "firestore_disabled" };
    if (!idToken || serverFirestoreQuotaExhausted || !FS_PROJECT_ID) {
      return { ok: false, upserted: 0, deleted: 0, skipped: "no_token_or_quota" };
    }
    const modeState = getSyncModeState();
    const localMembers = readJsonFile(membersJsonPath);
    let activeMembers = localMembers.filter((m: any) => m && !m.deleted && m.active !== false);

    let upserted = 0;
    let deleted = 0;
    let pulledFromFirestore = 0;
    try {
      const targetUpsertIds = new Set(modeState.pendingFirestoreMemberIds);
      const targetDeleteIds = new Set(modeState.pendingFirestoreDeletedIds);

      // On fullDiff (Firestore resume), inspect current Cloud Firestore docs so even after a cold restart:
      // 1) Any active server/Sheets member missing from or newer than Firestore is pushed UP to Firestore
      // 2) Any genuinely newer human-edited Firestore doc (e.g. from GitHub Pages) is pulled DOWN to server + Sheets
      const remoteFsByNormId = new Map<string, { id: string; data: any }>();
      const diffedUpsertIds = new Set<string>(targetUpsertIds);
      const newerFromFsToForward: ClanMemberRecord[] = [];

      if (options?.fullDiff) {
        try {
          const remoteDocs = await fsRestListCollection(FS_PROJECT_ID, FS_DATABASE_ID, "members", idToken);
          remoteDocs.forEach(({ id: docId, data }) => {
            if (!data || docId === "test-connection-check") return;
            const nk = normalizeCanonicalIdKey(docId);
            if (nk) remoteFsByNormId.set(nk, { id: docId, data });
          });

          const localByNormId = new Map<string, any>();
          activeMembers.forEach((m: any) => {
            const nk = normalizeCanonicalIdKey(m.id || m.recordId || "");
            if (nk) localByNormId.set(nk, m);
          });

          const compareFields = [
            "firstName", "middleName", "lastName", "clanMemberNumber", "branchType", "sex",
            "honorific", "dob", "birthPeriod", "placeOfBirth", "dod", "deathAge", "causeOfDeath",
            "fatherId", "motherId", "spouseId", "maritalStatus", "education", "course",
            "employment", "occupation", "organization", "religion", "denomination",
            "phone", "whatsapp", "email", "location", "narrative", "deceased"
          ];
          const recordsDiffer = (a: any, b: any): boolean => {
            if (compareFields.some((k) => {
              if (k === "clanMemberNumber" || k === "fatherId" || k === "motherId" || k === "spouseId") {
                return normalizeCanonicalIdKey(a?.[k] ?? "") !== normalizeCanonicalIdKey(b?.[k] ?? "");
              }
              return String(a?.[k] ?? "") !== String(b?.[k] ?? "");
            })) return true;
            const aS = Array.isArray(a?.siblingIds) ? a.siblingIds.map((s: any) => normalizeCanonicalIdKey(s)).filter(Boolean).sort().join("|") : "";
            const bS = Array.isArray(b?.siblingIds) ? b.siblingIds.map((s: any) => normalizeCanonicalIdKey(s)).filter(Boolean).sort().join("|") : "";
            return aS !== bS;
          };

          // Detect local/Sheets members missing or newer/different from Firestore
          activeMembers.forEach((m: any) => {
            const mId = String(m.id || m.recordId || "").trim();
            const nk = normalizeCanonicalIdKey(mId);
            if (!mId || !nk) return;
            const remoteEntry = remoteFsByNormId.get(nk);
            if (!remoteEntry) {
              diffedUpsertIds.add(mId);
            } else if (recordsDiffer(m, remoteEntry.data)) {
              const localMs = parseRecordTimestampMs(m);
              const remoteMs = parseRecordTimestampMs(remoteEntry.data);
              const remoteActor = String(remoteEntry.data.updatedBy || remoteEntry.data.lastModifiedBy || "").toLowerCase().trim();
              const remoteIsSystem = !remoteActor || remoteActor === "server_autosync" || remoteActor === "google_sheets_sync" || remoteActor === "google_sheets_autosync" || remoteActor === "firestore_sheet_reconcile";
              if (targetUpsertIds.has(mId) || remoteIsSystem || localMs >= remoteMs - 2000) {
                diffedUpsertIds.add(mId);
              } else {
                // Firestore has a genuinely newer human edit — merge it into local server DB and mirror to Sheets
                const mergedRec = { ...m, ...remoteEntry.data, id: mId, recordId: mId };
                localByNormId.set(nk, mergedRec);
                newerFromFsToForward.push(mergedRec);
                pulledFromFirestore++;
              }
            }
          });

          // Detect active human-created Firestore docs missing from local/Sheets (not deleted)
          remoteFsByNormId.forEach(({ id: rId, data: rData }, nk) => {
            if (localByNormId.has(nk)) return;
            if (targetDeleteIds.has(rId) || rData.deleted === true || rData.active === false) return;
            if (isMemberIdDeleted(rId, rData.clanMemberNumber, rData.email, rData.firstName, rData.lastName)) {
              targetDeleteIds.add(rId);
              return;
            }
            const rItem: ClanMemberRecord = {
              ...(rData as any),
              id: rId,
              recordId: rData.recordId || rId,
              active: true,
              deleted: false,
            };
            localByNormId.set(nk, rItem);
            newerFromFsToForward.push(rItem);
            pulledFromFirestore++;
          });

          if (pulledFromFirestore > 0) {
            activeMembers = resolveRelationReferencesInPool(
              deduplicateMembersList(Array.from(localByNormId.values())),
              { onlyWhenActiveMatch: true }
            );
            writeJsonFile(membersJsonPath, activeMembers);
            if (isSheetsEnabled() && onNewerFirestoreRecordsCb && newerFromFsToForward.length > 0) {
              try { onNewerFirestoreRecordsCb(newerFromFsToForward); } catch {}
            }
          }
        } catch (_diffErr) {
          // Fall back gracefully to pending queue if list fails
        }
      }

      // Prioritize most recently updated Sheet/local members first so fresh edits reach Firestore immediately
      const membersToPush = (diffedUpsertIds.size > 0
        ? activeMembers.filter((m: any) => diffedUpsertIds.has(String(m.id || m.recordId || "")))
        : (modeState.pendingReconcileToFirestore && modeState.lastFirestoreDisabledAt
            ? activeMembers.filter((m: any) => {
                const ts = m.updatedAt ? Date.parse(m.updatedAt) : 0;
                const offTs = Date.parse(modeState.lastFirestoreDisabledAt || "");
                return !offTs || ts >= offTs - 60000;
              })
            : [])
      ).sort((a: any, b: any) => parseRecordTimestampMs(b) - parseRecordTimestampMs(a));

      // Also drop any pending upsert IDs that no longer exist as active members
      const activeIdSet = new Set(activeMembers.map((m: any) => String(m.id || m.recordId || "").trim()).filter(Boolean));
      const staleMissingUpsertIds = Array.from(targetUpsertIds).filter((id) => !activeIdSet.has(id));

      let failedUpserts = 0;
      let failedDeletes = 0;
      const succeededUpsertIds: string[] = [...staleMissingUpsertIds];
      const succeededDeleteIds: string[] = [];

      for (const m of membersToPush) {
        const mId = String(m.id || m.recordId || "").trim();
        const safeMId = toFirestoreMemberDocId(mId);
        if (!safeMId) continue;
        try {
          const payload = sanitizeForFirestore({
            ...m,
            id: safeMId,
            recordId: safeMId,
            updatedAt: new Date().toISOString(),
            lastModifiedBy: m.lastModifiedBy || "server_autosync",
            updatedBy: "server_autosync",
          });
          await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", safeMId, payload, idToken, true);
          upserted++;
          succeededUpsertIds.push(mId);
          if (safeMId !== mId) succeededUpsertIds.push(safeMId);
        } catch (upErr: any) {
          failedUpserts++;
          handleServerFirestoreError(upErr, "reconcileActiveMembersToFirestore:upsert");
          if (serverFirestoreQuotaExhausted) break;
        }
      }

      if (!serverFirestoreQuotaExhausted) {
        for (const delId of targetDeleteIds) {
          const safeDelId = toFirestoreMemberDocId(delId);
          if (!safeDelId) continue;
          try {
            await fsRestDeleteDoc(FS_PROJECT_ID, FS_DATABASE_ID, "members", safeDelId, idToken);
            deleted++;
            succeededDeleteIds.push(delId);
            if (safeDelId !== delId) succeededDeleteIds.push(safeDelId);
          } catch (delErr: any) {
            failedDeletes++;
            handleServerFirestoreError(delErr, "reconcileActiveMembersToFirestore:delete");
            if (serverFirestoreQuotaExhausted) break;
          }
        }
      }

      if (succeededUpsertIds.length > 0 || succeededDeleteIds.length > 0) {
        removePendingReconcileIds("firestore", succeededUpsertIds, succeededDeleteIds);
      }

      if (options?.fullDiff) {
        lastFirestoreMembersScanAt = Date.now();
      }

      if (failedUpserts === 0 && failedDeletes === 0 && !serverFirestoreQuotaExhausted) {
        clearPendingReconcile("firestore");
      }
      return { ok: failedUpserts === 0 && failedDeletes === 0, upserted, deleted, pulledFromFirestore };
    } catch (err: any) {
      handleServerFirestoreError(err, "reconcileActiveMembersToFirestore");
      return { ok: false, upserted, deleted, pulledFromFirestore, skipped: err?.message || String(err) };
    }
  },

  // Persist global sync mode control doc to Cloud Firestore (even when Firestore data sync is paused)
  saveSyncModeToFirestore: async (mode: {
    firestoreEnabled: boolean;
    sheetsEnabled: boolean;
    modeLabel: string;
    updatedAt: string;
    updatedBy?: string;
  }): Promise<boolean> => {
    const idToken = getRequestFirebaseIdToken();
    if (!idToken || serverFirestoreQuotaExhausted || !FS_PROJECT_ID) return false;
    try {
      await fsRestSetDoc(
        FS_PROJECT_ID,
        FS_DATABASE_ID,
        "siaraMainaClan",
        "syncMode",
        {
          firestoreEnabled: Boolean(mode.firestoreEnabled),
          sheetsEnabled: Boolean(mode.sheetsEnabled),
          modeLabel: String(mode.modeLabel || ""),
          updatedAt: String(mode.updatedAt || new Date().toISOString()),
          updatedBy: String(mode.updatedBy || "admin"),
        },
        idToken,
        true
      );
      return true;
    } catch (err) {
      handleServerFirestoreError(err, "saveSyncModeToFirestore");
      return false;
    }
  },

  // Pull global sync mode from Cloud Firestore (throttled) so multi-instance Cloud Run & static hosts stay in lockstep
  pullSyncModeFromFirestoreIfStale: async (): Promise<{
    changed: boolean;
    firestoreResumed: boolean;
    sheetsResumed: boolean;
    syncMode: ReturnType<typeof getPublicSyncMode>;
  }> => {
    const idToken = getRequestFirebaseIdToken();
    const now = Date.now();
    const lastCheck = (dbEngine as any)._lastSyncModeFsCheckAt || 0;
    if (!idToken || serverFirestoreQuotaExhausted || !FS_PROJECT_ID || (now - lastCheck) < 8000) {
      return { changed: false, firestoreResumed: false, sheetsResumed: false, syncMode: getPublicSyncMode() };
    }
    (dbEngine as any)._lastSyncModeFsCheckAt = now;
    try {
      const docData = await fsRestGetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "siaraMainaClan", "syncMode", idToken);
      if (docData && typeof docData === "object") {
        const res = applyRemoteSyncModeStateDetailed({
          firestoreEnabled: typeof docData.firestoreEnabled === "boolean" ? docData.firestoreEnabled : undefined,
          sheetsEnabled: typeof docData.sheetsEnabled === "boolean" ? docData.sheetsEnabled : undefined,
          updatedAt: typeof docData.updatedAt === "string" ? docData.updatedAt : undefined,
          updatedBy: typeof docData.updatedBy === "string" ? docData.updatedBy : undefined,
        });
        return {
          changed: res.changed,
          firestoreResumed: res.firestoreResumed,
          sheetsResumed: res.sheetsResumed,
          syncMode: getPublicSyncMode(),
        };
      }
    } catch (err) {
      handleServerFirestoreError(err, "pullSyncModeFromFirestoreIfStale");
    }
    return { changed: false, firestoreResumed: false, sheetsResumed: false, syncMode: getPublicSyncMode() };
  },

  // Deduplicate users list by email (or UID fallback) and strip sensitive legacy hash fields
  deduplicateUsersList: (list: AppUserProfile[]): AppUserProfile[] => {
    if (!Array.isArray(list)) return [];
    const stripSecrets = (raw: any): AppUserProfile => {
      const copy: any = { ...raw };
      delete copy.passwordHash;
      delete copy.salt;
      return copy as AppUserProfile;
    };
    const parseTs = (v?: string) => {
      if (!v) return 0;
      const t = new Date(v).getTime();
      return Number.isNaN(t) ? 0 : t;
    };
    const map = new Map<string, AppUserProfile>();
    list.forEach(rawU => {
      if (!rawU) return;
      const u = stripSecrets(rawU);
      const emailKey = String(u.email || "").toLowerCase().trim();
      const uidKey = String(u.uid || (u as any).id || "").trim();
      const mapKey = emailKey || uidKey;
      if (!mapKey) return;

      const normalizedUser: AppUserProfile = {
        ...u,
        uid: uidKey || u.uid,
        email: emailKey || "",
      };
      if (emailKey === TRUSTED_OWNER_EMAIL.toLowerCase()) {
        normalizedUser.role = "admin";
        normalizedUser.approved = true;
        normalizedUser.active = true;
      }

      if (!map.has(mapKey)) {
        map.set(mapKey, normalizedUser);
      } else {
        const existing = map.get(mapKey)!;
        const existingIsLegacy = String(existing.uid || "").startsWith("user-");
        const newIsLegacy = String(u.uid || "").startsWith("user-");
        let preferredUid = existing.uid || u.uid;
        if (existingIsLegacy && !newIsLegacy && u.uid) {
          preferredUid = u.uid;
        } else if (!existingIsLegacy && newIsLegacy && existing.uid) {
          preferredUid = existing.uid;
        }

        const exTs = parseTs((existing as any).updatedAt || existing.lastLoginAt || existing.createdAt);
        const newTs = parseTs((u as any).updatedAt || u.lastLoginAt || u.createdAt);
        const incomingWins = (newTs > exTs) || (newTs === exTs && (!newIsLegacy || existingIsLegacy));
        const primary: any = incomingWins ? normalizedUser : existing;
        const secondary: any = incomingWins ? existing : normalizedUser;

        const isMaster = emailKey === TRUSTED_OWNER_EMAIL.toLowerCase();
        const merged: AppUserProfile = {
          ...secondary,
          ...primary,
          uid: preferredUid,
          email: emailKey || primary.email || secondary.email || "",
          displayName: primary.displayName || secondary.displayName || (emailKey.split("@")[0] || "Clan Member"),
          role: isMaster ? "admin" : (primary.role || secondary.role || "viewer"),
          branch: primary.branch || secondary.branch || "general",
          approved: isMaster ? true : (primary.approved !== undefined ? Boolean(primary.approved) : Boolean(secondary.approved)),
          active: isMaster ? true : (primary.active !== undefined ? (primary.active !== false) : (secondary.active !== false)),
          createdAt: existing.createdAt || u.createdAt || new Date().toISOString(),
          lastLoginAt: (parseTs(u.lastLoginAt) >= parseTs(existing.lastLoginAt) ? u.lastLoginAt : existing.lastLoginAt) || new Date().toISOString(),
        };
        delete (merged as any).passwordHash;
        delete (merged as any).salt;
        map.set(mapKey, merged);
      }
    });
    return Array.from(map.values());
  },

  getUser: async (uid: string): Promise<AppUserProfile | null> => {
    try {
      const idToken = getRequestFirebaseIdToken();
      if (isServerFirestoreAvailable() && idToken && uid) {
        const d = await fsRestGetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "users", uid, idToken);
        if (d) {
          const emailLower = (d.email || "").toLowerCase().trim();
          const isMaster = emailLower === TRUSTED_OWNER_EMAIL.toLowerCase();
          return {
            uid,
            email: emailLower,
            displayName: d.displayName || d.email || "Member",
            role: isMaster ? "admin" : ((d.role === "admin" || d.role === "editor") ? d.role : "viewer"),
            branch: d.branch || "general",
            approved: isMaster ? true : (d.approved !== false),
            active: isMaster ? true : (d.active !== false),
            phone: d.phone,
            institution: d.institution,
            updatedBy: d.updatedBy,
            roleAssignedBy: d.roleAssignedBy,
            roleAssignedAt: d.roleAssignedAt,
            provisionedBy: d.provisionedBy,
            updatedAt: d.updatedAt,
            pendingRoleAssignment: d.pendingRoleAssignment,
            registeredRemotely: d.registeredRemotely,
            createdAt: d.createdAt || new Date().toISOString(),
            lastLoginAt: d.lastLoginAt || new Date().toISOString(),
          } as AppUserProfile;
        }
      }
    } catch (e) {
      handleServerFirestoreError(e, "getUser");
    }
    const local = dbEngine.deduplicateUsersList(readJsonFile(usersJsonPath) || []);
    return local.find((u: any) => u.uid === uid || (u.email && u.email.toLowerCase().trim() === uid.toLowerCase().trim())) || null;
  },

  getUsers: async (): Promise<AppUserProfile[]> => {
    let list: AppUserProfile[] = [];
    let firestoreFetched = false;

    try {
      const idToken = getRequestFirebaseIdToken();
      if (isServerFirestoreAvailable() && idToken) {
        const docs = await fsRestListCollection(FS_PROJECT_ID, FS_DATABASE_ID, "users", idToken);
        docs.forEach(({ id: docId, data: dat }) => {
          const emailLower = (dat.email || "").toLowerCase().trim();
          const isMaster = emailLower === TRUSTED_OWNER_EMAIL.toLowerCase();
          list.push({
            uid: docId,
            email: emailLower,
            displayName: dat.displayName || dat.email || "Member",
            role: isMaster ? "admin" : ((dat.role === "admin" || dat.role === "editor") ? dat.role : "viewer"),
            branch: dat.branch || "general",
            approved: isMaster ? true : (dat.approved !== false),
            active: isMaster ? true : (dat.active !== false),
            phone: dat.phone,
            institution: dat.institution,
            updatedBy: dat.updatedBy,
            roleAssignedBy: dat.roleAssignedBy,
            roleAssignedAt: dat.roleAssignedAt,
            provisionedBy: dat.provisionedBy,
            updatedAt: dat.updatedAt,
            pendingRoleAssignment: dat.pendingRoleAssignment,
            registeredRemotely: dat.registeredRemotely,
            createdAt: dat.createdAt || new Date().toISOString(),
            lastLoginAt: dat.lastLoginAt || new Date().toISOString(),
          } as AppUserProfile);
        });
        firestoreFetched = true;
      }
    } catch (err) {
      handleServerFirestoreError(err, "getUsers");
    }

    const local = readJsonFile(usersJsonPath) || [];
    if (!firestoreFetched || list.length === 0) {
      list = [...local];
    } else if (Array.isArray(local) && local.length > 0) {
      const fsEmails = new Set(list.map((u) => String(u.email || "").toLowerCase().trim()).filter(Boolean));
      const fsUids = new Set(list.map((u) => String(u.uid || "").trim()).filter(Boolean));
      const extras = local.filter((u: any) => {
        if (!u) return false;
        const em = String(u.email || "").toLowerCase().trim();
        const uid = String(u.uid || "").trim();
        if (em && fsEmails.has(em)) return false;
        if (uid && fsUids.has(uid)) return false;
        return Boolean(em || uid);
      });
      if (extras.length > 0) {
        list = [...list, ...extras];
      }
    }

    const merged = dbEngine.deduplicateUsersList(list);
    writeJsonFile(usersJsonPath, merged);
    return merged;
  },

  saveUser: async (profile: AppUserProfile): Promise<AppUserProfile> => {
    return dbEngine.upsertUser(profile);
  },

  upsertUser: async (profile: AppUserProfile): Promise<AppUserProfile> => {
    const cleanEmail = (profile.email || "").toLowerCase().trim();
    const nowIso = new Date().toISOString();
    const allowedUserKeys = new Set([
      "uid", "id", "email", "displayName", "role", "branch", "institution",
      "approved", "active", "status", "provider", "phone", "location",
      "bio", "photoURL", "pendingRoleAssignment", "registeredRemotely",
      "createdAt", "lastLoginAt", "lastLogin", "updatedAt", "updatedBy"
    ]);
    const rawCombined: Record<string, any> = { ...profile, email: cleanEmail, updatedAt: (profile as any).updatedAt || nowIso };
    const cleanFirestoreDoc: Record<string, any> = {};
    Object.keys(rawCombined).forEach((k) => {
      if (allowedUserKeys.has(k) && rawCombined[k] !== undefined && rawCombined[k] !== null) {
        cleanFirestoreDoc[k] = rawCombined[k];
      }
    });
    const cleanProfile = rawCombined as AppUserProfile;

    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken && cleanProfile.uid) {
      try {
        await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "users", cleanProfile.uid, sanitizeForFirestore(cleanFirestoreDoc), idToken, true);

        // Clean up any existing duplicate legacy documents in Firestore with the same email (only succeeds when caller has admin list access)
        if (cleanEmail && !cleanProfile.uid.startsWith("user-")) {
          try {
            const matches = await fsRestQueryEq(FS_PROJECT_ID, FS_DATABASE_ID, "users", "email", cleanEmail, idToken);
            for (const d of matches) {
              if (d.id !== cleanProfile.uid && d.id.startsWith("user-")) {
                await fsRestDeleteDoc(FS_PROJECT_ID, FS_DATABASE_ID, "users", d.id, idToken);
              }
            }
          } catch {}
        }
      } catch (err) {
        handleServerFirestoreError(err, "upsertUser");
      }
    }

    const list = readJsonFile(usersJsonPath);
    const idx = list.findIndex((u: any) => u.uid === cleanProfile.uid || (cleanEmail && u.email && u.email.toLowerCase().trim() === cleanEmail));
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...cleanProfile };
    } else {
      list.push(cleanProfile);
    }
    const deduplicated = dbEngine.deduplicateUsersList(list);
    writeJsonFile(usersJsonPath, deduplicated);
    return cleanProfile;
  },

  updateUserApprovalAndRole: async (
    targetUid: string,
    role: "admin" | "editor" | "viewer",
    approved: boolean,
    adminEmail: string
  ): Promise<AppUserProfile> => {
    let profile: AppUserProfile | null = null;
    const nowIso = new Date().toISOString();
    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken) {
      try {
        const current = await fsRestGetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "users", targetUid, idToken);
        if (current) {
          profile = {
            ...(current as AppUserProfile),
            uid: targetUid,
            role,
            approved,
            active: approved ? true : (current.active !== false),
            pendingRoleAssignment: false,
            updatedAt: nowIso,
            updatedBy: adminEmail,
          } as any;
          await dbEngine.upsertUser(profile as AppUserProfile);
        }
      } catch (err) {
        handleServerFirestoreError(err, "updateUserApprovalAndRole");
      }
    }

    if (!profile) {
      const list = readJsonFile(usersJsonPath);
      const idx = list.findIndex((u: any) => u.uid === targetUid || (u.email && u.email.toLowerCase().trim() === targetUid.toLowerCase().trim()));
      if (idx >= 0) {
        list[idx].role = role;
        list[idx].approved = approved;
        if (approved) list[idx].active = true;
        list[idx].pendingRoleAssignment = false;
        list[idx].updatedAt = nowIso;
        list[idx].updatedBy = adminEmail;
        profile = list[idx];
        writeJsonFile(usersJsonPath, dbEngine.deduplicateUsersList(list));
      }
    }

    if (!profile) {
      throw new Error(`User profile not found for UID "${targetUid}"`);
    }

    await dbEngine.addAuditLog({
      id: "log-" + Date.now(),
      eventType: "USER_PERMISSION_CHANGE",
      action: `Administrator ${adminEmail} updated user ${profile.email}: role=${role}, approved=${approved}`,
      actorEmail: adminEmail,
      targetId: targetUid,
      timestamp: nowIso,
    });

    return profile;
  },

  updateUserStatus: async (
    targetUid: string,
    active: boolean,
    adminEmail: string
  ): Promise<AppUserProfile> => {
    let profile: AppUserProfile | null = null;
    const nowIso = new Date().toISOString();
    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken) {
      try {
        const current = await fsRestGetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "users", targetUid, idToken);
        if (current) {
          profile = {
            ...(current as AppUserProfile),
            uid: targetUid,
            active,
            updatedAt: nowIso,
            updatedBy: adminEmail,
          } as any;
          await dbEngine.upsertUser(profile as AppUserProfile);
        }
      } catch (err) {
        handleServerFirestoreError(err, "updateUserStatus");
      }
    }

    if (!profile) {
      const list = readJsonFile(usersJsonPath);
      const idx = list.findIndex((u: any) => u.uid === targetUid || (u.email && u.email.toLowerCase().trim() === targetUid.toLowerCase().trim()));
      if (idx >= 0) {
        list[idx].active = active;
        list[idx].updatedAt = nowIso;
        list[idx].updatedBy = adminEmail;
        profile = list[idx];
        writeJsonFile(usersJsonPath, dbEngine.deduplicateUsersList(list));
      }
    }

    if (!profile) {
      throw new Error(`User profile not found for UID "${targetUid}"`);
    }

    await dbEngine.addAuditLog({
      id: "log-" + Date.now(),
      eventType: "USER_STATUS_CHANGE",
      action: `Administrator ${adminEmail} set user ${profile.email} active=${active}`,
      actorEmail: adminEmail,
      targetId: targetUid,
      timestamp: nowIso,
    });

    return profile;
  },

  deleteUser: async (targetUid: string, adminEmail: string): Promise<void> => {
    let targetEmail = "";
    const list = readJsonFile(usersJsonPath);
    const found = list.find((u: any) => u.uid === targetUid || u.id === targetUid || (u.email && u.email.toLowerCase().trim() === targetUid.toLowerCase().trim()));
    if (found && found.email) targetEmail = found.email.toLowerCase().trim();

    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken) {
      try {
        await fsRestDeleteDoc(FS_PROJECT_ID, FS_DATABASE_ID, "users", targetUid, idToken);

        if (targetEmail) {
          const matches = await fsRestQueryEq(FS_PROJECT_ID, FS_DATABASE_ID, "users", "email", targetEmail, idToken);
          for (const d of matches) {
            await fsRestDeleteDoc(FS_PROJECT_ID, FS_DATABASE_ID, "users", d.id, idToken);
          }
        }
      } catch (err) {
        handleServerFirestoreError(err, "deleteUser");
      }
    }

    const filtered = list.filter((u: any) => 
      u.uid !== targetUid && 
      u.id !== targetUid && 
      (!targetEmail || (u.email || "").toLowerCase().trim() !== targetEmail)
    );
    writeJsonFile(usersJsonPath, dbEngine.deduplicateUsersList(filtered));

    await dbEngine.addAuditLog({
      id: "log-" + Date.now(),
      eventType: "USER_DELETED",
      action: `Administrator ${adminEmail} deleted user ${targetUid}${targetEmail ? " (" + targetEmail + ")" : ""}`,
      actorEmail: adminEmail,
      targetId: targetUid,
      timestamp: new Date().toISOString(),
    });
  },


  // Immutable Activity Logs
  addAuditLog: async (entry: ActivityLogEntry): Promise<void> => {
    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken) {
      try {
        await fsRestSetDoc(FS_PROJECT_ID, FS_DATABASE_ID, "ActivityLogs", entry.id, sanitizeForFirestore(entry), idToken, false);
      } catch (err) {
        handleServerFirestoreError(err, "addAuditLog");
      }
    }
    const logs = readJsonFile(logsJsonPath);
    logs.unshift(entry);
    if (logs.length > 200) logs.pop();
    writeJsonFile(logsJsonPath, logs);
  },

  getAuditLogs: async (maxCount = 50): Promise<ActivityLogEntry[]> => {
    try {
      const idToken = getRequestFirebaseIdToken();
      if (isServerFirestoreAvailable() && idToken) {
        const docs = await fsRestListCollection(FS_PROJECT_ID, FS_DATABASE_ID, "ActivityLogs", idToken, maxCount);
        const list: ActivityLogEntry[] = docs.map((d) => d.data as ActivityLogEntry);
        list.sort((a, b) => (b.timestamp || "").localeCompare(a.timestamp || ""));
        if (list.length > 0) return list.slice(0, maxCount);
      }
    } catch (e) {
      handleServerFirestoreError(e, "getAuditLogs");
    }
    const logs = readJsonFile(logsJsonPath);
    return logs.slice(0, maxCount);
  },

  // Operational metrics
  getStats: async () => {
    const members = await dbEngine.getMembers(true);
    const active = deduplicateMembersList(members.filter((m) => !m.deleted));
    const recycle = members.filter((m) => m.deleted);
    const users = await dbEngine.getUsers();

    return {
      totalRecords: active.length,
      recycleBinCount: recycle.length,
      totalUsers: users.length,
      approvedUsers: users.filter((u) => u.approved).length,
      database: "Cloud Firestore Enterprise (Verified Native Project)",
      databaseId: firebaseAppletConfig.firestoreDatabaseId,
      projectId: firebaseAppletConfig.projectId,
      timestamp: new Date().toISOString(),
    };
  },

  // Persistent Contact & Enquiry Inbox
  getContacts: async (): Promise<ContactInquiry[]> => {
    const serverList = readJsonFile(contactsJsonPath);
    const rootList = readJsonFile(rootContactsJsonPath);
    const map = new Map<string, ContactInquiry>();
    [...(Array.isArray(rootList) ? rootList : []), ...(Array.isArray(serverList) ? serverList : [])].forEach((c: any) => {
      if (c && c.id) {
        map.set(String(c.id), c as ContactInquiry);
      }
    });
    const merged = Array.from(map.values()).sort((a, b) =>
      String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
    );
    return merged;
  },

  addContact: async (entry: ContactInquiry): Promise<ContactInquiry> => {
    const list = await dbEngine.getContacts();
    const filtered = list.filter((c) => c.id !== entry.id);
    filtered.unshift(entry);
    if (filtered.length > 1000) {
      filtered.length = 1000;
    }
    writeJsonFile(contactsJsonPath, filtered);
    writeJsonFile(rootContactsJsonPath, filtered);
    return entry;
  },

  updateContactStatus: async (
    id: string,
    status: "unread" | "read" | "replied"
  ): Promise<ContactInquiry | null> => {
    const list = await dbEngine.getContacts();
    const idx = list.findIndex((c) => c.id === id);
    if (idx < 0) return null;
    list[idx] = {
      ...list[idx],
      status,
      updatedAt: new Date().toISOString(),
    };
    writeJsonFile(contactsJsonPath, list);
    writeJsonFile(rootContactsJsonPath, list);
    return list[idx];
  },

  deleteContact: async (id: string): Promise<boolean> => {
    const list = await dbEngine.getContacts();
    const filtered = list.filter((c) => c.id !== id);
    if (filtered.length === list.length) return false;
    writeJsonFile(contactsJsonPath, filtered);
    writeJsonFile(rootContactsJsonPath, filtered);
    return true;
  },

  // Persistent Genealogy Branch Structure (Synced between Backend JSON, Firestore, and all Remote Browsers)
  getBranches: async (options?: { forceFirestoreRead?: boolean }): Promise<GenealogyBranchRecord[]> => {
    const localList = readLocalBranchesMerged();
    const deletedMap = getDeletedBranchesMap();

    if (!isServerFirestoreAvailable()) {
      return localList;
    }

    const nowForCache = Date.now();
    if (!options?.forceFirestoreRead && lastFirestoreBranchesScanAt > 0 && (nowForCache - lastFirestoreBranchesScanAt) < FIRESTORE_LIST_CACHE_TTL_MS) {
      return localList;
    }

    try {
      const idToken = getRequestFirebaseIdToken();
      if (!idToken) return localList;
      const docs = await fsRestListCollection(FS_PROJECT_ID, FS_DATABASE_ID, "branches", idToken);
      lastFirestoreBranchesScanAt = Date.now();
      if (!Array.isArray(docs) || docs.length === 0) {
        return localList;
      }

      const byId = new Map<string, GenealogyBranchRecord>();
      localList.forEach((b) => byId.set(b.id, b));
      let changed = false;

      for (const { id: docId, data } of docs) {
        if (!data) continue;
        const norm = sanitizeBranchRecord({ id: docId, ...data });
        if (!norm || norm.active === false) continue;
        const deletedTs = deletedMap.get(norm.id);
        if (deletedTs !== undefined) {
          const remoteTs = norm.updatedAt ? Date.parse(norm.updatedAt) || 0 : 0;
          if (!remoteTs || remoteTs <= deletedTs) continue;
        }
        const existing = byId.get(norm.id);
        if (!existing) {
          byId.set(norm.id, norm);
          changed = true;
        } else {
          const exMs = existing.updatedAt ? Date.parse(existing.updatedAt) || 0 : 0;
          const inMs = norm.updatedAt ? Date.parse(norm.updatedAt) || 0 : 0;
          if (inMs > exMs || (!existing.updatedAt && norm.updatedAt)) {
            byId.set(norm.id, norm);
            changed = true;
          }
        }
      }

      const merged = Array.from(byId.values()).sort((a, b) =>
        a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.name.localeCompare(b.name)
      );
      if (changed) {
        writeLocalBranchesFiles(merged);
      }
      return merged;
    } catch (err) {
      handleServerFirestoreError(err, "getBranches");
      return localList;
    }
  },

  saveBranch: async (
    rawBranch: any,
    actorEmail = "system",
    actorUid = ""
  ): Promise<GenealogyBranchRecord | null> => {
    const existingList = readLocalBranchesMerged();
    const candidate = sanitizeBranchRecord(rawBranch);
    if (!candidate) return null;

    const existing = existingList.find((b) => b.id === candidate.id);
    const nowIso = new Date().toISOString();
    const finalDoc: GenealogyBranchRecord = {
      ...candidate,
      isCore: CORE_BRANCH_ID_SET.has(candidate.id) ? true : candidate.isCore,
      active: true,
      createdBy: existing?.createdBy || candidate.createdBy || String(actorUid || "").slice(0, 128) || undefined,
      createdByEmail:
        existing?.createdByEmail ||
        candidate.createdByEmail ||
        String(actorEmail || "").toLowerCase().trim().slice(0, 254) ||
        undefined,
      updatedBy: String(actorEmail || candidate.updatedBy || "").toLowerCase().trim().slice(0, 254) || undefined,
      createdAt: existing?.createdAt || candidate.createdAt || nowIso,
      updatedAt: nowIso,
    };

    unrecordBranchDeletion(finalDoc.id);

    const byId = new Map<string, GenealogyBranchRecord>();
    existingList.forEach((b) => byId.set(b.id, b));
    byId.set(finalDoc.id, finalDoc);
    const nextList = Array.from(byId.values()).sort((a, b) =>
      a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.name.localeCompare(b.name)
    );
    writeLocalBranchesFiles(nextList);

    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken) {
      try {
        await fsRestSetDoc(
          FS_PROJECT_ID,
          FS_DATABASE_ID,
          "branches",
          finalDoc.id,
          sanitizeBranchRecord(finalDoc),
          idToken,
          false
        );
      } catch (err) {
        handleServerFirestoreError(err, "saveBranch");
      }
    }

    return finalDoc;
  },

  syncBranchesFromClient: async (
    incomingBranches: any[]
  ): Promise<{ branches: GenealogyBranchRecord[]; changed: boolean; branchesHash: string }> => {
    const existingList = readLocalBranchesMerged();
    const prevHash = computeBranchesDataHash(existingList);
    const deletedMap = getDeletedBranchesMap();

    const byId = new Map<string, GenealogyBranchRecord>();
    existingList.forEach((b) => byId.set(b.id, b));

    for (const raw of Array.isArray(incomingBranches) ? incomingBranches : []) {
      const norm = sanitizeBranchRecord(raw);
      if (!norm || norm.active === false) continue;
      const deletedTs = deletedMap.get(norm.id);
      if (deletedTs !== undefined) {
        const inTs = norm.updatedAt ? Date.parse(norm.updatedAt) || 0 : 0;
        if (!inTs || inTs <= deletedTs) continue;
      }
      const existing = byId.get(norm.id);
      if (!existing) {
        byId.set(norm.id, norm);
      } else {
        const exMs = existing.updatedAt ? Date.parse(existing.updatedAt) || 0 : 0;
        const inMs = norm.updatedAt ? Date.parse(norm.updatedAt) || 0 : 0;
        // Prefer incoming if newer timestamp, or if existing is core default without updatedAt while incoming has custom metadata
        if (inMs > exMs || (!existing.updatedAt && norm.updatedAt)) {
          byId.set(norm.id, norm);
        }
      }
    }

    const merged = Array.from(byId.values()).sort((a, b) =>
      a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.name.localeCompare(b.name)
    );
    const nextHash = computeBranchesDataHash(merged);
    const changed = nextHash !== prevHash;
    if (changed) {
      writeLocalBranchesFiles(merged);
    }
    return { branches: merged, changed, branchesHash: nextHash };
  },

  deleteBranch: async (branchId: string, actorEmail = "system"): Promise<{ deleted: boolean; branches: GenealogyBranchRecord[] }> => {
    const id = slugifyServerBranchId(branchId);
    const existingList = readLocalBranchesMerged();
    if (!id || CORE_BRANCH_ID_SET.has(id)) {
      return { deleted: false, branches: existingList };
    }
    const target = existingList.find((b) => b.id === id);
    if (!target) {
      return { deleted: false, branches: existingList };
    }

    const fallbackParent = target.parentBranchId || "heritage";
    const nowIso = new Date().toISOString();
    const nextList = existingList
      .filter((b) => b.id !== id)
      .map((b) =>
        b.parentBranchId === id
          ? { ...b, parentBranchId: fallbackParent, updatedAt: nowIso, updatedBy: actorEmail }
          : b
      );

    recordBranchDeletion(id, actorEmail);
    writeLocalBranchesFiles(nextList);

    const idToken = getRequestFirebaseIdToken();
    if (isServerFirestoreAvailable() && idToken) {
      try {
        await fsRestDeleteDoc(FS_PROJECT_ID, FS_DATABASE_ID, "branches", id, idToken);
      } catch (err) {
        handleServerFirestoreError(err, "deleteBranch");
      }
    }

    return { deleted: true, branches: nextList };
  },
};
