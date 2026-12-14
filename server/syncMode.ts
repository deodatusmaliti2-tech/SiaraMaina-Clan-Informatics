import fs from "fs";
import path from "path";

export interface SyncModeState {
  firestoreEnabled: boolean;
  sheetsEnabled: boolean;
  pendingReconcileToFirestore: boolean;
  pendingReconcileToSheets: boolean;
  pendingSheetMemberIds: string[];
  pendingSheetDeletedIds: string[];
  pendingFirestoreMemberIds: string[];
  pendingFirestoreDeletedIds: string[];
  lastFirestoreDisabledAt: string | null;
  lastSheetsDisabledAt: string | null;
  updatedAt: string;
  updatedBy: string;
}

const syncModeConfigPath = path.resolve(process.cwd(), "server/data/sync_mode_config.json");
const sheetSeenIdsPath = path.resolve(process.cwd(), "server/data/sheet_seen_ids.json");

const DEFAULT_STATE: SyncModeState = {
  firestoreEnabled: true,
  sheetsEnabled: true,
  pendingReconcileToFirestore: false,
  pendingReconcileToSheets: false,
  pendingSheetMemberIds: [],
  pendingSheetDeletedIds: [],
  pendingFirestoreMemberIds: [],
  pendingFirestoreDeletedIds: [],
  lastFirestoreDisabledAt: null,
  lastSheetsDisabledAt: null,
  updatedAt: new Date().toISOString(),
  updatedBy: "system",
};

function loadPersistedState(): SyncModeState {
  try {
    if (fs.existsSync(syncModeConfigPath)) {
      const parsed = JSON.parse(fs.readFileSync(syncModeConfigPath, "utf-8"));
      if (parsed && typeof parsed === "object") {
        return {
          ...DEFAULT_STATE,
          ...parsed,
          firestoreEnabled: parsed.firestoreEnabled !== false,
          sheetsEnabled: parsed.sheetsEnabled !== false,
          pendingSheetMemberIds: Array.isArray(parsed.pendingSheetMemberIds) ? parsed.pendingSheetMemberIds : [],
          pendingSheetDeletedIds: Array.isArray(parsed.pendingSheetDeletedIds) ? parsed.pendingSheetDeletedIds : [],
          pendingFirestoreMemberIds: Array.isArray(parsed.pendingFirestoreMemberIds) ? parsed.pendingFirestoreMemberIds : [],
          pendingFirestoreDeletedIds: Array.isArray(parsed.pendingFirestoreDeletedIds) ? parsed.pendingFirestoreDeletedIds : [],
        };
      }
    }
  } catch (e) {}
  return { ...DEFAULT_STATE };
}

let state: SyncModeState = loadPersistedState();

function persistState() {
  try {
    const dir = path.dirname(syncModeConfigPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(syncModeConfigPath, JSON.stringify(state, null, 2), "utf-8");
  } catch (e) {}
}

export type SyncModeLabel = "dual" | "firestore-only" | "sheets-only" | "local-only";

export function getSyncModeLabel(s: Pick<SyncModeState, "firestoreEnabled" | "sheetsEnabled"> = state): SyncModeLabel {
  if (s.firestoreEnabled && s.sheetsEnabled) return "dual";
  if (s.firestoreEnabled && !s.sheetsEnabled) return "firestore-only";
  if (!s.firestoreEnabled && s.sheetsEnabled) return "sheets-only";
  return "local-only";
}

export function getPublicSyncMode() {
  return {
    firestoreEnabled: state.firestoreEnabled,
    sheetsEnabled: state.sheetsEnabled,
    modeLabel: getSyncModeLabel(state),
    pendingReconcileToFirestore: state.pendingReconcileToFirestore,
    pendingReconcileToSheets: state.pendingReconcileToSheets,
    pendingFirestoreCount: state.pendingFirestoreMemberIds.length + state.pendingFirestoreDeletedIds.length,
    pendingSheetCount: state.pendingSheetMemberIds.length + state.pendingSheetDeletedIds.length,
    updatedAt: state.updatedAt,
  };
}

export function getSyncModeState(): SyncModeState {
  return {
    ...state,
    pendingSheetMemberIds: [...state.pendingSheetMemberIds],
    pendingSheetDeletedIds: [...state.pendingSheetDeletedIds],
    pendingFirestoreMemberIds: [...state.pendingFirestoreMemberIds],
    pendingFirestoreDeletedIds: [...state.pendingFirestoreDeletedIds],
  };
}

export function isFirestoreEnabled(): boolean {
  return state.firestoreEnabled;
}

export function isSheetsEnabled(): boolean {
  return state.sheetsEnabled;
}

export function setSyncMode(
  partial: { firestoreEnabled?: boolean; sheetsEnabled?: boolean },
  actorEmail: string = "admin"
): {
  prev: SyncModeState;
  next: SyncModeState;
  firestoreResumed: boolean;
  sheetsResumed: boolean;
} {
  const prev = getSyncModeState();
  const nextFs = typeof partial.firestoreEnabled === "boolean" ? partial.firestoreEnabled : state.firestoreEnabled;
  const nextSh = typeof partial.sheetsEnabled === "boolean" ? partial.sheetsEnabled : state.sheetsEnabled;
  const nowIso = new Date().toISOString();

  const firestoreResumed = !prev.firestoreEnabled && nextFs;
  const sheetsResumed = !prev.sheetsEnabled && nextSh;

  if (prev.firestoreEnabled && !nextFs) {
    state.lastFirestoreDisabledAt = nowIso;
  }
  if (prev.sheetsEnabled && !nextSh) {
    state.lastSheetsDisabledAt = nowIso;
    clearAuthoritativeSheetSnapshot();
  }

  state.firestoreEnabled = nextFs;
  state.sheetsEnabled = nextSh;
  state.updatedAt = nowIso;
  state.updatedBy = actorEmail || "admin";
  persistState();

  return {
    prev,
    next: getSyncModeState(),
    firestoreResumed,
    sheetsResumed,
  };
}

export function applyRemoteSyncModeStateDetailed(remote: {
  firestoreEnabled?: boolean;
  sheetsEnabled?: boolean;
  updatedAt?: string;
  updatedBy?: string;
}): { changed: boolean; firestoreResumed: boolean; sheetsResumed: boolean } {
  if (!remote || typeof remote !== "object") {
    return { changed: false, firestoreResumed: false, sheetsResumed: false };
  }
  const remoteTs = remote.updatedAt ? Date.parse(remote.updatedAt) : 0;
  const localTs = state.updatedAt ? Date.parse(state.updatedAt) : 0;
  if (!remoteTs || Number.isNaN(remoteTs) || remoteTs <= localTs) {
    return { changed: false, firestoreResumed: false, sheetsResumed: false };
  }
  const prevFs = state.firestoreEnabled;
  const prevSh = state.sheetsEnabled;
  const nextFs = typeof remote.firestoreEnabled === "boolean" ? remote.firestoreEnabled : prevFs;
  const nextSh = typeof remote.sheetsEnabled === "boolean" ? remote.sheetsEnabled : prevSh;
  const changed = nextFs !== prevFs || nextSh !== prevSh;
  const firestoreResumed = !prevFs && nextFs;
  const sheetsResumed = !prevSh && nextSh;

  if (prevFs && !nextFs) {
    state.lastFirestoreDisabledAt = remote.updatedAt || new Date().toISOString();
  }
  if (prevSh && !nextSh) {
    state.lastSheetsDisabledAt = remote.updatedAt || new Date().toISOString();
    clearAuthoritativeSheetSnapshot();
  }

  state.firestoreEnabled = nextFs;
  state.sheetsEnabled = nextSh;
  state.updatedAt = remote.updatedAt || new Date().toISOString();
  if (remote.updatedBy) state.updatedBy = String(remote.updatedBy);
  persistState();
  return { changed, firestoreResumed, sheetsResumed };
}

export function applyRemoteSyncModeState(remote: {
  firestoreEnabled?: boolean;
  sheetsEnabled?: boolean;
  updatedAt?: string;
  updatedBy?: string;
}): boolean {
  return applyRemoteSyncModeStateDetailed(remote).changed;
}

export interface AuthoritativeSheetSnapshot {
  ready: boolean;
  syncedAt: number;
  count: number;
  identSet: Set<string>;
  blankIdNameKeys: Set<string>;
}

let authoritativeSheetSnapshot: AuthoritativeSheetSnapshot = {
  ready: false,
  syncedAt: 0,
  count: 0,
  identSet: new Set<string>(),
  blankIdNameKeys: new Set<string>(),
};

function normSheetCanonicalId(val: any): string {
  return String(val || "").trim().replace(/\s+/g, "-").toLowerCase();
}

let sheetSeenIdentSet: Set<string> = (() => {
  try {
    if (fs.existsSync(sheetSeenIdsPath)) {
      const parsed = JSON.parse(fs.readFileSync(sheetSeenIdsPath, "utf-8"));
      if (Array.isArray(parsed)) {
        return new Set(parsed.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean));
      }
    }
  } catch (e) {}
  return new Set<string>();
})();

function persistSheetSeenIds() {
  try {
    const dir = path.dirname(sheetSeenIdsPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(sheetSeenIdsPath, JSON.stringify(Array.from(sheetSeenIdentSet)), "utf-8");
  } catch (e) {}
}

export function recordSheetSeenMembers(
  members: Array<{ id?: string; recordId?: string; clanMemberNumber?: string; email?: string }>
) {
  if (!Array.isArray(members) || members.length === 0) return;
  let changed = false;
  for (const m of members) {
    if (!m) continue;
    const rawId = String(m.id || "").toLowerCase().trim();
    const recId = String(m.recordId || "").toLowerCase().trim();
    const normId = normSheetCanonicalId(m.id || m.recordId || "");
    const clan = String(m.clanMemberNumber || "").toLowerCase().trim();
    const email = String(m.email || "").toLowerCase().trim();
    for (const k of [rawId, recId, normId, clan, email]) {
      if (k && !sheetSeenIdentSet.has(k)) {
        sheetSeenIdentSet.add(k);
        changed = true;
      }
    }
  }
  if (changed) {
    persistSheetSeenIds();
  }
}

export function removeIdsFromSheetSeen(ids: string[]) {
  if (!Array.isArray(ids) || ids.length === 0) return;
  let changed = false;
  for (const raw of ids) {
    const s = String(raw || "").toLowerCase().trim();
    const n = normSheetCanonicalId(raw || "");
    if (s && sheetSeenIdentSet.delete(s)) changed = true;
    if (n && sheetSeenIdentSet.delete(n)) changed = true;
  }
  if (changed) {
    persistSheetSeenIds();
  }
}

export function hasMemberEverBeenSeenInSheet(member: {
  id?: string;
  recordId?: string;
  clanMemberNumber?: string;
  email?: string;
}): boolean {
  if (!member || sheetSeenIdentSet.size === 0) return false;
  const rawId = String(member.id || "").toLowerCase().trim();
  const recId = String(member.recordId || "").toLowerCase().trim();
  const normId = normSheetCanonicalId(member.id || member.recordId || "");
  const clan = String(member.clanMemberNumber || "").toLowerCase().trim();
  const email = String(member.email || "").toLowerCase().trim();
  return Boolean(
    (rawId && sheetSeenIdentSet.has(rawId)) ||
      (recId && sheetSeenIdentSet.has(recId)) ||
      (normId && sheetSeenIdentSet.has(normId)) ||
      (clan && sheetSeenIdentSet.has(clan)) ||
      (email && sheetSeenIdentSet.has(email))
  );
}

// Non-PII identifier list (never includes emails) for client-side three-way reconciliation
export function getSheetSeenIdentList(): string[] {
  return Array.from(sheetSeenIdentSet).filter((k) => !k.includes("@"));
}

export function setAuthoritativeSheetSnapshot(
  identSet: Set<string>,
  blankIdNameKeys: Set<string>,
  count: number
) {
  if (!state.sheetsEnabled || state.pendingReconcileToSheets || count <= 0) return;
  authoritativeSheetSnapshot = {
    ready: true,
    syncedAt: Date.now(),
    count,
    identSet: new Set(identSet),
    blankIdNameKeys: new Set(blankIdNameKeys),
  };
}

export function addMembersToAuthoritativeSheetSnapshot(
  members: Array<{ id?: string; recordId?: string; clanMemberNumber?: string; email?: string }>
) {
  if (!authoritativeSheetSnapshot.ready || !Array.isArray(members) || members.length === 0) return;
  for (const m of members) {
    if (!m) continue;
    const rawId = String(m.id || m.recordId || "").toLowerCase().trim();
    const normId = normSheetCanonicalId(m.id || m.recordId || "");
    const clan = String(m.clanMemberNumber || "").toLowerCase().trim();
    const email = String(m.email || "").toLowerCase().trim();
    if (rawId) authoritativeSheetSnapshot.identSet.add(rawId);
    if (normId) authoritativeSheetSnapshot.identSet.add(normId);
    if (clan) authoritativeSheetSnapshot.identSet.add(clan);
    if (email) authoritativeSheetSnapshot.identSet.add(email);
  }
  authoritativeSheetSnapshot.syncedAt = Date.now();
}

export function removeIdsFromAuthoritativeSheetSnapshot(ids: string[]) {
  if (!authoritativeSheetSnapshot.ready || !Array.isArray(ids) || ids.length === 0) return;
  for (const id of ids) {
    const rawId = String(id || "").toLowerCase().trim();
    const normId = normSheetCanonicalId(id || "");
    if (rawId) authoritativeSheetSnapshot.identSet.delete(rawId);
    if (normId) authoritativeSheetSnapshot.identSet.delete(normId);
  }
  authoritativeSheetSnapshot.syncedAt = Date.now();
}

export function clearAuthoritativeSheetSnapshot() {
  authoritativeSheetSnapshot = {
    ready: false,
    syncedAt: 0,
    count: 0,
    identSet: new Set<string>(),
    blankIdNameKeys: new Set<string>(),
  };
}

export function getAuthoritativeSheetSnapshot(): AuthoritativeSheetSnapshot {
  return authoritativeSheetSnapshot;
}

export function isAuthoritativeSheetReady(): boolean {
  return Boolean(state.sheetsEnabled && !state.pendingReconcileToSheets && authoritativeSheetSnapshot.ready && authoritativeSheetSnapshot.count > 0);
}

export function isMemberInAuthoritativeSheetSnapshot(member: {
  id?: string;
  recordId?: string;
  clanMemberNumber?: string;
  email?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
}): boolean {
  if (!isAuthoritativeSheetReady()) return true;
  if (!member) return false;
  const { identSet, blankIdNameKeys } = authoritativeSheetSnapshot;
  const rawId = String(member.id || member.recordId || "").toLowerCase().trim();
  const normId = normSheetCanonicalId(member.id || member.recordId || "");
  const clan = String(member.clanMemberNumber || "").toLowerCase().trim();
  const email = String(member.email || "").toLowerCase().trim();
  if (
    (rawId && identSet.has(rawId)) ||
    (normId && identSet.has(normId)) ||
    (clan && identSet.has(clan)) ||
    (email && identSet.has(email))
  ) {
    return true;
  }
  if (blankIdNameKeys.size > 0) {
    const fn = String(member.firstName || "").toLowerCase().trim();
    const mn = String(member.middleName || "").toLowerCase().trim();
    const ln = String(member.lastName || "").toLowerCase().trim();
    const n1 = fn && ln ? `name:${fn}_${ln}` : "";
    const n2 = fn && mn && ln ? `name:${fn}_${mn}_${ln}` : "";
    const onlyFn = fn && !mn && !ln ? `only_fn:${fn}` : "";
    const onlyLn = !fn && !mn && ln ? `only_ln:${ln}` : "";
    if (
      (n1 && blankIdNameKeys.has(n1)) ||
      (n2 && blankIdNameKeys.has(n2)) ||
      (onlyFn && blankIdNameKeys.has(onlyFn)) ||
      (onlyLn && blankIdNameKeys.has(onlyLn))
    ) {
      return true;
    }
  }
  return false;
}

export function markPendingReconcile(
  target: "firestore" | "sheets",
  kind: "upsert" | "delete" = "upsert",
  ids: string | string[] = []
) {
  const idList = (Array.isArray(ids) ? ids : [ids]).map((s) => String(s || "").trim()).filter(Boolean);
  if (target === "firestore") {
    state.pendingReconcileToFirestore = true;
    const set = new Set(kind === "delete" ? state.pendingFirestoreDeletedIds : state.pendingFirestoreMemberIds);
    idList.forEach((id) => set.add(id));
    if (kind === "delete") {
      state.pendingFirestoreDeletedIds = Array.from(set);
      state.pendingFirestoreMemberIds = state.pendingFirestoreMemberIds.filter((id) => !idList.includes(id));
    } else {
      state.pendingFirestoreMemberIds = Array.from(set);
      state.pendingFirestoreDeletedIds = state.pendingFirestoreDeletedIds.filter((id) => !idList.includes(id));
    }
  } else {
    state.pendingReconcileToSheets = true;
    const set = new Set(kind === "delete" ? state.pendingSheetDeletedIds : state.pendingSheetMemberIds);
    idList.forEach((id) => set.add(id));
    if (kind === "delete") {
      state.pendingSheetDeletedIds = Array.from(set);
      state.pendingSheetMemberIds = state.pendingSheetMemberIds.filter((id) => !idList.includes(id));
    } else {
      state.pendingSheetMemberIds = Array.from(set);
      state.pendingSheetDeletedIds = state.pendingSheetDeletedIds.filter((id) => !idList.includes(id));
    }
  }
  persistState();
}

export function clearPendingReconcile(target: "firestore" | "sheets") {
  if (target === "firestore") {
    state.pendingReconcileToFirestore = false;
    state.pendingFirestoreMemberIds = [];
    state.pendingFirestoreDeletedIds = [];
  } else {
    state.pendingReconcileToSheets = false;
    state.pendingSheetMemberIds = [];
    state.pendingSheetDeletedIds = [];
  }
  persistState();
}

export function removePendingReconcileIds(
  target: "firestore" | "sheets",
  upsertedIds: string[] = [],
  deletedIds: string[] = []
) {
  const upSet = new Set(upsertedIds.map((s) => String(s || "").trim()).filter(Boolean));
  const delSet = new Set(deletedIds.map((s) => String(s || "").trim()).filter(Boolean));
  if (upSet.size === 0 && delSet.size === 0) return;

  if (target === "firestore") {
    state.pendingFirestoreMemberIds = state.pendingFirestoreMemberIds.filter((id) => !upSet.has(String(id || "").trim()));
    state.pendingFirestoreDeletedIds = state.pendingFirestoreDeletedIds.filter((id) => !delSet.has(String(id || "").trim()));
    if (state.pendingFirestoreMemberIds.length === 0 && state.pendingFirestoreDeletedIds.length === 0) {
      state.pendingReconcileToFirestore = false;
    }
  } else {
    state.pendingSheetMemberIds = state.pendingSheetMemberIds.filter((id) => !upSet.has(String(id || "").trim()));
    state.pendingSheetDeletedIds = state.pendingSheetDeletedIds.filter((id) => !delSet.has(String(id || "").trim()));
    if (state.pendingSheetMemberIds.length === 0 && state.pendingSheetDeletedIds.length === 0) {
      state.pendingReconcileToSheets = false;
    }
  }
  persistState();
}
