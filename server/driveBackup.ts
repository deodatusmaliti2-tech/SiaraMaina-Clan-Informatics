import fs from "fs";
import path from "path";
import crypto from "crypto";
import { dbEngine } from "./db";
import { syncManager } from "./sync";
import { DEFAULT_SHEETS_WEB_APP_URL } from "./sheetsQueue";

export const DEFAULT_BACKUP_DRIVE_FOLDER_ID = "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3";
export const DEFAULT_BACKUP_RETENTION_DAYS = 5;

const backupsDir = path.resolve(process.cwd(), "data", "backups");
const driveBackupsLogFile = path.join(backupsDir, "drive_backups_log.json");
const spreadsheetConfigFile = path.resolve(process.cwd(), "data", "spreadsheet_config.json");

const BACKUP_SHEET_FIELD_MAP: Record<string, string> = {
  "Member ID": "id",
  "First Name": "firstName",
  "Middle Name": "middleName",
  "Last Name": "lastName",
  "Sex": "sex",
  "Family Clan": "branchType",
  "Title / Honorific": "honorific",
  "Date of Birth": "dob",
  "Historical Age": "birthPeriod",
  "Place of Birth": "placeOfBirth",
  "Life Status": "deceased",
  "Date of Death": "dod",
  "Age at Death": "deathAge",
  "Cause of Death": "causeOfDeath",
  "Father Profile": "fatherId",
  "Mother Profile": "motherId",
  "Spouse Profile": "spouseId",
  "Sibling Profiles": "siblingIds",
  "Marital Status": "maritalStatus",
  "Education Level": "education",
  "Course / Area of Study": "course",
  "Employment Status": "employment",
  "Occupation / Profession": "occupation",
  "Organisation / Employer": "organization",
  "Religious Affiliation": "religion",
  "Denomination / Tradition": "denomination",
  "Telephone": "phone",
  "WhatsApp": "whatsapp",
  "Email Address": "email",
  "Current Location": "location",
  "Historical Narrative": "narrative",
  "Photo": "photo",
};
const BACKUP_SHEET_HEADERS = Object.keys(BACKUP_SHEET_FIELD_MAP);
const BACKUP_BRANCH_LABELS: Record<string, string> = {
  heritage: "Foundational Ancestry",
  siara: "Siara Branch",
  maina: "Maina Branch",
  maliti: "Maliti Family",
};

function canonicalBackupBranchKey(rawBranch: any): string {
  const s = String(rawBranch || "").toLowerCase().trim();
  if (!s) return "";
  if (s === "maliti" || s.includes("maliti")) return "maliti";
  if (s === "siara" || s.includes("siara")) return "siara";
  if (s === "maina" || s.includes("maina")) return "maina";
  if (s === "heritage" || s.includes("foundational") || s.includes("ancestor")) return "heritage";
  return s;
}

function normalizeBackupDate(value: any): string {
  const str = String(value === undefined || value === null ? "" : value).trim();
  if (!str) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  if (/^\d{4}$/.test(str)) return `${str}-01-01`;
  const dmy = str.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})$/);
  if (dmy) {
    const p1 = parseInt(dmy[1], 10);
    const p2 = parseInt(dmy[2], 10);
    const y = dmy[3];
    if (p1 > 12) return `${y}-${String(p2).padStart(2, "0")}-${String(p1).padStart(2, "0")}`;
    if (p2 > 12) return `${y}-${String(p1).padStart(2, "0")}-${String(p2).padStart(2, "0")}`;
    return `${y}-${String(p2).padStart(2, "0")}-${String(p1).padStart(2, "0")}`;
  }
  const ymd = str.match(/^(\d{4})[\/\-\.](\d{1,2})[\/\-\.](\d{1,2})$/);
  if (ymd) {
    return `${ymd[1]}-${String(ymd[2]).padStart(2, "0")}-${String(ymd[3]).padStart(2, "0")}`;
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(str)) {
    const parsed = new Date(str);
    if (!isNaN(parsed.getTime()) && parsed.getUTCFullYear() > 1700 && parsed.getUTCFullYear() < 2100) {
      return new Date(parsed.getTime() + 12 * 3600 * 1000).toISOString().slice(0, 10);
    }
  }
  return str;
}

function formatBackupMemberName(m: any): string {
  if (!m) return "";
  return [m.firstName, m.middleName, m.lastName]
    .map((v) => String(v || "").trim())
    .filter(Boolean)
    .join(" ");
}

export function buildAllMembersSheetGrid(members: any[]): { headers: string[]; rows: string[][]; sortedCount: number } {
  const clean = (Array.isArray(members) ? members : [])
    .filter((r) => r && !r.deleted && r.active !== false)
    .slice()
    .sort((a, b) => {
      const numA = String(a.clanMemberNumber || "").trim();
      const numB = String(b.clanMemberNumber || "").trim();
      if (numA && numB && numA !== numB) {
        return numA.localeCompare(numB, undefined, { numeric: true });
      }
      return formatBackupMemberName(a).localeCompare(formatBackupMemberName(b));
    });

  const byId = new Map<string, any>();
  for (const m of clean) {
    const id = String(m.id || m.recordId || "").trim();
    if (id) byId.set(id, m);
  }

  const formatRel = (memberId: any): string => {
    const rawId = String(memberId || "").trim();
    if (!rawId) return "";
    const linked = byId.get(rawId);
    if (!linked) return rawId;
    const nm = formatBackupMemberName(linked);
    const linkedId = String(linked.id || linked.recordId || rawId).trim();
    return nm ? `${nm} [${linkedId}]` : linkedId;
  };

  const formatSibs = (sibIds: any): string => {
    const arr = Array.isArray(sibIds) ? sibIds : [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of arr) {
      const id = String(item || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const formatted = formatRel(id);
      if (formatted) out.push(formatted);
    }
    return out.join("; ");
  };

  const rows: string[][] = clean.map((record) =>
    BACKUP_SHEET_HEADERS.map((header) => {
      const field = BACKUP_SHEET_FIELD_MAP[header];
      let value: any = record[field];
      if (field === "id") {
        value = record.id || record.recordId || "";
      } else if (field === "branchType") {
        const rawB = String(value || "").trim();
        if (!rawB || rawB.toLowerCase() === "not recorded") {
          value = "";
        } else {
          const bKey = canonicalBackupBranchKey(rawB);
          value = BACKUP_BRANCH_LABELS[bKey] || rawB;
        }
      } else if (field === "deceased") {
        if (record.deceased) {
          value = "Deceased";
        } else if (Object.prototype.hasOwnProperty.call(record, "lifeStatus")) {
          const ls = String(record.lifeStatus || "").trim();
          value = ls.toLowerCase() === "not recorded" ? "" : ls;
        } else {
          value = "";
        }
      } else if (field === "fatherId" || field === "motherId" || field === "spouseId") {
        value = formatRel(value);
      } else if (field === "siblingIds") {
        value = formatSibs(value);
      } else if (field === "dob" || field === "dod") {
        value = normalizeBackupDate(value);
      }
      if (value === undefined || value === null) return "";
      const strVal = String(value);
      return strVal.trim().toLowerCase() === "not recorded" ? "" : strVal;
    })
  );

  return { headers: BACKUP_SHEET_HEADERS, rows, sortedCount: clean.length };
}

export function readDriveBackupsLog(): Record<string, any> {
  try {
    if (fs.existsSync(driveBackupsLogFile)) {
      const parsed = JSON.parse(fs.readFileSync(driveBackupsLogFile, "utf-8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    }
  } catch {}
  return {};
}

export function writeDriveBackupsLog(logMap: Record<string, any>) {
  try {
    fs.mkdirSync(backupsDir, { recursive: true });
    const entries = Object.entries(logMap);
    if (entries.length > 200) {
      entries.sort((a, b) => String(b[1]?.createdAt || "").localeCompare(String(a[1]?.createdAt || "")));
      logMap = Object.fromEntries(entries.slice(0, 200));
    }
    fs.writeFileSync(driveBackupsLogFile, JSON.stringify(logMap, null, 2), "utf-8");
  } catch {}
}

/**
 * Finds logged Google Drive backup entries older than `retentionDays` (default 5 days).
 * Always preserves at least the newest backup entry as a safety guard.
 */
export function findExpiredDriveBackupEntries(
  retentionDays: number = DEFAULT_BACKUP_RETENTION_DAYS,
  nowMs: number = Date.now()
): { expiredIds: string[]; keptMap: Record<string, any> } {
  const safeDays = Math.max(1, Math.min(365, Math.round(Number(retentionDays) || DEFAULT_BACKUP_RETENTION_DAYS)));
  const cutoffMs = nowMs - safeDays * 24 * 60 * 60 * 1000;
  const logMap = readDriveBackupsLog();
  const entries = Object.entries(logMap).sort((a, b) =>
    String(b[1]?.createdAt || "").localeCompare(String(a[1]?.createdAt || ""))
  );

  const expiredIds: string[] = [];
  const keptMap: Record<string, any> = {};

  entries.forEach(([key, entry], idx) => {
    const ts = Date.parse(String(entry?.createdAt || ""));
    const isExpired = idx > 0 && Number.isFinite(ts) && ts < cutoffMs;
    if (isExpired) {
      const fId = String(entry?.driveFileId || key || "").trim();
      if (fId) expiredIds.push(fId);
    } else {
      keptMap[key] = entry;
    }
  });

  return { expiredIds, keptMap };
}

export function resolveDriveBackupConfig(overrides?: { folderId?: string; webAppUrl?: string }) {
  let sheetCfg: any = {};
  try {
    if (fs.existsSync(spreadsheetConfigFile)) {
      sheetCfg = JSON.parse(fs.readFileSync(spreadsheetConfigFile, "utf-8")) || {};
    }
  } catch {}

  const requestedFolderId = String(overrides?.folderId || "").trim();
  const configuredFolderId = String(sheetCfg.driveFolderId || sheetCfg.folderId || "").trim();
  const folderId = /^[a-zA-Z0-9_-]{10,120}$/.test(requestedFolderId)
    ? requestedFolderId
    : (/^[a-zA-Z0-9_-]{10,120}$/.test(configuredFolderId) ? configuredFolderId : DEFAULT_BACKUP_DRIVE_FOLDER_ID);

  const requestedWebApp = String(overrides?.webAppUrl || "").trim();
  const configuredWebApp = String(sheetCfg.webAppUrl || "").trim();
  const targetWebAppUrl = /^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/i.test(requestedWebApp)
    ? requestedWebApp
    : (/^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/i.test(configuredWebApp)
      ? configuredWebApp
      : DEFAULT_SHEETS_WEB_APP_URL);

  return {
    folderId,
    driveFolderUrl: `https://drive.google.com/drive/folders/${folderId}`,
    targetWebAppUrl,
  };
}

let activeSheetBackupPromise: Promise<any> | null = null;
const completedBackupsByRequestId = new Map<string, { expiresAt: number; payload: any }>();
let lastCompletedSheetBackup: { timestamp: number; folderId: string; memberCount: number; payload: any } | null = null;

export interface CreateDriveBackupOptions {
  actorEmail?: string;
  trigger?: string;
  requestId?: string;
  folderId?: string;
  webAppUrl?: string;
  fallbackRecords?: any[];
  dailyBackup?: boolean;
  retentionDays?: number;
}

export async function createGoogleSheetDriveBackup(options: CreateDriveBackupOptions = {}) {
  const actorEmail = String(options.actorEmail || "system-scheduler").trim();
  const trigger = String(options.trigger || "manual").trim();
  const requestId = String(options.requestId || "").trim().slice(0, 120);
  const retentionDays = Math.max(1, Math.min(365, Math.round(Number(options.retentionDays) || DEFAULT_BACKUP_RETENTION_DAYS)));
  const isDailyBackup = Boolean(options.dailyBackup);

  // 1. Idempotency check by requestId
  if (requestId) {
    const cached = completedBackupsByRequestId.get(requestId);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.payload, deduplicated: true };
    }
  }

  // 2. Join any currently in-flight backup execution instead of creating a second copy
  if (activeSheetBackupPromise) {
    const sharedPayload = await activeSheetBackupPromise;
    return { ...sharedPayload, deduplicated: true };
  }

  let activeMembers = await dbEngine.getMembers(false);
  if ((!Array.isArray(activeMembers) || activeMembers.length === 0) && Array.isArray(options.fallbackRecords) && options.fallbackRecords.length > 0) {
    activeMembers = options.fallbackRecords.slice(0, 10000);
  }

  const { headers, rows, sortedCount } = buildAllMembersSheetGrid(activeMembers);
  const { folderId, driveFolderUrl, targetWebAppUrl } = resolveDriveBackupConfig({
    folderId: options.folderId,
    webAppUrl: options.webAppUrl,
  });

  // 3. Prevent accidental double-click duplicate within 20 seconds
  if (
    !isDailyBackup &&
    lastCompletedSheetBackup &&
    Date.now() - lastCompletedSheetBackup.timestamp < 20_000 &&
    lastCompletedSheetBackup.folderId === folderId &&
    lastCompletedSheetBackup.memberCount === sortedCount &&
    lastCompletedSheetBackup.payload?.sheetSaved
  ) {
    return { ...lastCompletedSheetBackup.payload, deduplicated: true };
  }

  activeSheetBackupPromise = (async () => {
    const now = new Date();
    const createdAt = now.toISOString();
    const utcDay = createdAt.slice(0, 10);
    const readableStamp = createdAt.slice(0, 19).replace("T", " ").replace(/:/g, "-");
    // Daily automated backups use a deterministic date title (1 clean copy per day); manual backups keep exact timestamp
    const sheetTitle = isDailyBackup
      ? `ZZ - SiaraMaina Clan Backup - ${utcDay}`
      : `ZZ - SiaraMaina Clan Backup - ${readableStamp}`;

    const { expiredIds } = findExpiredDriveBackupEntries(retentionDays, now.getTime());

    let sheetSaved = false;
    let driveFileId = "";
    let driveViewUrl = "";
    let driveError: string | null = null;
    let needsScriptUpdate = false;
    let needsDriveAuth = false;
    let deletedOldBackupsCount = 0;
    let deletedOldBackups: string[] = [];
    let fullWorkbookCopied = false;
    let retentionSupported = false;

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60_000);
      let resp: globalThis.Response;
      try {
        resp = await fetch(targetWebAppUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "createBackupSheet",
            requestId: requestId || (isDailyBackup ? `daily-${utcDay}` : undefined),
            folderId,
            title: sheetTitle,
            dailyBackup: isDailyBackup,
            copyEntireSpreadsheet: true,
            retentionDays,
            pruneFileIds: expiredIds,
            headers,
            rows,
          }),
          redirect: "follow",
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      const rawText = await resp.text();
      let parsed: any = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {}

      const returnedUrl = String(parsed?.viewUrl || parsed?.url || parsed?.spreadsheetUrl || "").trim();
      const returnedId = String(parsed?.fileId || parsed?.spreadsheetId || "").trim();
      const createdGoogleSheet = Boolean(
        parsed &&
        returnedId &&
        (parsed.backupType === "google_sheet" || returnedUrl.includes("docs.google.com/spreadsheets/d/"))
      );

      if (createdGoogleSheet) {
        sheetSaved = true;
        driveFileId = returnedId;
        driveViewUrl = returnedUrl || `https://docs.google.com/spreadsheets/d/${driveFileId}/edit`;
        deletedOldBackupsCount = Number(parsed?.deletedOldBackupsCount || 0) || 0;
        deletedOldBackups = Array.isArray(parsed?.deletedOldBackups) ? parsed.deletedOldBackups : [];
        fullWorkbookCopied = Boolean(parsed?.fullWorkbookCopied);
        retentionSupported = Boolean(parsed?.retentionApplied || parsed?.scriptVersion === "4.3");
      } else {
        needsDriveAuth =
          rawText.includes("DriveApp") ||
          rawText.includes("SpreadsheetApp") ||
          rawText.includes("accounts.google.com") ||
          Boolean(parsed?.error && String(parsed.error).toLowerCase().includes("permission"));

        if (parsed && parsed.result === "success" && !returnedId) {
          needsScriptUpdate = true;
          driveError = "Deployed Apps Script does not include createBackupSheet (v4.3) yet.";
        } else {
          driveError =
            parsed?.error ||
            parsed?.message ||
            (needsDriveAuth
              ? "Google Apps Script Spreadsheet/Drive authorization is required."
              : `Apps Script returned status ${resp.status}.`);
        }
      }
    } catch (uploadErr: any) {
      driveError = uploadErr?.message || "Could not reach Google Apps Script endpoint.";
    }

    if (sheetSaved) {
      const { keptMap } = findExpiredDriveBackupEntries(retentionDays, now.getTime());
      keptMap[driveFileId] = {
        id: driveFileId,
        filename: sheetTitle,
        title: sheetTitle,
        format: "Google Sheet",
        memberCount: sortedCount,
        driveSaved: true,
        sheetSaved: true,
        driveFileId,
        driveViewUrl,
        driveFolderId: folderId,
        driveFolderUrl,
        dailyBackup: isDailyBackup,
        fullWorkbookCopied,
        retentionDays,
        createdAt,
        createdBy: actorEmail,
      };
      writeDriveBackupsLog(keptMap);

      try {
        await dbEngine.addAuditLog({
          id: "log-" + Date.now() + "-" + crypto.randomBytes(2).toString("hex"),
          eventType: isDailyBackup ? "DAILY_GOOGLE_DRIVE_BACKUP" : "DATABASE_GOOGLE_SHEET_BACKUP",
          action: `${actorEmail} saved ${isDailyBackup ? "daily " : ""}Google Sheet backup "${sheetTitle}" (${sortedCount} members) to Google Drive (${driveFileId})${deletedOldBackupsCount > 0 ? ` and auto-deleted ${deletedOldBackupsCount} backup(s) older than ${retentionDays} days` : ""}.`,
          actorEmail,
          targetId: driveFileId,
          timestamp: createdAt,
        });
      } catch {}

      syncManager.broadcast("backup_created", {
        filename: sheetTitle,
        title: sheetTitle,
        format: "Google Sheet",
        memberCount: sortedCount,
        driveSaved: true,
        sheetSaved: true,
        driveFileId,
        driveViewUrl,
        driveFolderId: folderId,
        driveFolderUrl,
        dailyBackup: isDailyBackup,
        retentionDays,
        deletedOldBackupsCount,
        createdAt,
      });
    }

    const responsePayload = {
      success: true,
      sheetSaved,
      driveSaved: sheetSaved,
      needsScriptUpdate,
      needsDriveAuth,
      retentionSupported,
      fullWorkbookCopied,
      retentionDays,
      deletedOldBackupsCount,
      deletedOldBackups,
      dailyBackup: isDailyBackup,
      trigger,
      filename: sheetTitle,
      title: sheetTitle,
      format: "Google Sheet",
      memberCount: sortedCount,
      driveFileId,
      driveViewUrl,
      driveFolderId: folderId,
      driveFolderUrl,
      driveError,
      sheetData: sheetSaved ? undefined : { headers, rows },
      createdAt,
    };

    if (sheetSaved) {
      lastCompletedSheetBackup = {
        timestamp: Date.now(),
        folderId,
        memberCount: sortedCount,
        payload: responsePayload,
      };
      if (requestId) {
        completedBackupsByRequestId.set(requestId, {
          expiresAt: Date.now() + 120_000,
          payload: responsePayload,
        });
      }
    }

    return responsePayload;
  })();

  try {
    return await activeSheetBackupPromise;
  } finally {
    activeSheetBackupPromise = null;
  }
}
