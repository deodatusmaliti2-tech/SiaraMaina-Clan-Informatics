import express, { Request, Response } from "express";
import crypto from "crypto";
import dns from "dns";
import net from "net";
import path from "path";
import fs from "fs";
import { execSync } from "child_process";
import { dbEngine, ClanMemberRecord, firebaseAppletConfig, markDeletionConfirmedOnSheet, getDeletedRegistry, computeBranchesDataHash } from "./db";
import { runWithFirebaseToken, getRequestFirebaseIdToken } from "./firestoreRest";
import { syncManager, sanitizeMemberForViewer } from "./sync";
import {
  firebaseAuthSignIn,
  firebaseAuthSignUp,
  firebaseAuthPasswordReset,
  authenticateRequest,
  createSessionToken,
  requireAuth,
  requireApprovedUser,
  requireAdmin,
  requireEditorOrAdmin,
} from "./auth";
import { metricsEngine } from "./metrics";
import { serverSyncSheetToApp, ensureInitialSheetSync, ensureFreshSheetSync, markRemoteClientActivity, resetSheetSyncSignature, reconcileSheetsOnResume } from "./sheets";
import {
  getPublicSyncMode,
  getSyncModeState,
  setSyncMode,
  isFirestoreEnabled,
  isSheetsEnabled,
  isAuthoritativeSheetReady,
  addMembersToAuthoritativeSheetSnapshot,
  removeIdsFromAuthoritativeSheetSnapshot,
  recordSheetSeenMembers,
  removeIdsFromSheetSeen,
  getSheetSeenIdentList,
} from "./syncMode";
import {
  DEFAULT_SHEETS_WEB_APP_URL as QUEUE_DEFAULT_SHEETS_URL,
  normalizeTargetUrl,
  formatMemberForSheets,
  runSerializedGoogleSheetsTask,
  postToGoogleSheetsWithRetry,
  syncMemberToGoogleSheets,
  syncMemberToGoogleSheetsImmediate,
  syncDeletionToGoogleSheets,
  executeDirectSheetsDelete,
} from "./sheetsQueue";
import { analyzeClanDataHealth, repairClanDataHealth } from "./dataHealth";
import {
  getBackupSchedule,
  updateBackupSchedule,
  listAutoBackups,
  runAutoBackupNow,
  resolveAutoBackupFile,
} from "./backupScheduler";

export const spreadsheetConfigFile = path.resolve(process.cwd(), "data/spreadsheet_config.json");
export const DEFAULT_SHEETS_WEB_APP_URL = QUEUE_DEFAULT_SHEETS_URL;

export const apiRouter = express.Router();

// Automatically mirror genuinely newer Cloud Firestore edits from other hosts back into Google Sheets
dbEngine.setOnNewerFirestoreRecordsCb((newerRecs) => {
  if (!Array.isArray(newerRecs) || newerRecs.length === 0) return;
  addMembersToAuthoritativeSheetSnapshot(newerRecs);
  resetSheetSyncSignature();
  syncMemberToGoogleSheetsImmediate(newerRecs)
    .then((res) => {
      if (res.ok && !res.deferred) {
        recordSheetSeenMembers(newerRecs);
      }
    })
    .catch(() => {});
});

function isPrivilegedStaffUser(user: any): boolean {
  if (!user || typeof user !== "object") return false;
  const email = String(user.email || "").toLowerCase().trim();
  if (email === "deodatusmaliti2@gmail.com") return true;
  if (user.active === false) return false;
  const role = String(user.role || "viewer").toLowerCase().trim();
  return role === "admin" || role === "editor";
}

let inFlightAutoFirestoreReconcile: Promise<any> | null = null;
let lastAutoFirestoreReconcileAt = 0;

function scheduleAutoFirestoreReconcile(caller: any) {
  if (!isFirestoreEnabled() || !isPrivilegedStaffUser(caller)) return;
  const idToken = getRequestFirebaseIdToken();
  if (!idToken) return;
  const modeState = getSyncModeState();
  const hasPending =
    modeState.pendingReconcileToFirestore ||
    modeState.pendingFirestoreMemberIds.length > 0 ||
    modeState.pendingFirestoreDeletedIds.length > 0;
  if (!hasPending) return;
  if (inFlightAutoFirestoreReconcile || (Date.now() - lastAutoFirestoreReconcileAt) < 15000) return;

  lastAutoFirestoreReconcileAt = Date.now();
  inFlightAutoFirestoreReconcile = runWithFirebaseToken(idToken, () =>
    dbEngine.reconcileActiveMembersToFirestore()
  )
    .catch(() => {})
    .finally(() => {
      inFlightAutoFirestoreReconcile = null;
    });
}

// 0. Propagate Firebase ID token (3-part JWT) into AsyncLocalStorage for authenticated Firestore REST calls
apiRouter.use((req: Request, _res: Response, next) => {
  const explicitFbHeader = req.headers["x-firebase-id-token"];
  const explicitFbToken = Array.isArray(explicitFbHeader) ? explicitFbHeader[0] : explicitFbHeader;
  if (explicitFbToken && explicitFbToken.trim().split(".").length === 3) {
    return runWithFirebaseToken(explicitFbToken.trim(), () => next());
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token && token.split(".").length === 3) {
      return runWithFirebaseToken(token, () => next());
    }
  }
  next();
});

// 1. Telemetry middleware
apiRouter.use((req: Request, res: Response, next) => {
  const start = Date.now();
  const bytesIn = req.headers["content-length"] ? parseInt(req.headers["content-length"] as string, 10) : 0;
  metricsEngine.recordRequest(req.method, bytesIn);

  res.on("finish", () => {
    const duration = Date.now() - start;
    metricsEngine.recordResponse(res.statusCode, duration, 256);
  });
  next();
});

// 2. Health & Readiness Endpoints (Firestore Single Source of Truth)
apiRouter.get(["/readiness", "/health"], async (req: Request, res: Response) => {
  try {
    const caller = await authenticateRequest(req).catch(() => null);
    const stats = await dbEngine.getStats();
    if (!isPrivilegedStaffUser(caller)) {
      return res.json({
        ready: true,
        status: "healthy",
        stats: { totalRecords: stats.totalRecords },
        timestamp: new Date().toISOString(),
      });
    }
    res.json({
      ready: true,
      status: "healthy",
      engine: "Cloud Firestore Enterprise Database Engine",
      stats,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(503).json({ ready: false, error: err.message });
  }
});

apiRouter.post("/visitor", (req: Request, res: Response) => {
  res.json({ success: true, recorded: true });
});

function computeMembersDataHash(activeMembers: any[], includePrivateFields: boolean): string {
  const sortedCanonical = (Array.isArray(activeMembers) ? activeMembers : [])
    .map((m: any) =>
      [
        m?.id || m?.recordId || "",
        m?.firstName || "",
        m?.middleName || "",
        m?.lastName || "",
        m?.clanMemberNumber || "",
        m?.branchType || "",
        m?.sex || "",
        m?.honorific || "",
        m?.dob || "",
        m?.birthPeriod || "",
        m?.placeOfBirth || m?.pob || "",
        m?.dod || "",
        m?.deceased ? "1" : "0",
        m?.deathAge || "",
        m?.causeOfDeath || "",
        m?.occupation || "",
        m?.organization || m?.employer || "",
        m?.location || m?.residence || "",
        m?.education || "",
        m?.course || m?.courseOfStudy || "",
        m?.employment || m?.employmentStatus || "",
        m?.maritalStatus || "",
        m?.religion || "",
        m?.denomination || "",
        includePrivateFields ? (m?.phone || "") : "",
        includePrivateFields ? (m?.whatsapp || "") : "",
        includePrivateFields ? (m?.email || "") : "",
        m?.fatherId || "",
        m?.motherId || "",
        m?.spouseId || "",
        Array.isArray(m?.siblingIds) ? m.siblingIds.slice().sort().join(",") : "",
        m?.narrative || "",
        m?.photo || m?.storedPhoto || m?.photoUrl || "",
      ].join("|")
    )
    .sort()
    .join("\n");
  return crypto.createHash("sha1").update(sortedCanonical).digest("hex").slice(0, 16);
}

async function runResumeReconciliation(opts: {
  firestoreResumed?: boolean;
  sheetsResumed?: boolean;
}): Promise<{ firestore?: any; sheets?: any }> {
  const reconciliation: { firestore?: any; sheets?: any } = {};
  const fsResumed = Boolean(opts.firestoreResumed);
  const shResumed = Boolean(opts.sheetsResumed);
  if (!fsResumed && !shResumed) return reconciliation;

  // 1. If Sheets resumed: pull latest Firestore state, push all pending/Firestore/local edits & deletes UP to Sheets,
  //    then pull any edits made directly in Sheets, and mirror those back to Firestore if Firestore is enabled.
  if (shResumed) {
    reconciliation.sheets = await reconcileSheetsOnResume();
    if (isFirestoreEnabled() && !fsResumed) {
      reconciliation.firestore = await dbEngine.reconcileActiveMembersToFirestore({ fullDiff: true });
    }
  }

  // 2. If Firestore resumed: pull any fresh Sheets edits first (if Sheets is active),
  //    then run full-diff bidirectional reconciliation with Firestore (which also forwards newer Firestore docs to Sheets).
  if (fsResumed) {
    if (isSheetsEnabled() && !shResumed) {
      await serverSyncSheetToApp({ force: true, skipAutoPurge: true }).catch(() => {});
    }
    reconciliation.firestore = await dbEngine.reconcileActiveMembersToFirestore({ fullDiff: true });
  }

  // 3. Always notify ALL connected remote browsers (including GitHub Pages) to flush local queues & pull unified state
  const activeNow = await dbEngine.getMembers(false).catch(() => []);
  const resumedTarget = fsResumed && shResumed ? "both" : (fsResumed ? "firestore" : "sheets");
  const nowIso = new Date().toISOString();
  syncManager.broadcast("doc_change", {
    action: "RECONCILE_RESUMED",
    collection: "members",
    resumedTarget,
    forceSync: true,
    count: activeNow.length,
    timestamp: nowIso,
  });
  syncManager.broadcast("sync_pulse", {
    action: "DB_RESUMED_RECONCILE",
    resumedTarget,
    count: activeNow.length,
    timestamp: nowIso,
  });

  return reconciliation;
}

apiRouter.get(["/db/handshake", "/db/pulse"], async (req: Request, res: Response) => {
  try {
    markRemoteClientActivity();
    const remoteModeCheck = await dbEngine.pullSyncModeFromFirestoreIfStale().catch(() => ({ changed: false, firestoreResumed: false, sheetsResumed: false, syncMode: getPublicSyncMode() }));
    if (remoteModeCheck.changed) {
      syncManager.broadcast("sync_mode_changed", {
        ...remoteModeCheck.syncMode,
        timestamp: new Date().toISOString(),
      });
      if (remoteModeCheck.firestoreResumed || remoteModeCheck.sheetsResumed) {
        const tok = getRequestFirebaseIdToken();
        const runTask = () => runResumeReconciliation({
          firestoreResumed: remoteModeCheck.firestoreResumed,
          sheetsResumed: remoteModeCheck.sheetsResumed,
        }).catch(() => {});
        if (tok) runWithFirebaseToken(tok, runTask);
        else runTask();
      }
    }
    if (isSheetsEnabled()) {
      await ensureFreshSheetSync(isAuthoritativeSheetReady() ? 5500 : 8500, 1500);
    }
    const [caller, activeMembers, activeBranches] = await Promise.all([
      authenticateRequest(req).catch(() => null),
      dbEngine.getMembers(false),
      dbEngine.getBranches().catch(() => []),
    ]);
    scheduleAutoFirestoreReconcile(caller);
    const isStaff = isPrivilegedStaffUser(caller);
    const dataHash = computeMembersDataHash(activeMembers, isStaff);
    const branchesHash = computeBranchesDataHash(activeBranches);
    const syncMode = getPublicSyncMode();
    const authoritativeSheetSync = isSheetsEnabled() && isAuthoritativeSheetReady();

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    if (!isStaff) {
      return res.json({
        success: true,
        count: activeMembers.length,
        dataHash,
        version: dataHash,
        branchesCount: activeBranches.length,
        branchesHash,
        syncMode,
        authoritativeSheetSync,
        handshakeTime: new Date().toISOString(),
        timestamp: new Date().toISOString(),
      });
    }
    const stats = await dbEngine.getStats();
    res.json({
      success: true,
      database: "Cloud Firestore Enterprise (Verified Native Project)",
      engine: "Firestore NoSQL Persistent Database",
      projectId: firebaseAppletConfig.projectId,
      databaseId: firebaseAppletConfig.firestoreDatabaseId,
      count: activeMembers.length,
      dataHash,
      version: dataHash,
      branchesCount: activeBranches.length,
      branchesHash,
      syncMode,
      authoritativeSheetSync,
      recycleBinCount: stats.recycleBinCount,
      totalUsers: stats.totalUsers,
      approvedUsers: stats.approvedUsers,
      clientsConnected: syncManager.getActiveClientCount(),
      handshakeTime: new Date().toISOString(),
      timestamp: new Date().toISOString(),
      message: "Handshake verified. Dual-database coordinator active.",
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Unified Dual-Database Operating Mode Endpoints (Firestore DB & Google Sheets DB)
apiRouter.get("/sync/mode", async (req: Request, res: Response) => {
  const remoteModeCheck = await dbEngine.pullSyncModeFromFirestoreIfStale().catch(() => ({ changed: false, firestoreResumed: false, sheetsResumed: false, syncMode: getPublicSyncMode() }));
  if (remoteModeCheck.changed) {
    syncManager.broadcast("sync_mode_changed", {
      ...remoteModeCheck.syncMode,
      timestamp: new Date().toISOString(),
    });
    if (remoteModeCheck.firestoreResumed || remoteModeCheck.sheetsResumed) {
      const tok = getRequestFirebaseIdToken();
      const runTask = () => runResumeReconciliation({
        firestoreResumed: remoteModeCheck.firestoreResumed,
        sheetsResumed: remoteModeCheck.sheetsResumed,
      }).catch(() => {});
      if (tok) runWithFirebaseToken(tok, runTask);
      else runTask();
    }
  }
  const caller = await authenticateRequest(req).catch(() => null);
  const isStaff = isPrivilegedStaffUser(caller);
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.json({
    success: true,
    ...getPublicSyncMode(),
    ...(isStaff ? { clientsConnected: syncManager.getActiveClientCount() } : {}),
  });
});

apiRouter.post("/sync/mode", requireAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const body = req.body || {};
    const partial: { firestoreEnabled?: boolean; sheetsEnabled?: boolean } = {};
    if (typeof body.firestoreEnabled === "boolean") partial.firestoreEnabled = body.firestoreEnabled;
    if (typeof body.sheetsEnabled === "boolean") partial.sheetsEnabled = body.sheetsEnabled;

    if (partial.firestoreEnabled === undefined && partial.sheetsEnabled === undefined) {
      return res.status(400).json({
        success: false,
        error: "Provide firestoreEnabled and/or sheetsEnabled boolean values.",
      });
    }

    const transition = setSyncMode(partial, user?.email || "admin");
    const currentMode = getPublicSyncMode();

    // Persist global sync mode to Cloud Firestore so ALL Cloud Run instances & static browsers stay synchronized
    await dbEngine.saveSyncModeToFirestore({
      firestoreEnabled: currentMode.firestoreEnabled,
      sheetsEnabled: currentMode.sheetsEnabled,
      modeLabel: currentMode.modeLabel,
      updatedAt: currentMode.updatedAt,
      updatedBy: user?.email || "admin",
    }).catch(() => {});

    // Immediately broadcast mode change to ALL connected remote browsers
    syncManager.broadcast("sync_mode_changed", {
      ...currentMode,
      timestamp: new Date().toISOString(),
    });

    // Lossless bidirectional catch-up reconciliation between DBs & all remote browsers whenever a paused DB resumes
    const reconciliation = await runResumeReconciliation({
      firestoreResumed: transition.firestoreResumed,
      sheetsResumed: transition.sheetsResumed,
    });

    res.json({
      success: true,
      syncMode: getPublicSyncMode(),
      firestoreResumed: transition.firestoreResumed,
      sheetsResumed: transition.sheetsResumed,
      reconciliation,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || String(err) });
  }
});

// 3. Real-Time SSE Stream Endpoint
apiRouter.get("/sync/stream", (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  const clientId = "client-" + crypto.randomUUID().slice(0, 8);
  const userAgent = req.headers["user-agent"] || "";
  const ip = (req.headers["x-forwarded-for"] as string) || req.socket.remoteAddress || "127.0.0.1";

  syncManager.registerClient(clientId, res, userAgent, ip);

  req.on("close", () => {
    syncManager.removeClient(clientId);
  });
});

// 4. Firebase Authentication Endpoints
apiRouter.post("/auth/login", async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ success: false, error: "Email and password are required." });
    }
    const result = await firebaseAuthSignIn(email, password);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(401).json({ success: false, error: err.message });
  }
});

apiRouter.post("/auth/register", async (req: Request, res: Response) => {
  try {
    const { email, password, displayName, branch } = req.body;
    if (!email || !password) {
      return res.status(400).json({ success: false, error: "Email and password are required." });
    }
    const result = await firebaseAuthSignUp(email, password, displayName, branch);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

apiRouter.post("/auth/register-notify", requireAuth, async (req: Request, res: Response) => {
  try {
    const authedUser = (req as any).user;
    const { displayName, branch } = req.body || {};
    const cleanEmail = String(authedUser?.email || "").toLowerCase().trim();
    if (!cleanEmail) {
      return res.status(400).json({ success: false, error: "Authenticated email is required." });
    }
    const isOwner = cleanEmail === "deodatusmaliti2@gmail.com";
    const userUid = String(authedUser?.uid || ("user-" + crypto.createHash("md5").update(cleanEmail).digest("hex").slice(0, 12)));
    const name = (typeof displayName === "string" && displayName.trim()) ? displayName.trim() : (authedUser?.displayName || cleanEmail.split("@")[0]);

    let profile = await dbEngine.getUser(userUid);
    if (!profile) {
      const allUsers = await dbEngine.getUsers();
      profile = allUsers.find(u => u.email && u.email.toLowerCase().trim() === cleanEmail) || null;
      if (profile && profile.uid !== userUid) {
        const oldUid = profile.uid;
        profile.uid = userUid;
        if (oldUid.startsWith("user-")) {
          await dbEngine.deleteUser(oldUid, "system");
        }
      }
    }

    if (!profile) {
      profile = {
        uid: userUid,
        email: cleanEmail,
        displayName: name,
        role: isOwner ? "admin" : "viewer",
        branch: branch || "general",
        approved: isOwner,
        active: true,
        pendingRoleAssignment: !isOwner,
        registeredRemotely: true,
        createdAt: new Date().toISOString(),
        lastLoginAt: new Date().toISOString(),
      };
      await dbEngine.upsertUser(profile);
    } else {
      profile.lastLoginAt = new Date().toISOString();
      if (typeof displayName === "string" && displayName.trim()) profile.displayName = displayName.trim();
      if (typeof branch === "string" && branch.trim()) profile.branch = branch.trim();
      // Preserve existing admin-assigned role; never allow self-escalation
      if (isOwner) {
        profile.role = "admin";
        profile.approved = true;
      } else if (!["admin", "editor", "viewer"].includes(profile.role)) {
        profile.role = "viewer";
      }
      await dbEngine.upsertUser(profile);
    }

    syncManager.broadcast("new_user_registered", {
      action: "USER_REGISTERED",
      timestamp: new Date().toISOString(),
    });

    res.json({ success: true, user: profile });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post("/auth/password-reset", async (req: Request, res: Response) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ success: false, error: "Email address is required for password reset." });
    }
    await firebaseAuthPasswordReset(email);
    res.json({
      success: true,
      message: `Password reset email sent to ${email}. Please check your inbox.`,
    });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

apiRouter.get("/auth/session", async (req: Request, res: Response) => {
  try {
    const user = await authenticateRequest(req);
    if (user) {
      return res.json({ success: true, user, token: createSessionToken(user) });
    }
    // Remote visitors start without session; explicit login required for privileges
    res.json({ success: true, user: null, token: null });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.get("/auth/me", async (req: Request, res: Response) => {
  try {
    const user = await authenticateRequest(req);
    if (!user) {
      return res.status(401).json({ success: false, error: "Not authenticated" });
    }
    res.json({ success: true, user, token: createSessionToken(user) });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// User Management (Admin Only)
apiRouter.get("/auth/users", requireAdmin, async (req: Request, res: Response) => {
  try {
    const users = await dbEngine.getUsers();
    res.json({ success: true, count: users.length, users });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post("/auth/users/provision", requireAdmin, async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const email = (body.email || "").trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ success: false, error: "User email is required." });
    }

    const allUsers = await dbEngine.getUsers();
    const existing = allUsers.find(u => u && u.email && u.email.toLowerCase().trim() === email);

    const uid = existing ? existing.uid : (body.uid || body.id || ("user-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8)));
    const displayName = (body.displayName || body.name || (existing ? existing.displayName : "") || email.split("@")[0] || "Clan Member").trim();
    const role = (body.role === "admin" || body.role === "editor") ? body.role : "viewer";
    const approved = body.approved !== false;
    const active = body.active !== false;

    const profile = {
      ...(existing || {}),
      uid,
      email,
      displayName,
      role,
      approved,
      active,
      createdAt: (existing && existing.createdAt) || body.createdAt || new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
    };

    const saved = await dbEngine.upsertUser(profile);

    syncManager.broadcast("auth_change", {
      action: "USER_PROVISIONED",
      uid,
      role,
      approved,
      timestamp: new Date().toISOString(),
    });

    res.json({ success: true, user: saved, message: "User successfully provisioned and persisted to Firestore." });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.put("/auth/users/:uid/role", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { uid } = req.params;
    const { role, approved } = req.body;
    const adminUser = (req as any).user;

    const cleanRole = ["admin", "editor", "viewer"].includes(role) ? role : "viewer";
    const isApproved = approved !== undefined ? Boolean(approved) : true;

    const updated = await dbEngine.updateUserApprovalAndRole(uid, cleanRole, isApproved, adminUser.email);

    syncManager.broadcast("auth_change", {
      action: "PERMISSION_UPDATED",
      uid,
      role: cleanRole,
      approved: isApproved,
      timestamp: new Date().toISOString(),
    });

    res.json({ success: true, user: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.put("/auth/users/:uid/status", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { uid } = req.params;
    const active = req.body?.active !== false;
    const adminUser = (req as any).user;

    const updated = await dbEngine.updateUserStatus(uid, active, adminUser.email);

    syncManager.broadcast("auth_change", {
      action: "USER_STATUS_UPDATED",
      uid,
      active,
      timestamp: new Date().toISOString(),
    });

    res.json({ success: true, user: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.delete("/auth/users/:uid", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { uid } = req.params;
    const adminUser = (req as any).user;
    await dbEngine.deleteUser(uid, adminUser.email);

    syncManager.broadcast("auth_change", {
      action: "USER_DELETED",
      uid,
      timestamp: new Date().toISOString(),
    });

    res.json({ success: true, message: "User successfully deleted from Firestore and local store." });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});


// 5. Authoritative Member CRUD Endpoints (Protected by RBAC)

// GET /api/members - Fetch active members synchronized with Google Sheets & Cloud Firestore
// Personal contact fields (phone, whatsapp, email) and internal author metadata are redacted for Viewers & guests
apiRouter.get(["/members", "/db/records", "/db/members"], async (req: Request, res: Response) => {
  try {
    markRemoteClientActivity();
    const remoteModeCheck = await dbEngine.pullSyncModeFromFirestoreIfStale().catch(() => ({ changed: false, firestoreResumed: false, sheetsResumed: false, syncMode: getPublicSyncMode() }));
    if (remoteModeCheck.changed) {
      syncManager.broadcast("sync_mode_changed", {
        ...remoteModeCheck.syncMode,
        timestamp: new Date().toISOString(),
      });
      if (remoteModeCheck.firestoreResumed || remoteModeCheck.sheetsResumed) {
        await runResumeReconciliation({
          firestoreResumed: remoteModeCheck.firestoreResumed,
          sheetsResumed: remoteModeCheck.sheetsResumed,
        }).catch(() => {});
      }
    }
    const caller = await authenticateRequest(req).catch(() => null);
    const canViewPrivateFields = isPrivilegedStaffUser(caller);

    const skipSheetPoll = req.query.skipSheet === "1" || req.query.skipSheet === "true";
    if (!skipSheetPoll && (req.query.fresh === "1" || req.query.fresh === "true") && isSheetsEnabled()) {
      if (canViewPrivateFields) {
        await serverSyncSheetToApp({ force: true });
      } else {
        await ensureFreshSheetSync(11000, 1000);
      }
    } else if (!skipSheetPoll && isSheetsEnabled()) {
      await ensureFreshSheetSync(isAuthoritativeSheetReady() ? 6500 : 12000, 1500);
    }
    const [rawRecords, activeBranches] = await Promise.all([
      dbEngine.getMembers(false),
      dbEngine.getBranches().catch(() => []),
    ]);
    scheduleAutoFirestoreReconcile(caller);
    const dataHash = computeMembersDataHash(rawRecords, canViewPrivateFields);
    const branchesHash = computeBranchesDataHash(activeBranches);
    const etag = `"${canViewPrivateFields ? "staff" : "viewer"}-${dataHash}-${branchesHash}"`;
    const syncMode = getPublicSyncMode();
    const authoritativeSheetSync = isSheetsEnabled() && isAuthoritativeSheetReady();

    // Non-PII recent deleted member IDs (last 24h, IDs only) so remote browsers never resurrect Sheet-deleted members
    const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    const recentDeletedIds = getDeletedRegistry()
      .filter((d) => {
        if (!d || !d.id) return false;
        const ts = d.deletedAt ? Date.parse(d.deletedAt) : 0;
        return !ts || ts >= cutoffMs;
      })
      .map((d) => String(d.id).trim())
      .filter(Boolean)
      .slice(-200);

    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("ETag", etag);
    res.setHeader("X-Data-Hash", dataHash);
    res.setHeader("X-Branches-Hash", branchesHash);
    res.setHeader("X-Record-Count", String(rawRecords.length));

    if (req.headers["if-none-match"] === etag && req.query.fresh !== "1") {
      return res.status(304).end();
    }

    const records = canViewPrivateFields
      ? rawRecords
      : rawRecords.map((r) => sanitizeMemberForViewer(r));

    res.json({
      success: true,
      count: records.length,
      dataHash,
      branchesHash,
      branchesCount: activeBranches.length,
      branches: activeBranches,
      syncMode,
      authoritativeSheetSync,
      deletedIds: recentDeletedIds,
      sheetSeenIds: getSheetSeenIdentList(),
      redacted: !canViewPrivateFields,
      members: records,
      records: records,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Genealogy Branch Structure API (Ensures all remote browsers stay synced even when Firestore is paused or quota-limited)
apiRouter.get("/branches", async (req: Request, res: Response) => {
  try {
    markRemoteClientActivity();
    await authenticateRequest(req).catch(() => null);
    const branches = await dbEngine.getBranches();
    const branchesHash = computeBranchesDataHash(branches);
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("X-Branches-Hash", branchesHash);
    res.json({
      success: true,
      count: branches.length,
      branchesHash,
      branches,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Authenticated mirror endpoint: when any signed-in browser loads custom branches from Cloud Firestore,
// it mirrors them to the backend store so remote browsers & guests see accurate custom houses even if Firestore hits quota.
apiRouter.post("/branches/sync", requireAuth, async (req: Request, res: Response) => {
  try {
    const incoming = Array.isArray(req.body?.branches) ? req.body.branches : [];
    const result = await dbEngine.syncBranchesFromClient(incoming);
    if (result.changed) {
      syncManager.broadcast("branches_changed", {
        action: "BRANCHES_SYNCED",
        branchesHash: result.branchesHash,
        branches: result.branches,
        timestamp: new Date().toISOString(),
      });
    }
    res.json({
      success: true,
      changed: result.changed,
      count: result.branches.length,
      branchesHash: result.branchesHash,
      branches: result.branches,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post(["/branches", "/branches/:id"], requireAdmin, async (req: Request, res: Response) => {
  try {
    const caller = (req as any).user || {};
    const payload = { ...(req.body || {}) };
    if (req.params.id && !payload.id) payload.id = req.params.id;
    const saved = await dbEngine.saveBranch(payload, caller.email || "admin", caller.uid || "");
    if (!saved) {
      return res.status(400).json({ success: false, error: "Invalid genealogy branch payload." });
    }
    const branches = await dbEngine.getBranches();
    const branchesHash = computeBranchesDataHash(branches);
    syncManager.broadcast("branches_changed", {
      action: "BRANCH_SAVED",
      branchId: saved.id,
      branchesHash,
      branches,
      timestamp: new Date().toISOString(),
    });
    res.json({ success: true, branch: saved, branches, branchesHash });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.put("/branches/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const caller = (req as any).user || {};
    const payload = { ...(req.body || {}), id: req.params.id };
    const saved = await dbEngine.saveBranch(payload, caller.email || "admin", caller.uid || "");
    if (!saved) {
      return res.status(400).json({ success: false, error: "Invalid genealogy branch payload." });
    }
    const branches = await dbEngine.getBranches();
    const branchesHash = computeBranchesDataHash(branches);
    syncManager.broadcast("branches_changed", {
      action: "BRANCH_SAVED",
      branchId: saved.id,
      branchesHash,
      branches,
      timestamp: new Date().toISOString(),
    });
    res.json({ success: true, branch: saved, branches, branchesHash });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.delete("/branches/:id", requireAdmin, async (req: Request, res: Response) => {
  try {
    const caller = (req as any).user || {};
    const result = await dbEngine.deleteBranch(req.params.id, caller.email || "admin");
    if (!result.deleted) {
      return res.status(400).json({ success: false, error: "Branch could not be deleted (core branch or not found)." });
    }
    const branchesHash = computeBranchesDataHash(result.branches);
    syncManager.broadcast("branches_changed", {
      action: "BRANCH_DELETED",
      branchId: req.params.id,
      branchesHash,
      branches: result.branches,
      timestamp: new Date().toISOString(),
    });
    res.json({ success: true, branches: result.branches, branchesHash });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/members/:id - Fetch single member (Requires approved account; contacts redacted for Viewers)
apiRouter.get("/members/:id", requireApprovedUser, async (req: Request, res: Response) => {
  try {
    const rawMember = await dbEngine.getMember(req.params.id);
    if (!rawMember) {
      return res.status(404).json({ success: false, error: "Member not found" });
    }
    const caller = (req as any).user;
    const canViewPrivateFields = isPrivilegedStaffUser(caller);
    const member = canViewPrivateFields ? rawMember : sanitizeMemberForViewer(rawMember);
    res.json({ success: true, redacted: !canViewPrivateFields, member });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/members - Add new member (Requires Admin or Editor, Idempotent via X-Submission-Id)
apiRouter.post("/members", requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const submissionId = (req.headers["x-submission-id"] as string) || req.body.submissionId;

    if (!req.body.firstName && !req.body.lastName) {
      return res.status(400).json({ success: false, error: "Member firstName or lastName is required." });
    }

    // Prevent editors from overwriting an existing member created by someone else via POST
    const requestedId = String(req.body["Member ID"] || req.body["MemberID"] || req.body["Record ID"] || req.body.id || req.body.recordId || "").trim();
    const requestedClanNum = String(req.body.clanMemberNumber || req.body.clan_member_number || "").trim();
    if (user && user.role === "editor" && (requestedId || requestedClanNum)) {
      const existingConflict = await dbEngine.getMember(requestedId, requestedClanNum);
      if (existingConflict && !isMemberUploadedByEditor(existingConflict, user)) {
        return res.status(403).json({
          success: false,
          error: "Permission Denied: A member with this ID already exists and was added by another user."
        });
      }
    }

    // Stamp creator identity strictly from the authenticated user (never trust client-supplied creator fields)
    const sanitizedCreateBody = { ...(req.body || {}) };
    delete sanitizedCreateBody.createdBy;
    delete sanitizedCreateBody.createdByEmail;
    delete sanitizedCreateBody.addedBy;
    delete sanitizedCreateBody.userId;
    sanitizedCreateBody._authorUid = user?.uid || "";

    const {
      member,
      isDuplicateRetry,
      affectedSiblings,
      updatedSpouse,
      firestoreSynced,
      firestoreError,
    } = await dbEngine.addMember(sanitizedCreateBody, user.email, submissionId);

    // Broadcast immediately to all connected SSE clients before waiting on Google Sheets round-trip
    const allActive = await dbEngine.getMembers(false);

    syncManager.broadcast("doc_change", {
      action: "SET",
      collection: "members",
      id: member.id,
      doc: member,
      records: allActive,
      count: allActive.length,
      author: user.email,
      timestamp: new Date().toISOString(),
    });

    syncManager.broadcast("sync_pulse", {
      action: "MEMBER_ADDED",
      count: allActive.length,
      timestamp: new Date().toISOString(),
    });

    // Immediately persist newly added member, updated spouse, and affected siblings to Google Sheets
    const newlyAffected: ClanMemberRecord[] = [member];
    if (updatedSpouse) newlyAffected.push(updatedSpouse);
    if (Array.isArray(affectedSiblings) && affectedSiblings.length > 0) {
      newlyAffected.push(...affectedSiblings);
    }
    addMembersToAuthoritativeSheetSnapshot(newlyAffected);
    resetSheetSyncSignature();
    const sheetResult = await syncMemberToGoogleSheetsImmediate(newlyAffected);
    if (sheetResult.ok && !sheetResult.deferred) {
      recordSheetSeenMembers(newlyAffected);
    }
    if (sheetResult.ok && !sheetResult.deferred) {
      recordSheetSeenMembers(newlyAffected);
    }

    res.json({
      success: true,
      message: isDuplicateRetry
        ? "Submission already recorded (idempotent)."
        : "Member added and persisted to databases.",
      id: member.id,
      recordId: member.id,
      member,
      data: member,
      updatedSpouse,
      updatedSiblings: affectedSiblings || [],
      firestoreSynced,
      firestoreDeferred: !isFirestoreEnabled(),
      firestoreError,
      sheetSynced: sheetResult.ok,
      sheetDeferred: Boolean(sheetResult.deferred),
      sheetError: sheetResult.ok ? undefined : sheetResult.errorMessage,
      count: allActive.length,
      isDuplicateRetry,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/members/import, /api/members/bulk - Bulk CSV / Member import directly committed
apiRouter.post(["/members/import", "/members/bulk"], requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;

    const body = req.body || {};
    let incomingList: any[] = [];
    if (Array.isArray(body)) {
      incomingList = body;
    } else if (Array.isArray(body.members)) {
      incomingList = body.members;
    } else if (Array.isArray(body.records)) {
      incomingList = body.records;
    } else if (Array.isArray(body.data)) {
      incomingList = body.data;
    }

    if (!incomingList || incomingList.length === 0) {
      return res.status(400).json({ success: false, error: "No member records supplied in import request." });
    }

    const authorEmail = (user?.email || "csv_importer").toLowerCase().trim();
    const result = await dbEngine.importMembersBatch(incomingList, authorEmail);

    const allActive = result.members || (await dbEngine.getMembers(false));
    const mutatedMembers = Array.isArray(result.mutatedMembers) ? result.mutatedMembers : [];
    if (mutatedMembers.length > 0) {
      addMembersToAuthoritativeSheetSnapshot(mutatedMembers);
      resetSheetSyncSignature();
    }

    // Broadcast live to all open browsers so remote clients get instant live update!
    syncManager.broadcast("doc_change", {
      action: "SET",
      collection: "members",
      records: allActive,
      count: allActive.length,
      author: authorEmail,
      timestamp: new Date().toISOString(),
    });

    syncManager.broadcast("sync_pulse", {
      action: "MEMBERS_IMPORTED",
      count: allActive.length,
      timestamp: new Date().toISOString(),
    });

    let sheetSynced = true;
    let sheetDeferred = !isSheetsEnabled();
    if (mutatedMembers.length > 0) {
      if (mutatedMembers.length <= 40) {
        const sheetRes = await syncMemberToGoogleSheetsImmediate(mutatedMembers);
        sheetSynced = sheetRes.ok;
        sheetDeferred = Boolean(sheetRes.deferred);
        if (sheetRes.ok && !sheetRes.deferred) {
          recordSheetSeenMembers(mutatedMembers);
        }
      } else {
        syncMemberToGoogleSheets(mutatedMembers).catch(() => {});
      }
    }

    return res.json({
      success: true,
      added: result.added,
      updated: result.updated,
      total: allActive.length,
      sheetSynced,
      sheetDeferred,
      members: allActive,
      records: allActive,
      message: `Successfully imported ${result.added} new members, updated ${result.updated} members.`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/db/sync/records - Bulk records sync endpoint (Editor/Admin only)
apiRouter.post("/db/sync/records", requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;

    const body = req.body || {};
    let incomingList: any[] = [];
    if (Array.isArray(body)) {
      incomingList = body;
    } else if (Array.isArray(body.members)) {
      incomingList = body.members;
    } else if (Array.isArray(body.records)) {
      incomingList = body.records;
    } else if (Array.isArray(body.data)) {
      incomingList = body.data;
    }

    if (!incomingList || incomingList.length === 0) {
      return res.status(400).json({ success: false, error: "No member records supplied in import request." });
    }

    const authorEmail = (user?.email || "csv_importer").toLowerCase().trim();
    const result = await dbEngine.importMembersBatch(incomingList, authorEmail);

    const allActive = result.members || (await dbEngine.getMembers(false));
    const mutatedMembers = Array.isArray(result.mutatedMembers) ? result.mutatedMembers : [];

    // Broadcast live to open browsers & push to Google Sheets ONLY if records were actually added or updated
    if (result.added > 0 || result.updated > 0) {
      if (mutatedMembers.length > 0) {
        addMembersToAuthoritativeSheetSnapshot(mutatedMembers);
        resetSheetSyncSignature();
      }

      syncManager.broadcast("doc_change", {
        action: "SET",
        collection: "members",
        records: allActive,
        count: allActive.length,
        author: authorEmail,
        timestamp: new Date().toISOString(),
      });

      syncManager.broadcast("sync_pulse", {
        action: "MEMBERS_IMPORTED",
        count: allActive.length,
        added: result.added,
        updated: result.updated,
        timestamp: new Date().toISOString(),
      });

      if (mutatedMembers.length > 0) {
        if (mutatedMembers.length <= 40) {
          const sheetRes = await syncMemberToGoogleSheetsImmediate(mutatedMembers);
          if (sheetRes.ok && !sheetRes.deferred) {
            recordSheetSeenMembers(mutatedMembers);
          }
        } else {
          syncMemberToGoogleSheets(mutatedMembers).catch(() => {});
        }
      }
    }

    res.json({
      success: true,
      message: `Successfully committed CSV import to Cloud Firestore & Google Sheets: ${result.added} added, ${result.updated} updated.`,
      added: result.added,
      updated: result.updated,
      count: allActive.length,
      records: allActive,
      members: allActive,
    });
  } catch (err: any) {
    console.error("[/api/members/import] Error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

function isMemberUploadedByEditor(member: any, user: any): boolean {
  if (!member || !user) return false;
  const uEmail = (user.email || "").toLowerCase().trim();
  const uUid = (user.uid || "").trim();
  if (!uEmail && !uUid) return false;

  const createdBy = String(member.createdBy || "").trim();
  const createdByLower = createdBy.toLowerCase();
  const createdByEmail = String(member.createdByEmail || "").toLowerCase().trim();
  const addedBy = String(member.addedBy || "").toLowerCase().trim();
  const recordUserId = String(member.userId || "").trim();

  if (uUid && (createdBy === uUid || recordUserId === uUid)) return true;
  if (uEmail && (createdByEmail === uEmail || addedBy === uEmail || createdByLower === uEmail)) return true;

  return false;
}

// PUT /api/members - Update existing member with immediate persistence to Firestore, local DB, and Google Sheets
apiRouter.put(["/members", "/members/:id"], requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const body = { ...(req.body || {}) };
    const id = String(req.params.id || body.id || body.recordId || "");

    if (!id) {
      return res.status(400).json({ success: false, error: "Member ID is required for update." });
    }

    const existingBefore = await dbEngine.getMember(id, body.clanMemberNumber);
    if (user && user.role === "editor") {
      if (!existingBefore) {
        return res.status(404).json({
          success: false,
          error: "Member record not found."
        });
      }
      if (!isMemberUploadedByEditor(existingBefore, user)) {
        return res.status(403).json({
          success: false,
          error: "Permission Denied: Editors can only edit or update member records that they have added into the database themselves."
        });
      }
      // Prevent editors from spoofing creator attribution or soft-deleting via PUT
      delete body.createdBy;
      delete body.createdByEmail;
      delete body.addedBy;
      delete body.userId;
      delete body.deleted;
      delete body.deletedAt;
      if (body.active === false || String(body.status || "").toLowerCase().trim() === "deleted") {
        delete body.active;
        delete body.status;
      }
    }

    const expectedVersion = typeof body.version === "number" ? body.version : undefined;
    const {
      member: updatedMember,
      firestoreSynced,
      firestoreError,
      updatedSpouse,
      affectedSiblings,
    } = await dbEngine.updateMemberDetailed(id, body, user.email, expectedVersion);

    // Broadcast immediately to all connected SSE clients before waiting on Google Sheets round-trip
    const recordsToSyncToSheet: ClanMemberRecord[] = [updatedMember];
    if (updatedSpouse) recordsToSyncToSheet.push(updatedSpouse);
    if (Array.isArray(affectedSiblings) && affectedSiblings.length > 0) {
      recordsToSyncToSheet.push(...affectedSiblings);
    }

    const allActiveRaw = await dbEngine.getMembers(false);
    const freshById = new Map<string, ClanMemberRecord>();
    recordsToSyncToSheet.forEach((rec) => {
      if (rec && rec.id) freshById.set(rec.id, rec);
    });
    const allActive = allActiveRaw.map((m) => (m && m.id && freshById.has(m.id) ? freshById.get(m.id)! : m));

    syncManager.broadcast("doc_change", {
      action: "UPDATE",
      collection: "members",
      id: updatedMember.id,
      doc: updatedMember,
      records: allActive,
      count: allActive.length,
      author: user.email,
      timestamp: new Date().toISOString(),
    });

    // Immediately persist updated member, bidirectional spouse, and affected siblings to Google Sheets
    addMembersToAuthoritativeSheetSnapshot(recordsToSyncToSheet);
    resetSheetSyncSignature();
    const sheetResult = await syncMemberToGoogleSheetsImmediate(recordsToSyncToSheet);
    if (sheetResult.ok && !sheetResult.deferred) {
      recordSheetSeenMembers(recordsToSyncToSheet);
    }
    if (sheetResult.ok && !sheetResult.deferred) {
      recordSheetSeenMembers(recordsToSyncToSheet);
    }

    res.json({
      success: true,
      message: "Member updated and persisted to databases.",
      id: updatedMember.id,
      recordId: updatedMember.id,
      member: updatedMember,
      data: updatedMember,
      updatedSpouse,
      updatedSiblings: affectedSiblings || [],
      firestoreSynced,
      firestoreDeferred: !isFirestoreEnabled(),
      firestoreError,
      sheetSynced: sheetResult.ok,
      sheetDeferred: Boolean(sheetResult.deferred),
      sheetError: sheetResult.ok ? undefined : sheetResult.errorMessage,
      count: allActive.length,
    });
  } catch (err: any) {
    const isConflict = err.message?.includes("CONFLICT_STALE_RECORD");
    res.status(isConflict ? 409 : 500).json({ success: false, error: err.message });
  }
});

// DELETE /api/members/:id or /api/members?id=... - Delete member from Cloud Firestore
apiRouter.delete(["/members/:id", "/members"], requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    let user = (req as any).user;
    if (!user) {
      return res.status(401).json({ success: false, error: "Authentication required for member deletion." });
    }

    const id = req.params.id || (req.query.id as string) || req.body?.id || req.body?.recordId;
    if (!id) {
      return res.status(400).json({ success: false, error: "Member ID is required for deletion." });
    }

    let memberToPurge = await dbEngine.getMember(id);
    if (!memberToPurge) {
      const all = await dbEngine.getMembers(true);
      memberToPurge = all.find(m => m.id === id || m.recordId === id) || null;
    }

    if (user && user.role === "editor") {
      if (!memberToPurge) {
        return res.status(404).json({
          success: false,
          error: "Permission Denied: Member record not found or could not be verified as added by your account."
        });
      }
      if (!isMemberUploadedByEditor(memberToPurge, user)) {
        return res.status(403).json({
          success: false,
          error: "Permission Denied: Editors can only delete member records that they have added into the database themselves."
        });
      }
    }

    const isPermanent = req.query.permanent === "true" || req.body?.permanent === true;
    let deletedRecord: any = null;

    if (isPermanent) {
      await dbEngine.permanentDeleteMember(id, user.email);
      deletedRecord = memberToPurge;
    } else {
      deletedRecord = await dbEngine.softDeleteMember(id, user.email);
    }

    // Forward deletion to connected Google Sheet immediately via shared serialized queue
    const recordToSync = {
      ...(memberToPurge || {}),
      ...(deletedRecord || {}),
      id,
      recordId: id,
      clanMemberNumber:
        (deletedRecord && deletedRecord.clanMemberNumber) ||
        (memberToPurge && memberToPurge.clanMemberNumber) ||
        (req.query.clanMemberNumber as string) ||
        req.body?.clanMemberNumber ||
        "",
      email:
        (deletedRecord && deletedRecord.email) ||
        (memberToPurge && memberToPurge.email) ||
        (req.query.email as string) ||
        req.body?.email ||
        "",
      firstName:
        (deletedRecord && deletedRecord.firstName) ||
        (memberToPurge && memberToPurge.firstName) ||
        (req.query.firstName as string) ||
        (req.body?.firstName as string) ||
        "",
      middleName:
        (deletedRecord && deletedRecord.middleName) ||
        (memberToPurge && memberToPurge.middleName) ||
        (req.query.middleName as string) ||
        (req.body?.middleName as string) ||
        "",
      lastName:
        (deletedRecord && deletedRecord.lastName) ||
        (memberToPurge && memberToPurge.lastName) ||
        (req.query.lastName as string) ||
        (req.body?.lastName as string) ||
        "",
    };
    removeIdsFromAuthoritativeSheetSnapshot([id, recordToSync.clanMemberNumber].filter(Boolean));
    resetSheetSyncSignature();
    const sheetOutcome = await syncDeletionToGoogleSheets([recordToSync], (confirmedIds) => {
      markDeletionConfirmedOnSheet(confirmedIds);
    });

    const allActive = await dbEngine.getMembers(false);

    syncManager.broadcast("doc_change", {
      action: "DELETE",
      collection: "members",
      id,
      ids: [id],
      deletedIds: [id],
      records: allActive,
      count: allActive.length,
      author: user.email,
      timestamp: new Date().toISOString(),
    });

    syncManager.broadcast("sync_pulse", {
      action: isPermanent ? "PERMANENT_DELETION" : "MEMBER_DELETED",
      id,
      ids: [id],
      deletedIds: [id],
      count: allActive.length,
      timestamp: new Date().toISOString(),
    });

    res.json({
      success: true,
      message: isPermanent ? "Member permanently removed from Cloud Firestore and Google Sheets." : "Member moved to Recycle Bin.",
      id,
      member: deletedRecord,
      records: allActive,
      count: allActive.length,
      sheetDeleted: Boolean(sheetOutcome && sheetOutcome.ok),
      sheetDeletedCount: sheetOutcome?.deletedCount ?? 0,
    });
  } catch (err: any) {
    console.error("[DELETE /api/members] Error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/members/batch-delete - Delete multiple members from Cloud Firestore
apiRouter.post("/members/batch-delete", requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user) {
      return res.status(401).json({ success: false, error: "Authentication required for batch deletion." });
    }

    const ids: string[] = req.body?.ids || [];
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: "Array of member IDs is required." });
    }

    const allMembersBefore = await dbEngine.getMembers(true);

    if (user && user.role === "editor") {
      const forbidden = ids.filter(id => {
        const found = allMembersBefore.find(m => m.id === id || m.recordId === id || m.clanMemberNumber === id);
        return !found || !isMemberUploadedByEditor(found, user);
      });
      if (forbidden.length > 0) {
        return res.status(403).json({
          success: false,
          error: `Permission Denied: Editors can only delete member records that they have added into the database themselves. You do not have permission to delete ${forbidden.length} of the selected records.`
        });
      }
    }

    const isPermanent = req.body?.permanent === true;
    const targetMembers: any[] = [];
    const incomingMembers: any[] = Array.isArray(req.body?.members) ? req.body.members : [];

    for (const id of ids) {
      let found = allMembersBefore.find(m => m.id === id || m.recordId === id || m.clanMemberNumber === id);
      if (!found && incomingMembers.length > 0) {
        found = incomingMembers.find(m => m && (m.id === id || m.recordId === id || m.clanMemberNumber === id));
      }
      if (found) {
        targetMembers.push(found);
      } else {
        targetMembers.push({ id });
      }

      try {
        if (isPermanent) {
          await dbEngine.permanentDeleteMember(id, user.email);
        } else {
          await dbEngine.softDeleteMember(id, user.email);
        }
      } catch (err) {
        console.warn(`[BatchDelete] Notice deleting ${id}:`, err);
      }
    }

    // Forward batch deletion to connected Google Sheet immediately via shared serialized queue
    removeIdsFromAuthoritativeSheetSnapshot([
      ...ids,
      ...targetMembers.map((m) => String(m?.clanMemberNumber || "").trim()).filter(Boolean),
    ]);
    resetSheetSyncSignature();
    const sheetOutcome = await syncDeletionToGoogleSheets(targetMembers, (confirmedIds) => {
      markDeletionConfirmedOnSheet(confirmedIds);
    });

    const allActive = await dbEngine.getMembers(false);

    syncManager.broadcast("doc_change", {
      action: "DELETE",
      collection: "members",
      ids,
      deletedIds: ids,
      records: allActive,
      count: allActive.length,
      author: user.email,
      timestamp: new Date().toISOString(),
    });

    syncManager.broadcast("sync_pulse", {
      action: "BATCH_DELETED",
      ids,
      deletedIds: ids,
      count: allActive.length,
      deletedCount: ids.length,
      timestamp: new Date().toISOString(),
    });

    res.json({
      success: true,
      message: `Successfully deleted ${ids.length} member(s) from Cloud Firestore and Google Sheets.`,
      deletedCount: ids.length,
      records: allActive,
      count: allActive.length,
      sheetDeleted: Boolean(sheetOutcome && sheetOutcome.ok),
      sheetDeletedCount: sheetOutcome?.deletedCount ?? 0,
    });
  } catch (err: any) {
    console.error("[/api/members/batch-delete] Error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Recycle Bin Endpoints
apiRouter.get("/recycle-bin", requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const all = await dbEngine.getMembers(true);
    let deletedMembers = all.filter((m) => m.deleted);
    if (user && user.role === "editor") {
      deletedMembers = deletedMembers.filter((m) => isMemberUploadedByEditor(m, user));
    }
    res.json({
      success: true,
      count: deletedMembers.length,
      members: deletedMembers,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post("/recycle-bin/:id/restore", requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const targetId = req.params.id;
    let targetMember = await dbEngine.getMember(targetId);
    if (!targetMember) {
      const all = await dbEngine.getMembers(true);
      targetMember = all.find((m) => m.id === targetId || m.recordId === targetId) || null;
    }
    if (user && user.role === "editor") {
      if (!targetMember || !isMemberUploadedByEditor(targetMember, user)) {
        return res.status(403).json({
          success: false,
          error: "Permission Denied: Editors can only restore member records that they have added themselves."
        });
      }
    }

    const restored = await dbEngine.restoreMember(targetId, user.email);
    removeIdsFromSheetSeen([String(targetId || ""), String(restored.clanMemberNumber || "")].filter(Boolean));
    addMembersToAuthoritativeSheetSnapshot([restored]);
    resetSheetSyncSignature();
    const allActive = await dbEngine.getMembers(false);

    syncManager.broadcast("doc_change", {
      action: "RESTORE",
      collection: "members",
      id: targetId,
      doc: restored,
      records: allActive,
      count: allActive.length,
      author: user.email,
      timestamp: new Date().toISOString(),
    });

    const sheetResult = await syncMemberToGoogleSheetsImmediate([restored]);
    if (sheetResult.ok && !sheetResult.deferred) {
      recordSheetSeenMembers([restored]);
    }

    res.json({
      success: true,
      message: "Member restored successfully from Recycle Bin and synchronized with databases.",
      member: restored,
      sheetSynced: sheetResult.ok,
      sheetDeferred: Boolean(sheetResult.deferred),
      count: allActive.length,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.delete("/recycle-bin/:id/permanent", requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const targetId = req.params.id;
    let memberToPurge = await dbEngine.getMember(targetId);
    if (!memberToPurge) {
      const allMembers = await dbEngine.getMembers(true);
      memberToPurge = allMembers.find(m => m.id === targetId || m.recordId === targetId) || null;
    }

    if (user && user.role === "editor") {
      if (!memberToPurge) {
        return res.status(404).json({
          success: false,
          error: "Permission Denied: Member record not found or could not be verified as added by your account."
        });
      }
      if (!isMemberUploadedByEditor(memberToPurge, user)) {
        return res.status(403).json({
          success: false,
          error: "Permission Denied: Editors can only permanently delete member records that they have added into the database themselves."
        });
      }
    }

    await dbEngine.permanentDeleteMember(targetId, user.email);

    removeIdsFromAuthoritativeSheetSnapshot([
      String(targetId || ""),
      String(memberToPurge?.clanMemberNumber || "").trim(),
    ].filter(Boolean));
    resetSheetSyncSignature();
    await syncDeletionToGoogleSheets([memberToPurge || { id: targetId }], (confirmedIds) => {
      markDeletionConfirmedOnSheet(confirmedIds);
    });

    syncManager.broadcast("sync_pulse", {
      action: "PERMANENT_DELETION",
      id: targetId,
      author: user.email,
      timestamp: new Date().toISOString(),
    });

    res.json({
      success: true,
      message: "Record permanently purged from Cloud Firestore.",
      id: targetId,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7. Activity, Audit Logs & Diagnostics Collection Endpoints (Admin Only)
apiRouter.get(["/db/audit-logs", "/audit-logs"], requireAdmin, async (req: Request, res: Response) => {
  try {
    const logs = await dbEngine.getAuditLogs(100);
    res.json({
      success: true,
      source: "Cloud Firestore ActivityLogs",
      count: logs.length,
      logs,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.get("/db/supabase-audit-logs", requireAdmin, async (req: Request, res: Response) => {
  try {
    const rawLogs = await dbEngine.getAuditLogs(50);
    const normalized = (Array.isArray(rawLogs) ? rawLogs : []).map((l: any) => ({
      id: l.id || `log-${Date.now()}`,
      eventType: l.eventType || l.type || "LOG",
      summary: l.summary || l.action || `${l.eventType || "EVENT"} ${l.targetId ? `(${l.targetId})` : ""}`.trim(),
      actorEmail: l.actorEmail || l.email || l.author || "system",
      email: l.email || l.actorEmail || "system",
      targetId: l.targetId || "",
      timestamp: l.timestamp || l.createdAt || new Date().toISOString(),
      createdAt: l.createdAt || l.timestamp || new Date().toISOString(),
      ipAddress: l.ipAddress || "127.0.0.1",
      userAgent: l.userAgent || "",
    }));
    res.json({
      success: true,
      source: "Firestore & Local Security Audit Ledger",
      count: normalized.length,
      data: normalized,
      logs: normalized,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.get("/db/collections/:col", requireAdmin, async (req: Request, res: Response) => {
  try {
    const col = String(req.params.col || "").toLowerCase().trim();
    if (col === "records" || col === "members") {
      const records = await dbEngine.getMembers(false);
      return res.json({ success: true, collection: col, count: records.length, data: records });
    }
    if (col === "users") {
      const rawUsers = await dbEngine.getUsers();
      const safeUsers = (Array.isArray(rawUsers) ? rawUsers : []).map((u: any) => {
        const clean = { ...u };
        delete clean.passwordHash;
        delete clean.salt;
        return clean;
      });
      return res.json({ success: true, collection: col, count: safeUsers.length, data: safeUsers });
    }
    if (col === "contacts") {
      const contacts = typeof (dbEngine as any).getContacts === "function" ? await (dbEngine as any).getContacts() : [];
      return res.json({ success: true, collection: col, count: contacts.length, data: contacts });
    }
    if (col === "audit_logs" || col === "audit") {
      const logs = await dbEngine.getAuditLogs(100);
      return res.json({ success: true, collection: col, count: logs.length, data: logs });
    }
    if (col === "github_logs") {
      const logs = readGitHubLogs();
      return res.json({ success: true, collection: col, count: logs.length, data: logs });
    }
    if (col === "payments") {
      return res.json({ success: true, collection: col, count: 0, data: [] });
    }
    res.status(404).json({ success: false, error: `Unknown collection: ${col}` });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. GitHub Synchronization Endpoints (Connected Repository Authority)
const CONNECTED_GITHUB_REPO = "deodatusmaliti2-tech/SiaraMaina-Clan-Informatics";
const GITHUB_TOKEN_STORE_PATH = path.resolve(process.cwd(), "server/data/github_token.json");
const GITHUB_LOGS_PATH = path.resolve(process.cwd(), "data/github_logs.json");
const SYNC_LOGS_MIRROR_PATH = path.resolve(process.cwd(), "siara-maina-sync-logs.json");

function loadStoredGitHubToken(): string {
  try {
    if (fs.existsSync(GITHUB_TOKEN_STORE_PATH)) {
      const data = JSON.parse(fs.readFileSync(GITHUB_TOKEN_STORE_PATH, "utf-8"));
      if (data && typeof data.token === "string" && data.token.trim()) {
        return data.token.trim();
      }
    }
  } catch (e) {}
  return process.env.GITHUB_TOKEN || "";
}

function saveStoredGitHubToken(token: string) {
  try {
    const dir = path.dirname(GITHUB_TOKEN_STORE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(GITHUB_TOKEN_STORE_PATH, JSON.stringify({ token: token.trim(), updatedAt: new Date().toISOString() }), "utf-8");
  } catch (e) {}
}

if (!process.env.GITHUB_TOKEN) {
  process.env.GITHUB_TOKEN = loadStoredGitHubToken();
}

function readGitHubLogs(): any[] {
  try {
    if (fs.existsSync(GITHUB_LOGS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(GITHUB_LOGS_PATH, "utf-8"));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {}
  return [];
}

function writeGitHubLogsAndMirror(logs: any[]) {
  try {
    const trimmed = Array.isArray(logs) ? logs.slice(0, 200) : [];
    const dir = path.dirname(GITHUB_LOGS_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(GITHUB_LOGS_PATH, JSON.stringify(trimmed, null, 2), "utf-8");

    let existingMirror: any = {};
    if (fs.existsSync(SYNC_LOGS_MIRROR_PATH)) {
      try {
        existingMirror = JSON.parse(fs.readFileSync(SYNC_LOGS_MIRROR_PATH, "utf-8")) || {};
      } catch {}
    }
    const mirrorPayload = {
      project: "SiaraMaina Clan Informatics - Audit & Sync Logs",
      exportedAt: new Date().toISOString(),
      githubLogs: trimmed,
      syncLogs: Array.isArray(existingMirror.syncLogs) ? existingMirror.syncLogs.slice(0, 200) : [],
    };
    fs.writeFileSync(SYNC_LOGS_MIRROR_PATH, JSON.stringify(mirrorPayload, null, 2), "utf-8");
  } catch (e) {
    console.warn("[GitHub Logs] Persist warning:", e);
  }
}

function appendGitHubLog(entry: Record<string, any>) {
  const existing = readGitHubLogs();
  const normalized = {
    id: entry.id || `gh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: entry.timestamp || new Date().toISOString(),
    action: String(entry.action || "SYNC").toUpperCase(),
    status: String(entry.status || "SUCCESS").toUpperCase(),
    commitSha: entry.commitSha || null,
    repo: entry.repo || process.env.GITHUB_REPO || CONNECTED_GITHUB_REPO,
    branch: entry.branch || "main",
    recordsCount: typeof entry.recordsCount === "number" ? entry.recordsCount : null,
    rateLimit: entry.rateLimit || null,
    httpStatus: entry.httpStatus || 200,
    message: String(entry.message || ""),
    error: entry.error || null,
    author: entry.author || "Deodatus Maliti",
  };
  const deduped = existing.filter((l: any) => l && l.id !== normalized.id);
  writeGitHubLogsAndMirror([normalized, ...deduped]);
  return normalized;
}

function sanitizeTokenFromText(str: string, token?: string): string {
  let out = String(str || "");
  if (token && token.length > 4) {
    out = out.split(token).join("[REDACTED_TOKEN]");
  }
  return out.replace(/https:\/\/([^:@/\s]+:)?[^@/\s]+@github\.com/gi, "https://[REDACTED]@github.com");
}

function sanitizeHtmlForGitHubClone(html: string): string {
  const datasetRegex = /<script id="authoritativeClanDataset" type="application\/json">[\s\S]*?<\/script>/;
  if (datasetRegex.test(html)) {
    return html.replace(datasetRegex, `<script id="authoritativeClanDataset" type="application/json">\n[]\n  </script>`);
  }
  return html;
}

function isBinaryPushFile(filePath: string): boolean {
  return /\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|eot|otf|pdf|zip|gz|tar|mp3|wav|ogg|mp4)$/i.test(filePath);
}

function stripSensitiveUserFields(rawContent: string): string {
  try {
    const parsed = JSON.parse(rawContent);
    const cleanArr = (arr: any[]) => arr.map((u: any) => {
      if (!u || typeof u !== "object") return u;
      const copy = { ...u };
      delete copy.passwordHash;
      delete copy.salt;
      return copy;
    });
    if (Array.isArray(parsed)) {
      return JSON.stringify(cleanArr(parsed), null, 2);
    }
    if (parsed && Array.isArray(parsed.users)) {
      parsed.users = cleanArr(parsed.users);
      parsed.count = parsed.users.length;
      return JSON.stringify(parsed, null, 2);
    }
  } catch {}
  return rawContent;
}

function syncPublicRuntimeAssetsToRoot() {
  const rootDir = path.resolve(process.cwd());
  const publicDir = path.resolve(rootDir, "public");
  if (!fs.existsSync(publicDir)) return;
  const assetNames = [
    "manifest.json",
    "icon.svg",
    "apple-touch-icon.png",
    "pwa-192x192.png",
    "pwa-512x512.png",
    "pwa-maskable-512x512.png",
    "siaramaina-logo.png",
    "branchStructure.js",
    "appEnhancements.js",
    "clanUxSuite.js",
    "clanHeritageSuite.js",
    "googleSheetsService.js",
    "family-tree-styles.js",
    "tree-views.js",
    "three.min.js",
    "diagnostic.html",
  ];
  for (const name of assetNames) {
    const src = path.resolve(publicDir, name);
    const dest = path.resolve(rootDir, name);
    if (!fs.existsSync(src)) continue;
    try {
      const srcBuf = fs.readFileSync(src);
      let shouldCopy = !fs.existsSync(dest);
      if (!shouldCopy) {
        const destBuf = fs.readFileSync(dest);
        if (!srcBuf.equals(destBuf)) shouldCopy = true;
      }
      if (shouldCopy) {
        fs.writeFileSync(dest, srcBuf);
      }
    } catch (e) {
      console.warn(`[syncPublicRuntimeAssetsToRoot] Failed syncing ${name}:`, e);
    }
  }
}

function writeCleanUserFilesForRepo(usersList: any[], exportedBy: string) {
  const rootDir = path.resolve(process.cwd());
  const cleanUsers = dbEngine.deduplicateUsersList(Array.isArray(usersList) ? usersList : []);
  const nowIso = new Date().toISOString();
  const wrappedUsers = {
    project: "SiaraMaina Clan Informatics - User Management & Roles",
    exportedAt: nowIso,
    count: cleanUsers.length,
    lastPublishedBy: exportedBy || "Deodatus Maliti",
    users: cleanUsers,
  };
  const targets = [
    { path: path.resolve(rootDir, "siara-maina-users.json"), content: JSON.stringify(wrappedUsers, null, 2) },
    { path: path.resolve(rootDir, "siara-maina-clan-users.json"), content: JSON.stringify(cleanUsers, null, 2) },
    { path: path.resolve(rootDir, "data/users.json"), content: JSON.stringify(cleanUsers, null, 2) },
    { path: path.resolve(rootDir, "server/data/users.json"), content: JSON.stringify(cleanUsers, null, 2) },
  ];
  for (const t of targets) {
    if (!fs.existsSync(path.dirname(t.path))) fs.mkdirSync(path.dirname(t.path), { recursive: true });
    fs.writeFileSync(t.path, t.content, "utf-8");
  }
  return cleanUsers;
}

apiRouter.get(["/github/token", "/github/info"], requireAdmin, (req: Request, res: Response) => {
  const currentToken = process.env.GITHUB_TOKEN || loadStoredGitHubToken();
  const hasToken = Boolean(currentToken);
  const repo = process.env.GITHUB_REPO || CONNECTED_GITHUB_REPO;
  const branch = process.env.GITHUB_BRANCH || "main";
  res.json({
    success: true,
    hasToken,
    repo,
    branch,
    token: currentToken,
    remoteUrl: `https://github.com/${repo}.git`,
  });
});

apiRouter.post("/github/token", requireAdmin, (req: Request, res: Response) => {
  const { token, repo } = req.body || {};
  if (typeof token === "string" && token.trim()) {
    const trimmed = token.trim();
    process.env.GITHUB_TOKEN = trimmed;
    saveStoredGitHubToken(trimmed);
  }
  if (typeof repo === "string" && repo.trim()) {
    process.env.GITHUB_REPO = repo.trim();
  }
  res.json({
    success: true,
    hasToken: Boolean(process.env.GITHUB_TOKEN),
    repo: process.env.GITHUB_REPO || CONNECTED_GITHUB_REPO,
  });
});

apiRouter.get("/github/logs", requireAdmin, (_req: Request, res: Response) => {
  const logs = readGitHubLogs();
  res.json({ success: true, count: logs.length, logs });
});

apiRouter.post("/github/logs", requireAdmin, (req: Request, res: Response) => {
  const body = req.body || {};
  const adminUser = (req as any).user;
  const saved = appendGitHubLog({
    ...body,
    author: body.author || (adminUser && (adminUser.displayName || adminUser.email)) || "Admin",
  });
  res.json({ success: true, log: saved });
});

apiRouter.delete("/github/logs", requireAdmin, (_req: Request, res: Response) => {
  writeGitHubLogsAndMirror([]);
  res.json({ success: true, count: 0, message: "GitHub synchronization logs cleared." });
});

apiRouter.get("/github/commits", requireAdmin, async (req: Request, res: Response) => {
  const repo = typeof req.query.repo === "string" && req.query.repo.trim()
    ? req.query.repo.trim()
    : (process.env.GITHUB_REPO || CONNECTED_GITHUB_REPO);
  const headerToken = req.headers["x-github-token"];
  const passedToken = Array.isArray(headerToken) ? headerToken[0] : headerToken;
  const token = (typeof passedToken === "string" && passedToken.trim())
    ? passedToken.trim()
    : (process.env.GITHUB_TOKEN || loadStoredGitHubToken() || "");
  const limit = Math.min(60, Math.max(5, parseInt(String(req.query.limit || "30"), 10) || 30));

  const ghHeaders: Record<string, string> = {
    "Accept": "application/vnd.github+json",
    "User-Agent": "SiaraMaina-Clan-Informatics-App",
  };
  if (token) {
    ghHeaders["Authorization"] = `Bearer ${token}`;
  }

  let branches: string[] = ["main"];
  const commitsMap = new Map<string, any>();

  try {
    const bRes = await fetch(`https://api.github.com/repos/${repo}/branches?per_page=10`, { headers: ghHeaders });
    if (bRes.ok) {
      const bList = await bRes.json();
      if (Array.isArray(bList) && bList.length > 0) {
        branches = bList.map((b: any) => b.name).filter(Boolean);
      }
    }

    for (const branchName of branches.slice(0, 4)) {
      const cRes = await fetch(
        `https://api.github.com/repos/${repo}/commits?sha=${encodeURIComponent(branchName)}&per_page=${limit}`,
        { headers: ghHeaders }
      );
      if (!cRes.ok) continue;
      const cList = await cRes.json();
      if (Array.isArray(cList)) {
        for (const item of cList) {
          if (!item || !item.sha) continue;
          if (!commitsMap.has(item.sha)) {
            const parents = Array.isArray(item.parents) ? item.parents.map((p: any) => p.sha).filter(Boolean) : [];
            commitsMap.set(item.sha, {
              sha: item.sha,
              shortSha: item.sha.slice(0, 7),
              message: item.commit?.message || "Commit",
              author: item.commit?.author?.name || item.author?.login || "Admin",
              date: item.commit?.author?.date || item.commit?.committer?.date || new Date().toISOString(),
              branch: branchName,
              isMerge: parents.length > 1,
              parents,
              htmlUrl: item.html_url || `https://github.com/${repo}/commit/${item.sha}`,
            });
          }
        }
      }
    }
  } catch (err: any) {
    console.warn("[/api/github/commits] GitHub API fallback note:", err?.message);
  }

  let commits = Array.from(commitsMap.values());
  if (commits.length === 0) {
    const localLogs = readGitHubLogs().filter((l: any) => l && l.commitSha && l.commitSha !== "ok");
    commits = localLogs.slice(0, limit).map((l: any, idx: number) => ({
      sha: l.commitSha,
      shortSha: String(l.commitSha).slice(0, 7),
      message: l.message || "Synchronized clan application & dataset",
      author: l.author || "Admin",
      date: l.timestamp || new Date().toISOString(),
      branch: l.branch || "main",
      isMerge: false,
      parents: idx + 1 < localLogs.length ? [localLogs[idx + 1].commitSha] : [],
      recordsCount: l.recordsCount,
      htmlUrl: `https://github.com/${repo}/commit/${l.commitSha}`,
    }));
  }

  commits.sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
  res.json({ success: true, repo, branches, count: commits.length, commits: commits.slice(0, limit) });
});

function getAllAppFilesForPush(dir = process.cwd(), base = ""): Array<{ path: string; fullPath: string }> {
  const result: Array<{ path: string; fullPath: string }> = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const ignoredDirs = new Set([
      "node_modules", "dist", ".git", ".wrangler", ".aistudio",
      "backups", "tmp", ".vscode", ".idea"
    ]);
    const ignoredFiles = new Set([
      "server/data/github_token.json",
      "untitled.tsx",
      ".DS_Store",
    ]);

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = base ? `${base}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (ignoredDirs.has(entry.name)) continue;
        result.push(...getAllAppFilesForPush(fullPath, relPath));
      } else {
        const lowerName = entry.name.toLowerCase();
        const isEnvSecret = (lowerName === ".env" || lowerName.startsWith(".env.")) && lowerName !== ".env.example";
        if (
          isEnvSecret ||
          lowerName.endsWith(".key") ||
          lowerName.endsWith(".pem") ||
          entry.name.startsWith("temp_") ||
          entry.name.startsWith("fetched_") ||
          entry.name.endsWith(".checksum") ||
          entry.name.endsWith(".tar.gz") ||
          ignoredFiles.has(relPath) ||
          ignoredFiles.has(entry.name)
        ) {
          continue;
        }
        result.push({ path: relPath, fullPath });
      }
    }
  } catch (e) {
    console.warn("[getAllAppFilesForPush] Directory read error:", e);
  }
  return result;
}

apiRouter.get("/github/project-bundle", requireAdmin, async (_req: Request, res: Response) => {
  try {
    syncPublicRuntimeAssetsToRoot();
    const allFiles = getAllAppFilesForPush();
    const bundled: Array<{ path: string; encoding: "utf-8" | "base64"; content: string; size: number }> = [];

    for (const f of allFiles) {
      try {
        const stat = fs.statSync(f.fullPath);
        if (!stat.isFile() || stat.size > 5 * 1024 * 1024) continue;
        const relNorm = f.path.replace(/\\/g, "/");
        if (isBinaryPushFile(relNorm)) {
          const b64 = fs.readFileSync(f.fullPath).toString("base64");
          bundled.push({ path: relNorm, encoding: "base64", content: b64, size: stat.size });
        } else {
          let txt = fs.readFileSync(f.fullPath, "utf-8");
          if (relNorm === "index.html" || relNorm === "SiaraMainaInformatics.html") {
            txt = sanitizeHtmlForGitHubClone(txt);
          } else if (/users\.json$/i.test(relNorm)) {
            txt = stripSensitiveUserFields(txt);
          }
          bundled.push({ path: relNorm, encoding: "utf-8", content: txt, size: Buffer.byteLength(txt, "utf-8") });
        }
      } catch {}
    }

    res.json({ success: true, count: bundled.length, files: bundled });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function parseGitHubRateLimitHeaders(res: globalThis.Response | null) {
  if (!res || !res.headers) return null;
  const limit = res.headers.get("x-ratelimit-limit");
  const remaining = res.headers.get("x-ratelimit-remaining");
  const reset = res.headers.get("x-ratelimit-reset");
  const used = res.headers.get("x-ratelimit-used");
  if (!limit && !remaining) return null;
  const resetTs = reset ? parseInt(reset, 10) : null;
  return {
    limit: limit ? parseInt(limit, 10) : null,
    remaining: remaining ? parseInt(remaining, 10) : null,
    resetTimestamp: resetTs,
    resetTime: resetTs ? new Date(resetTs * 1000).toLocaleTimeString() : null,
    used: used ? parseInt(used, 10) : null,
    resource: res.headers.get("x-ratelimit-resource") || "core",
  };
}

async function pushGitTreeViaAPI(
  repo: string,
  token: string,
  commitMsg: string,
  filesList: Array<{ path: string; fullPath: string }>,
  targetBranch = "main"
) {
  const apiBase = `https://api.github.com/repos/${repo}`;
  const headers: Record<string, string> = {
    "Authorization": `Bearer ${token}`,
    "Accept": "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "SiaraMaina-Clan-Informatics-App"
  };

  let lastRateLimit: any = null;
  // 1. Get latest commit SHA and base tree on target branch
  let parentCommitSha: string | null = null;
  let baseTreeSha: string | null = null;
  try {
    const refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`, { headers });
    lastRateLimit = parseGitHubRateLimitHeaders(refRes) || lastRateLimit;
    if (refRes.ok) {
      const refData: any = await refRes.json();
      parentCommitSha = refData?.object?.sha || null;
      if (parentCommitSha) {
        const commitRes = await fetch(`${apiBase}/git/commits/${parentCommitSha}`, { headers });
        lastRateLimit = parseGitHubRateLimitHeaders(commitRes) || lastRateLimit;
        if (commitRes.ok) {
          const cData: any = await commitRes.json();
          baseTreeSha = cData?.tree?.sha || null;
        }
      }
    }
  } catch {}

  // 2. Prepare tree entries (upload binaries & large files as base64 blobs so PNG/ICO/binary assets never corrupt)
  const treeEntries: Array<{ path: string; mode: string; type: string; content?: string; sha?: string }> = [];
  for (const f of filesList) {
    try {
      const stats = fs.statSync(f.fullPath);
      if (!stats.isFile() || stats.size > 5 * 1024 * 1024) continue;
      const relNorm = f.path.replace(/\\/g, "/");

      if (isBinaryPushFile(relNorm) || stats.size > 512 * 1024) {
        const b64 = fs.readFileSync(f.fullPath).toString("base64");
        const blobRes = await fetch(`${apiBase}/git/blobs`, {
          method: "POST",
          headers,
          body: JSON.stringify({ content: b64, encoding: "base64" }),
        });
        lastRateLimit = parseGitHubRateLimitHeaders(blobRes) || lastRateLimit;
        if (!blobRes.ok) {
          const errText = await blobRes.text();
          throw new Error(`Blob upload failed for ${relNorm}: ${blobRes.status} - ${errText}`);
        }
        const blobJson: any = await blobRes.json();
        treeEntries.push({
          path: relNorm,
          mode: "100644",
          type: "blob",
          sha: blobJson.sha,
        });
      } else {
        let content = fs.readFileSync(f.fullPath, "utf-8");
        if (relNorm === "index.html" || relNorm === "SiaraMainaInformatics.html") {
          content = sanitizeHtmlForGitHubClone(content);
        } else if (/users\.json$/i.test(relNorm)) {
          content = stripSensitiveUserFields(content);
        }
        treeEntries.push({
          path: relNorm,
          mode: "100644",
          type: "blob",
          content,
        });
      }
    } catch (fileErr: any) {
      if (String(fileErr?.message || "").includes("Blob upload failed")) {
        throw fileErr;
      }
    }
  }

  // 3. Create Tree containing all files
  const treePayload: any = { tree: treeEntries };
  if (baseTreeSha) {
    treePayload.base_tree = baseTreeSha;
  }
  const treeRes = await fetch(`${apiBase}/git/trees`, {
    method: "POST",
    headers,
    body: JSON.stringify(treePayload)
  });
  lastRateLimit = parseGitHubRateLimitHeaders(treeRes) || lastRateLimit;
  if (!treeRes.ok) {
    const errText = await treeRes.text();
    throw new Error(`GitHub Git Tree creation failed: ${treeRes.status} - ${errText}`);
  }
  const treeData: any = await treeRes.json();
  const newTreeSha = treeData.sha;

  // 4. Create Commit preserving branch history
  const commitPayload: any = {
    message: commitMsg,
    tree: newTreeSha
  };
  if (parentCommitSha) {
    commitPayload.parents = [parentCommitSha];
  }
  const commitRes = await fetch(`${apiBase}/git/commits`, {
    method: "POST",
    headers,
    body: JSON.stringify(commitPayload)
  });
  lastRateLimit = parseGitHubRateLimitHeaders(commitRes) || lastRateLimit;
  if (!commitRes.ok) {
    const errText = await commitRes.text();
    throw new Error(`GitHub Git Commit creation failed: ${commitRes.status} - ${errText}`);
  }
  const commitData: any = await commitRes.json();
  const newCommitSha = commitData.sha;

  // 5. Update branch reference
  const updateRefRes = await fetch(`${apiBase}/git/refs/heads/${encodeURIComponent(targetBranch)}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ sha: newCommitSha, force: true })
  });
  lastRateLimit = parseGitHubRateLimitHeaders(updateRefRes) || lastRateLimit;
  if (!updateRefRes.ok) {
    if (updateRefRes.status === 404 || updateRefRes.status === 422) {
      await fetch(`${apiBase}/git/refs`, {
        method: "POST",
        headers,
        body: JSON.stringify({ ref: `refs/heads/${targetBranch}`, sha: newCommitSha })
      });
    }
  }

  return {
    commitSha: newCommitSha,
    totalFilesPushed: treeEntries.length,
    treeSha: newTreeSha,
    rateLimit: lastRateLimit,
  };
}

async function pushFileToGitHubAPI(filePath: string, content: string, message: string, token: string, repo: string) {
  let sha = undefined;
  const getUrl = `https://api.github.com/repos/${repo}/contents/${filePath}`;
  try {
    const getRes = await fetch(getUrl, {
      headers: {
        "Authorization": `Bearer ${token}`,
        "Accept": "application/vnd.github+json",
        "User-Agent": "SiaraMaina-Clan-Informatics-App"
      }
    });
    if (getRes.ok) {
      const getData = await getRes.json();
      if (getData && getData.sha) {
        sha = getData.sha;
      }
    }
  } catch (e) {}

  const putRes = await fetch(getUrl, {
    method: "PUT",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Accept": "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "SiaraMaina-Clan-Informatics-App"
    },
    body: JSON.stringify({
      message: message,
      content: Buffer.from(content, "utf-8").toString("base64"),
      sha: sha
    })
  });

  if (!putRes.ok) {
    const errText = await putRes.text();
    throw new Error(`GitHub API push failed for ${filePath}: ${putRes.status} - ${errText}`);
  }
  return await putRes.json();
}

apiRouter.post("/github/push", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { message, files, token: bodyToken, repo: bodyRepo, settings: bodySettings, users: bodyUsers } = req.body || {};
    const adminUser = (req as any).user;
    const actorName = (adminUser && (adminUser.displayName || adminUser.email)) || "Deodatus Maliti";
    const repo = (bodyRepo && typeof bodyRepo === "string" && bodyRepo.trim()) ? bodyRepo.trim() : (process.env.GITHUB_REPO || CONNECTED_GITHUB_REPO);
    const rootDir = path.resolve(process.cwd());

    const rawToken = (typeof bodyToken === "string" && bodyToken.trim()) ? bodyToken.trim() : (process.env.GITHUB_TOKEN || loadStoredGitHubToken() || "");
    const token = rawToken.trim();
    if (token) {
      process.env.GITHUB_TOKEN = token;
      saveStoredGitHubToken(token);
    }

    // 1. Sync authoritative clan members dataset
    const allActiveMembers = await dbEngine.getMembers(false);
    const clanDataPath = path.resolve(rootDir, "siara-maina-clan-data.json");
    fs.writeFileSync(clanDataPath, JSON.stringify(allActiveMembers, null, 2), "utf-8");

    const serverMembersPath = path.resolve(rootDir, "server/data/members.json");
    fs.writeFileSync(serverMembersPath, JSON.stringify(allActiveMembers, null, 2), "utf-8");

    const rootMembersPath = path.resolve(rootDir, "data/members.json");
    if (!fs.existsSync(path.dirname(rootMembersPath))) {
      fs.mkdirSync(path.dirname(rootMembersPath), { recursive: true });
    }
    fs.writeFileSync(rootMembersPath, JSON.stringify(allActiveMembers, null, 2), "utf-8");

    // 2. Sync authoritative user directory (merge DB + optional client non-empty users without leaking hashes)
    const dbUsers = await dbEngine.getUsers();
    const combinedUsersInput = Array.isArray(bodyUsers) && bodyUsers.length > 0 ? [...dbUsers, ...bodyUsers] : dbUsers;
    const syncedUsers = writeCleanUserFilesForRepo(combinedUsersInput, actorName);

    // 3. Keep index.html & SiaraMainaInformatics.html clean without embedded records bloat
    const indexHtmlPath = path.resolve(rootDir, "index.html");
    const siaraHtmlPath = path.resolve(rootDir, "SiaraMainaInformatics.html");
    if (fs.existsSync(indexHtmlPath)) {
      const cleanHtml = sanitizeHtmlForGitHubClone(fs.readFileSync(indexHtmlPath, "utf-8"));
      fs.writeFileSync(indexHtmlPath, cleanHtml, "utf-8");
      fs.writeFileSync(siaraHtmlPath, cleanHtml, "utf-8");
    }

    // 4. Mirror public runtime/PWA assets to repo root for seamless GitHub Pages serving
    syncPublicRuntimeAssetsToRoot();

    // 5. Optionally update settings snapshot if provided
    if (bodySettings && typeof bodySettings === "object") {
      const settingsPath = path.resolve(rootDir, "siara-maina-settings.json");
      fs.writeFileSync(settingsPath, JSON.stringify(bodySettings, null, 2), "utf-8");
    }

    // 6. Apply explicit safe custom files (reject path traversal & secret filenames)
    const filesToUse = files && typeof files === "object" ? { ...files } : {};
    const forbiddenWriteRelPaths = new Set(["server/data/github_token.json", ".env", ".env.local", ".env.production"]);
    for (const [filePath, content] of Object.entries(filesToUse)) {
      const normRel = String(filePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
      if (!normRel || normRel.includes("..") || forbiddenWriteRelPaths.has(normRel) || /\.(key|pem)$/i.test(normRel)) continue;
      const target = path.resolve(rootDir, normRel);
      if (!target.startsWith(rootDir + path.sep)) continue;
      if (!fs.existsSync(path.dirname(target))) fs.mkdirSync(path.dirname(target), { recursive: true });
      let strContent = typeof content === "string" ? content : JSON.stringify(content, null, 2);
      if (/users\.json$/i.test(normRel)) {
        strContent = stripSensitiveUserFields(strContent);
      }
      fs.writeFileSync(target, strContent, "utf-8");
    }

    // 7. Write complete project configuration snapshot (with file inventory)
    const allFilesBeforeConfig = getAllAppFilesForPush();
    const projectConfigPath = path.resolve(rootDir, "siara-maina-project-config.json");
    const projectConfig = {
      project: "SiaraMaina Clan Informatics",
      version: "3.0.0",
      exportedAt: new Date().toISOString(),
      repository: repo,
      recordsCount: allActiveMembers.length,
      usersCount: syncedUsers.length,
      treeStylesCount: 8,
      environment: "production",
      scope: "Full Application Clone: Frontend, Backend Server, Configurations, Rules, PWA Assets, and Datasets",
      publishedFiles: allFilesBeforeConfig.map((f) => f.path.replace(/\\/g, "/")),
      features: {
        fullAppClone: true,
        eightTreeStyles: true,
        realtimeFirestore: true,
        googleSheetsBidirectionalSync: true,
        userManagementAndRBAC: true,
        customBranchPalettes: true,
        dynamicPrintStudio: true
      }
    };
    fs.writeFileSync(projectConfigPath, JSON.stringify(projectConfig, null, 2), "utf-8");

    const defaultCommitMsg = `Full application clone: all app configurations, codebase, users (${syncedUsers.length}) & clan dataset (${allActiveMembers.length} records)`;
    const commitMsg = (message && typeof message === "string" && message.trim()) ? message.trim() : defaultCommitMsg;

    // 8. Push via GitHub REST Git Database Trees API FIRST (preserves branch history & handles binary assets cleanly)
    let apiPushSuccess = false;
    let pushErrorDetails = "";
    let commitSha = "";
    let totalTrackedFiles = 0;
    let pushRateLimit: any = null;

    if (token) {
      try {
        const allFiles = getAllAppFilesForPush();
        const treeResult = await pushGitTreeViaAPI(repo, token, commitMsg, allFiles, "main");
        commitSha = treeResult.commitSha;
        totalTrackedFiles = treeResult.totalFilesPushed;
        pushRateLimit = treeResult.rateLimit || null;
        apiPushSuccess = true;
      } catch (treeErr: any) {
        pushErrorDetails = sanitizeTokenFromText(treeErr?.message || "GitHub Tree API push error", token);
        console.warn("[/api/github/push] Git Tree API note, checking fallbacks:", pushErrorDetails);
      }
    }

    // 9. Keep local .git repo synchronized / fallback Git CLI push if API push didn't run
    try {
      execSync("git config --global --add safe.directory '*'", { stdio: "pipe" });
      execSync('git config --global user.name "deodatusmaliti2-tech"', { stdio: "pipe" });
      execSync('git config --global user.email "deodatusmaliti2@gmail.com"', { stdio: "pipe" });
      if (!fs.existsSync(path.resolve(rootDir, ".git"))) {
        execSync("git init && git branch -M main", { stdio: "pipe" });
      }
      try {
        execSync(`git remote set-url origin https://github.com/${repo}.git`, { stdio: "pipe" });
      } catch {
        execSync(`git remote add origin https://github.com/${repo}.git`, { stdio: "pipe" });
      }
      execSync("git branch -M main", { stdio: "pipe" });
      execSync("git add -A", { stdio: "pipe" });
      try {
        execSync(`git commit -m ${JSON.stringify(commitMsg)}`, { stdio: "pipe" });
      } catch {}

      if (!commitSha) {
        commitSha = execSync("git rev-parse HEAD", { encoding: "utf-8" }).trim();
      }
      if (!totalTrackedFiles) {
        totalTrackedFiles = parseInt(execSync("git ls-files | wc -l", { encoding: "utf-8" }).trim(), 10) || getAllAppFilesForPush().length;
      }

      if (!apiPushSuccess && token) {
        try {
          execSync(`git push https://x-access-token:${token}@github.com/${repo}.git main`, { stdio: "pipe" });
          apiPushSuccess = true;
        } catch (gitPushErr: any) {
          pushErrorDetails = sanitizeTokenFromText(gitPushErr?.stderr?.toString() || gitPushErr?.message || pushErrorDetails, token);
        }
      }
    } catch (gitErr: any) {
      if (!apiPushSuccess) {
        pushErrorDetails = sanitizeTokenFromText(gitErr?.message || pushErrorDetails || "Git execution error", token);
      }
    }

    // Final targeted Contents API fallback only if both Tree API and Git CLI failed without permission denial
    const isPermErrEarly = pushErrorDetails.includes("403") || pushErrorDetails.includes("401") || pushErrorDetails.includes("Resource not accessible");
    if (!apiPushSuccess && token && !isPermErrEarly) {
      try {
        const fallbackFiles: Record<string, string> = {
          "index.html": sanitizeHtmlForGitHubClone(fs.readFileSync(indexHtmlPath, "utf-8")),
          "SiaraMainaInformatics.html": sanitizeHtmlForGitHubClone(fs.readFileSync(siaraHtmlPath, "utf-8")),
          "server.ts": fs.readFileSync(path.resolve(rootDir, "server.ts"), "utf-8"),
          "package.json": fs.readFileSync(path.resolve(rootDir, "package.json"), "utf-8"),
          "tsconfig.json": fs.readFileSync(path.resolve(rootDir, "tsconfig.json"), "utf-8"),
          "vite.config.ts": fs.readFileSync(path.resolve(rootDir, "vite.config.ts"), "utf-8"),
          "firebase-blueprint.json": fs.readFileSync(path.resolve(rootDir, "firebase-blueprint.json"), "utf-8"),
          "firestore.rules": fs.readFileSync(path.resolve(rootDir, "firestore.rules"), "utf-8"),
          "siara-maina-clan-data.json": JSON.stringify(allActiveMembers, null, 2),
          "siara-maina-users.json": fs.readFileSync(path.resolve(rootDir, "siara-maina-users.json"), "utf-8"),
          "siara-maina-project-config.json": JSON.stringify(projectConfig, null, 2)
        };
        for (const [filePath, content] of Object.entries(fallbackFiles)) {
          await pushFileToGitHubAPI(filePath, content, commitMsg, token, repo);
        }
        apiPushSuccess = true;
        totalTrackedFiles = Object.keys(fallbackFiles).length;
      } catch (apiErr: any) {
        pushErrorDetails = sanitizeTokenFromText(apiErr?.message || pushErrorDetails, token);
      }
    }

    const isPermissionError = !apiPushSuccess && (
      pushErrorDetails.includes("403") ||
      pushErrorDetails.includes("401") ||
      pushErrorDetails.includes("Resource not accessible") ||
      pushErrorDetails.includes("Permission to")
    );

    if (isPermissionError) {
      appendGitHubLog({
        action: "PUSH",
        status: "FAILED",
        repo,
        branch: "main",
        recordsCount: allActiveMembers.length,
        rateLimit: pushRateLimit,
        httpStatus: 403,
        error: pushErrorDetails,
        message: `GitHub push failed (HTTP 403): ${pushErrorDetails}`,
        author: actorName,
      });
      return res.status(403).json({
        success: false,
        error: "GitHub write permission denied (HTTP 403). Please verify your Personal Access Token has 'Contents: Read and write' or 'repo' permissions.",
        details: pushErrorDetails
      });
    }

    if (!apiPushSuccess && pushErrorDetails) {
      appendGitHubLog({
        action: "PUSH",
        status: "FAILED",
        repo,
        branch: "main",
        recordsCount: allActiveMembers.length,
        rateLimit: pushRateLimit,
        httpStatus: 500,
        error: pushErrorDetails,
        message: `GitHub push failed: ${pushErrorDetails}`,
        author: actorName,
      });
      return res.status(500).json({
        success: false,
        error: `GitHub push failed: ${pushErrorDetails}`
      });
    }

    appendGitHubLog({
      action: "PUSH",
      status: "SUCCESS",
      commitSha: commitSha || "ok",
      repo,
      branch: "main",
      recordsCount: allActiveMembers.length,
      rateLimit: pushRateLimit,
      httpStatus: 200,
      message: `Complete application clone (${totalTrackedFiles} files, ${syncedUsers.length} users, ${allActiveMembers.length} records) published to ${repo}`,
      author: actorName,
    });

    try {
      await dbEngine.addAuditLog({
        id: "log-" + Date.now(),
        eventType: "GITHUB_PUSH",
        action: `Complete application clone published to ${repo}: ${commitMsg} (${totalTrackedFiles} files)`,
        actorEmail: adminUser?.email || "deodatusmaliti2@gmail.com",
        targetId: commitSha.slice(0, 7) || "local",
        timestamp: new Date().toISOString(),
      });
    } catch {}

    res.json({
      success: true,
      repo,
      branch: "main",
      commitSha: commitSha || "ok",
      totalFilesPushed: totalTrackedFiles || getAllAppFilesForPush().length,
      recordsCount: allActiveMembers.length,
      usersCount: syncedUsers.length,
      rateLimit: pushRateLimit,
      message: `🎉 Complete application clone (${totalTrackedFiles} files, ${syncedUsers.length} registered users & ${allActiveMembers.length} clan records) successfully pushed to GitHub (${repo})!`,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("[GitHub Push] Error:", err);
    res.status(500).json({ success: false, error: sanitizeTokenFromText(err.message || "Unknown error pushing to GitHub") });
  }
});

apiRouter.all("/github/pull", requireAdmin, async (req: Request, res: Response) => {
  try {
    const adminUser = (req as any).user;
    const actorName = (adminUser && (adminUser.displayName || adminUser.email)) || "Deodatus Maliti";
    const reqRepo = (req.body?.repo || req.query?.repo || "").toString().trim();
    const repo = reqRepo || process.env.GITHUB_REPO || CONNECTED_GITHUB_REPO;
    const branch = ((req.body?.branch || req.query?.branch || "main") + "").trim() || "main";
    const headerToken = req.headers["x-github-token"];
    const passedToken = Array.isArray(headerToken) ? headerToken[0] : headerToken;
    const token = (
      (typeof req.body?.token === "string" && req.body.token.trim())
        ? req.body.token.trim()
        : (typeof passedToken === "string" && passedToken.trim() ? passedToken.trim() : (process.env.GITHUB_TOKEN || loadStoredGitHubToken() || ""))
    );

    let records: any[] = [];
    let pulledUsers: any[] = [];
    let pulledSettings: any = null;
    let pulledProjectConfig: any = null;
    let commitSha: string | null = null;
    let rateLimit: any = null;

    if (fs.existsSync(path.resolve(process.cwd(), ".git"))) {
      try {
        if (token) {
          execSync(`git remote set-url origin https://x-access-token:${token}@github.com/${repo}.git`, { stdio: "pipe" });
        }
        execSync(`git fetch origin ${branch} && git reset --mixed origin/${branch}`, { stdio: "pipe" });
        try {
          execSync(`git remote set-url origin https://github.com/${repo}.git`, { stdio: "pipe" });
        } catch {}
        commitSha = execSync("git rev-parse HEAD", { encoding: "utf-8" }).trim();
      } catch (gitErr: any) {
        console.warn("[GitHub Pull] Git fetch note:", sanitizeTokenFromText(gitErr.message, token));
      }
    }

    const fetchRemoteJson = async (relPath: string) => {
      const ghHeaders: Record<string, string> = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "SiaraMaina-Clan-Informatics-App",
      };
      if (token) ghHeaders["Authorization"] = `Bearer ${token}`;

      const apiUrl = `https://api.github.com/repos/${repo}/contents/${relPath}?ref=${encodeURIComponent(branch)}`;
      try {
        const r = await fetch(apiUrl, { headers: ghHeaders });
        rateLimit = parseGitHubRateLimitHeaders(r) || rateLimit;
        if (r.ok) {
          const j: any = await r.json();
          if (j && j.sha && !commitSha) commitSha = j.sha;
          if (j && typeof j.content === "string") {
            const raw = Buffer.from(j.content.replace(/\s+/g, ""), "base64").toString("utf-8");
            return JSON.parse(raw);
          }
        }
      } catch {}

      try {
        const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${relPath}?t=${Date.now()}`;
        const rr = await fetch(rawUrl);
        if (rr.ok) {
          return await rr.json();
        }
      } catch {}
      return null;
    };

    const [remoteData, remoteUsersRaw, remoteSettings, remoteConfig] = await Promise.all([
      fetchRemoteJson("siara-maina-clan-data.json"),
      fetchRemoteJson("siara-maina-users.json"),
      fetchRemoteJson("siara-maina-settings.json"),
      fetchRemoteJson("siara-maina-project-config.json"),
    ]);

    if (Array.isArray(remoteData)) records = remoteData;
    if (Array.isArray(remoteUsersRaw)) pulledUsers = remoteUsersRaw;
    else if (remoteUsersRaw && Array.isArray(remoteUsersRaw.users)) pulledUsers = remoteUsersRaw.users;
    if (remoteSettings && typeof remoteSettings === "object") pulledSettings = remoteSettings;
    if (remoteConfig && typeof remoteConfig === "object") pulledProjectConfig = remoteConfig;

    // Fallback to local checked-out files if remote API unreachable
    if (records.length === 0) {
      const dataPath = path.resolve(process.cwd(), "siara-maina-clan-data.json");
      if (fs.existsSync(dataPath)) {
        try { records = JSON.parse(fs.readFileSync(dataPath, "utf-8")) || []; } catch {}
      }
    }
    if (pulledUsers.length === 0) {
      const usersFile = path.resolve(process.cwd(), "siara-maina-users.json");
      if (fs.existsSync(usersFile)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(usersFile, "utf-8"));
          pulledUsers = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.users) ? parsed.users : []);
        } catch {}
      }
    }
    pulledUsers = dbEngine.deduplicateUsersList(pulledUsers);

    // Merge missing users into backend directory without overwriting higher authoritative Firestore roles
    if (pulledUsers.length > 0) {
      try {
        const currentDbUsers = await dbEngine.getUsers();
        const existingEmails = new Set(currentDbUsers.map((u) => String(u.email || "").toLowerCase().trim()).filter(Boolean));
        for (const pu of pulledUsers) {
          const em = String(pu.email || "").toLowerCase().trim();
          if (em && !existingEmails.has(em)) {
            await dbEngine.upsertUser(pu);
          }
        }
      } catch {}
    }

    appendGitHubLog({
      action: "PULL",
      status: "SUCCESS",
      commitSha: commitSha || "ok",
      repo,
      branch,
      recordsCount: records.length,
      rateLimit,
      httpStatus: 200,
      message: `Pulled ${records.length} clan records & ${pulledUsers.length} users from ${repo}@${branch}`,
      author: actorName,
    });

    res.json({
      success: true,
      repo,
      branch,
      commitSha,
      rateLimit,
      recordsCount: records.length,
      usersCount: pulledUsers.length,
      records,
      users: pulledUsers,
      settings: pulledSettings,
      projectConfig: pulledProjectConfig,
      message: `Successfully pulled latest project files, users (${pulledUsers.length}) & clan dataset (${records.length} records) from ${repo}!`,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("[GitHub Pull] Error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. Google Sheets Web App Proxy (uses shared serialized queue from ./sheetsQueue)

// Stateful in-memory mock Google Sheet store for automated diagnostics (starts empty; ?action=reset populates test fixtures when invoked)
let mockSheetDatabase: any[] = [];

// Mock Google Sheets Web App Endpoint for local testing & automated diagnostics (Admin only)
apiRouter.all("/sheets/mock-echo", requireAdmin, (req: Request, res: Response) => {
  const method = req.method;
  const body = req.body;
  const query = req.query;

  if (method === "POST") {
    const items = Array.isArray(body)
      ? body
      : (body?.members && Array.isArray(body.members))
        ? body.members
        : (body?.member && typeof body.member === "object")
          ? [body.member]
          : [body];

    let deletedCount = 0;
    let addedCount = 0;
    let updatedCount = 0;

    for (const item of items) {
      if (!item || typeof item !== "object") continue;

      if (item.action === "delete" || item.deleted === true) {
        const idsToDelete = new Set<string>();
        if (Array.isArray(item.ids)) item.ids.forEach((v: any) => v && idsToDelete.add(String(v).toLowerCase().trim()));
        if (item.id) String(item.id).split(",").forEach((v: string) => v.trim() && idsToDelete.add(v.toLowerCase().trim()));
        if (item.recordId) idsToDelete.add(String(item.recordId).toLowerCase().trim());
        const targetEmail = String(item.email || "").toLowerCase().trim();
        const targetFn = String(item.firstName || "").toLowerCase().trim();
        const targetLn = String(item.lastName || "").toLowerCase().trim();

        const prevCount = mockSheetDatabase.length;
        mockSheetDatabase = mockSheetDatabase.filter((row: any) => {
          const rowId = String(row["Member ID"] || row.id || "").toLowerCase().trim();
          const rowEmail = String(row["Email Address"] || row.email || "").toLowerCase().trim();
          const rowFn = String(row["First Name"] || row.firstName || "").toLowerCase().trim();
          const rowLn = String(row["Last Name"] || row.lastName || "").toLowerCase().trim();
          if (rowId && idsToDelete.has(rowId)) return false;
          if (targetEmail && rowEmail === targetEmail) return false;
          if (targetFn && targetLn && rowFn === targetFn && rowLn === targetLn) return false;
          if (targetFn && !targetLn && rowFn === targetFn && !rowLn) return false;
          return true;
        });
        deletedCount += prevCount - mockSheetDatabase.length;
        continue;
      }

      const itemId = String(item["Member ID"] || item.id || item.recordId || "").trim();
      const itemFn = String(item["First Name"] || item.firstName || "").trim();
      const itemMn = String(item["Middle Name"] || item.middleName || "").trim();
      const itemLn = String(item["Last Name"] || item.lastName || "").trim();
      const itemEmail = String(item["Email Address"] || item.email || "").toLowerCase().trim();
      if (!itemFn && !itemMn && !itemLn && !itemEmail && !itemId) continue;

      let existingIdx = mockSheetDatabase.findIndex((r: any) => {
        const rId = String(r["Member ID"] || r.id || "").trim();
        const rEmail = String(r["Email Address"] || r.email || "").toLowerCase().trim();
        return (itemId && rId === itemId) || (itemEmail && rEmail === itemEmail);
      });

      // Pass 2: Match by Name (full name or single-name row), prioritizing blank Member ID rows for in-place ID write-back
      if (existingIdx < 0 && (itemFn || itemLn)) {
        const fnL = itemFn.toLowerCase();
        const lnL = itemLn.toLowerCase();
        existingIdx = mockSheetDatabase.findIndex((r: any) => {
          const rId = String(r["Member ID"] || r.id || "").trim();
          const rFn = String(r["First Name"] || r.firstName || "").toLowerCase().trim();
          const rLn = String(r["Last Name"] || r.lastName || "").toLowerCase().trim();
          if (rId) return false;
          if (fnL && lnL) return rFn === fnL && rLn === lnL;
          if (fnL && !lnL) return rFn === fnL && !rLn;
          if (!fnL && lnL) return !rFn && rLn === lnL;
          return false;
        });
        if (existingIdx < 0) {
          existingIdx = mockSheetDatabase.findIndex((r: any) => {
            const rFn = String(r["First Name"] || r.firstName || "").toLowerCase().trim();
            const rLn = String(r["Last Name"] || r.lastName || "").toLowerCase().trim();
            if (fnL && lnL) return rFn === fnL && rLn === lnL;
            if (fnL && !lnL) return rFn === fnL && !rLn;
            return false;
          });
        }
      }

      const rawEchoLife = String(item["Life Status"] ?? item.lifeStatus ?? "").trim();
      const echoLife =
        (item.deceased === true || item.deceased === "true" || rawEchoLife.toLowerCase() === "deceased")
          ? "Deceased"
          : (rawEchoLife.toLowerCase() === "living" ? "Living" : (rawEchoLife === "" && (Object.prototype.hasOwnProperty.call(item, "lifeStatus") || Object.prototype.hasOwnProperty.call(item, "Life Status")) ? "" : (item.deceased === false ? "Living" : "")));
      const formatted: any = {
        "Member ID": itemId || `rec-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        "First Name": itemFn,
        "Middle Name": itemMn,
        "Last Name": itemLn,
        "Email Address": item["Email Address"] || item.email || "",
        "Family Clan": item["Family Clan"] ?? item.branchType ?? item.branch ?? "",
        "Life Status": echoLife
      };

      if (existingIdx >= 0) {
        mockSheetDatabase[existingIdx] = { ...mockSheetDatabase[existingIdx], ...formatted };
        updatedCount++;
      } else {
        mockSheetDatabase.push(formatted);
        addedCount++;
      }
    }

    return res.json({
      result: "success",
      success: true,
      scriptVersion: "4.0",
      autoIdSupported: true,
      deleted: deletedCount,
      updated: updatedCount,
      added: addedCount,
      total: mockSheetDatabase.length,
      received: body,
      timestamp: new Date().toISOString()
    });
  }

  // Helper GET action for testing blank Member ID rows added directly on Sheet
  if (query.action === "add_blank_id") {
    mockSheetDatabase.push({
      "Member ID": "",
      "First Name": String(query.firstName || ""),
      "Middle Name": String(query.middleName || ""),
      "Last Name": String(query.lastName || ""),
      "Email Address": String(query.email || ""),
      "Family Clan": String(query.clan || "heritage"),
      "Life Status": "Living"
    });
    return res.json({ result: "added_blank_id", total: mockSheetDatabase.length });
  }

  // GET: simulate returning rows or GET deletion
  if (query.action === "delete") {
    const idsToDelete = query.ids ? String(query.ids).split(",").map(s => s.trim()) : (query.id ? [String(query.id).trim()] : []);
    const targetEmail = String(query.email || "").toLowerCase().trim();

    const prevCount = mockSheetDatabase.length;
    mockSheetDatabase = mockSheetDatabase.filter((row: any) => {
      const rowId = String(row["Member ID"] || row.id || "").trim();
      const rowEmail = String(row["Email Address"] || row.email || "").toLowerCase().trim();
      if (idsToDelete.length > 0 && idsToDelete.includes(rowId)) return false;
      if (targetEmail && rowEmail === targetEmail) return false;
      return true;
    });
    const deletedCount = prevCount - mockSheetDatabase.length;

    return res.json({ result: "deleted", count: deletedCount, remaining: mockSheetDatabase.length });
  }

  if (query.action === "reset") {
    mockSheetDatabase = [
      {
        "Member ID": "rec_sample_1",
        "First Name": "Alice",
        "Middle Name": "K",
        "Last Name": "Maina",
        "Email Address": "alice@test.com",
        "Family Clan": "maina",
        "Life Status": "Living"
      },
      {
        "Member ID": "rec_sample_2",
        "First Name": "Ben",
        "Middle Name": "M",
        "Last Name": "Siara",
        "Email Address": "ben@test.com",
        "Family Clan": "siara",
        "Life Status": "Living"
      }
    ];
    return res.json({ result: "reset", total: mockSheetDatabase.length });
  }

  res.json(mockSheetDatabase);
});

apiRouter.post("/sheets/push", requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const { webAppUrl, member, members } = req.body;
    if (!webAppUrl) {
      return res.status(400).json({ success: false, error: "Missing webAppUrl" });
    }
    let payload = members || member;
    if (!payload) {
      return res.status(400).json({ success: false, error: "Missing member payload" });
    }

    if (Array.isArray(payload)) {
      payload = payload.map(formatMemberForSheets);
    } else {
      payload = formatMemberForSheets(payload);
    }

    const targetUrl = normalizeTargetUrl(webAppUrl);
    resetSheetSyncSignature();
    const outcome = await runSerializedGoogleSheetsTask(() => postToGoogleSheetsWithRetry(targetUrl, payload, 2, 20000));

    if (!outcome.ok) {
      console.warn("[Sheets Push Proxy Notice]: Remote sheet reported:", outcome.errorMessage || "Remote sheet access issue");
      return res.json({ success: false, error: outcome.errorMessage || "Remote sheet access issue", data: outcome.parsed });
    }

    const pushedArr = Array.isArray(payload) ? payload : [payload];
    recordSheetSeenMembers(pushedArr);
    addMembersToAuthoritativeSheetSnapshot(pushedArr);

    res.json({ success: true, response: outcome.text, data: outcome.parsed });
  } catch (err: any) {
    console.warn("[Sheets Push Proxy Notice]:", err.message || err);
    res.status(500).json({ success: false, error: err.message });
  }
});

apiRouter.post("/sheets/delete", requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const { webAppUrl, id, email, clanMemberNumber, firstName, middleName, lastName, name, names, ids, action } = req.body;
    if (!webAppUrl) {
      return res.status(400).json({ success: false, error: "Missing webAppUrl" });
    }

    const outcome = await executeDirectSheetsDelete(webAppUrl, {
      id,
      email,
      clanMemberNumber,
      firstName,
      middleName,
      lastName,
      name,
      names,
      ids,
      action,
    });

    if (!outcome.ok) {
      console.warn("[Sheets Delete Proxy Notice]:", outcome.errorMessage || "Remote sheet access issue");
      return res.json({ success: false, error: outcome.errorMessage || "Remote sheet access issue", data: outcome.parsed });
    }

    res.json({ success: true, response: outcome.text, data: outcome.parsed });
  } catch (err: any) {
    console.warn("[Sheets Delete Proxy Notice]:", err.message || err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Dedicated photo upload endpoint that deposits photo into Google Drive folder 1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3 and returns direct view URLs
apiRouter.post(["/upload/photo", "/sheets/upload-photo"], requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const { image, base64, filename, folderId, webAppUrl, firstName, middleName, lastName, memberName, clanMemberNumber } = req.body || {};
    const rawData = String(image || base64 || "").trim();
    if (!rawData) {
      return res.status(400).json({ success: false, error: "Missing image payload." });
    }

    const driveFolderId = folderId || "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3";
    const cleanExt = (filename && filename.includes(".")) ? path.extname(filename) : ".jpg";
    const cleanBase64 = rawData.replace(/^data:image\/\w+;base64,/, "");
    
    // Content-based MD5 hash for absolute deduplication
    const contentHash = crypto.createHash("md5").update(cleanBase64).digest("hex");

    // Construct recognizable filename containing member's First, Middle, and Last Name
    let nameSlug = "";
    const rawName = String(memberName || "").trim();
    if (rawName) {
      nameSlug = rawName.replace(/[^a-zA-Z0-9_\- ]/g, "").replace(/\s+/g, "_");
    } else if (firstName || middleName || lastName) {
      nameSlug = [firstName, middleName, lastName].map(s => String(s || "").trim()).filter(Boolean).join("_").replace(/[^a-zA-Z0-9_\-]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
    }
    if (clanMemberNumber && String(clanMemberNumber).trim()) {
      const cleanCnum = String(clanMemberNumber).trim().replace(/[^a-zA-Z0-9]/g, "");
      nameSlug = nameSlug ? `${nameSlug}_${cleanCnum}` : cleanCnum;
    }

    const baseName = nameSlug
      ? `${nameSlug}_clan_photo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${cleanExt}`
      : `clan_photo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${cleanExt}`;

    // Read existing Drive URL cache
    const driveCacheFile = path.resolve(process.cwd(), "data", "migrated_photos_cache.json");
    let driveCache: Record<string, string> = {};
    if (fs.existsSync(driveCacheFile)) {
      try {
        driveCache = JSON.parse(fs.readFileSync(driveCacheFile, "utf-8"));
      } catch(e) {}
    }

    // Deduplication check: If this exact photo content or filename was already uploaded to Google Drive
    const cachedDriveUrl = driveCache[contentHash] || (filename && driveCache[filename]);
    if (cachedDriveUrl) {
      return res.json({
        success: true,
        url: cachedDriveUrl,
        photoUrl: cachedDriveUrl,
        viewUrl: cachedDriveUrl,
        source: "google_drive_cache",
        cached: true,
        folderId: driveFolderId,
        filename: filename || baseName
      });
    }

    // 1. Save local copy for offline resilience
    const uploadsDir = path.resolve(process.cwd(), "public", "uploads");
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    const filePath = path.join(uploadsDir, baseName);
    try {
      fs.writeFileSync(filePath, Buffer.from(cleanBase64, "base64"));
    } catch(e) {}

    // 2. Deposit into user's Google Drive folder via Google Apps Script Web App
    let targetUrl = String(webAppUrl || "").trim();
    if (!targetUrl && fs.existsSync(spreadsheetConfigFile)) {
      try {
        const sheetCfg = JSON.parse(fs.readFileSync(spreadsheetConfigFile, "utf-8"));
        targetUrl = sheetCfg.webAppUrl || sheetCfg.spreadsheetId;
      } catch(e) {}
    }
    if (!targetUrl) {
      targetUrl = "https://script.google.com/macros/s/AKfycbyLlYZ3pw4-5ENtn_wf6tInqNRAPmHCdDmzJx40g2hUPNVyK3XOcleP9_MaGqktg6V2/exec";
    }

    let driveResult: any = null;
    let driveRawText = "";
    if (targetUrl && targetUrl.includes("script.google.com")) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000);
        const resp = await fetch(targetUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "uploadPhoto",
            folderId: driveFolderId,
            filename: baseName,
            base64: cleanBase64,
            mimeType: cleanExt === ".png" ? "image/png" : (cleanExt === ".webp" ? "image/webp" : "image/jpeg")
          }),
          redirect: "follow",
          signal: controller.signal
        });
        clearTimeout(timeout);
        driveRawText = await resp.text();
        try { driveResult = JSON.parse(driveRawText); } catch(e) {}
      } catch(dErr: any) {
        console.warn("[Upload Photo] Google Drive upload notice:", dErr.message);
      }
    }

    if (driveResult && (driveResult.url || driveResult.photoUrl)) {
      const gDriveUrl = driveResult.url || driveResult.photoUrl;

      // Update cache immediately with both content hash and filenames so no duplicate is ever created
      driveCache[contentHash] = gDriveUrl;
      driveCache[baseName] = gDriveUrl;
      if (filename) driveCache[filename] = gDriveUrl;
      try {
        fs.writeFileSync(driveCacheFile, JSON.stringify(driveCache, null, 2), "utf-8");
      } catch(e) {}

      return res.json({
        success: true,
        url: gDriveUrl,
        photoUrl: gDriveUrl,
        viewUrl: driveResult.viewUrl || gDriveUrl,
        fileId: driveResult.fileId,
        source: "google_drive",
        folderId: driveFolderId,
        filename: baseName
      });
    }

    const isDrivePermissionError = driveRawText.includes("DriveApp") ||
      (driveResult && driveResult.error && String(driveResult.error).toLowerCase().includes("permission"));

    // Fallback: Return server-hosted URL with actionable authorization diagnostic
    const localUrl = `/uploads/${baseName}`;
    res.json({
      success: true,
      url: localUrl,
      photoUrl: localUrl,
      source: "server_fallback",
      needsDriveAuth: isDrivePermissionError,
      driveError: driveResult?.error || (isDrivePermissionError ? "Google Drive authorization required in Google Apps Script editor. Click 'Run' on authorizeDrivePermissions." : null),
      folderId: driveFolderId,
      filename: baseName
    });
  } catch (err: any) {
    console.error("[/api/upload/photo] Error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Test Google Drive Folder Authorization Status (verifying both Folder Access and Write Capability)
apiRouter.post(["/sheets/test-drive", "/drive/test-auth", "/drive/test"], requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const { webAppUrl, folderId } = req.body || {};
    let targetUrl = String(webAppUrl || "").trim();
    if (!targetUrl && fs.existsSync(spreadsheetConfigFile)) {
      try {
        const sheetCfg = JSON.parse(fs.readFileSync(spreadsheetConfigFile, "utf-8"));
        targetUrl = sheetCfg.webAppUrl || sheetCfg.spreadsheetId;
      } catch(e) {}
    }
    if (!targetUrl) {
      targetUrl = "https://script.google.com/macros/s/AKfycbyLlYZ3pw4-5ENtn_wf6tInqNRAPmHCdDmzJx40g2hUPNVyK3XOcleP9_MaGqktg6V2/exec";
    }

    const driveFolderId = folderId || "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3";
    const testUrl = targetUrl + (targetUrl.includes("?") ? "&" : "?") + "action=testDrive&_cb=" + Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);

    const resp = await fetch(testUrl, { method: "GET", redirect: "follow", signal: controller.signal });
    clearTimeout(timeout);
    const text = await resp.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch(e) {}

    let canWrite = json && json.authorized === true && json.canWrite === true;
    let writeError = json?.writeError || null;

    // If canWrite was not explicitly confirmed by doGet (e.g. older deployment), actively probe write capability to prevent false positives
    if (!canWrite && targetUrl && targetUrl.includes("script.google.com")) {
      try {
        const probeController = new AbortController();
        const probeTimeout = setTimeout(() => probeController.abort(), 12000);
        const probeResp = await fetch(targetUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "uploadPhoto",
            folderId: driveFolderId,
            filename: ".siara_probe.txt",
            base64: "c2lhcmFfcHJvYmU=",
            mimeType: "text/plain",
            probeOnly: true
          }),
          redirect: "follow",
          signal: probeController.signal
        });
        clearTimeout(probeTimeout);
        const probeText = await probeResp.text();
        let probeJson: any = null;
        try { probeJson = JSON.parse(probeText); } catch(e) {}

        if (probeJson && (probeJson.url || probeJson.fileId || probeJson.result === "success" || probeJson.success === true)) {
          canWrite = true;
          writeError = null;
        } else if (probeJson && probeJson.error) {
          writeError = probeJson.error;
        } else if (probeText.includes("createFile") || probeText.includes("DriveApp") || probeText.includes("permission")) {
          writeError = probeText;
        }
      } catch(pErr: any) {
        writeError = pErr.message;
      }
    }

    if (canWrite) {
      return res.json({
        success: true,
        authorized: true,
        canWrite: true,
        folderName: json?.folderName || "SiaraMaina Clan Photos",
        folderId: driveFolderId,
        message: `✅ Google Drive folder connected and FULL WRITE permission verified! Ready to deposit photos into folder: ${json?.folderName || driveFolderId}`
      });
    }

    // If createFile lacks write permission
    const isPermissionError = writeError && (
      String(writeError).includes("permission") ||
      String(writeError).includes("DriveApp") ||
      String(writeError).includes("createFile")
    );
    const writeErrDesc = writeError || "DriveApp.Folder.createFile permission required";

    return res.json({
      success: false,
      authorized: false,
      needsDriveAuth: !!isPermissionError,
      canWrite: false,
      folderName: json?.folderName || "SiaraMaina Clan Photos",
      folderId: driveFolderId,
      error: `Google Drive write permission needed (${writeErrDesc}). In Google Apps Script editor: 1. In top dropdown select 'authorizeDrivePermissions' and click '▶ Run'. 2. Click 'Deploy' > 'Manage deployments' > Click ✏️ Edit > Change Version to 'New version' > Click 'Deploy'.`,
      raw: writeError || text
    });
  } catch(err: any) {
    res.status(500).json({ success: false, authorized: false, error: err.message });
  }
});

// Auto-migrate any previously cached local photos to Google Drive Folder
apiRouter.post(["/upload/migrate-local-photos", "/drive/migrate-photos", "/sheets/migrate-photos"], requireAdmin, async (req: Request, res: Response) => {
  try {
    const { webAppUrl, folderId } = req.body || {};
    let targetUrl = String(webAppUrl || "").trim();
    if (!targetUrl && fs.existsSync(spreadsheetConfigFile)) {
      try {
        const sheetCfg = JSON.parse(fs.readFileSync(spreadsheetConfigFile, "utf-8"));
        targetUrl = sheetCfg.webAppUrl || sheetCfg.spreadsheetId;
      } catch(e) {}
    }
    if (!targetUrl) {
      targetUrl = "https://script.google.com/macros/s/AKfycbyLlYZ3pw4-5ENtn_wf6tInqNRAPmHCdDmzJx40g2hUPNVyK3XOcleP9_MaGqktg6V2/exec";
    }

    const driveFolderId = folderId || "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3";
    const members = await dbEngine.getMembers(true);
    const uploadsDir = path.resolve(process.cwd(), "public", "uploads");

    // Gather all local photo files from public/uploads
    let localFiles: string[] = [];
    if (fs.existsSync(uploadsDir)) {
      localFiles = fs.readdirSync(uploadsDir).filter(f => /\.(jpg|jpeg|png|webp)$/i.test(f) && !f.startsWith("."));
    }

    const driveCacheFile = path.resolve(process.cwd(), "data", "migrated_photos_cache.json");
    let driveCache: Record<string, string> = {};
    if (fs.existsSync(driveCacheFile)) {
      try {
        driveCache = JSON.parse(fs.readFileSync(driveCacheFile, "utf-8"));
      } catch(e) {}
    }

    let migratedCount = 0;
    const migratedMembers: any[] = [];
    const errorsEncountered: string[] = [];
    const fileToDriveUrl: Record<string, string> = {};
    const migratedList: Array<{ filename: string; localUrl: string; driveUrl: string; memberId?: string; memberName?: string }> = [];

    // 1. Upload all local photo files to Google Drive folder (using cached mappings if already uploaded)
    for (const filename of localFiles) {
      const fullPath = path.join(uploadsDir, filename);
      if (!fs.existsSync(fullPath)) continue;

      const fileBuffer = fs.readFileSync(fullPath);
      const base64Data = fileBuffer.toString("base64");
      const contentHash = crypto.createHash("md5").update(base64Data).digest("hex");

      const cachedUrl = driveCache[filename] || driveCache[contentHash];
      if (cachedUrl) {
        fileToDriveUrl[filename] = cachedUrl;
        fileToDriveUrl[`/uploads/${filename}`] = cachedUrl;
        fileToDriveUrl[`uploads/${filename}`] = cachedUrl;
        migratedList.push({
          filename,
          localUrl: `/uploads/${filename}`,
          driveUrl: cachedUrl
        });
        migratedCount++;
        continue;
      }

      const cleanExt = path.extname(filename).toLowerCase();

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000);
        const resp = await fetch(targetUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "uploadPhoto",
            folderId: driveFolderId,
            filename: filename,
            base64: base64Data,
            mimeType: cleanExt === ".png" ? "image/png" : (cleanExt === ".webp" ? "image/webp" : "image/jpeg")
          }),
          redirect: "follow",
          signal: controller.signal
        });
        clearTimeout(timeout);
        const json: any = await resp.json().catch(() => null);

        if (json && (json.url || json.photoUrl)) {
          const gDriveUrl = json.url || json.photoUrl;
          fileToDriveUrl[filename] = gDriveUrl;
          fileToDriveUrl[`/uploads/${filename}`] = gDriveUrl;
          fileToDriveUrl[`uploads/${filename}`] = gDriveUrl;
          driveCache[filename] = gDriveUrl;
          driveCache[contentHash] = gDriveUrl;
          try {
            fs.writeFileSync(driveCacheFile, JSON.stringify(driveCache, null, 2), "utf-8");
          } catch(e) {}
          migratedList.push({
            filename,
            localUrl: `/uploads/${filename}`,
            driveUrl: gDriveUrl
          });
          migratedCount++;
        } else if (json && json.error) {
          errorsEncountered.push(json.error);
        }
      } catch(err: any) {
        errorsEncountered.push(err.message);
      }
    }

    // 2. Link migrated Google Drive URLs to all member records
    for (const member of members) {
      const p = String(member.photo || (member as any).storedPhoto || (member as any).photoUrl || (member as any).photoFile || "").trim();
      let newUrl = "";

      for (const [key, driveUrl] of Object.entries(fileToDriveUrl)) {
        if (p.includes(key) || p === key || p.toLowerCase().includes(key.toLowerCase())) {
          newUrl = driveUrl;
          break;
        }
      }

      // If member has base64 data URL directly, check cache first then upload if needed
      if (!newUrl && p.startsWith("data:image/")) {
        try {
          const cleanBase64 = p.replace(/^data:image\/\w+;base64,/, "");
          const contentHash = crypto.createHash("md5").update(cleanBase64).digest("hex");
          
          if (driveCache[contentHash]) {
            newUrl = driveCache[contentHash];
          } else {
            const ext = p.includes("png") ? ".png" : ".jpg";
            const nameSlug = [member.firstName, member.middleName, member.lastName].map(s => String(s || '').trim()).filter(Boolean).join('_').replace(/[^a-zA-Z0-9_\-]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
            const fn = nameSlug
              ? `${nameSlug}_clan_photo_${member.id || Date.now()}${ext}`
              : `clan_photo_${member.id || Date.now()}${ext}`;
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 60000);
            const resp = await fetch(targetUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "uploadPhoto",
                folderId: driveFolderId,
                filename: fn,
                base64: cleanBase64,
                mimeType: ext === ".png" ? "image/png" : "image/jpeg"
              }),
              redirect: "follow",
              signal: controller.signal
            });
            clearTimeout(timeout);
            const json: any = await resp.json().catch(() => null);
            if (json && (json.url || json.photoUrl)) {
              newUrl = json.url || json.photoUrl;
              driveCache[contentHash] = newUrl;
              driveCache[fn] = newUrl;
              try {
                fs.writeFileSync(driveCacheFile, JSON.stringify(driveCache, null, 2), "utf-8");
              } catch(e) {}
              migratedList.push({
                filename: fn,
                localUrl: "data:image/...",
                driveUrl: newUrl,
                memberId: member.id,
                memberName: `${member.firstName} ${member.lastName}`
              });
              migratedCount++;
            }
          }
        } catch(e) {}
      }

      if (newUrl) {
        member.photo = newUrl;
        (member as any).storedPhoto = newUrl;
        (member as any).photoUrl = newUrl;
        (member as any).photoFile = newUrl;
        await dbEngine.updateMember(member.id, member, "drive_migration");
        syncMemberToGoogleSheets(member);
        migratedMembers.push({ id: member.id, name: `${member.firstName} ${member.lastName}`, photoUrl: newUrl });
      }
    }

    // 3. Update local siara-maina-clan-data.json and data/members.json to ensure offline consistency
    const clanDataJsonPath = path.resolve(process.cwd(), "siara-maina-clan-data.json");
    if (fs.existsSync(clanDataJsonPath)) {
      try {
        const localMembers = JSON.parse(fs.readFileSync(clanDataJsonPath, "utf-8"));
        let updatedJson = false;
        for (const lm of localMembers) {
          const p = String(lm.photo || lm.storedPhoto || lm.photoUrl || lm.photoFile || "").trim();
          for (const [key, driveUrl] of Object.entries(fileToDriveUrl)) {
            if (p.includes(key) || p === key || p.toLowerCase().includes(key.toLowerCase())) {
              lm.photo = driveUrl;
              lm.storedPhoto = driveUrl;
              lm.photoUrl = driveUrl;
              lm.photoFile = driveUrl;
              updatedJson = true;
              break;
            }
          }
        }
        if (updatedJson) {
          fs.writeFileSync(clanDataJsonPath, JSON.stringify(localMembers, null, 2), "utf-8");
        }
      } catch(e) {}
    }

    const dataMembersPath = path.resolve(process.cwd(), "data", "members.json");
    if (fs.existsSync(dataMembersPath)) {
      try {
        const localMembers = JSON.parse(fs.readFileSync(dataMembersPath, "utf-8"));
        let updatedJson = false;
        for (const lm of localMembers) {
          const p = String(lm.photo || lm.storedPhoto || lm.photoUrl || lm.photoFile || "").trim();
          for (const [key, driveUrl] of Object.entries(fileToDriveUrl)) {
            if (p.includes(key) || p === key || p.toLowerCase().includes(key.toLowerCase())) {
              lm.photo = driveUrl;
              lm.storedPhoto = driveUrl;
              lm.photoUrl = driveUrl;
              lm.photoFile = driveUrl;
              updatedJson = true;
              break;
            }
          }
        }
        if (updatedJson) {
          fs.writeFileSync(dataMembersPath, JSON.stringify(localMembers, null, 2), "utf-8");
        }
      } catch(e) {}
    }

    // 4. Broadcast live sync pulse so all connected browser sessions receive the new Google Drive URLs
    if (migratedCount > 0) {
      const allActive = await dbEngine.getMembers(false);
      syncManager.broadcast("doc_change", {
        action: "UPDATE",
        collection: "members",
        records: allActive,
        count: allActive.length,
        author: "drive_migration",
        timestamp: new Date().toISOString()
      });
      syncManager.broadcast("sync_pulse", {
        action: "PHOTOS_MIGRATED",
        count: migratedCount,
        timestamp: new Date().toISOString()
      });
    }

    // 5. Return clear status
    if (migratedCount === 0) {
      if (errorsEncountered.length > 0) {
        const isPerm = errorsEncountered.some(e =>
          String(e).includes("permission") ||
          String(e).includes("createFile") ||
          String(e).includes("DriveApp")
        );
        return res.json({
          success: false,
          migratedCount: 0,
          needsDriveAuth: isPerm,
          error: isPerm
            ? `Google Drive write permission needed: ${errorsEncountered[0]}. In Apps Script editor: 1. In top dropdown select 'authorizeDrivePermissions' and click '▶ Run'. 2. Click 'Deploy' > 'Manage deployments' > Click ✏️ Edit > Change Version to 'New version' > Click 'Deploy'.`
            : `Upload notice: ${errorsEncountered[0]}`,
          errors: errorsEncountered,
          localFilesCount: localFiles.length
        });
      }
      return res.json({
        success: true,
        migratedCount: 0,
        message: "All member photos are already on Google Drive! No local cached photos were pending migration.",
        migrated: [],
        members: []
      });
    }

    res.json({
      success: true,
      migratedCount,
      migrated: migratedList,
      members: migratedMembers,
      fileMap: fileToDriveUrl,
      message: `Successfully migrated ${migratedCount} photo(s) to Google Drive folder ${driveFolderId}!`
    });
  } catch(err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Synchronize and health-check photos bidirectionally between Google Drive, App Database, and Google Sheets
apiRouter.post(["/drive/sync-photos", "/upload/sync-photos", "/sheets/sync-photos"], requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const { webAppUrl, folderId } = req.body || {};
    let targetUrl = String(webAppUrl || "").trim();
    if (!targetUrl && fs.existsSync(spreadsheetConfigFile)) {
      try {
        const sheetCfg = JSON.parse(fs.readFileSync(spreadsheetConfigFile, "utf-8"));
        targetUrl = sheetCfg.webAppUrl || sheetCfg.spreadsheetId;
      } catch(e) {}
    }

    const members = await dbEngine.getMembers(true);
    const driveCacheFile = path.resolve(process.cwd(), "data", "migrated_photos_cache.json");
    let driveCache: Record<string, string> = {};
    if (fs.existsSync(driveCacheFile)) {
      try {
        driveCache = JSON.parse(fs.readFileSync(driveCacheFile, "utf-8"));
      } catch(e) {}
    }

    let removedCount = 0;
    let addedCount = 0;
    const updatedMembersList: any[] = [];
    let cacheChanged = false;

    // 1. Health check existing Google Drive photo URLs on member records (Drive -> App/Sheet deletion detection)
    for (const member of members) {
      const p = String(member.photo || (member as any).storedPhoto || (member as any).photoUrl || (member as any).photoFile || "").trim();
      
      if (p && (p.includes("lh3.googleusercontent.com") || p.includes("drive.google.com"))) {
        let probeUrl = p;
        if (p.includes("lh3.googleusercontent.com/d/")) {
          const fileId = p.split("/d/")[1]?.split("?")[0]?.split("/")[0];
          if (fileId) probeUrl = `https://lh3.googleusercontent.com/d/${fileId}`;
        } else if (p.includes("drive.google.com/file/d/")) {
          const fileId = p.split("/file/d/")[1]?.split("/")[0]?.split("?")[0];
          if (fileId) probeUrl = `https://lh3.googleusercontent.com/d/${fileId}`;
        }

        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 6000);
          const probeResp = await fetch(probeUrl, { method: "HEAD", signal: controller.signal }).catch(() => null);
          clearTimeout(timeout);

          // If Google Drive returns 400 or 404, the photo was deleted from Google Drive!
          if (probeResp && (probeResp.status === 400 || probeResp.status === 404)) {
            console.log(`[Drive Photo Health] Photo deleted from Drive for member ${member.id} (${member.firstName} ${member.lastName}). Clearing link.`);
            member.photo = "";
            (member as any).storedPhoto = "";
            (member as any).photoUrl = "";
            (member as any).photoFile = "";
            await dbEngine.updateMember(member.id, member, "drive_photo_sync");
            updatedMembersList.push(member);
            removedCount++;

            // Clean up driveCache
            for (const [k, v] of Object.entries(driveCache)) {
              if (v === p || v === probeUrl) {
                delete driveCache[k];
                cacheChanged = true;
              }
            }
          }
        } catch(e) {}
      }
    }

    if (updatedMembersList.length > 0) {
      syncMemberToGoogleSheets(updatedMembersList);
    }

    // 2. Save updated driveCache if changed
    if (cacheChanged) {
      try {
        fs.writeFileSync(driveCacheFile, JSON.stringify(driveCache, null, 2), "utf-8");
      } catch(e) {}
    }

    // 3. Broadcast real-time SSE update if any members were updated
    if (updatedMembersList.length > 0) {
      const allActive = await dbEngine.getMembers(false);
      syncManager.broadcast("doc_change", {
        action: "UPDATE",
        collection: "members",
        records: allActive,
        count: allActive.length,
        author: "drive_photo_sync",
        timestamp: new Date().toISOString()
      });
      syncManager.broadcast("sync_pulse", {
        action: "PHOTOS_SYNCED",
        removedCount,
        addedCount,
        timestamp: new Date().toISOString()
      });
    }

    res.json({
      success: true,
      removedCount,
      addedCount,
      updatedMembersCount: updatedMembersList.length,
      message: removedCount > 0 || addedCount > 0
        ? `✅ Photo synchronization complete! Cleared ${removedCount} deleted Drive photo link(s) and synced ${addedCount} photo(s) across app & Google Sheet.`
        : "✅ All Google Drive photos are healthy and fully synchronized with app & Google Sheet!"
    });
  } catch(err: any) {
    console.error("[/api/drive/sync-photos] Error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

const formatGoogleSheetCsvUrl = (url: string): string => {
  if (!url) return "";
  const trimmed = url.trim();
  if (trimmed.includes("script.google.com")) return trimmed;

  const idMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_\-]+)/);
  if (idMatch && idMatch[1] && !trimmed.includes("/d/e/")) {
    const spreadsheetId = idMatch[1];
    const gidMatch = trimmed.match(/[?&#]gid=([0-9]+)/);
    const gid = gidMatch ? gidMatch[1] : "";
    return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv` + (gid ? `&gid=${gid}` : "");
  }

  if (trimmed.includes("/spreadsheets/d/e/")) {
    if (trimmed.includes("output=csv") || trimmed.includes("format=csv")) return trimmed;
    const pubBase = trimmed.replace(/\/(pubhtml|pub|edit|view).*/, "");
    return `${pubBase}/pub?output=csv`;
  }

  return trimmed;
};

// Webhook endpoint to accept instant edit/change notifications from Google Sheets Apps Script triggers
apiRouter.all("/sheets/webhook", (req: Request, res: Response, next: NextFunction) => {
  const configuredSecret = process.env.SHEETS_WEBHOOK_SECRET;
  const providedSecret = String(req.headers["x-webhook-secret"] || "");
  if (configuredSecret && providedSecret) {
    const a = Buffer.from(configuredSecret);
    const b = Buffer.from(providedSecret);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return next();
    }
  }
  return requireEditorOrAdmin(req, res, next);
}, async (req: Request, res: Response) => {
  try {
    const payload = req.body || {};
    const membersToProcess = Array.isArray(payload.members)
      ? payload.members
      : (payload.member ? [payload.member] : (Array.isArray(payload) ? payload : []));

    if (membersToProcess.length > 0) {
      const result = await dbEngine.importMembersBatch(membersToProcess, "google_sheet_webhook");
      syncManager.broadcast("doc_change", {
        action: "IMPORT_SHEET",
        collection: "members",
        records: result.members,
        count: result.members.length,
        author: "google_sheet_webhook",
        timestamp: new Date().toISOString()
      });
      syncManager.broadcast("sync_pulse", {
        action: "SHEET_WEBHOOK_MUTATION",
        count: result.members.length,
        timestamp: new Date().toISOString()
      });
      return res.json({ success: true, message: `Webhook processed ${result.members.length} members`, result });
    }

    // Lightweight change ping (e.g. from Apps Script installable onEdit/onChange trigger): immediately pull adds, edits, AND deletions
    if (isSheetsEnabled()) {
      resetSheetSyncSignature();
      const syncResult = await serverSyncSheetToApp({ force: true });
      const activeNow = await dbEngine.getMembers(false);
      return res.json({
        success: true,
        message: "Instant Google Sheets sync completed via webhook",
        count: activeNow.length,
        syncResult,
      });
    }

    res.json({ success: true, message: "Webhook received" });
  } catch (err: any) {
    console.error("[Sheets Webhook] Error:", err.message || err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Explicit endpoint to trigger immediate background sheet sync
apiRouter.post(["/sheets/sync", "/sheets/force-sync"], requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    await serverSyncSheetToApp({ force: true });
    const records = await dbEngine.getMembers(false);
    res.json({
      success: true,
      count: records.length,
      members: records,
      records,
      message: "Server background sheet sync triggered and executed successfully."
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Proxy to fetch Google Sheet CSV or Apps Script JSON bypassing CORS / redirects (Editor or Admin only)
apiRouter.post(["/sheets/fetch-csv", "/sheets/fetch-data"], requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const { url } = req.body;
    if (!url) {
      return res.status(400).json({ success: false, error: "Please enter a valid Google Sheet or Apps Script Web App URL." });
    }

    let fetchUrl = formatGoogleSheetCsvUrl(normalizeTargetUrl(url));
    try {
      const parsedTarget = new URL(fetchUrl);
      if (parsedTarget.protocol !== "https:" || (parsedTarget.hostname !== "docs.google.com" && parsedTarget.hostname !== "script.google.com")) {
        return res.status(400).json({ success: false, error: "Only HTTPS Google Sheets or Google Apps Script URLs are allowed." });
      }
    } catch {
      return res.status(400).json({ success: false, error: "Invalid URL format." });
    }
    const isAppsScript = fetchUrl.includes("script.google.com");
    const cacheBusterUrl = fetchUrl + (fetchUrl.includes("?") ? "&" : "?") + "_cb=" + Date.now();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);

    const resp = await fetch(cacheBusterUrl, {
      method: "GET",
      redirect: "follow",
      headers: {
        "Accept": isAppsScript ? "application/json, text/plain, */*" : "text/csv, text/plain, */*",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Pragma": "no-cache"
      },
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (!resp.ok) {
      return res.status(resp.status).json({
        success: false,
        error: `HTTP error ${resp.status} fetching spreadsheet. Verify link sharing permissions or Web App deployment.`
      });
    }

    const rawText = await resp.text();

    if (!isAppsScript && (rawText.includes("<!DOCTYPE html") || rawText.includes("<html") || rawText.includes("accounts.google.com"))) {
      return res.status(403).json({
        success: false,
        error: "Google Sheet link is not publicly accessible. Please share your Google Sheet with 'Anyone with the link can view'."
      });
    }

    let isJson = false;
    let parsedData: any = null;

    try {
      const trimmed = rawText.trim();
      if ((trimmed.startsWith("[") && trimmed.endsWith("]")) || (trimmed.startsWith("{") && trimmed.endsWith("}"))) {
        const parsedObj = JSON.parse(trimmed);
        if (Array.isArray(parsedObj)) {
          parsedData = parsedObj;
        } else if (parsedObj && Array.isArray(parsedObj.data)) {
          parsedData = parsedObj.data;
        } else if (parsedObj && Array.isArray(parsedObj.members)) {
          parsedData = parsedObj.members;
        } else if (parsedObj && Array.isArray(parsedObj.records)) {
          parsedData = parsedObj.records;
        } else {
          parsedData = parsedObj;
        }
        isJson = true;
      }
    } catch (e) {}

    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.json({
      success: true,
      isJson,
      data: parsedData,
      csv: rawText,
      text: rawText
    });
  } catch (err: any) {
    if (err.name === "AbortError" || String(err.message || "").toLowerCase().includes("aborted")) {
      console.warn("[Sheets Fetch Data] Request timed out or aborted by client (Google Apps Script slow response).");
    } else {
      console.error("[Sheets Fetch Data] Error:", err.message || err);
    }
    const isAbort = err.name === "AbortError" || String(err.message || "").toLowerCase().includes("aborted");
    const errMsg = isAbort ? "Google Sheets fetch timed out. Please check your network or spreadsheet sharing permissions." : (err.message || "Failed to fetch spreadsheet data.");
    res.status(500).json({ success: false, error: errMsg });
  }
});

// Test connection to Google Sheet or Apps Script Web App (Editor or Admin only)
apiRouter.post("/sheets/test-connection", requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    const { webAppUrl, sheetUrl } = req.body;
    const testUrl = (webAppUrl || sheetUrl || "").trim();
    if (!testUrl) {
      return res.status(400).json({ success: false, error: "Please provide a Google Sheets or Web App URL to test." });
    }

    const isAppsScript = testUrl.includes("script.google.com");
    let fetchUrl = normalizeTargetUrl(testUrl);
    if (!isAppsScript && (fetchUrl.includes("/edit") || fetchUrl.includes("/view"))) {
      fetchUrl = fetchUrl.replace(/\/edit.*$/, "").replace(/\/view.*$/, "") + "/export?format=csv";
    }
    try {
      const parsedTarget = new URL(fetchUrl);
      if (parsedTarget.protocol !== "https:" || (parsedTarget.hostname !== "docs.google.com" && parsedTarget.hostname !== "script.google.com")) {
        return res.status(400).json({ success: false, error: "Only HTTPS Google Sheets or Google Apps Script URLs are allowed." });
      }
    } catch {
      return res.status(400).json({ success: false, error: "Invalid URL format." });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);

    const start = Date.now();
    const resp = await fetch(fetchUrl, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal
    });
    clearTimeout(timeout);
    const latencyMs = Date.now() - start;

    if (!resp.ok) {
      return res.json({
        success: false,
        reachable: false,
        status: resp.status,
        latencyMs,
        error: `Remote returned HTTP ${resp.status}. Please check permissions.`
      });
    }

    const bodyText = await resp.text();
    let recordCount = 0;
    try {
      if (bodyText.trim().startsWith("[")) {
        const arr = JSON.parse(bodyText.trim());
        if (Array.isArray(arr)) recordCount = arr.length;
      } else {
        const lines = bodyText.trim().split("\n").filter(l => l.trim().length > 0);
        recordCount = Math.max(0, lines.length - 1);
      }
    } catch(e) {}

    res.json({
      success: true,
      reachable: true,
      status: resp.status,
      type: isAppsScript ? "Google Apps Script Web App" : "Google Sheets CSV Export",
      latencyMs,
      recordCount,
      message: `Successfully connected to Google Sheet (${latencyMs}ms). Detected ~${recordCount} record(s).`
    });
  } catch (err: any) {
    res.status(500).json({ success: false, reachable: false, error: err.message });
  }
});

// 10. Centralized Spreadsheet Configuration
export const DEFAULT_SPREADSHEET_ID = "1vL7c7VnL1k8QTtF5pmgk0vY5TGHnRfB6RVSJoFeWdvk";
export const DEFAULT_SPREADSHEET_URL = "https://docs.google.com/spreadsheets/d/1vL7c7VnL1k8QTtF5pmgk0vY5TGHnRfB6RVSJoFeWdvk/edit";

apiRouter.get(["/db/spreadsheet", "/sheets/config"], requireEditorOrAdmin, async (req: Request, res: Response) => {
  try {
    if (fs.existsSync(spreadsheetConfigFile)) {
      const data = JSON.parse(fs.readFileSync(spreadsheetConfigFile, "utf-8"));
      const resolvedSpreadsheetId = (data.spreadsheetId && !data.spreadsheetId.includes("macros/s")) ? data.spreadsheetId : DEFAULT_SPREADSHEET_ID;
      const resolvedSheetUrl = data.sheetUrl || `https://docs.google.com/spreadsheets/d/${resolvedSpreadsheetId}/edit`;
      return res.json({
        url: data.webAppUrl || DEFAULT_SHEETS_WEB_APP_URL,
        webAppUrl: data.webAppUrl || DEFAULT_SHEETS_WEB_APP_URL,
        sheetUrl: resolvedSheetUrl,
        spreadsheetId: resolvedSpreadsheetId,
        folderId: data.driveFolderId || "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3",
        driveFolderId: data.driveFolderId || "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3",
        spreadsheetTitle: data.spreadsheetTitle || "SiaraMaina Clan Informatics - Master Database",
        ...data,
      });
    }
    res.json({
      url: DEFAULT_SHEETS_WEB_APP_URL,
      webAppUrl: DEFAULT_SHEETS_WEB_APP_URL,
      sheetUrl: DEFAULT_SPREADSHEET_URL,
      spreadsheetId: DEFAULT_SPREADSHEET_ID,
      folderId: "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3",
      driveFolderId: "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3",
      spreadsheetTitle: "SiaraMaina Clan Informatics - Master Database",
    });
  } catch (e: any) {
    res.json({
      url: DEFAULT_SHEETS_WEB_APP_URL,
      webAppUrl: DEFAULT_SHEETS_WEB_APP_URL,
      sheetUrl: DEFAULT_SPREADSHEET_URL,
      spreadsheetId: DEFAULT_SPREADSHEET_ID,
      folderId: "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3",
      driveFolderId: "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3",
      spreadsheetTitle: "SiaraMaina Clan Informatics - Master Database",
    });
  }
});

apiRouter.post("/db/spreadsheet", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { spreadsheetId, spreadsheetTitle, webAppUrl, sheetUrl } = req.body;
    const current = fs.existsSync(spreadsheetConfigFile)
      ? JSON.parse(fs.readFileSync(spreadsheetConfigFile, "utf-8"))
      : {};

    const updated = {
      ...current,
      spreadsheetId: (spreadsheetId !== undefined ? spreadsheetId : current.spreadsheetId || "").trim(),
      spreadsheetTitle: (spreadsheetTitle || current.spreadsheetTitle || "SiaraMaina Clan Informatics - Master Database").trim(),
      webAppUrl: (webAppUrl !== undefined ? webAppUrl : current.webAppUrl || sheetUrl || "").trim(),
      sheetUrl: (sheetUrl !== undefined ? sheetUrl : current.sheetUrl || "").trim(),
      updatedAt: new Date().toISOString()
    };

    fs.writeFileSync(spreadsheetConfigFile, JSON.stringify(updated, null, 2), "utf-8");
    res.json({ success: true, config: updated });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e.message });
  }
});

apiRouter.delete("/db/spreadsheet", requireAdmin, async (req: Request, res: Response) => {
  try {
    if (fs.existsSync(spreadsheetConfigFile)) {
      const current = JSON.parse(fs.readFileSync(spreadsheetConfigFile, "utf-8"));
      current.spreadsheetId = "";
      current.updatedAt = new Date().toISOString();
      fs.writeFileSync(spreadsheetConfigFile, JSON.stringify(current, null, 2), "utf-8");
    }
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// 8a. Contact & Enquiry Messaging (Routes to Official Admin Emails + Persistent Admin Inbox)
const OFFICIAL_ADMIN_EMAILS = ["deodatusmaliti2@gmail.com", "deodatusmaliti@yahoo.co.uk"] as const;
const CONTACT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const CONTACT_RATE_LIMIT_MAX = 10;
const contactRateLimitMap = new Map<string, number[]>();

function escapeHtmlText(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSimpleValidEmail(email: string): boolean {
  if (!email || email.length < 3 || email.length > 254) return false;
  if (/[\r\n]/.test(email)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

apiRouter.post("/contact", async (req: Request, res: Response) => {
  try {
    const clientIp = String(req.ip || req.socket?.remoteAddress || "unknown");
    const nowMs = Date.now();
    const recent = (contactRateLimitMap.get(clientIp) || []).filter(
      (ts) => nowMs - ts < CONTACT_RATE_LIMIT_WINDOW_MS
    );
    if (recent.length >= CONTACT_RATE_LIMIT_MAX) {
      return res.status(429).json({
        success: false,
        error: "Too many enquiries submitted recently. Please wait a few minutes before sending another message.",
      });
    }
    recent.push(nowMs);
    contactRateLimitMap.set(clientIp, recent);

    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ success: false, error: "Invalid request payload." });
    }

    const rawName = body.name;
    const rawEmail = body.email;
    const rawSubject = body.subject;
    const rawMessage = body.message;
    const rawRecipient = body.recipientEmail;

    if (typeof rawName !== "string" || typeof rawEmail !== "string" || typeof rawMessage !== "string") {
      return res.status(400).json({ success: false, error: "Name, email, and message must be valid text." });
    }
    if (rawSubject !== undefined && typeof rawSubject !== "string") {
      return res.status(400).json({ success: false, error: "Subject must be valid text." });
    }
    if (rawRecipient !== undefined && typeof rawRecipient !== "string") {
      return res.status(400).json({ success: false, error: "Recipient email selection is invalid." });
    }

    const name = rawName.replace(/[\r\n]+/g, " ").trim();
    const email = rawEmail.trim().toLowerCase();
    const subject = (rawSubject ? rawSubject.replace(/[\r\n]+/g, " ").trim() : "") || "SiaraMaina Clan Portal Enquiry";
    const message = rawMessage.trim();
    const recipientChoice = String(rawRecipient || "deodatusmaliti2@gmail.com").trim().toLowerCase();

    if (!name || name.length > 120) {
      return res.status(400).json({ success: false, error: "Please provide your name (max 120 characters)." });
    }
    if (!isSimpleValidEmail(email)) {
      return res.status(400).json({ success: false, error: "Please enter a valid email address." });
    }
    if (subject.length > 200) {
      return res.status(400).json({ success: false, error: "Subject must be 200 characters or fewer." });
    }
    if (message.length < 2 || message.length > 4000) {
      return res.status(400).json({ success: false, error: "Please enter a message between 2 and 4000 characters." });
    }

    let targetRecipients: string[];
    if (recipientChoice === "both") {
      targetRecipients = [...OFFICIAL_ADMIN_EMAILS];
    } else if (recipientChoice === "deodatusmaliti@yahoo.co.uk") {
      targetRecipients = ["deodatusmaliti@yahoo.co.uk"];
    } else {
      targetRecipients = ["deodatusmaliti2@gmail.com"];
    }

    const recipientLabel = targetRecipients.join(", ");
    const inquiryId = "inq-" + Date.now() + "-" + crypto.randomBytes(3).toString("hex");
    const createdAt = new Date().toISOString();

    let emailDispatched = false;
    let emailDispatchChannel = "portal_inbox";

    const resendKey = String(process.env.RESEND_API_KEY || "").trim();
    if (resendKey) {
      try {
        const fromAddress = String(process.env.CONTACT_FROM_EMAIL || "").trim() || "SiaraMaina Clan Portal <onboarding@resend.dev>";
        const htmlBody = [
          `<div style="font-family:Georgia,serif;max-width:640px;margin:0 auto;padding:24px;border:1px solid #d7e3d9;border-radius:10px;background:#fcfdfb;">`,
          `<p style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#7a5e22;margin:0 0 6px;">SiaraMaina Clan Informatics · Contact Enquiry</p>`,
          `<h2 style="margin:0 0 16px;color:#103d2b;">${escapeHtmlText(subject)}</h2>`,
          `<p style="margin:4px 0;color:#2c3a32;"><strong>From:</strong> ${escapeHtmlText(name)} &lt;${escapeHtmlText(email)}&gt;</p>`,
          `<p style="margin:4px 0 16px;color:#2c3a32;"><strong>To Official Admin:</strong> ${escapeHtmlText(recipientLabel)}</p>`,
          `<div style="padding:16px;background:#ffffff;border:1px solid #d7e3d9;border-radius:8px;white-space:pre-wrap;line-height:1.6;color:#102218;">${escapeHtmlText(message)}</div>`,
          `<p style="margin:16px 0 0;font-size:12px;color:#5b6e61;">Submitted on ${escapeHtmlText(createdAt)}. Reply directly to this email to answer ${escapeHtmlText(name)}.</p>`,
          `</div>`,
        ].join("");

        const resendRes = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: fromAddress,
            to: targetRecipients,
            reply_to: email,
            subject: `[SiaraMaina Clan Enquiry] ${subject}`,
            text: `From: ${name} <${email}>\nTo: ${recipientLabel}\nSubject: ${subject}\nSubmitted: ${createdAt}\n\n${message}`,
            html: htmlBody,
          }),
        });
        if (resendRes.ok) {
          emailDispatched = true;
          emailDispatchChannel = "resend_email";
        } else {
          const errText = await resendRes.text().catch(() => "");
          console.warn("[Contact] Resend delivery notice:", resendRes.status, errText);
        }
      } catch (mailErr: any) {
        console.warn("[Contact] Email relay error (saved to portal inbox):", mailErr?.message || mailErr);
      }
    }

    const saved = await dbEngine.addContact({
      id: inquiryId,
      name,
      email,
      subject,
      message,
      recipientEmail: recipientLabel,
      status: "unread",
      emailDispatched,
      emailDispatchChannel,
      createdAt,
    });

    try {
      await dbEngine.addAuditLog({
        id: "log-" + Date.now() + "-" + crypto.randomBytes(2).toString("hex"),
        eventType: "CONTACT_INQUIRY_RECEIVED",
        action: `Contact enquiry from ${name} (${email}) addressed to ${recipientLabel}: "${subject}"`,
        actorEmail: email,
        targetId: inquiryId,
        timestamp: createdAt,
      });
    } catch {}

    syncManager.broadcast("contact_inquiry", {
      id: inquiryId,
      action: "CONTACT_INQUIRY_RECEIVED",
      createdAt,
    });

    res.json({
      success: true,
      id: saved.id,
      recipientEmail: recipientLabel,
      emailDispatched,
      emailDispatchChannel,
      message: emailDispatched
        ? `Your message has been delivered to ${recipientLabel} and saved in the Administrator's portal inbox.`
        : `Your message has been delivered to the Administrator's portal inbox for ${recipientLabel}.`,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to submit message." });
  }
});

async function requireStrictAdmin(req: Request, res: Response, next: express.NextFunction) {
  const user = await authenticateRequest(req);
  if (!user) {
    return res.status(401).json({
      success: false,
      error: "UNAUTHORIZED: Administrator sign-in is required.",
    });
  }
  const emailLow = String(user.email || "").toLowerCase().trim();
  const isOwner = emailLow === "deodatusmaliti2@gmail.com" || emailLow === "deodatusmaliti@yahoo.co.uk";
  if ((user.active === false || user.approved === false) && !isOwner) {
    return res.status(403).json({
      success: false,
      error: "FORBIDDEN: Your account is not active or approved.",
    });
  }
  const role = String(user.role || "").toLowerCase().trim();
  if (role !== "admin" && !isOwner) {
    return res.status(403).json({
      success: false,
      error: "FORBIDDEN: Only Administrators are permitted.",
    });
  }
  (req as any).user = user;
  next();
}

apiRouter.get("/contact", requireStrictAdmin, async (_req: Request, res: Response) => {
  try {
    const contacts = await dbEngine.getContacts();
    const unreadCount = contacts.filter((c) => c.status === "unread").length;
    res.json({
      success: true,
      count: contacts.length,
      unreadCount,
      contacts,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to load contact enquiries." });
  }
});

apiRouter.patch("/contact/:id", requireStrictAdmin, async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || "").trim();
    const status = String(req.body?.status || "").trim();
    if (!id || !["unread", "read", "replied"].includes(status)) {
      return res.status(400).json({ success: false, error: "Valid enquiry ID and status are required." });
    }
    const updated = await dbEngine.updateContactStatus(id, status as "unread" | "read" | "replied");
    if (!updated) {
      return res.status(404).json({ success: false, error: "Enquiry not found." });
    }
    res.json({ success: true, contact: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to update enquiry." });
  }
});

apiRouter.delete("/contact/:id", requireStrictAdmin, async (req: Request, res: Response) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!id) {
      return res.status(400).json({ success: false, error: "Enquiry ID is required." });
    }
    const removed = await dbEngine.deleteContact(id);
    if (!removed) {
      return res.status(404).json({ success: false, error: "Enquiry not found." });
    }
    res.json({ success: true, id });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to delete enquiry." });
  }
});

// 8b. Secure Member Photo Proxy for Family Tree Exports (PNG / JPG / SVG / PDF / HTML)
const ALLOWED_EXPORT_IMAGE_MIME = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/bmp",
]);

const STATIC_TRUSTED_IMAGE_SUFFIXES = [
  "hostingersite.com",
  "googleusercontent.com",
  "drive.google.com",
  "drive.usercontent.google.com",
  "storage.googleapis.com",
  "firebasestorage.googleapis.com",
  "raw.githubusercontent.com",
  "user-images.githubusercontent.com",
  "avatars.githubusercontent.com",
  "res.cloudinary.com",
  "i.imgur.com",
  "images.unsplash.com",
  "wp.com",
];

let memberPhotoHostsCache: { expiresAt: number; hosts: Set<string> } = {
  expiresAt: 0,
  hosts: new Set<string>(),
};

async function getRecordedMemberPhotoHosts(): Promise<Set<string>> {
  if (Date.now() < memberPhotoHostsCache.expiresAt) {
    return memberPhotoHostsCache.hosts;
  }
  const hosts = new Set<string>();
  try {
    const members = await dbEngine.getMembers(false);
    for (const m of members) {
      const candidates = [m.photo, m.storedPhoto, m.photoUrl, m.photoFile];
      for (const raw of candidates) {
        if (typeof raw !== "string" || !raw.startsWith("http")) continue;
        try {
          const parsed = new URL(raw.trim());
          if (parsed.hostname) hosts.add(parsed.hostname.toLowerCase());
        } catch {
          // ignore malformed stored strings
        }
      }
    }
  } catch {
    // fallback to static allowlist only
  }
  memberPhotoHostsCache = { expiresAt: Date.now() + 60_000, hosts };
  return hosts;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (!clean) return true;
  if (clean.startsWith("::ffff:")) {
    return isPrivateOrReservedIp(clean.slice(7));
  }
  const ver = net.isIP(clean);
  if (ver === 4) {
    const parts = clean.split(".").map((n) => parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ver === 6) {
    if (clean === "::" || clean === "::1") return true;
    if (clean.startsWith("fc") || clean.startsWith("fd")) return true;
    if (clean.startsWith("fe8") || clean.startsWith("fe9") || clean.startsWith("fea") || clean.startsWith("feb")) return true;
    if (clean.startsWith("ff")) return true;
    return false;
  }
  return true;
}

async function validateSafeExportImageUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid photo URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only HTTP/HTTPS photo URLs are permitted.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials in photo URLs are not permitted.");
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("Blocked host.");
  }

  if (net.isIP(host) && isPrivateOrReservedIp(host)) {
    throw new Error("Blocked private IP host.");
  }

  const matchesStaticHost = STATIC_TRUSTED_IMAGE_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith("." + suffix)
  );
  if (!matchesStaticHost) {
    const memberHosts = await getRecordedMemberPhotoHosts();
    if (!memberHosts.has(host)) {
      throw new Error("Photo host is not in the trusted member photo allowlist.");
    }
  }

  const resolved = await dns.promises.lookup(host, { all: true });
  if (!resolved || resolved.length === 0) {
    throw new Error("Unable to resolve photo host.");
  }
  for (const entry of resolved) {
    if (isPrivateOrReservedIp(entry.address)) {
      throw new Error("Photo host resolved to a restricted network address.");
    }
  }

  return parsed;
}

apiRouter.get("/export/image-proxy", async (req: Request, res: Response) => {
  try {
    const rawUrl = String(req.query.url || "").trim();
    if (!rawUrl || rawUrl.length > 2048) {
      return res.status(400).json({ success: false, error: "Missing or invalid photo URL." });
    }

    let currentUrl = await validateSafeExportImageUrl(rawUrl);
    let response: globalThis.Response | null = null;

    for (let hop = 0; hop < 4; hop++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        response = await fetch(currentUrl.toString(), {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            Accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
            "User-Agent": "SiaraMaina-TreeExporter/1.0",
          },
        });
      } finally {
        clearTimeout(timeout);
      }

      if (response.status >= 300 && response.status < 400) {
        const loc = response.headers.get("location");
        if (!loc) break;
        const nextUrl = new URL(loc, currentUrl).toString();
        currentUrl = await validateSafeExportImageUrl(nextUrl);
        continue;
      }
      break;
    }

    if (!response || !response.ok) {
      return res.status(502).json({ success: false, error: "Upstream photo could not be fetched." });
    }

    const rawMime = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const safeMime = ALLOWED_EXPORT_IMAGE_MIME.has(rawMime)
      ? (rawMime === "image/jpg" ? "image/jpeg" : rawMime)
      : "";
    if (!safeMime) {
      return res.status(415).json({ success: false, error: "Upstream resource is not a supported raster image." });
    }

    const maxBytes = 8 * 1024 * 1024;
    const contentLength = parseInt(response.headers.get("content-length") || "0", 10);
    if (contentLength > maxBytes) {
      return res.status(413).json({ success: false, error: "Photo exceeds maximum export size." });
    }

    const arrayBuf = await response.arrayBuffer();
    if (arrayBuf.byteLength > maxBytes || arrayBuf.byteLength === 0) {
      return res.status(413).json({ success: false, error: "Photo payload invalid or too large." });
    }

    res.setHeader("Content-Type", safeMime);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(Buffer.from(arrayBuf));
  } catch (err: any) {
    res.status(400).json({ success: false, error: err?.message || "Could not proxy member photo." });
  }
});

// 8b. Database Metrics & Admin-Only Single Google Sheet Backup in Google Drive (No CSV Files)
const DEFAULT_BACKUP_DRIVE_FOLDER_ID = "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3";
const backupsDir = path.resolve(process.cwd(), "data", "backups");
const driveBackupsLogFile = path.join(backupsDir, "drive_backups_log.json");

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

function formatBackupBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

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

function buildAllMembersSheetGrid(members: any[]): { headers: string[]; rows: string[][]; sortedCount: number } {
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
          value = "Living";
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

function readDriveBackupsLog(): Record<string, any> {
  try {
    if (fs.existsSync(driveBackupsLogFile)) {
      const parsed = JSON.parse(fs.readFileSync(driveBackupsLogFile, "utf-8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    }
  } catch {}
  return {};
}

function writeDriveBackupsLog(logMap: Record<string, any>) {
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

function computeLocalDatabaseFootprintBytes(): number {
  const candidateFiles = [
    path.resolve(process.cwd(), "data", "members.json"),
    path.resolve(process.cwd(), "data", "users.json"),
    path.resolve(process.cwd(), "data", "cloud_database.json"),
  ];
  let total = 0;
  for (const filePath of candidateFiles) {
    try {
      if (fs.existsSync(filePath)) {
        total += fs.statSync(filePath).size;
      }
    } catch {}
  }
  return total;
}

apiRouter.get("/metrics", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const stats = await dbEngine.getStats();
    const baseMetrics = metricsEngine.getMetrics();
    const dbBytes = computeLocalDatabaseFootprintBytes();
    res.json({
      ...baseMetrics,
      storage: {
        databaseSizeBytes: dbBytes,
        databaseSizeFormatted: formatBackupBytes(dbBytes),
        maxStorageCapacity: "1,000 GB",
        totalRecords: stats.totalRecords || 0,
        totalUsers: stats.totalUsers || 0,
      },
      stats,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to load database metrics." });
  }
});

let activeSheetBackupPromise: Promise<any> | null = null;
const completedBackupsByRequestId = new Map<string, { expiresAt: number; payload: any }>();
let lastCompletedSheetBackup: { timestamp: number; folderId: string; memberCount: number; payload: any } | null = null;

apiRouter.post("/db/backup", requireStrictAdmin, async (req: Request, res: Response) => {
  try {
    const actor = (req as any).user;
    const requestId = String(req.body?.requestId || "").trim().slice(0, 120);

    // 1. Idempotency check by requestId
    if (requestId) {
      const cached = completedBackupsByRequestId.get(requestId);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json({ ...cached.payload, deduplicated: true });
      }
    }

    // 2. Join any currently in-flight backup execution instead of creating a second copy
    if (activeSheetBackupPromise) {
      const sharedPayload = await activeSheetBackupPromise;
      return res.json({ ...sharedPayload, deduplicated: true });
    }

    let activeMembers = await dbEngine.getMembers(false);
    if ((!Array.isArray(activeMembers) || activeMembers.length === 0) && Array.isArray(req.body?.records) && req.body.records.length > 0) {
      activeMembers = req.body.records.slice(0, 10000);
    }

    const { headers, rows, sortedCount } = buildAllMembersSheetGrid(activeMembers);

    // Resolve configured Google Drive Folder ID & Apps Script Web App URL safely
    let sheetCfg: any = {};
    try {
      if (fs.existsSync(spreadsheetConfigFile)) {
        sheetCfg = JSON.parse(fs.readFileSync(spreadsheetConfigFile, "utf-8")) || {};
      }
    } catch {}

    const requestedFolderId = String(req.body?.folderId || "").trim();
    const configuredFolderId = String(sheetCfg.driveFolderId || sheetCfg.folderId || "").trim();
    const folderId = /^[a-zA-Z0-9_-]{10,120}$/.test(requestedFolderId)
      ? requestedFolderId
      : (/^[a-zA-Z0-9_-]{10,120}$/.test(configuredFolderId) ? configuredFolderId : DEFAULT_BACKUP_DRIVE_FOLDER_ID);
    const driveFolderUrl = `https://drive.google.com/drive/folders/${folderId}`;

    // 3. Prevent accidental double-click / auto-run + manual-button duplicate within 20 seconds
    if (
      lastCompletedSheetBackup &&
      Date.now() - lastCompletedSheetBackup.timestamp < 20_000 &&
      lastCompletedSheetBackup.folderId === folderId &&
      lastCompletedSheetBackup.memberCount === sortedCount &&
      lastCompletedSheetBackup.payload?.sheetSaved
    ) {
      return res.json({ ...lastCompletedSheetBackup.payload, deduplicated: true });
    }

    const requestedWebApp = String(req.body?.webAppUrl || "").trim();
    const configuredWebApp = String(sheetCfg.webAppUrl || "").trim();
    const targetWebAppUrl = /^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/i.test(requestedWebApp)
      ? requestedWebApp
      : (/^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/i.test(configuredWebApp)
        ? configuredWebApp
        : DEFAULT_SHEETS_WEB_APP_URL);

    activeSheetBackupPromise = (async () => {
      const createdAt = new Date().toISOString();
      const readableStamp = createdAt.slice(0, 19).replace("T", " ").replace(/:/g, "-");
      const sheetTitle = `ZZ - SiaraMaina Clan Backup - ${readableStamp}`;

      let sheetSaved = false;
      let driveFileId = "";
      let driveViewUrl = "";
      let driveError: string | null = null;
      let needsScriptUpdate = false;
      let needsDriveAuth = false;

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
              requestId: requestId || undefined,
              folderId,
              title: sheetTitle,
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
        } else {
          needsDriveAuth =
            rawText.includes("DriveApp") ||
            rawText.includes("SpreadsheetApp") ||
            rawText.includes("accounts.google.com") ||
            Boolean(parsed?.error && String(parsed.error).toLowerCase().includes("permission"));

          if (parsed && parsed.result === "success" && !returnedId) {
            needsScriptUpdate = true;
            driveError = "Deployed Apps Script does not include createBackupSheet (v4.2) yet.";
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
        const logMap = readDriveBackupsLog();
        logMap[driveFileId] = {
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
          createdAt,
          createdBy: actor?.email || "admin",
        };
        writeDriveBackupsLog(logMap);

        try {
          await dbEngine.addAuditLog({
            id: "log-" + Date.now() + "-" + crypto.randomBytes(2).toString("hex"),
            eventType: "DATABASE_GOOGLE_SHEET_BACKUP",
            action: `${actor?.email || "Admin"} saved Google Sheet backup "${sheetTitle}" (${sortedCount} members) in Google Drive (${driveFileId}).`,
            actorEmail: actor?.email || "admin",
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
          createdAt,
        });
      }

      const responsePayload = {
        success: true,
        sheetSaved,
        driveSaved: sheetSaved,
        needsScriptUpdate,
        needsDriveAuth,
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
      const payload = await activeSheetBackupPromise;
      res.json(payload);
    } finally {
      activeSheetBackupPromise = null;
    }
  } catch (err: any) {
    console.error("[/api/db/backup] Error:", err);
    res.status(500).json({ success: false, error: err?.message || "Failed to create Google Sheet database backup." });
  }
});

apiRouter.post("/db/backup/record-sheet", requireStrictAdmin, async (req: Request, res: Response) => {
  try {
    const actor = (req as any).user;
    const driveFileId = String(req.body?.fileId || "").trim();
    const title = String(req.body?.title || "").trim();
    const folderId = String(req.body?.folderId || DEFAULT_BACKUP_DRIVE_FOLDER_ID).trim();
    const memberCount = Number(req.body?.memberCount || 0) || 0;
    const rawViewUrl = String(req.body?.viewUrl || "").trim();

    if (!/^[a-zA-Z0-9_-]{10,120}$/.test(driveFileId)) {
      return res.status(400).json({ success: false, error: "Invalid Google Sheet file ID." });
    }
    if (!title || title.length > 200) {
      return res.status(400).json({ success: false, error: "Invalid backup sheet title." });
    }
    const safeFolderId = /^[a-zA-Z0-9_-]{10,120}$/.test(folderId) ? folderId : DEFAULT_BACKUP_DRIVE_FOLDER_ID;
    const driveFolderUrl = `https://drive.google.com/drive/folders/${safeFolderId}`;
    const driveViewUrl = /^https:\/\/(docs|drive)\.google\.com\//i.test(rawViewUrl)
      ? rawViewUrl
      : `https://docs.google.com/spreadsheets/d/${driveFileId}/edit`;
    const createdAt = new Date().toISOString();

    const logMap = readDriveBackupsLog();
    logMap[driveFileId] = {
      id: driveFileId,
      filename: title,
      title,
      format: "Google Sheet",
      memberCount,
      driveSaved: true,
      sheetSaved: true,
      driveFileId,
      driveViewUrl,
      driveFolderId: safeFolderId,
      driveFolderUrl,
      createdAt,
      createdBy: actor?.email || "admin",
    };
    writeDriveBackupsLog(logMap);

    try {
      await dbEngine.addAuditLog({
        id: "log-" + Date.now() + "-" + crypto.randomBytes(2).toString("hex"),
        eventType: "DATABASE_GOOGLE_SHEET_BACKUP",
        action: `${actor?.email || "Admin"} saved Google Sheet backup "${title}" (${memberCount} members) in Google Drive (${driveFileId}).`,
        actorEmail: actor?.email || "admin",
        targetId: driveFileId,
        timestamp: createdAt,
      });
    } catch {}

    syncManager.broadcast("backup_created", {
      filename: title,
      title,
      format: "Google Sheet",
      memberCount,
      driveSaved: true,
      sheetSaved: true,
      driveFileId,
      driveViewUrl,
      driveFolderId: safeFolderId,
      driveFolderUrl,
      createdAt,
    });

    res.json({
      success: true,
      sheetSaved: true,
      driveSaved: true,
      filename: title,
      title,
      format: "Google Sheet",
      memberCount,
      driveFileId,
      driveViewUrl,
      driveFolderId: safeFolderId,
      driveFolderUrl,
      createdAt,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to record Google Sheet backup." });
  }
});

apiRouter.get("/db/backups", requireStrictAdmin, async (_req: Request, res: Response) => {
  try {
    const driveLog = readDriveBackupsLog();
    const sheetBackups = Object.values(driveLog)
      .filter((entry: any) => entry && (entry.format === "Google Sheet" || entry.sheetSaved) && entry.driveFileId)
      .map((entry: any) => ({
        filename: entry.title || entry.filename,
        title: entry.title || entry.filename,
        format: "Google Sheet",
        createdAt: entry.createdAt,
        memberCount: entry.memberCount ?? null,
        driveSaved: true,
        sheetSaved: true,
        driveFileId: entry.driveFileId,
        driveViewUrl: entry.driveViewUrl || `https://docs.google.com/spreadsheets/d/${entry.driveFileId}/edit`,
        driveFolderId: entry.driveFolderId || DEFAULT_BACKUP_DRIVE_FOLDER_ID,
        driveFolderUrl: entry.driveFolderUrl || `https://drive.google.com/drive/folders/${DEFAULT_BACKUP_DRIVE_FOLDER_ID}`,
      }))
      .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));

    res.json({
      success: true,
      count: sheetBackups.length,
      driveFolderId: DEFAULT_BACKUP_DRIVE_FOLDER_ID,
      driveFolderUrl: `https://drive.google.com/drive/folders/${DEFAULT_BACKUP_DRIVE_FOLDER_ID}`,
      backups: sheetBackups,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to list Google Sheet backups." });
  }
});

apiRouter.get("/db/backups/:filename", requireStrictAdmin, async (req: Request, res: Response) => {
  try {
    const rawName = String(req.params.filename || "").trim();
    const safeName = path.basename(rawName);
    if (!safeName || safeName === "drive_backups_log.json" || !/^[a-zA-Z0-9._-]+\.json$/i.test(safeName)) {
      return res.status(400).json({ success: false, error: "Invalid snapshot filename." });
    }
    const resolved = path.resolve(backupsDir, safeName);
    if (!resolved.startsWith(backupsDir + path.sep) || !fs.existsSync(resolved)) {
      return res.status(404).json({ success: false, error: "Backup file not found." });
    }
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(resolved);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to download backup file." });
  }
});

// 8b. Admin Genealogy Data Health Scanner & One-Click Auto-Repair
apiRouter.get("/admin/data-health", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const members = await dbEngine.getMembers(false);
    const report = analyzeClanDataHealth(members);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to analyze clan data health." });
  }
});

apiRouter.post("/admin/data-health/repair", requireAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const result = await repairClanDataHealth(user?.email || "admin");
    res.json({ success: true, result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to repair clan data health." });
  }
});

// 8c. Admin Scheduled Automated Local Backups
apiRouter.get("/db/backup/schedule", requireStrictAdmin, async (_req: Request, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      schedule: getBackupSchedule(),
      snapshots: listAutoBackups(),
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to load backup schedule." });
  }
});

apiRouter.post("/db/backup/schedule", requireStrictAdmin, async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    const body = req.body || {};
    let snapshotResult: any = null;

    if (
      typeof body.enabled === "boolean" ||
      body.frequency === "daily" ||
      body.frequency === "weekly" ||
      typeof body.retentionCount === "number"
    ) {
      updateBackupSchedule(
        {
          enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
          frequency: body.frequency,
          retentionCount: typeof body.retentionCount === "number" ? body.retentionCount : undefined,
        },
        user?.email || "admin"
      );
    }

    if (body.runNow === true) {
      snapshotResult = await runAutoBackupNow(user?.email || "admin");
    }

    res.json({
      success: true,
      schedule: getBackupSchedule(),
      snapshots: listAutoBackups(),
      snapshotResult,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to update backup schedule." });
  }
});

apiRouter.get("/db/backup/auto/:filename", requireStrictAdmin, async (req: Request, res: Response) => {
  try {
    const resolved = resolveAutoBackupFile(String(req.params.filename || ""));
    if (!resolved) {
      return res.status(404).json({ success: false, error: "Auto-backup snapshot not found." });
    }
    const safeName = path.basename(resolved);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(resolved);
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || "Failed to download auto-backup snapshot." });
  }
});

// 9. API Fallback 404 Handler
apiRouter.all("*", (req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    error: `API route not found: ${req.method} ${req.originalUrl}`,
  });
});

// Global API Error Logger
apiRouter.use((err: any, req: Request, res: Response, next: any) => {
  console.error("API Error Log:", err);
  if (!res.headersSent) {
    res.status(500).json({ success: false, error: err.message });
  }
});

