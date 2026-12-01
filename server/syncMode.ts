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
