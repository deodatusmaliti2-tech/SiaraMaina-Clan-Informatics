import fetch from "node-fetch";
import crypto from "crypto";
import { dbEngine, isMemberIdDeleted, markDeletionConfirmedOnSheet, resolveRelationReferencesInPool, sanitizeMemberId, ClanMemberRecord } from "./db";
import { syncManager } from "./sync";
import {
  getConfiguredSheetsWebAppUrl,
  normalizeTargetUrl,
  hasPendingGoogleSheetsSync,
  hasActiveGoogleSheetsWrite,
  waitForActiveSheetWrites,
  syncMemberToGoogleSheets,
  syncMemberToGoogleSheetsImmediate,
  syncDeletionToGoogleSheets,
  generateMemberId,
} from "./sheetsQueue";
import {
  isSheetsEnabled,
  isAuthoritativeSheetReady,
  getSyncModeState,
  clearPendingReconcile,
  markPendingReconcile,
  setAuthoritativeSheetSnapshot,
  addMembersToAuthoritativeSheetSnapshot,
  recordSheetSeenMembers,
  hasMemberEverBeenSeenInSheet,
} from "./syncMode";

let lastSheetSyncSignature = "";
let lastSuccessfulSheetPollAt = 0;
let consecutiveSheetPollFailures = 0;
const recentlyWrittenBackKeyMap = new Map<string, number>();
const recentlyWrittenBackIdMap = new Map<string, number>();
let initialSheetSyncPromise: Promise<any> | null = null;
let initialSheetSyncCompleted = false;
let inFlightSheetSyncPromise: Promise<any> | null = null;
let lastRemoteClientActivityAt = 0;

function fnv1a32Hex(str: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ("00000000" + (h >>> 0).toString(16)).slice(-8);
}

export function computeDeterministicSheetRowId(fields: {
  clanMemberNumber?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  fatherRaw?: string;
  motherRaw?: string;
  spouseRaw?: string;
  dob?: string;
  email?: string;
}): string {
  const cleanClan = String(fields.clanMemberNumber || "").trim();
  if (cleanClan) {
    const safeClanSlug = cleanClan.replace(/[^a-zA-Z0-9_\-]+/g, "-").replace(/^-+|-+$/g, "");
    if (safeClanSlug) return `rec-clan-${safeClanSlug}`;
  }
  const sig = [
    String(fields.firstName || "").trim().replace(/\s+/g, " ").toLowerCase(),
    String(fields.middleName || "").trim().replace(/\s+/g, " ").toLowerCase(),
    String(fields.lastName || "").trim().replace(/\s+/g, " ").toLowerCase(),
    String(fields.fatherRaw || "").trim().replace(/\s+/g, " ").toLowerCase(),
    String(fields.motherRaw || "").trim().replace(/\s+/g, " ").toLowerCase(),
    String(fields.spouseRaw || "").trim().replace(/\s+/g, " ").toLowerCase(),
    String(fields.dob || "").trim().toLowerCase(),
    String(fields.email || "").trim().toLowerCase(),
  ].join("|");
  return `rec-sh-${fnv1a32Hex(sig, 0x811c9dc5)}${fnv1a32Hex(sig, 0x9e3779b9)}`;
}

export function markRemoteClientActivity() {
  lastRemoteClientActivityAt = Date.now();
}

function hasActiveRemoteClients(): boolean {
  if (syncManager.getActiveClientCount() > 0) return true;
  return lastRemoteClientActivityAt > 0 && (Date.now() - lastRemoteClientActivityAt) < 90000;
}

function normalizeCanonicalIdKey(val: string): string {
  return String(val || "").trim().replace(/\s+/g, "-").toLowerCase();
}

function runDeduplicatedSheetSync(force: boolean = false): Promise<any> {
  if (!isSheetsEnabled()) {
    initialSheetSyncCompleted = true;
    return Promise.resolve({ skipped: true, reason: "sheets_paused" });
  }
  if (inFlightSheetSyncPromise) {
    return inFlightSheetSyncPromise;
  }
  inFlightSheetSyncPromise = serverSyncSheetToApp({ force })
    .catch((err) => ({ skipped: true, error: String(err?.message || err) }))
    .finally(() => {
      initialSheetSyncCompleted = true;
      inFlightSheetSyncPromise = null;
    });
  return inFlightSheetSyncPromise;
}

export function triggerInitialSheetSync(): Promise<any> {
  if (!isSheetsEnabled()) {
    initialSheetSyncCompleted = true;
    return Promise.resolve({ skipped: true, reason: "sheets_paused" });
  }
  if (!initialSheetSyncPromise) {
    initialSheetSyncPromise = runDeduplicatedSheetSync(true);
  }
  return initialSheetSyncPromise;
}

export async function ensureInitialSheetSync(maxWaitMs = 4500): Promise<void> {
  if (initialSheetSyncCompleted || !isSheetsEnabled()) return;
  const syncPromise = triggerInitialSheetSync();
  try {
    await Promise.race([
      syncPromise,
      new Promise((resolve) => setTimeout(resolve, maxWaitMs)),
    ]);
  } catch (e) {}
}

/**
 * Ensures any remote browser loading /api/members automatically receives fresh Google Sheets
 * additions, edits, and deletions without requiring anyone to click "Sync & Import from Sheet".
 * Concurrent requests share one single in-flight Google Sheet read to avoid redundant bandwidth.
 */
export async function ensureFreshSheetSync(maxWaitMs = 4500, staleThresholdMs = 10000): Promise<void> {
  if (!isSheetsEnabled()) return;
  markRemoteClientActivity();
  const modeNow = getSyncModeState();
  if (modeNow.pendingReconcileToSheets && !hasActiveGoogleSheetsWrite()) {
    await flushPendingSheetsReconcileIfAny().catch(() => {});
  }
  const now = Date.now();
  const isStale = !initialSheetSyncCompleted || !isAuthoritativeSheetReady() || lastSuccessfulSheetPollAt === 0 || (now - lastSuccessfulSheetPollAt) > staleThresholdMs;
  if (!isStale && !inFlightSheetSyncPromise) return;
  if (hasPendingGoogleSheetsSync()) return;

  const syncPromise = !initialSheetSyncCompleted
    ? triggerInitialSheetSync()
    : runDeduplicatedSheetSync(false);

  const effectiveWaitMs = (!initialSheetSyncCompleted || !isAuthoritativeSheetReady())
    ? Math.max(maxWaitMs, 8500)
    : maxWaitMs;

  try {
    await Promise.race([
      syncPromise,
      new Promise((resolve) => setTimeout(resolve, effectiveWaitMs)),
    ]);
  } catch (e) {}
}

function extractRawField(raw: Record<string, any>, possibleKeys: string[]): string {
  if (!raw || typeof raw !== "object") return "";
  for (const k of possibleKeys) {
    if (raw[k] !== undefined && raw[k] !== null && String(raw[k]).trim() !== "") {
      return String(raw[k]).trim();
    }
  }
  const keys = Object.keys(raw);
  for (const pk of possibleKeys) {
    const cleanPk = pk.toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const rk of keys) {
      const cleanRk = rk.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (cleanRk === cleanPk) {
        const val = raw[rk];
        if (val !== undefined && val !== null && String(val).trim() !== "") {
          return String(val).trim();
        }
      }
    }
  }
  return "";
}

function isEphemeralSheetId(id: string): boolean {
  const s = String(id || "").trim();
  if (!s) return true;
  // Legacy doGet fabricated "sheet_<name>_<row>" without saving back to the sheet cell.
  // Valid permanent IDs (including spaced CLAN IDs like "CLAN 000047") must NEVER be treated as ephemeral.
  if (/^sheet_/i.test(s)) return true;
  return false;
}

export function mapRowToClanMember(
  raw: Record<string, any>,
  index: number,
  existingMembersLookup?: {
    byNormId?: Map<string, ClanMemberRecord>;
    byClan: Map<string, ClanMemberRecord>;
    byEmail: Map<string, ClanMemberRecord>;
    byFullName: Map<string, ClanMemberRecord>;
    bySingleName: Map<string, ClanMemberRecord[]>;
  },
  usedBatchIds?: Set<string>
): Record<string, any> | null {
  if (!raw || typeof raw !== "object") return null;

  const rawId = extractRawField(raw, ["Member ID", "id", "recordId", "memberId", "Record ID"]);
  let firstName = extractRawField(raw, ["First Name", "firstName", "fname", "first_name", "Given Name", "givenName"]);
  let middleName = extractRawField(raw, ["Middle Name", "middleName", "mname", "middle_name"]);
  let lastName = extractRawField(raw, ["Last Name", "lastName", "lname", "last_name", "Surname", "surname"]);
  const fullName = extractRawField(raw, ["Full Name", "fullName", "Member Name", "Name", "Profile Name", "Clan Member Name"]);

  if (!firstName && !middleName && !lastName && fullName) {
    const parts = fullName.split(/\s+/).filter(Boolean);
    if (parts.length === 1) {
      firstName = parts[0];
    } else if (parts.length === 2) {
      firstName = parts[0];
      lastName = parts[1];
    } else if (parts.length >= 3) {
      firstName = parts[0];
      middleName = parts.slice(1, -1).join(" ");
      lastName = parts[parts.length - 1];
    }
  }

  const clanMemberNumber = extractRawField(raw, ["Clan Member Number", "clanMemberNumber", "clanMemberNo", "Clan Member No", "Clan No", "clanNo"]);
  const email = extractRawField(raw, ["Email Address", "email", "e-mail", "Email", "E-mail Address"]);

  if (firstName.toUpperCase() === "BY" && !lastName && !clanMemberNumber && !email) {
    return null;
  }

  // A new or existing member MUST have at least one name (first, middle, or last name) to be created or imported into the app.
  const cleanFirstName = String(firstName || "").trim();
  const cleanMiddleName = String(middleName || "").trim();
  const cleanLastName = String(lastName || "").trim();
  const hasName = Boolean(cleanFirstName || cleanMiddleName || cleanLastName);
  if (!hasName) {
    return null;
  }

  const rawDeceased = extractRawField(raw, ["Life Status", "deceased", "status", "Status"]);
  const rawDeceasedLow = String(rawDeceased || "").trim().toLowerCase();
  const isDeceased = rawDeceasedLow === "deceased" || rawDeceasedLow === "true" || rawDeceasedLow === "1";
  const sheetLifeStatus = isDeceased
    ? "Deceased"
    : (rawDeceasedLow === "living" || rawDeceasedLow === "false" || rawDeceasedLow === "alive" ? "Living" : "");

  let rawSiblingIds: any =
    raw["Sibling Profiles"] ||
    raw.siblingIds ||
    raw.siblings ||
    raw["Siblings"] ||
    raw["Sibling Names"] ||
    raw.siblingNames ||
    [];
  if (typeof rawSiblingIds === "string") {
    const trimmedSib = rawSiblingIds.trim();
    if (trimmedSib.startsWith("[")) {
      try {
        const parsedSib = JSON.parse(trimmedSib);
        rawSiblingIds = Array.isArray(parsedSib)
          ? parsedSib
          : trimmedSib.split(/[;,\r\n]+/).map((s: string) => s.trim()).filter(Boolean);
      } catch {
        rawSiblingIds = trimmedSib.split(/[;,\r\n]+/).map((s: string) => s.trim()).filter(Boolean);
      }
    } else {
      rawSiblingIds = trimmedSib.split(/[;,\r\n]+/).map((s: string) => s.trim()).filter(Boolean);
    }
  } else if (!Array.isArray(rawSiblingIds)) {
    rawSiblingIds = [];
  }
  function normalizeSpacedClanToken(val: string): string {
    const s = String(val || "").trim();
    if (/^CLAN\s+\d+$/i.test(s)) {
      return s.replace(/\s+/g, "-").toUpperCase();
    }
    return s;
  }

  const siblingIds: string[] = Array.from(
    new Set(
      rawSiblingIds
        .map((s: any) => {
          const str = String(s || "").trim();
          const m = str.match(/\[([^\]]+)\]/);
          return normalizeSpacedClanToken((m && m[1] ? m[1] : str).trim());
        })
        .filter(Boolean)
    )
  );

  function extractRelationId(val: any): string {
    if (!val) return "";
    const s = String(val).trim();
    const match = s.match(/\[([^\]]+)\]/);
    if (match && match[1]) return normalizeSpacedClanToken(match[1].trim());
    return normalizeSpacedClanToken(s);
  }

  function cleanSheetDate(val: string): string {
    const s = String(val || "").trim();
    if (!s || /^#+$/.test(s)) return "";
    // Plain YYYY-MM-DD date string — keep exact calendar date
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    // Full ISO timestamp from Google Sheets Date cell (e.g. 2024-11-20T21:00:00.000Z = midnight UTC+3 = 2024-11-21)
    // Adding 12 hours before reading UTC YYYY-MM-DD recovers the exact local calendar date for UTC-11..UTC+12 with zero day-drift.
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
      const parsedMs = Date.parse(s);
      if (!Number.isNaN(parsedMs)) {
        return new Date(parsedMs + 12 * 3600 * 1000).toISOString().slice(0, 10);
      }
      return s.slice(0, 10);
    }
    return s;
  }

  const rawFatherRef = extractRelationId(extractRawField(raw, ["Father Profile", "fatherId", "father", "Father", "Father Name", "fatherName"]));
  const rawMotherRef = extractRelationId(extractRawField(raw, ["Mother Profile", "motherId", "mother", "Mother", "Mother Name", "motherName"]));
  const rawSpouseRef = extractRelationId(extractRawField(raw, ["Spouse Profile", "spouseId", "spouse", "Spouse", "Spouse Name", "spouseName"]));
  const cleanedDob = cleanSheetDate(extractRawField(raw, ["Date of Birth", "dob", "birthDate", "born", "Birth Date"]));

  // Determine whether this row lacks a permanent Member ID on the Google Sheet.
  // Normalize spaced CLAN IDs (e.g. "CLAN 000130" -> "CLAN-000130") so Firestore rules (^[a-zA-Z0-9_-]+$) always accept them
  // while canonical matching preserves 100% continuity with Google Sheets and existing family relationships.
  const rawHadBlankId = isEphemeralSheetId(rawId);
  let resolvedId = "";
  if (!rawHadBlankId) {
    resolvedId = /^CLAN\s+\d+$/i.test(rawId)
      ? rawId.replace(/\s+/g, "-").toUpperCase()
      : (/\s/.test(rawId) ? (sanitizeMemberId(rawId) || rawId) : rawId);
  }

  const deterministicFallbackId = computeDeterministicSheetRowId({
    clanMemberNumber,
    firstName: cleanFirstName,
    middleName: cleanMiddleName,
    lastName: cleanLastName,
    fatherRaw: rawFatherRef,
    motherRaw: rawMotherRef,
    spouseRaw: rawSpouseRef,
    dob: cleanedDob,
    email,
  });

  if (!resolvedId && existingMembersLookup) {
    const normRawId = normalizeCanonicalIdKey(rawId);
    const normDetId = normalizeCanonicalIdKey(deterministicFallbackId);
    const cleanClan = clanMemberNumber.toUpperCase();
    const cleanEmail = email.toLowerCase();
    const fnL = cleanFirstName.toLowerCase();
    const mnL = cleanMiddleName.toLowerCase();
    const lnL = cleanLastName.toLowerCase();

    let singleMatch: ClanMemberRecord | null = null;
    if (fnL && !mnL && !lnL && existingMembersLookup.bySingleName) {
      const singleCandidates = existingMembersLookup.bySingleName.get(fnL) || [];
      if (singleCandidates.length === 1) {
        singleMatch = singleCandidates[0];
      } else if (singleCandidates.length > 1) {
        const refLow = (rawFatherRef || rawMotherRef || rawSpouseRef).toLowerCase();
        singleMatch =
          singleCandidates.find((c) => {
            const cRel = `${c.fatherId || ""}|${c.motherId || ""}|${c.spouseId || ""}`.toLowerCase();
            return (normDetId && normalizeCanonicalIdKey(c.id || "") === normDetId) || (refLow && cRel.includes(refLow));
          }) || null;
      }
    }

    const matched =
      (normRawId && existingMembersLookup.byNormId && existingMembersLookup.byNormId.get(normRawId)) ||
      (normDetId && existingMembersLookup.byNormId && existingMembersLookup.byNormId.get(normDetId)) ||
      (cleanClan && existingMembersLookup.byClan.get(cleanClan)) ||
      (cleanEmail && existingMembersLookup.byEmail.get(cleanEmail)) ||
      (fnL && mnL && lnL && existingMembersLookup.byFullName.get(`${fnL}_${mnL}_${lnL}`)) ||
      (fnL && lnL && existingMembersLookup.byFullName.get(`${fnL}_${lnL}`)) ||
      (fnL && mnL && !lnL && existingMembersLookup.byFullName.get(`${fnL}_${mnL}_`)) ||
      (!fnL && mnL && lnL && existingMembersLookup.byFullName.get(`_${mnL}_${lnL}`)) ||
      singleMatch ||
      null;

    if (matched && matched.id) {
      resolvedId = matched.id;
    }
  }

  if (!resolvedId) {
    resolvedId = deterministicFallbackId;
    if (usedBatchIds) {
      const baseDet = resolvedId;
      let suffix = 2;
      while (usedBatchIds.has(normalizeCanonicalIdKey(resolvedId))) {
        resolvedId = `${baseDet}-${suffix++}`;
      }
    }
  }
  if (usedBatchIds && resolvedId) {
    usedBatchIds.add(normalizeCanonicalIdKey(resolvedId));
  }

  return {
    id: resolvedId,
    recordId: resolvedId,
    _rawHadBlankId: rawHadBlankId,
    _needsIdWriteback: rawHadBlankId,
    _sheetRowHint: typeof raw._rowIndex === "number" ? raw._rowIndex : index + 2,
    clanMemberNumber: clanMemberNumber,
    firstName: cleanFirstName,
    middleName: cleanMiddleName,
    lastName: cleanLastName,
    sex: extractRawField(raw, ["Sex", "sex", "gender", "Gender"]),
    branchType: extractRawField(raw, ["Family Clan", "branchType", "clan", "branch", "Branch", "Clan"]),
    honorific: extractRawField(raw, ["Title / Honorific", "honorific", "title", "Title"]),
    dob: cleanedDob,
    birthPeriod: extractRawField(raw, ["Historical Age", "birthPeriod", "period", "Age Category"]),
    placeOfBirth: extractRawField(raw, ["Place of Birth", "placeOfBirth", "birthPlace"]),
    deceased: isDeceased,
    lifeStatus: sheetLifeStatus,
    dod: cleanSheetDate(extractRawField(raw, ["Date of Death", "dod", "deathDate"])),
    deathAge: extractRawField(raw, ["Age at Death", "deathAge", "ageAtDeath"]),
    causeOfDeath: extractRawField(raw, ["Cause of Death", "causeOfDeath"]),
    fatherId: rawFatherRef,
    motherId: rawMotherRef,
    spouseId: rawSpouseRef,
    siblingIds: siblingIds,
    maritalStatus: extractRawField(raw, ["Marital Status", "maritalStatus"]),
    education: extractRawField(raw, ["Education Level", "education"]),
    course: extractRawField(raw, ["Course / Area of Study", "course"]),
    employment: extractRawField(raw, ["Employment Status", "employment"]),
    occupation: extractRawField(raw, ["Occupation / Profession", "occupation", "profession", "job"]),
    organization: extractRawField(raw, ["Organisation / Employer", "organization", "employer", "company"]),
    religion: extractRawField(raw, ["Religious Affiliation", "religion"]),
    denomination: extractRawField(raw, ["Denomination / Tradition", "denomination"]),
    phone: extractRawField(raw, ["Telephone", "phone", "mobile", "tel", "Phone"]),
    whatsapp: extractRawField(raw, ["WhatsApp", "whatsapp"]),
    email: email,
    location: extractRawField(raw, ["Current Location", "location", "address"]),
    narrative: extractRawField(raw, ["Historical Narrative", "Historical Narrative & Biography", "Historical Narrative / Notes", "Historical Location", "narrative", "biography", "bio", "notes"]),
    photo: extractRawField(raw, ["Passport-Style Image", "Photo", "Photo URL", "Profile Picture", "photo", "storedPhoto", "photoUrl", "photoFile", "imageUrl"]),
    storedPhoto: extractRawField(raw, ["Passport-Style Image", "Photo", "Photo URL", "Profile Picture", "storedPhoto", "photo", "photoUrl", "photoFile", "imageUrl"]),
    photoUrl: extractRawField(raw, ["Passport-Style Image", "Photo", "Photo URL", "Profile Picture", "photoUrl", "photo", "storedPhoto", "photoFile", "imageUrl"]),
  };
}

export function resetSheetSyncSignature() {
  lastSheetSyncSignature = "";
}

export async function serverSyncSheetToApp(options?: { force?: boolean; targetUrlOverride?: string; skipAutoPurge?: boolean }) {
  const force = Boolean(options?.force);
  try {
    // Respect Admin pause state for Google Sheets database (0 network traffic & zero Firestore conflicts when paused)
    if (!force && !isSheetsEnabled()) {
      return { skipped: true, reason: "sheets_paused" };
    }

    // Prevent Sheet -> App sync from racing with an active or recently completed App -> Sheet push/delete
    if (!force && hasPendingGoogleSheetsSync()) {
      return { skipped: true, reason: "pending_outbound_sync" };
    }
    if (force && hasActiveGoogleSheetsWrite()) {
      await waitForActiveSheetWrites(5000);
    }

    const rawUrl = options?.targetUrlOverride || getConfiguredSheetsWebAppUrl();
    const url = normalizeTargetUrl(rawUrl);
    if (!url) return { skipped: true, reason: "no_url" };

    let rawRecords: Record<string, any>[] = [];
    let remoteSupportsSingleNameWriteback = url.includes("localhost") || url.includes("127.0.0.1");

    if (url.includes("script.google.com/macros/s/") || url.includes("/api/sheets/mock-echo")) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45000);
      try {
        const fetchUrl = url.includes("script.google.com/macros/s/")
          ? `${url}${url.includes("?") ? "&" : "?"}action=read&_t=${Date.now()}`
          : url;
        const resp = await fetch(fetchUrl, {
          headers: { Accept: "application/json", "Cache-Control": "no-cache" },
          redirect: "follow",
          signal: controller.signal,
        });
        clearTimeout(timeout);
        if (!resp.ok) return { skipped: true, reason: `http_${resp.status}` };
        const json: any = await resp.json();
        if (Array.isArray(json)) {
          rawRecords = json;
          if (json.length > 0 && json[0] && (json[0]._scriptVersion === "4.0" || json[0].autoIdSupported === true)) {
            remoteSupportsSingleNameWriteback = true;
          }
        } else if (json && Array.isArray(json.members)) {
          rawRecords = json.members;
          if (json.scriptVersion === "4.0" || json.autoIdSupported === true) {
            remoteSupportsSingleNameWriteback = true;
          }
        } else if (json && Array.isArray(json.data)) {
          rawRecords = json.data;
          if (json.scriptVersion === "4.0" || json.autoIdSupported === true) {
            remoteSupportsSingleNameWriteback = true;
          }
        }
      } catch (e) {
        clearTimeout(timeout);
        return { skipped: true, reason: "fetch_failed" };
      }
    } else if (url.includes("docs.google.com/spreadsheets")) {
      const gvizUrl = url.replace(/\/edit.*$/, "").replace(/\/view.*$/, "") + "/gviz/tq?tqx=out:json";
      const resp = await fetch(gvizUrl);
      if (resp.ok) {
        const text = await resp.text();
        const jsonMatch = text.match(/google\.visualization\.Query\.setResponse\((.*)\);/);
        if (jsonMatch) {
          const data = JSON.parse(jsonMatch[1]);
          if (data && data.table && Array.isArray(data.table.rows)) {
            const cols = (data.table.cols || []).map((c: any) => (c && c.label ? c.label : ""));
            rawRecords = data.table.rows.map((row: any) => {
              const obj: Record<string, any> = {};
              (row.c || []).forEach((cell: any, i: number) => {
                const colName = cols[i];
                if (colName) obj[colName] = cell ? (cell.v !== undefined ? cell.v : cell.f || "") : "";
              });
              return obj;
            });
          }
        }
      }
    }

    if (!Array.isArray(rawRecords)) return { skipped: true, reason: "invalid_payload" };

    // Build lookup of current active members BEFORE mapping so blank-ID rows reuse existing IDs cleanly (zero duplicates)
    const currentActiveMembers = await dbEngine.getMembers(false);
    const existingLookup = {
      byNormId: new Map<string, ClanMemberRecord>(),
      byClan: new Map<string, ClanMemberRecord>(),
      byEmail: new Map<string, ClanMemberRecord>(),
      byFullName: new Map<string, ClanMemberRecord>(),
      bySingleName: new Map<string, ClanMemberRecord[]>(),
    };
    currentActiveMembers.forEach((m) => {
      const nid = normalizeCanonicalIdKey(m.id || m.recordId || "");
      const c = String(m.clanMemberNumber || "").trim().toUpperCase();
      const e = String(m.email || "").trim().toLowerCase();
      const fn = String(m.firstName || "").trim().toLowerCase();
      const mn = String(m.middleName || "").trim().toLowerCase();
      const ln = String(m.lastName || "").trim().toLowerCase();
      if (nid) existingLookup.byNormId.set(nid, m);
      if (c) existingLookup.byClan.set(c, m);
      if (e) existingLookup.byEmail.set(e, m);
      if (fn && mn && ln) existingLookup.byFullName.set(`${fn}_${mn}_${ln}`, m);
      if (fn && ln) existingLookup.byFullName.set(`${fn}_${ln}`, m);
      if (fn && mn && !ln) existingLookup.byFullName.set(`${fn}_${mn}_`, m);
      if (!fn && mn && ln) existingLookup.byFullName.set(`_${mn}_${ln}`, m);
      if (fn && !mn && !ln) {
        const arr = existingLookup.bySingleName.get(fn) || [];
        arr.push(m);
        existingLookup.bySingleName.set(fn, arr);
      }
    });

    const validMembers: Record<string, any>[] = [];
    const blankIdNameKeys = new Set<string>();
    const rowsNeedingIdWriteback: Record<string, any>[] = [];
    const usedBatchIds = new Set<string>();
    const nowMs = Date.now();

    rawRecords.forEach((row, idx) => {
      const mapped = mapRowToClanMember(row, idx, existingLookup, usedBatchIds);
      if (!mapped) return;
      if (isMemberIdDeleted(mapped.id, mapped.clanMemberNumber, mapped.email, mapped.firstName, mapped.lastName)) {
        return;
      }

      if (mapped._rawHadBlankId) {
        const fn = String(mapped.firstName || "").toLowerCase().trim();
        const mn = String(mapped.middleName || "").toLowerCase().trim();
        const ln = String(mapped.lastName || "").toLowerCase().trim();
        if (fn && ln) blankIdNameKeys.add(`name:${fn}_${ln}`);
        if (fn && mn && ln) blankIdNameKeys.add(`name:${fn}_${mn}_${ln}`);
        if (fn && mn && !ln) blankIdNameKeys.add(`name:${fn}_${mn}_`);
        if (!fn && mn && ln) blankIdNameKeys.add(`name:_${mn}_${ln}`);
        if (fn && !mn && !ln) blankIdNameKeys.add(`only_fn:${fn}`);
        if (!fn && !mn && ln) blankIdNameKeys.add(`only_ln:${ln}`);
        if (!fn && mn && !ln) blankIdNameKeys.add(`only_mn:${mn}`);
      }

      if (mapped._needsIdWriteback) {
        const hasFullName = Boolean(mapped.firstName && mapped.lastName);
        const canWriteBackSafely = hasFullName || remoteSupportsSingleNameWriteback;
        const wbKey = `${mapped.firstName.toLowerCase()}|${mapped.middleName.toLowerCase()}|${mapped.lastName.toLowerCase()}|${mapped.email.toLowerCase()}|${String(mapped.fatherId || "").toLowerCase()}`;
        const lastAttempt = recentlyWrittenBackKeyMap.get(wbKey) || 0;
        if (canWriteBackSafely && nowMs - lastAttempt > 45000) {
          recentlyWrittenBackKeyMap.set(wbKey, nowMs);
          if (mapped.id) {
            recentlyWrittenBackIdMap.set(normalizeCanonicalIdKey(mapped.id), nowMs);
          }
          rowsNeedingIdWriteback.push(mapped);
        }
      }

      // Strip internal helper props before hashing / importing
      const cleanMapped = { ...mapped };
      delete cleanMapped._rawHadBlankId;
      delete cleanMapped._needsIdWriteback;
      delete cleanMapped._sheetRowHint;
      validMembers.push(cleanMapped);
    });

    if (validMembers.length === 0 && rawRecords.length > 0) {
      return { skipped: true, reason: "no_valid_named_rows" };
    }

    // Two-pass relationship resolution across Sheet rows + existing active DB members
    // so Father Profile / Mother Profile / Spouse Profile / Sibling Profiles can use full names,
    // first+middle names, first names, clan member numbers, or member IDs — including new rows in the same batch.
    if (validMembers.length > 0) {
      const sheetByNormId = new Map<string, any>();
      validMembers.forEach((m) => {
        const nk = normalizeCanonicalIdKey(m.id || m.recordId || "");
        if (nk) sheetByNormId.set(nk, m);
      });
      const mergedResolutionPool: any[] = [...validMembers];
      currentActiveMembers.forEach((dbm) => {
        const nk = normalizeCanonicalIdKey(dbm.id || dbm.recordId || "");
        if (nk && !sheetByNormId.has(nk)) {
          mergedResolutionPool.push(dbm);
        }
      });
      resolveRelationReferencesInPool(validMembers, {
        referencePool: mergedResolutionPool,
        onlyWhenActiveMatch: false,
      });
      if (rowsNeedingIdWriteback.length > 0) {
        rowsNeedingIdWriteback.forEach((wb) => {
          const nk = normalizeCanonicalIdKey(wb.id || wb.recordId || "");
          const resolved = nk ? sheetByNormId.get(nk) : null;
          if (resolved) {
            wb.fatherId = resolved.fatherId;
            wb.motherId = resolved.motherId;
            wb.spouseId = resolved.spouseId;
            wb.siblingIds = Array.isArray(resolved.siblingIds) ? resolved.siblingIds : [];
          }
        });
      }
    }

    // Re-check outbound queue right before mutating local DB in case an App save/delete started during our GET
    if (!force && hasPendingGoogleSheetsSync()) {
      return { skipped: true, reason: "outbound_started_during_fetch" };
    }

    // Build authoritative live Sheet identity set before signature shortcut so dbEngine.getMembers never resurrects Sheet-deleted docs from Firestore
    const modeState = getSyncModeState();
    const allowAutoPurge = !options?.skipAutoPurge && !modeState.pendingReconcileToSheets;
    const sheetIdentSet = new Set<string>();
    validMembers.forEach((m) => {
      if (m.id) {
        sheetIdentSet.add(String(m.id).toLowerCase().trim());
        sheetIdentSet.add(normalizeCanonicalIdKey(m.id));
      }
      if (m.recordId) {
        sheetIdentSet.add(String(m.recordId).toLowerCase().trim());
        sheetIdentSet.add(normalizeCanonicalIdKey(m.recordId));
      }
      if (m.clanMemberNumber) sheetIdentSet.add(String(m.clanMemberNumber).toLowerCase().trim());
      if (m.email) sheetIdentSet.add(String(m.email).toLowerCase().trim());
    });
    const wasAuthReadyBefore = isAuthoritativeSheetReady();
    if (allowAutoPurge && validMembers.length > 0) {
      setAuthoritativeSheetSnapshot(sheetIdentSet, blankIdNameKeys, validMembers.length);
      recordSheetSeenMembers(validMembers);
    } else if (validMembers.length > 0) {
      recordSheetSeenMembers(validMembers);
    }

    // Signature check: skip redundant writes when nothing changed AND no IDs need write-back
    const hash = crypto.createHash("sha256").update(JSON.stringify(validMembers)).digest("hex");
    lastSuccessfulSheetPollAt = Date.now();
    consecutiveSheetPollFailures = 0;
    if (!force && hash === lastSheetSyncSignature && rowsNeedingIdWriteback.length === 0) {
      return { skipped: true, reason: "unchanged" };
    }

    // 1. Detect members removed/deleted from the Google Sheet vs browser/Firestore members not yet pushed to Google Sheets
    let deletedFromSheetCount = 0;
    let skippedDueToGrace = 0;
    const deletedFromSheet: ClanMemberRecord[] = [];
    const unsyncedToPushToSheet: ClanMemberRecord[] = [];
    const APP_SAVE_GRACE_MS = 5000;
    const RECENT_HUMAN_UNSYNCED_MS = 14 * 24 * 60 * 60 * 1000;

    if (allowAutoPurge && currentActiveMembers.length > 0 && validMembers.length > 0) {
      currentActiveMembers.forEach((dbm) => {
        const dbId = String(dbm.id || dbm.recordId || "").toLowerCase().trim();
        const dbNormId = normalizeCanonicalIdKey(dbm.id || dbm.recordId || "");
        const dbClan = String(dbm.clanMemberNumber || "").toLowerCase().trim();
        const dbEmail = String(dbm.email || "").toLowerCase().trim();
        const dbFn = String(dbm.firstName || "").toLowerCase().trim();
        const dbMn = String(dbm.middleName || "").toLowerCase().trim();
        const dbLn = String(dbm.lastName || "").toLowerCase().trim();
        const dbName1 = dbFn && dbLn ? `name:${dbFn}_${dbLn}` : "";
        const dbName2 = dbFn && dbMn && dbLn ? `name:${dbFn}_${dbMn}_${dbLn}` : "";
        const dbFnMn = dbFn && dbMn && !dbLn ? `name:${dbFn}_${dbMn}_` : "";
        const dbMnLn = !dbFn && dbMn && dbLn ? `name:_${dbMn}_${dbLn}` : "";
        const dbOnlyFn = dbFn && !dbMn && !dbLn ? `only_fn:${dbFn}` : "";
        const dbOnlyLn = !dbFn && !dbMn && dbLn ? `only_ln:${dbLn}` : "";
        const dbOnlyMn = !dbFn && dbMn && !dbLn ? `only_mn:${dbMn}` : "";

        const matchedByUniqueId =
          (dbId && sheetIdentSet.has(dbId)) ||
          (dbNormId && sheetIdentSet.has(dbNormId)) ||
          (dbClan && sheetIdentSet.has(dbClan)) ||
          (dbEmail && sheetIdentSet.has(dbEmail));

        const matchedByBlankIdRowName =
          blankIdNameKeys.size > 0 &&
          ((dbName1 && blankIdNameKeys.has(dbName1)) ||
            (dbName2 && blankIdNameKeys.has(dbName2)) ||
            (dbFnMn && blankIdNameKeys.has(dbFnMn)) ||
            (dbMnLn && blankIdNameKeys.has(dbMnLn)) ||
            (dbOnlyFn && blankIdNameKeys.has(dbOnlyFn)) ||
            (dbOnlyLn && blankIdNameKeys.has(dbOnlyLn)) ||
            (dbOnlyMn && blankIdNameKeys.has(dbOnlyMn)));

        const inSheet = Boolean(matchedByUniqueId || matchedByBlankIdRowName);

        if (!inSheet) {
          const actor = String((dbm as any).updatedBy || (dbm as any).lastModifiedBy || (dbm as any).createdBy || "").toLowerCase().trim();
          const isSystemTouch = !actor || actor === "server_autosync" || actor === "google_sheets_sync" || actor === "google_sheets_autosync" || actor === "system";
          const createdMs = dbm.createdAt ? new Date(dbm.createdAt).getTime() : 0;
          const updatedMs = dbm.updatedAt ? new Date(dbm.updatedAt).getTime() : 0;
          const newestTouchMs = Math.max(createdMs || 0, updatedMs || 0);
          const seenInSheetBefore = hasMemberEverBeenSeenInSheet(dbm);
          const hasExplicitPendingFlag = Boolean((dbm as any)._pendingSheetSync);
          const wbAt = dbNormId ? (recentlyWrittenBackIdMap.get(dbNormId) || 0) : 0;
          // Short settling grace ONLY for active blank-ID writebacks (10s) or brand-new records never yet seen on Google Sheets (8s).
          // Never block deleting a row that was already confirmed on Google Sheets!
          const isPendingWritebackGrace =
            (wbAt > 0 && nowMs - wbAt < 10000) ||
            (!seenInSheetBefore && createdMs > 0 && nowMs - createdMs < 8000);

          if (isPendingWritebackGrace) {
            skippedDueToGrace++;
            return;
          }

          // If this member was created/edited by a user in a browser/Firestore and has NEVER been seen in Google Sheets before,
          // push it UP to Google Sheets instead of deleting it!
          if (!seenInSheetBefore && (hasExplicitPendingFlag || (!isSystemTouch && newestTouchMs > 0 && (nowMs - newestTouchMs) < RECENT_HUMAN_UNSYNCED_MS))) {
            unsyncedToPushToSheet.push(dbm);
            skippedDueToGrace++;
            return;
          }

          if (!force && !isSystemTouch && (!seenInSheetBefore || hasPendingGoogleSheetsSync()) && newestTouchMs > 0 && nowMs - newestTouchMs < APP_SAVE_GRACE_MS) {
            skippedDueToGrace++;
            return;
          }
          deletedFromSheet.push(dbm);
        }
      });

      if (unsyncedToPushToSheet.length > 0 && !options?.targetUrlOverride) {
        addMembersToAuthoritativeSheetSnapshot(unsyncedToPushToSheet);
        syncMemberToGoogleSheetsImmediate(unsyncedToPushToSheet)
          .then((pushRes) => {
            if (pushRes.ok && !pushRes.deferred) {
              recordSheetSeenMembers(unsyncedToPushToSheet);
            }
          })
          .catch(() => {});
      }

      // Safeguard: auto-purge if removed count is <= 40% of database (or small DB <= 5) to protect against transient partial fetches
      const maxSafePurge = currentActiveMembers.length <= 5 ? currentActiveMembers.length : Math.floor(currentActiveMembers.length * 0.4);
      if (deletedFromSheet.length > 0 && deletedFromSheet.length <= maxSafePurge) {
        console.log(
          `[ServerSync] Detected ${deletedFromSheet.length} member(s) deleted from Google Sheets. Purging from DB and broadcasting to all browsers...`
        );
        const deletedIds = deletedFromSheet.map((m) => m.id);
        for (const dm of deletedFromSheet) {
          await dbEngine.permanentDeleteMember(dm.id, "google_sheets_sync");
        }
        // Mark sheet-confirmed immediately so if the user undoes the deletion in Google Sheets later, it can re-sync cleanly
        markDeletionConfirmedOnSheet(deletedIds);
        deletedFromSheetCount = deletedFromSheet.length;

        const remainingActive = await dbEngine.getMembers(false);

        syncManager.broadcast("doc_change", {
          action: "DELETE",
          collection: "members",
          ids: deletedIds,
          deletedIds: deletedIds,
          records: remainingActive,
          count: remainingActive.length,
          author: "google_sheets_sync",
          timestamp: new Date().toISOString(),
        });

        syncManager.broadcast("sync_pulse", {
          action: "BATCH_DELETED",
          ids: deletedIds,
          deletedIds: deletedIds,
          count: remainingActive.length,
          timestamp: new Date().toISOString(),
        });
      }
    }

    // 2. Import additions & updates from Google Sheet into local DB
    const result = validMembers.length > 0
      ? await dbEngine.importMembersBatch(validMembers, "server_autosync")
      : { added: 0, updated: 0, members: currentActiveMembers };

    // Only cache signature when no missing member or recent edit was deferred by a short grace window
    const skippedRecentEdits = Number((result as any)?.skippedRecentEdits || 0);
    if (skippedDueToGrace === 0 && skippedRecentEdits === 0) {
      lastSheetSyncSignature = hash;
    } else {
      lastSheetSyncSignature = "";
    }

    // 3. Automatically write back generated Member IDs AND unlinked reciprocal spouse/sibling cleanups to Google Sheets
    let writeBackSucceeded = true;
    const reciprocalUnlinked: any[] = Array.isArray((result as any)?.reciprocalUnlinkedMembers)
      ? (result as any).reciprocalUnlinkedMembers
      : [];
    const combinedWriteBackMap = new Map<string, any>();
    rowsNeedingIdWriteback.forEach((m) => {
      const copy = { ...m };
      delete copy._rawHadBlankId;
      delete copy._needsIdWriteback;
      delete copy._sheetRowHint;
      const k = String(copy.id || copy.recordId || "").trim();
      if (k) combinedWriteBackMap.set(k, copy);
    });
    reciprocalUnlinked.forEach((m) => {
      if (!m) return;
      const copy = { ...m };
      delete copy._rawHadBlankId;
      delete copy._needsIdWriteback;
      delete copy._sheetRowHint;
      const k = String(copy.id || copy.recordId || "").trim();
      if (k && !combinedWriteBackMap.has(k)) combinedWriteBackMap.set(k, copy);
    });
    const writeBackClean = Array.from(combinedWriteBackMap.values());
    if (writeBackClean.length > 0) {
      console.log(
        `[ServerSync] Auto-writing back ${writeBackClean.length} member row(s) to Google Sheet (ID writebacks: ${rowsNeedingIdWriteback.length}, reciprocal unlinks: ${reciprocalUnlinked.length})...`
      );
      if (options?.targetUrlOverride) {
        // Direct write-back when testing against an explicit target URL override
        const { postToGoogleSheetsWithRetry, formatMemberForSheets, runSerializedGoogleSheetsTask } = await import("./sheetsQueue");
        const payload = writeBackClean.length === 1
          ? formatMemberForSheets(writeBackClean[0])
          : writeBackClean.map(formatMemberForSheets);
        const wbRes = await runSerializedGoogleSheetsTask(() => postToGoogleSheetsWithRetry(url, payload, 2));
        writeBackSucceeded = Boolean(wbRes && wbRes.ok);
      } else if (writeBackClean.length <= 20) {
        const wbRes = await syncMemberToGoogleSheetsImmediate(writeBackClean);
        writeBackSucceeded = Boolean(wbRes && wbRes.ok && !wbRes.deferred);
      } else {
        await syncMemberToGoogleSheets(writeBackClean);
      }
      if (!writeBackSucceeded) {
        lastSheetSyncSignature = "";
      }
    }

    // 4. Broadcast updated active records to all connected browsers if anything changed or authoritative Sheet snapshot became ready
    const authJustBecameReady = !wasAuthReadyBefore && isAuthoritativeSheetReady();
    const hasMutations = result.added > 0 || result.updated > 0 || deletedFromSheetCount > 0;
    if (hasMutations || authJustBecameReady) {
      const allActiveNow = await dbEngine.getMembers(false);
      const broadcastTs = new Date().toISOString();
      syncManager.broadcast("doc_change", {
        action: "SET",
        collection: "members",
        source: "google_sheets_autosync",
        added: result.added,
        updated: result.updated,
        deleted: deletedFromSheetCount,
        records: allActiveNow,
        count: allActiveNow.length,
        timestamp: broadcastTs,
      });
      syncManager.broadcast("sync_pulse", {
        action: "SHEET_AUTOSYNC_MUTATION",
        source: "google_sheets_autosync",
        added: result.added,
        updated: result.updated,
        deleted: deletedFromSheetCount,
        count: allActiveNow.length,
        timestamp: broadcastTs,
      });
      if (hasMutations) {
        console.log(
          `[ServerSync] Synced ${result.added} new, ${result.updated} updated, ${deletedFromSheetCount} deleted. Total active members: ${allActiveNow.length}.`
        );
      } else {
        console.log(`[ServerSync] Authoritative Google Sheet snapshot ready (${allActiveNow.length} active members).`);
      }
    }

    lastSuccessfulSheetPollAt = Date.now();
    consecutiveSheetPollFailures = 0;

    return {
      skipped: false,
      added: result.added,
      updated: result.updated,
      deleted: deletedFromSheetCount,
      idsWrittenBack: rowsNeedingIdWriteback.length,
    };
  } catch (e) {
    consecutiveSheetPollFailures++;
    console.warn("[ServerSync] Background sync notice:", (e as any)?.message || e);
    return { skipped: true, error: (e as any)?.message || String(e) };
  }
}

// Lossless catch-up reconciliation when Google Sheets is switched back ON after being paused:
// 1) Push any members added/edited while Sheets was paused UP to Google Sheets FIRST (so Sheet sync never deletes or overwrites them!)
// 2) Push any deletions made while Sheets was paused UP to Google Sheets
// 3) Pull any changes made directly in Google Sheets back into the app & Firestore
export async function reconcileSheetsOnResume(): Promise<{
  ok: boolean;
  pushedUpserts: number;
  pushedDeletes: number;
  pulledAdded: number;
  pulledUpdated: number;
  pulledDeleted: number;
}> {
  const modeState = getSyncModeState();
  let pushedUpserts = 0;
  let pushedDeletes = 0;

  try {
    // Pull latest merged active members (includes Cloud Firestore edits made while Sheets was paused, e.g. from GitHub Pages)
    const activeMembers = await dbEngine.getMembers(false);
    const pendingUpsertSet = new Set(modeState.pendingSheetMemberIds);
    const disabledAtMs = modeState.lastSheetsDisabledAt ? Date.parse(modeState.lastSheetsDisabledAt) : 0;

    // Fetch current Sheet IDs (non-destructive) so even after a cold server restart, any member added in Firestore/browsers
    // while Sheets was paused is detected as missing from Sheets and pushed UP before Sheet->App pull runs!
    const liveSheetNormIds = new Set<string>();
    let liveSheetCheckSucceeded = false;
    try {
      const rawUrl = getConfiguredSheetsWebAppUrl();
      const url = normalizeTargetUrl(rawUrl);
      if (url && (url.includes("script.google.com/macros/s/") || url.includes("/api/sheets/mock-echo"))) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 20000);
        try {
          const fetchUrl = url.includes("script.google.com/macros/s/")
            ? `${url}${url.includes("?") ? "&" : "?"}action=read&_t=${Date.now()}`
            : url;
          const resp = await fetch(fetchUrl, {
            headers: { Accept: "application/json", "Cache-Control": "no-cache" },
            redirect: "follow",
            signal: ctrl.signal,
          });
          if (resp.ok) {
            const json: any = await resp.json().catch(() => null);
            const rows: any[] = Array.isArray(json)
              ? json
              : (json && Array.isArray(json.members) ? json.members : (json && Array.isArray(json.data) ? json.data : []));
            if (Array.isArray(rows) && rows.length > 0) {
              liveSheetCheckSucceeded = true;
              rows.forEach((r) => {
                const rawId = extractRawField(r, ["Member ID", "id", "recordId", "memberId", "Record ID"]);
                const cNum = extractRawField(r, ["Clan Member Number", "clanMemberNumber", "clanMemberNo"]);
                if (rawId) {
                  liveSheetNormIds.add(rawId.toLowerCase().trim());
                  liveSheetNormIds.add(normalizeCanonicalIdKey(rawId));
                }
                if (cNum) liveSheetNormIds.add("clan:" + cNum.toLowerCase().trim());
              });
            }
          }
        } finally {
          clearTimeout(timer);
        }
      }
    } catch (_sheetCheckErr) {}

    // Collect records explicitly dirtied while paused, modified after Sheets was paused, OR missing from live Sheet
    const toPush = activeMembers.filter((m) => {
      const mId = String(m.id || m.recordId || "").trim();
      if (mId && pendingUpsertSet.has(mId)) return true;
      const mNorm = normalizeCanonicalIdKey(mId);
      const mClan = String(m.clanMemberNumber || "").toLowerCase().trim();
      if (liveSheetCheckSucceeded && mId) {
        const presentInSheet =
          liveSheetNormIds.has(mId.toLowerCase()) ||
          (mNorm && liveSheetNormIds.has(mNorm)) ||
          (mClan && liveSheetNormIds.has("clan:" + mClan));
        if (!presentInSheet) return true;
      }
      if (disabledAtMs > 0) {
        const modBy = String((m as any).updatedBy || m.lastModifiedBy || "").toLowerCase();
        const isHumanEdit = modBy !== "server_autosync" && modBy !== "google_sheets_sync" && modBy !== "google_sheets_autosync";
        const updMs = m.updatedAt ? Date.parse(m.updatedAt) : 0;
        const crtMs = m.createdAt ? Date.parse(m.createdAt) : 0;
        if (isHumanEdit && Math.max(updMs || 0, crtMs || 0) >= disabledAtMs - 15000) return true;
      }
      return false;
    });

    if (toPush.length > 0) {
      // Push in manageable batches so Apps Script never hits execution limits
      const CHUNK = 35;
      for (let i = 0; i < toPush.length; i += CHUNK) {
        const slice = toPush.slice(i, i + CHUNK);
        const pushRes = await syncMemberToGoogleSheetsImmediate(slice, { force: true });
        if (pushRes.ok) {
          pushedUpserts += slice.length;
          recordSheetSeenMembers(slice);
          addMembersToAuthoritativeSheetSnapshot(slice);
        }
      }
    }

    if (modeState.pendingSheetDeletedIds.length > 0) {
      const delPayloads = modeState.pendingSheetDeletedIds.map((id) => ({ id, recordId: id }));
      const delRes = await syncDeletionToGoogleSheets(delPayloads, markDeletionConfirmedOnSheet, { force: true });
      if (delRes.ok) pushedDeletes = delPayloads.length;
    }

    if ((toPush.length === 0 || pushedUpserts > 0) && (modeState.pendingSheetDeletedIds.length === 0 || pushedDeletes > 0)) {
      clearPendingReconcile("sheets");
    }
    lastSheetSyncSignature = "";
    // Pull any external Google Sheet edits without destructive auto-purge on the very first resume pass
    const pullRes: any = await serverSyncSheetToApp({ force: true, skipAutoPurge: true });

    return {
      ok: true,
      pushedUpserts,
      pushedDeletes,
      pulledAdded: Number(pullRes?.added || 0),
      pulledUpdated: Number(pullRes?.updated || 0),
      pulledDeleted: Number(pullRes?.deleted || 0),
    };
  } catch (err: any) {
    console.warn("[reconcileSheetsOnResume] Notice:", err?.message || err);
    return {
      ok: false,
      pushedUpserts,
      pushedDeletes,
      pulledAdded: 0,
      pulledUpdated: 0,
      pulledDeleted: 0,
    };
  }
}

let pendingFlushPromise: Promise<void> | null = null;
export async function flushPendingSheetsReconcileIfAny(): Promise<void> {
  if (!isSheetsEnabled() || pendingFlushPromise || hasActiveGoogleSheetsWrite()) return;
  const modeState = getSyncModeState();
  const hasPending =
    modeState.pendingReconcileToSheets ||
    modeState.pendingSheetMemberIds.length > 0 ||
    modeState.pendingSheetDeletedIds.length > 0;
  if (!hasPending) return;

  pendingFlushPromise = (async () => {
    try {
      const activeMembers = await dbEngine.getMembers(false);
      const pendingUpsertSet = new Set(modeState.pendingSheetMemberIds);
      const toPush = activeMembers.filter((m) => {
        const mId = String(m.id || m.recordId || "").trim();
        return Boolean(mId && pendingUpsertSet.has(mId));
      });
      let upsertsOk = toPush.length === 0;
      if (toPush.length > 0) {
        const pushRes = await syncMemberToGoogleSheetsImmediate(toPush);
        if (pushRes.ok && !pushRes.deferred) {
          recordSheetSeenMembers(toPush);
          addMembersToAuthoritativeSheetSnapshot(toPush);
          upsertsOk = true;
        }
      }
      let deletesOk = modeState.pendingSheetDeletedIds.length === 0;
      if (modeState.pendingSheetDeletedIds.length > 0) {
        const delPayloads = modeState.pendingSheetDeletedIds.map((id) => ({ id, recordId: id }));
        const delRes = await syncDeletionToGoogleSheets(delPayloads, markDeletionConfirmedOnSheet);
        if (delRes.ok && !delRes.deferred) {
          deletesOk = true;
        }
      }
      if (upsertsOk && deletesOk) {
        clearPendingReconcile("sheets");
        lastSheetSyncSignature = "";
      }
    } catch (e) {}
  })().finally(() => {
    pendingFlushPromise = null;
  });
  return pendingFlushPromise;
}

// Adaptive, data-conserving background Google Sheets loop:
// - 0 network traffic when Sheets is paused OR when 0 browsers are active
// - 2.5s cadence when browsers are active (via SSE/WS OR recent /api/db/pulse) so Sheet edits & deletions appear almost immediately
// - Exponential backoff (2.5s -> 5s -> 10s -> 20s -> 40s cap) on transient failures
let isServerSheetSyncActive = false;
let adaptiveSheetPollTimer: NodeJS.Timeout | null = null;

function computeNextPollDelayMs(): number {
  if (!isSheetsEnabled() || !hasActiveRemoteClients()) {
    return 12000; // Lightweight in-memory idle check only — zero network I/O
  }
  const baseMs = 2500;
  if (consecutiveSheetPollFailures <= 0) return baseMs;
  return Math.min(90000, baseMs * Math.pow(2, Math.min(consecutiveSheetPollFailures, 5)));
}

function scheduleNextSheetPoll() {
  if (adaptiveSheetPollTimer) clearTimeout(adaptiveSheetPollTimer);
  const delayMs = computeNextPollDelayMs();
  adaptiveSheetPollTimer = setTimeout(async () => {
    adaptiveSheetPollTimer = null;
    if (!isServerSheetSyncActive && isSheetsEnabled() && hasActiveRemoteClients()) {
      isServerSheetSyncActive = true;
      try {
        await flushPendingSheetsReconcileIfAny();
        const out: any = await runDeduplicatedSheetSync(false);
        if (out && out.skipped && (out.reason === "fetch_failed" || String(out.reason || "").startsWith("http_"))) {
          consecutiveSheetPollFailures++;
        } else if (out && !out.error) {
          consecutiveSheetPollFailures = 0;
          if (!out.skipped || out.reason === "unchanged") {
            lastSuccessfulSheetPollAt = Date.now();
          }
        }
      } catch (err) {
        consecutiveSheetPollFailures++;
      } finally {
        isServerSheetSyncActive = false;
      }
    }
    scheduleNextSheetPoll();
  }, delayMs);
  if (typeof adaptiveSheetPollTimer.unref === "function") {
    adaptiveSheetPollTimer.unref();
  }
}

// Triggered automatically when any remote browser connects after >2s since last Sheet check
syncManager.setOnClientConnected(() => {
  markRemoteClientActivity();
  if (!isSheetsEnabled() || isServerSheetSyncActive) return;
  const elapsed = Date.now() - lastSuccessfulSheetPollAt;
  if (elapsed > 2000) {
    isServerSheetSyncActive = true;
    runDeduplicatedSheetSync(false)
      .catch(() => {})
      .finally(() => {
        isServerSheetSyncActive = false;
      });
  }
});

scheduleNextSheetPoll();
