import fs from "fs";
import path from "path";
import cron, { ScheduledTask } from "node-cron";
import { dbEngine } from "./db";
import {
  createGoogleSheetDriveBackup,
  DEFAULT_BACKUP_RETENTION_DAYS,
} from "./driveBackup";

export type BackupFrequency = "daily" | "weekly";

export interface BackupScheduleConfig {
  enabled: boolean;
  driveBackupEnabled: boolean;
  frequency: BackupFrequency;
  retentionCount: number;
  retentionDays: number;
  lastRunAt: string | null;
  lastSnapshotFile: string | null;
  lastMemberCount: number;
  lastDriveBackupAt: string | null;
  lastDriveBackupDate: string | null;
  lastDriveTitle: string | null;
  lastDriveFileId: string | null;
  lastDriveViewUrl: string | null;
  lastDriveDeletedCount: number;
  lastDriveError: string | null;
  updatedAt: string;
  updatedBy: string;
}

export interface AutoBackupFileMeta {
  filename: string;
  sizeBytes: number;
  createdAt: string;
  memberCount: number | null;
}

const dataDir = path.resolve(process.cwd(), "server/data");
const scheduleConfigPath = path.join(dataDir, "backup_schedule.json");
const autoBackupsDir = path.join(dataDir, "auto_backups");

const DEFAULT_CONFIG: BackupScheduleConfig = {
  enabled: true,
  driveBackupEnabled: true,
  frequency: "daily",
  retentionCount: DEFAULT_BACKUP_RETENTION_DAYS,
  retentionDays: DEFAULT_BACKUP_RETENTION_DAYS,
  lastRunAt: null,
  lastSnapshotFile: null,
  lastMemberCount: 0,
  lastDriveBackupAt: null,
  lastDriveBackupDate: null,
  lastDriveTitle: null,
  lastDriveFileId: null,
  lastDriveViewUrl: null,
  lastDriveDeletedCount: 0,
  lastDriveError: null,
  updatedAt: new Date().toISOString(),
  updatedBy: "system",
};

let currentConfig: BackupScheduleConfig = loadConfig();
let activeCronTask: ScheduledTask | null = null;
let catchupIntervalHandle: NodeJS.Timeout | null = null;
let scheduledBackupInFlight = false;

function ensureDirs() {
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(autoBackupsDir)) fs.mkdirSync(autoBackupsDir, { recursive: true });
}

function loadConfig(): BackupScheduleConfig {
  try {
    ensureDirs();
    if (fs.existsSync(scheduleConfigPath)) {
      const parsed = JSON.parse(fs.readFileSync(scheduleConfigPath, "utf-8"));
      if (parsed && typeof parsed === "object") {
        // Automatically migrate untouched legacy default (10 snapshots) to the requested 5-day retention policy
        const isLegacySystemDefault =
          parsed.updatedBy === "system" &&
          Number(parsed.retentionCount) === 10 &&
          parsed.retentionDays === undefined;
        const resolvedRetention = isLegacySystemDefault
          ? DEFAULT_BACKUP_RETENTION_DAYS
          : Math.max(1, Math.min(30, Number(parsed.retentionDays ?? parsed.retentionCount) || DEFAULT_BACKUP_RETENTION_DAYS));

        return {
          ...DEFAULT_CONFIG,
          ...parsed,
          enabled: parsed.enabled !== false,
          driveBackupEnabled: parsed.driveBackupEnabled !== false,
          frequency: parsed.frequency === "weekly" ? "weekly" : "daily",
          retentionCount: resolvedRetention,
          retentionDays: resolvedRetention,
        };
      }
    }
  } catch (e) {}
  return { ...DEFAULT_CONFIG };
}

function saveConfig() {
  try {
    ensureDirs();
    fs.writeFileSync(scheduleConfigPath, JSON.stringify(currentConfig, null, 2), "utf-8");
  } catch (e) {}
}

function pruneOldSnapshots(maxKeep: number, retentionDays: number) {
  try {
    ensureDirs();
    const cutoffMs = Date.now() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
    const files = fs
      .readdirSync(autoBackupsDir)
      .filter((f) => /^siaramaina_auto_backup_.*\.json$/i.test(f))
      .map((f) => {
        const full = path.join(autoBackupsDir, f);
        const stat = fs.statSync(full);
        return { f, full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    files.forEach((file, idx) => {
      // Keep newest snapshot always; delete anything beyond maxKeep OR older than retentionDays
      if (idx > 0 && (idx >= maxKeep || file.mtimeMs < cutoffMs)) {
        try {
          fs.unlinkSync(file.full);
        } catch (e) {}
      }
    });
  } catch (e) {}
}

export async function runAutoBackupNow(trigger: string = "scheduled"): Promise<{
  success: boolean;
  filename: string;
  memberCount: number;
  sizeBytes: number;
  createdAt: string;
  driveBackup?: {
    saved: boolean;
    title: string;
    fileId: string;
    viewUrl: string;
    deletedOldBackupsCount: number;
    retentionDays: number;
    error: string | null;
  };
}> {
  if (scheduledBackupInFlight && (trigger === "scheduled" || trigger === "startup-catchup")) {
    return {
      success: true,
      filename: currentConfig.lastSnapshotFile || "",
      memberCount: currentConfig.lastMemberCount || 0,
      sizeBytes: 0,
      createdAt: currentConfig.lastRunAt || new Date().toISOString(),
    };
  }

  scheduledBackupInFlight = true;
  try {
    ensureDirs();
    const members = await dbEngine.getMembers(false);
    const now = new Date();
    const utcDay = now.toISOString().slice(0, 10);
    const stamp = now
      .toISOString()
      .replace(/[:.]/g, "-")
      .replace("T", "_")
      .slice(0, 19);
    const filename = `siaramaina_auto_backup_${stamp}.json`;
    const targetPath = path.join(autoBackupsDir, filename);

    const payload = {
      schemaVersion: "siaramaina-backup-v2",
      createdAt: now.toISOString(),
      trigger,
      memberCount: members.length,
      members,
    };

    const jsonStr = JSON.stringify(payload, null, 2);
    fs.writeFileSync(targetPath, jsonStr, "utf-8");
    const keepDays = Math.max(1, Number(currentConfig.retentionDays || currentConfig.retentionCount) || DEFAULT_BACKUP_RETENTION_DAYS);
    pruneOldSnapshots(keepDays, keepDays);

    currentConfig.lastRunAt = now.toISOString();
    currentConfig.lastSnapshotFile = filename;
    currentConfig.lastMemberCount = members.length;

    let driveBackupResult: {
      saved: boolean;
      title: string;
      fileId: string;
      viewUrl: string;
      deletedOldBackupsCount: number;
      retentionDays: number;
      error: string | null;
    } | undefined;

    // Also save full Google Sheets copy to Google Drive and auto-delete Drive copies older than retentionDays (5 days)
    if (currentConfig.driveBackupEnabled !== false) {
      try {
        const isAutomated = trigger === "scheduled" || trigger === "startup-catchup";
        const driveRes = await createGoogleSheetDriveBackup({
          actorEmail: isAutomated ? "system-scheduler" : trigger,
          trigger,
          dailyBackup: isAutomated,
          retentionDays: keepDays,
        });
        driveBackupResult = {
          saved: Boolean(driveRes?.sheetSaved),
          title: String(driveRes?.title || ""),
          fileId: String(driveRes?.driveFileId || ""),
          viewUrl: String(driveRes?.driveViewUrl || ""),
          deletedOldBackupsCount: Number(driveRes?.deletedOldBackupsCount || 0) || 0,
          retentionDays: keepDays,
          error: driveRes?.driveError || null,
        };
        if (driveRes?.sheetSaved) {
          currentConfig.lastDriveBackupAt = driveRes.createdAt || now.toISOString();
          currentConfig.lastDriveBackupDate = utcDay;
          currentConfig.lastDriveTitle = driveRes.title || null;
          currentConfig.lastDriveFileId = driveRes.driveFileId || null;
          currentConfig.lastDriveViewUrl = driveRes.driveViewUrl || null;
          currentConfig.lastDriveDeletedCount = Number(driveRes.deletedOldBackupsCount || 0) || 0;
          currentConfig.lastDriveError = null;
        } else {
          currentConfig.lastDriveError = driveRes?.driveError || "Google Drive backup did not complete.";
        }
      } catch (driveErr: any) {
        const errMsg = driveErr?.message || String(driveErr);
        currentConfig.lastDriveError = errMsg;
        driveBackupResult = {
          saved: false,
          title: "",
          fileId: "",
          viewUrl: "",
          deletedOldBackupsCount: 0,
          retentionDays: keepDays,
          error: errMsg,
        };
      }
    }

    saveConfig();

    await dbEngine.addAuditLog({
      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      eventType: "AUTO_BACKUP_SNAPSHOT",
      action: "AUTO_BACKUP_SNAPSHOT",
      actorEmail: trigger === "scheduled" || trigger === "startup-catchup" ? "system-scheduler" : trigger,
      targetId: "BACKUP",
      targetName: filename,
      details: `Created automated snapshot ${filename} (${members.length} active members; keep last ${keepDays} days)${
        driveBackupResult?.saved
          ? ` + Google Drive full Sheet backup "${driveBackupResult.title}"` +
            (driveBackupResult.deletedOldBackupsCount > 0
              ? ` (deleted ${driveBackupResult.deletedOldBackupsCount} Drive copy >${keepDays} days old)`
              : "")
          : ""
      }.`,
      timestamp: now.toISOString(),
    });

    return {
      success: true,
      filename,
      memberCount: members.length,
      sizeBytes: Buffer.byteLength(jsonStr, "utf-8"),
      createdAt: now.toISOString(),
      driveBackup: driveBackupResult,
    };
  } finally {
    scheduledBackupInFlight = false;
  }
}

function shouldRunCatchupBackupNow(): boolean {
  if (!currentConfig.enabled || currentConfig.driveBackupEnabled === false) return false;
  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);

  if (currentConfig.frequency === "weekly") {
    if (!currentConfig.lastDriveBackupAt) return true;
    const elapsedMs = now.getTime() - Date.parse(currentConfig.lastDriveBackupAt);
    return !Number.isFinite(elapsedMs) || elapsedMs >= 7 * 24 * 60 * 60 * 1000;
  }

  // Daily mode: ensure at least 1 Google Drive full-Sheet backup is saved for the current UTC day
  if (currentConfig.lastDriveBackupDate === todayUtc && currentConfig.lastDriveFileId) {
    return false;
  }
  return true;
}

function rescheduleCron() {
  if (activeCronTask) {
    try {
      activeCronTask.stop();
    } catch (e) {}
    activeCronTask = null;
  }
  if (catchupIntervalHandle) {
    clearInterval(catchupIntervalHandle);
    catchupIntervalHandle = null;
  }
  if (!currentConfig.enabled) return;

  // Daily at 02:30 UTC, or Weekly on Sunday at 02:30 UTC
  const expression = currentConfig.frequency === "weekly" ? "30 2 * * 0" : "30 2 * * *";
  activeCronTask = cron.schedule(expression, () => {
    runAutoBackupNow("scheduled").catch((err) => {
      console.warn("[BackupScheduler] Scheduled backup failed:", err?.message || err);
    });
  });

  // Periodic catch-up every 6 hours so Cloud Run / container restarts never miss a daily Drive backup
  catchupIntervalHandle = setInterval(() => {
    if (shouldRunCatchupBackupNow()) {
      runAutoBackupNow("startup-catchup").catch((err) => {
        console.warn("[BackupScheduler] Catch-up daily Drive backup notice:", err?.message || err);
      });
    }
  }, 6 * 60 * 60 * 1000);
  if (typeof catchupIntervalHandle.unref === "function") {
    catchupIntervalHandle.unref();
  }
}

export function initBackupScheduler() {
  ensureDirs();
  saveConfig();
  rescheduleCron();

  // Wait 25s after server boot (letting initial sheet sync settle) then run today's daily Drive backup if not yet done today
  const startupTimer = setTimeout(() => {
    if (shouldRunCatchupBackupNow()) {
      runAutoBackupNow("startup-catchup").catch((err) => {
        console.warn("[BackupScheduler] Startup catch-up Drive backup notice:", err?.message || err);
      });
    }
  }, 25_000);
  if (typeof startupTimer.unref === "function") {
    startupTimer.unref();
  }
}

export function getBackupSchedule(): BackupScheduleConfig {
  return { ...currentConfig };
}

export function updateBackupSchedule(
  partial: {
    enabled?: boolean;
    driveBackupEnabled?: boolean;
    frequency?: string;
    retentionCount?: number;
    retentionDays?: number;
  },
  actorEmail: string = "admin"
): BackupScheduleConfig {
  if (typeof partial.enabled === "boolean") {
    currentConfig.enabled = partial.enabled;
  }
  if (typeof partial.driveBackupEnabled === "boolean") {
    currentConfig.driveBackupEnabled = partial.driveBackupEnabled;
  }
  if (partial.frequency === "daily" || partial.frequency === "weekly") {
    currentConfig.frequency = partial.frequency;
  }
  const rawRetention = partial.retentionDays ?? partial.retentionCount;
  if (typeof rawRetention === "number" && Number.isFinite(rawRetention)) {
    const clamped = Math.max(1, Math.min(30, Math.round(rawRetention)));
    currentConfig.retentionCount = clamped;
    currentConfig.retentionDays = clamped;
  }
  currentConfig.updatedAt = new Date().toISOString();
  currentConfig.updatedBy = actorEmail || "admin";
  saveConfig();
  pruneOldSnapshots(currentConfig.retentionCount, currentConfig.retentionDays);
  rescheduleCron();
  return getBackupSchedule();
}

export function listAutoBackups(): AutoBackupFileMeta[] {
  try {
    ensureDirs();
    return fs
      .readdirSync(autoBackupsDir)
      .filter((f) => /^siaramaina_auto_backup_[a-zA-Z0-9._-]+\.json$/i.test(f))
      .map((filename) => {
        const full = path.join(autoBackupsDir, filename);
        const stat = fs.statSync(full);
        let memberCount: number | null = null;
        try {
          const head = fs.readFileSync(full, "utf-8").slice(0, 400);
          const m = head.match(/"memberCount"\s*:\s*(\d+)/);
          if (m) memberCount = Number(m[1]);
        } catch (e) {}
        return {
          filename,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString(),
          memberCount,
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (e) {
    return [];
  }
}

export function resolveAutoBackupFile(rawFilename: string): string | null {
  const safeName = path.basename(String(rawFilename || "").trim());
  if (!safeName || !/^siaramaina_auto_backup_[a-zA-Z0-9._-]+\.json$/i.test(safeName)) {
    return null;
  }
  const resolved = path.resolve(autoBackupsDir, safeName);
  if (!resolved.startsWith(autoBackupsDir + path.sep)) {
    return null;
  }
  if (!fs.existsSync(resolved)) {
    return null;
  }
  return resolved;
}
