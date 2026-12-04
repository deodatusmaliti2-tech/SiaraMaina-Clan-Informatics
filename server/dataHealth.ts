import crypto from "crypto";
import { ClanMemberRecord, dbEngine, resolveRelationReferencesInPool } from "./db";
import { syncManager } from "./sync";
import { isFirestoreEnabled, isSheetsEnabled, markPendingReconcile } from "./syncMode";
import { syncMemberToGoogleSheets } from "./sheetsQueue";

export type HealthIssueSeverity = "error" | "warning" | "info";
export type HealthIssueCategory =
  | "dangling_father"
  | "dangling_mother"
  | "dangling_spouse"
  | "dangling_sibling"
  | "self_reference"
  | "spouse_as_parent"
  | "asymmetric_spouse"
  | "asymmetric_sibling"
  | "impossible_date"
  | "duplicate_member";

export interface HealthIssue {
  id: string;
  severity: HealthIssueSeverity;
  category: HealthIssueCategory;
  memberId: string;
  memberName: string;
  relatedId?: string;
  relatedName?: string;
  message: string;
  autoRepairable: boolean;
}

export interface DataHealthReport {
  scannedAt: string;
  totalActiveMembers: number;
  healthScore: number; // 0-100
  summary: {
    danglingReferences: number;
    asymmetricLinks: number;
    dateAnomalies: number;
    potentialDuplicates: number;
    autoRepairableCount: number;
    totalIssues: number;
  };
  issues: HealthIssue[];
}

export interface DataHealthRepairResult {
  repairedAt: string;
  membersUpdated: number;
  danglingReferencesRemoved: number;
  selfReferencesRemoved: number;
  asymmetricSpousesFixed: number;
  asymmetricSiblingsFixed: number;
  updatedMemberIds: string[];
  reportAfter: DataHealthReport;
}

function fullNameOf(m: Partial<ClanMemberRecord> | undefined): string {
  if (!m) return "Unknown";
  return [m.firstName, m.middleName, m.lastName].filter(Boolean).join(" ").trim() || String(m.id || "Unknown");
}

function parseYear(raw?: string | null): number | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const isoMatch = s.match(/^(\d{4})/);
  if (isoMatch) {
    const yr = Number(isoMatch[1]);
    return yr >= 1600 && yr <= 2150 ? yr : null;
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    const yr = d.getFullYear();
    return yr >= 1600 && yr <= 2150 ? yr : null;
  }
  return null;
}

function parseDateMs(raw?: string | null): number | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s || /^\d{4}$/.test(s)) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

export function analyzeClanDataHealth(members: ClanMemberRecord[]): DataHealthReport {
  const active = resolveRelationReferencesInPool(
    (members || [])
      .filter((m) => m && m.id && !m.deleted)
      .map((m) => ({
        ...m,
        siblingIds: Array.isArray(m.siblingIds) ? [...m.siblingIds] : [],
      })),
    { onlyWhenActiveMatch: false }
  );
  const byId = new Map<string, ClanMemberRecord>();
  active.forEach((m) => byId.set(String(m.id), m));

  const issues: HealthIssue[] = [];
  const seenPairKeys = new Set<string>();
  const currentYear = new Date().getFullYear();

  let danglingReferences = 0;
  let asymmetricLinks = 0;
  let dateAnomalies = 0;
  let potentialDuplicates = 0;

  for (const m of active) {
    const mId = String(m.id);
    const mName = fullNameOf(m);

    // 1. Parent references
    const spouseRefId = m.spouseId ? String(m.spouseId).trim() : "";
    const fatherId = m.fatherId ? String(m.fatherId).trim() : "";
    if (fatherId) {
      if (fatherId === mId) {
        danglingReferences++;
        issues.push({
          id: `self-father-${mId}`,
          severity: "error",
          category: "self_reference",
          memberId: mId,
          memberName: mName,
          relatedId: fatherId,
          message: `${mName} references themselves as their own father.`,
          autoRepairable: true,
        });
      } else if (spouseRefId && fatherId === spouseRefId) {
        danglingReferences++;
        issues.push({
          id: `spouse-father-${mId}-${fatherId}`,
          severity: "error",
          category: "spouse_as_parent",
          memberId: mId,
          memberName: mName,
          relatedId: fatherId,
          relatedName: byId.has(fatherId) ? fullNameOf(byId.get(fatherId)) : fatherId,
          message: `${mName} lists their spouse (${fatherId}) as their father, causing duplicate tree branches.`,
          autoRepairable: true,
        });
      } else if (!byId.has(fatherId)) {
        danglingReferences++;
        issues.push({
          id: `dangling-father-${mId}-${fatherId}`,
          severity: "error",
          category: "dangling_father",
          memberId: mId,
          memberName: mName,
          relatedId: fatherId,
          message: `${mName} points to a missing or deleted father record (${fatherId}).`,
          autoRepairable: true,
        });
      }
    }

    const motherId = m.motherId ? String(m.motherId).trim() : "";
    if (motherId) {
      if (motherId === mId) {
        danglingReferences++;
        issues.push({
          id: `self-mother-${mId}`,
          severity: "error",
          category: "self_reference",
          memberId: mId,
          memberName: mName,
          relatedId: motherId,
          message: `${mName} references themselves as their own mother.`,
          autoRepairable: true,
        });
      } else if (spouseRefId && motherId === spouseRefId) {
        danglingReferences++;
        issues.push({
          id: `spouse-mother-${mId}-${motherId}`,
          severity: "error",
          category: "spouse_as_parent",
          memberId: mId,
          memberName: mName,
          relatedId: motherId,
          relatedName: byId.has(motherId) ? fullNameOf(byId.get(motherId)) : motherId,
          message: `${mName} lists their spouse (${motherId}) as their mother, causing duplicate tree branches.`,
          autoRepairable: true,
        });
      } else if (!byId.has(motherId)) {
        danglingReferences++;
        issues.push({
          id: `dangling-mother-${mId}-${motherId}`,
          severity: "error",
          category: "dangling_mother",
          memberId: mId,
          memberName: mName,
          relatedId: motherId,
          message: `${mName} points to a missing or deleted mother record (${motherId}).`,
          autoRepairable: true,
        });
      }
    }

    // 2. Spouse references & symmetry
    const spouseId = m.spouseId ? String(m.spouseId).trim() : "";
    if (spouseId) {
      if (spouseId === mId) {
        danglingReferences++;
        issues.push({
          id: `self-spouse-${mId}`,
          severity: "error",
          category: "self_reference",
          memberId: mId,
          memberName: mName,
          relatedId: spouseId,
          message: `${mName} lists themselves as their own spouse.`,
          autoRepairable: true,
        });
      } else if (!byId.has(spouseId)) {
        danglingReferences++;
        issues.push({
          id: `dangling-spouse-${mId}-${spouseId}`,
          severity: "error",
          category: "dangling_spouse",
          memberId: mId,
          memberName: mName,
          relatedId: spouseId,
          message: `${mName} points to a missing or deleted spouse record (${spouseId}).`,
          autoRepairable: true,
        });
      } else {
        const spouse = byId.get(spouseId)!;
        const reciprocalSpouseId = spouse.spouseId ? String(spouse.spouseId).trim() : "";
        if (!reciprocalSpouseId) {
          const pairKey = `spouse:${[mId, spouseId].sort().join("|")}`;
          if (!seenPairKeys.has(pairKey)) {
            seenPairKeys.add(pairKey);
            asymmetricLinks++;
            issues.push({
              id: `asym-spouse-${mId}-${spouseId}`,
              severity: "warning",
              category: "asymmetric_spouse",
              memberId: mId,
              memberName: mName,
              relatedId: spouseId,
              relatedName: fullNameOf(spouse),
              message: `${mName} lists ${fullNameOf(spouse)} as spouse, but ${fullNameOf(spouse)} has no reciprocal spouse link.`,
              autoRepairable: true,
            });
          }
        }
      }
    }

    // 3. Sibling references & symmetry
    const sibs = Array.isArray(m.siblingIds) ? m.siblingIds : [];
    const seenSibsForMember = new Set<string>();
    for (const rawSib of sibs) {
      const sibId = String(rawSib || "").trim();
      if (!sibId) continue;
      if (sibId === mId) {
        danglingReferences++;
        issues.push({
          id: `self-sib-${mId}`,
          severity: "error",
          category: "self_reference",
          memberId: mId,
          memberName: mName,
          relatedId: sibId,
          message: `${mName} lists themselves in their own siblings list.`,
          autoRepairable: true,
        });
        continue;
      }
      if (seenSibsForMember.has(sibId)) continue;
      seenSibsForMember.add(sibId);

      if (!byId.has(sibId)) {
        danglingReferences++;
        issues.push({
          id: `dangling-sib-${mId}-${sibId}`,
          severity: "error",
          category: "dangling_sibling",
          memberId: mId,
          memberName: mName,
          relatedId: sibId,
          message: `${mName} has a broken sibling link pointing to missing record (${sibId}).`,
          autoRepairable: true,
        });
      } else {
        const sib = byId.get(sibId)!;
        const sibList = Array.isArray(sib.siblingIds) ? sib.siblingIds.map((x) => String(x || "").trim()) : [];
        if (!sibList.includes(mId)) {
          const pairKey = `sib:${[mId, sibId].sort().join("|")}`;
          if (!seenPairKeys.has(pairKey)) {
            seenPairKeys.add(pairKey);
            asymmetricLinks++;
            issues.push({
              id: `asym-sib-${mId}-${sibId}`,
              severity: "warning",
              category: "asymmetric_sibling",
              memberId: mId,
              memberName: mName,
              relatedId: sibId,
              relatedName: fullNameOf(sib),
              message: `${mName} lists ${fullNameOf(sib)} as a sibling, but the link is missing on ${fullNameOf(sib)}'s profile.`,
              autoRepairable: true,
            });
          }
        }
      }
    }

    // 4. Date consistency checks (non-destructive review items)
    const dobYr = parseYear(m.dob);
    const dodYr = parseYear(m.dod);
    const dobMs = parseDateMs(m.dob);
    const dodMs = parseDateMs(m.dod);

    if (dobYr !== null && dobYr > currentYear + 1) {
      dateAnomalies++;
      issues.push({
        id: `future-dob-${mId}`,
        severity: "warning",
        category: "impossible_date",
        memberId: mId,
        memberName: mName,
        message: `${mName} has a birth date in the future (${m.dob}).`,
        autoRepairable: false,
      });
    }
    if (dobYr !== null && dodYr !== null) {
      const invalidOrder = (dobMs !== null && dodMs !== null) ? dodMs < dobMs : dodYr < dobYr;
      if (invalidOrder) {
        dateAnomalies++;
        issues.push({
          id: `dod-before-dob-${mId}`,
          severity: "error",
          category: "impossible_date",
          memberId: mId,
          memberName: mName,
          message: `${mName} has a death date (${m.dod}) earlier than their birth date (${m.dob}).`,
          autoRepairable: false,
        });
      }
    }
    if (dobYr !== null) {
      for (const [roleLabel, pid] of [["father", fatherId], ["mother", motherId]] as const) {
        if (pid && byId.has(pid)) {
          const parent = byId.get(pid)!;
          const pDobYr = parseYear(parent.dob);
          if (pDobYr !== null && dobYr <= pDobYr + 8) {
            dateAnomalies++;
            issues.push({
              id: `parent-age-${roleLabel}-${mId}`,
              severity: "warning",
              category: "impossible_date",
              memberId: mId,
              memberName: mName,
              relatedId: pid,
              relatedName: fullNameOf(parent),
              message: `${mName} (${m.dob}) is recorded as born too close to or earlier than their ${roleLabel} ${fullNameOf(parent)} (${parent.dob}).`,
              autoRepairable: false,
            });
          }
        }
      }
    }
  }

  // 5. Potential duplicate detection (exact normalized full name + same branch or same clanMemberNumber)
  const nameGroups = new Map<string, ClanMemberRecord[]>();
  const clanNumGroups = new Map<string, ClanMemberRecord[]>();
  for (const m of active) {
    const normName = [m.firstName, m.middleName, m.lastName]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
    if (normName && normName.includes(" ")) {
      const arr = nameGroups.get(normName) || [];
      arr.push(m);
      nameGroups.set(normName, arr);
    }
    const cNum = String(m.clanMemberNumber || "").trim().toUpperCase();
    if (cNum && cNum.length >= 2) {
      const arr = clanNumGroups.get(cNum) || [];
      arr.push(m);
      clanNumGroups.set(cNum, arr);
    }
  }

  for (const [cNum, list] of clanNumGroups.entries()) {
    if (list.length > 1) {
      potentialDuplicates++;
      issues.push({
        id: `dup-cnum-${cNum}`,
        severity: "warning",
        category: "duplicate_member",
        memberId: String(list[0].id),
        memberName: list.map(fullNameOf).join(" / "),
        message: `Clan Member Number "${cNum}" is shared by ${list.length} records: ${list.map(fullNameOf).join(", ")}.`,
        autoRepairable: false,
      });
    }
  }

  for (const [, list] of nameGroups.entries()) {
    if (list.length > 1) {
      // Only flag exact full-name duplicates when DOBs match or one DOB is missing and same branch
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i];
          const b = list[j];
          const sameBranch = String(a.branch || "").toLowerCase() === String(b.branch || "").toLowerCase();
          const aDob = String(a.dob || "").trim();
          const bDob = String(b.dob || "").trim();
          const compatibleDob = !aDob || !bDob || aDob === bDob;
          if (sameBranch && compatibleDob) {
            potentialDuplicates++;
            issues.push({
              id: `dup-name-${a.id}-${b.id}`,
              severity: "info",
              category: "duplicate_member",
              memberId: String(a.id),
              memberName: fullNameOf(a),
              relatedId: String(b.id),
              relatedName: fullNameOf(b),
              message: `Possible duplicate profile: "${fullNameOf(a)}" appears twice in the ${a.branch || "same"} branch (${a.id} & ${b.id}).`,
              autoRepairable: false,
            });
          }
        }
      }
    }
  }

  const autoRepairableCount = issues.filter((i) => i.autoRepairable).length;
  const penalty = Math.min(
    100,
    danglingReferences * 3 + asymmetricLinks * 2 + dateAnomalies * 4 + potentialDuplicates * 2
  );
  const healthScore = Math.max(0, 100 - penalty);

  return {
    scannedAt: new Date().toISOString(),
    totalActiveMembers: active.length,
    healthScore,
    summary: {
      danglingReferences,
      asymmetricLinks,
      dateAnomalies,
      potentialDuplicates,
      autoRepairableCount,
      totalIssues: issues.length,
    },
    issues,
  };
}

export async function repairClanDataHealth(actorEmail: string = "admin"): Promise<DataHealthRepairResult> {
  const allMembers = await dbEngine.getMembers(false);
  const byId = new Map<string, ClanMemberRecord>();
  const activeClones: ClanMemberRecord[] = [];
  allMembers.forEach((m) => {
    if (m && m.id && !m.deleted) {
      const clone: ClanMemberRecord = { ...m, siblingIds: Array.isArray(m.siblingIds) ? [...m.siblingIds] : [] };
      byId.set(String(m.id), clone);
      activeClones.push(clone);
    }
  });

  const dirtyIds = new Set<string>();
  resolveRelationReferencesInPool(activeClones, {
    onlyWhenActiveMatch: false,
    onResolvedMutation: (rec) => {
      if (rec && rec.id) dirtyIds.add(String(rec.id));
    },
  });

  let danglingReferencesRemoved = 0;
  let selfReferencesRemoved = 0;
  let asymmetricSpousesFixed = 0;
  let asymmetricSiblingsFixed = 0;

  // Pass 1: Remove self-references and dangling references
  for (const [mId, m] of byId.entries()) {
    let changed = false;

    const spRefId = m.spouseId ? String(m.spouseId).trim() : "";

    if (m.fatherId) {
      const fId = String(m.fatherId).trim();
      if (fId === mId || (spRefId && fId === spRefId)) {
        m.fatherId = "";
        selfReferencesRemoved++;
        changed = true;
      } else if (!byId.has(fId)) {
        m.fatherId = "";
        danglingReferencesRemoved++;
        changed = true;
      }
    }

    if (m.motherId) {
      const moId = String(m.motherId).trim();
      if (moId === mId || (spRefId && moId === spRefId)) {
        m.motherId = "";
        selfReferencesRemoved++;
        changed = true;
      } else if (!byId.has(moId)) {
        m.motherId = "";
        danglingReferencesRemoved++;
        changed = true;
      }
    }

    if (m.spouseId) {
      const spId = String(m.spouseId).trim();
      if (spId === mId) {
        m.spouseId = "";
        selfReferencesRemoved++;
        changed = true;
      } else if (!byId.has(spId)) {
        m.spouseId = "";
        danglingReferencesRemoved++;
        changed = true;
      }
    }

    if (Array.isArray(m.siblingIds) && m.siblingIds.length > 0) {
      const cleaned: string[] = [];
      const seen = new Set<string>();
      for (const rawSib of m.siblingIds) {
        const sId = String(rawSib || "").trim();
        if (!sId) {
          changed = true;
          continue;
        }
        if (sId === mId) {
          selfReferencesRemoved++;
          changed = true;
          continue;
        }
        if (!byId.has(sId)) {
          danglingReferencesRemoved++;
          changed = true;
          continue;
        }
        if (seen.has(sId)) {
          changed = true;
          continue;
        }
        seen.add(sId);
        cleaned.push(sId);
      }
      if (changed || cleaned.length !== m.siblingIds.length) {
        m.siblingIds = cleaned;
        changed = true;
      }
    }

    if (changed) dirtyIds.add(mId);
  }

  // Pass 2: Symmetrize missing reciprocal spouse & sibling links
  for (const [mId, m] of byId.entries()) {
    if (m.spouseId && byId.has(m.spouseId)) {
      const spouse = byId.get(m.spouseId)!;
      if (!spouse.spouseId) {
        spouse.spouseId = mId;
        asymmetricSpousesFixed++;
        dirtyIds.add(String(spouse.id));
      }
    }

    if (Array.isArray(m.siblingIds)) {
      for (const sId of m.siblingIds) {
        const sib = byId.get(sId);
        if (!sib) continue;
        const sibList = Array.isArray(sib.siblingIds) ? sib.siblingIds : [];
        if (!sibList.includes(mId)) {
          sib.siblingIds = [...sibList, mId];
          asymmetricSiblingsFixed++;
          dirtyIds.add(String(sib.id));
        }
      }
    }
  }

  const nowIso = new Date().toISOString();
  const updatedMemberIds = Array.from(dirtyIds);

  for (const id of updatedMemberIds) {
    const member = byId.get(id);
    if (!member) continue;
    const saved = await dbEngine.updateMember(
      id,
      {
        fatherId: member.fatherId || "",
        motherId: member.motherId || "",
        spouseId: member.spouseId || "",
        siblingIds: Array.isArray(member.siblingIds) ? member.siblingIds : [],
        updatedAt: nowIso,
      },
      actorEmail
    );
    if (!isFirestoreEnabled()) {
      markPendingReconcile("firestore", "upsert", id);
    }
    if (isSheetsEnabled()) {
      syncMemberToGoogleSheets(saved || member);
    } else {
      markPendingReconcile("sheets", "upsert", id);
    }
  }

  if (updatedMemberIds.length > 0) {
    await dbEngine.addAuditLog({
      id: `audit-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
      eventType: "DATA_HEALTH_REPAIR",
      action: "DATA_HEALTH_REPAIR",
      actorEmail,
      targetId: "SYSTEM",
      targetName: "Clan Genealogy Integrity",
      details: `Auto-repaired ${updatedMemberIds.length} member records (${danglingReferencesRemoved} dangling links, ${selfReferencesRemoved} self-links, ${asymmetricSpousesFixed} spouse links, ${asymmetricSiblingsFixed} sibling links).`,
      timestamp: nowIso,
    });

    syncManager.broadcast("doc_change", {
      type: "bulk_repair",
      count: updatedMemberIds.length,
      updatedMemberIds,
      timestamp: nowIso,
    });
  }

  const freshMembers = await dbEngine.getMembers(false);
  const reportAfter = analyzeClanDataHealth(freshMembers);

  return {
    repairedAt: nowIso,
    membersUpdated: updatedMemberIds.length,
    danglingReferencesRemoved,
    selfReferencesRemoved,
    asymmetricSpousesFixed,
    asymmetricSiblingsFixed,
    updatedMemberIds,
    reportAfter,
  };
}
