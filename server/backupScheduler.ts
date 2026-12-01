import fs from "fs";
import path from "path";
import cron, { ScheduledTask } from "node-cron";
import { dbEngine } from "./db";

export type BackupFrequency = "daily" | "weekly";

export interface BackupScheduleConfig {
  enabled: boolean;
  frequency: BackupFrequency;
  retentionCount: number;
  lastRunAt: string | null;
  lastSnapshotFile: string | null;
  lastMemberCount: number;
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
  frequency: "daily",
  retentionCount: 10,
  lastRunAt: null,
  lastSnapshotFile: null,
  lastMemberCount: 0,
  updatedAt: new Date().toISOString(),
  updatedBy: "system",
};

let currentConfig: BackupScheduleConfig = loadConfig();
let activeCronTask: ScheduledTask | null = null;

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
        return {
          ...DEFAULT_CONFIG,
          ...parsed,
          enabled: parsed.enabled !== false,
          frequency: parsed.frequency === "weekly" ? "weekly" : "daily",
          retentionCount: Math.max(3, Math.min(30, Number(parsed.retentionCount) || 10)),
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

function pruneOldSnapshots(maxKeep: number) {
  try {
    ensureDirs();
    const files = fs
      .readdirSync(autoBackupsDir)
      .filter((f) => /^siaramaina_auto_backup_.*\.json$/i.test(f))
      .map((f) => {
        const full = path.join(autoBackupsDir, f);
        const stat = fs.statSync(full);
        return { f, full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (files.length > maxKeep) {
      for (const stale of files.slice(maxKeep)) {
        try {
          fs.unlinkSync(stale.full);
        } catch (e) {}
      }
    }
  } catch (e) {}
}

export async function runAutoBackupNow(trigger: string = "scheduled"): Promise<{
  success: boolean;
  filename: string;
  memberCount: number;
  sizeBytes: number;
  createdAt: string;
}> {
  ensureDirs();
  const members = await dbEngine.getMembers(false);
  const now = new Date();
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
  pruneOldSnapshots(currentConfig.retentionCount);

  currentConfig.lastRunAt = now.toISOString();
  currentConfig.lastSnapshotFile = filename;
  currentConfig.lastMemberCount = members.length;
  saveConfig();

  await dbEngine.addAuditLog({
    id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    eventType: "AUTO_BACKUP_SNAPSHOT",
    action: "AUTO_BACKUP_SNAPSHOT",
    actorEmail: trigger === "scheduled" ? "system-scheduler" : trigger,
    targetId: "BACKUP",
    targetName: filename,
    details: `Created automated local snapshot ${filename} (${members.length} active members).`,
    timestamp: now.toISOString(),
  });

  return {
    success: true,
    filename,
    memberCount: members.length,
    sizeBytes: Buffer.byteLength(jsonStr, "utf-8"),
    createdAt: now.toISOString(),
  };
}

function rescheduleCron() {
  if (activeCronTask) {
    try {
      activeCronTask.stop();
    } catch (e) {}
    activeCronTask = null;
  }
  if (!currentConfig.enabled) return;

  // Daily at 02:30 UTC, or Weekly on Sunday at 02:30 UTC
  const expression = currentConfig.frequency === "weekly" ? "30 2 * * 0" : "30 2 * * *";
  activeCronTask = cron.schedule(expression, () => {
    runAutoBackupNow("scheduled").catch((err) => {
      console.warn("[BackupScheduler] Scheduled backup failed:", err?.message || err);
    });
  });
}

export function initBackupScheduler() {
  ensureDirs();
  saveConfig();
  rescheduleCron();
}

export function getBackupSchedule(): BackupScheduleConfig {
  return { ...currentConfig };
}

export function updateBackupSchedule(
  partial: { enabled?: boolean; frequency?: string; retentionCount?: number },
  actorEmail: string = "admin"
): BackupScheduleConfig {
  if (typeof partial.enabled === "boolean") {
    currentConfig.enabled = partial.enabled;
  }
  if (partial.frequency === "daily" || partial.frequency === "weekly") {
    currentConfig.frequency = partial.frequency;
  }
  if (typeof partial.retentionCount === "number" && Number.isFinite(partial.retentionCount)) {
    currentConfig.retentionCount = Math.max(3, Math.min(30, Math.round(partial.retentionCount)));
  }
  currentConfig.updatedAt = new Date().toISOString();
  currentConfig.updatedBy = actorEmail || "admin";
  saveConfig();
  pruneOldSnapshots(currentConfig.retentionCount);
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
