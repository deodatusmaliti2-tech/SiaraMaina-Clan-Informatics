(() => {
  // src/branchStructure.ts
  var STORAGE_KEY = "siara_genealogy_branches_v1";
  var TIER_LABELS = {
    foundational: "Foundational Ancestry",
    primary: "Primary Branch",
    "sub-branch": "Sub-Branch",
    house: "Family House",
    collateral: "Collateral Line"
  };
  var CURATED_ARCHIVAL_COLORS = [
    { hex: "#d97706", label: "Archival Amber" },
    { hex: "#0284c7", label: "Lapis Blue" },
    { hex: "#e11d48", label: "Heritage Crimson" },
    { hex: "#0d9488", label: "Clan Teal" },
    { hex: "#7c3aed", label: "Royal Violet" },
    { hex: "#15803d", label: "Kilimanjaro Forest" },
    { hex: "#9a3412", label: "Terracotta Bronze" },
    { hex: "#1e3a8a", label: "Deep Indigo" }
  ];
  var CORE_GENEALOGY_BRANCHES = [
    {
      id: "heritage",
      name: "Foundational Ancestry",
      parentBranchId: "",
      tier: "foundational",
      rootAncestorId: "ngowi1",
      color: "#d97706",
      originRegion: "Marangu Moye, Kilimanjaro",
      foundingEra: "c. 1800s",
      description: "Foundational ancestral lineage beginning with NGOWI I (Mkamba Aliyetokea Marangu Moye) and early clan forebears.",
      sortOrder: 0,
      isCore: true,
      active: true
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
      description: "Primary lineage descending from James Siara, encompassing multiple generational households across East Africa and abroad.",
      sortOrder: 10,
      isCore: true,
      active: true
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
      description: "Distinguished family sub-branch within the Siara lineage descending from Joseph Maliti.",
      sortOrder: 20,
      isCore: true,
      active: true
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
      description: "Primary lineage descending from Maina, preserving collateral family histories and descendants.",
      sortOrder: 30,
      isCore: true,
      active: true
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
      description: "Lineage of the Masaki branch documented within the SiaraMaina clan records.",
      sortOrder: 40,
      isCore: true,
      active: true
    }
  ];
  var CORE_IDS = new Set(CORE_GENEALOGY_BRANCHES.map((b) => b.id));
  var branchStore = [];
  var selectedBranchId = "heritage";
  var activeTierFilter = "all";
  var activeSearchQuery = "";
  var pendingDeleteBranchId = "";
  var w = window;
  function esc(str) {
    return String(str ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function slugifyBranchId(input) {
    return String(input || "").toLowerCase().trim().replace(/[^a-z0-9_\-\s]+/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^[-_]+|[-_]+$/g, "").slice(0, 64);
  }
  function sanitizeHexColor(hex, fallback = "#15803d") {
    const clean = String(hex || "").trim();
    if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toLowerCase();
    if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
      return ("#" + clean[1] + clean[1] + clean[2] + clean[2] + clean[3] + clean[3]).toLowerCase();
    }
    return fallback;
  }
  function hexToRgbTuple(hex) {
    const clean = sanitizeHexColor(hex, "#103d2b").slice(1);
    const num = parseInt(clean, 16);
    return {
      r: num >> 16 & 255,
      g: num >> 8 & 255,
      b: num & 255
    };
  }
  function hexToTint(hex) {
    const { r, g, b } = hexToRgbTuple(hex);
    const mr = Math.round(255 * 0.89 + r * 0.11);
    const mg = Math.round(255 * 0.89 + g * 0.11);
    const mb = Math.round(255 * 0.89 + b * 0.11);
    return "#" + ((1 << 24) + (mr << 16) + (mg << 8) + mb).toString(16).slice(1);
  }
  function hexToDeep(hex) {
    const { r, g, b } = hexToRgbTuple(hex);
    const dr = Math.max(0, Math.round(r * 0.76));
    const dg = Math.max(0, Math.round(g * 0.76));
    const db = Math.max(0, Math.round(b * 0.76));
    return "#" + ((1 << 24) + (dr << 16) + (dg << 8) + db).toString(16).slice(1);
  }
  function normalizeBranchDoc(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = slugifyBranchId(raw.id || raw.key || raw.slug || "");
    if (!id || !/^[a-zA-Z0-9_\-]+$/.test(id)) return null;
    const coreDefault = CORE_GENEALOGY_BRANCHES.find((b) => b.id === id);
    const name = String(raw.name || (coreDefault ? coreDefault.name : id)).trim().slice(0, 120);
    if (!name) return null;
    const validTiers = ["foundational", "primary", "sub-branch", "house", "collateral"];
    const rawTier = String(raw.tier || (coreDefault ? coreDefault.tier : "sub-branch")).toLowerCase().trim();
    const tier = validTiers.includes(rawTier) ? rawTier : "sub-branch";
    let parentBranchId = slugifyBranchId(
      raw.parentBranchId !== void 0 ? raw.parentBranchId : coreDefault ? coreDefault.parentBranchId : ""
    );
    if (parentBranchId === id) parentBranchId = "";
    const sortNum = Number(raw.sortOrder);
    return {
      id,
      name,
      parentBranchId,
      tier,
      rootAncestorId: String(
        raw.rootAncestorId !== void 0 ? raw.rootAncestorId : coreDefault ? coreDefault.rootAncestorId : ""
      ).trim().slice(0, 128),
      color: sanitizeHexColor(raw.color || (coreDefault ? coreDefault.color : "#15803d")),
      originRegion: String(
        raw.originRegion !== void 0 ? raw.originRegion : coreDefault ? coreDefault.originRegion : ""
      ).trim().slice(0, 200),
      foundingEra: String(
        raw.foundingEra !== void 0 ? raw.foundingEra : coreDefault ? coreDefault.foundingEra : ""
      ).trim().slice(0, 80),
      description: String(
        raw.description !== void 0 ? raw.description : coreDefault ? coreDefault.description : ""
      ).trim().slice(0, 2e3),
      sortOrder: Number.isFinite(sortNum) && sortNum >= 0 && sortNum <= 9999 ? Math.round(sortNum) : coreDefault ? coreDefault.sortOrder : 100,
      isCore: CORE_IDS.has(id) ? true : Boolean(raw.isCore),
      active: raw.active !== false,
      createdBy: raw.createdBy ? String(raw.createdBy).slice(0, 128) : void 0,
      createdByEmail: raw.createdByEmail ? String(raw.createdByEmail).slice(0, 254) : void 0,
      updatedBy: raw.updatedBy ? String(raw.updatedBy).slice(0, 254) : void 0,
      createdAt: raw.createdAt ? String(raw.createdAt).slice(0, 64) : void 0,
      updatedAt: raw.updatedAt ? String(raw.updatedAt).slice(0, 64) : void 0
    };
  }
  var DELETED_BRANCHES_STORAGE_KEY = "siara_genealogy_deleted_branches_v1";
  function getLocalDeletedBranchIds() {
    try {
      const raw = localStorage.getItem(DELETED_BRANCHES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") return parsed;
      }
    } catch {
    }
    return {};
  }
  function markLocalBranchDeleted(branchId) {
    const id = slugifyBranchId(branchId);
    if (!id || CORE_IDS.has(id)) return;
    try {
      const map = getLocalDeletedBranchIds();
      map[id] = Date.now();
      localStorage.setItem(DELETED_BRANCHES_STORAGE_KEY, JSON.stringify(map));
    } catch {
    }
  }
  function unmarkLocalBranchDeleted(branchId) {
    const id = slugifyBranchId(branchId);
    if (!id) return;
    try {
      const map = getLocalDeletedBranchIds();
      if (map[id]) {
        delete map[id];
        localStorage.setItem(DELETED_BRANCHES_STORAGE_KEY, JSON.stringify(map));
      }
    } catch {
    }
  }
  function mergeBranchesWithCore(incoming, existingBase) {
    const byId = /* @__PURE__ */ new Map();
    const deletedMap = getLocalDeletedBranchIds();
    CORE_GENEALOGY_BRANCHES.forEach((b) => byId.set(b.id, { ...b }));
    (Array.isArray(existingBase) ? existingBase : []).forEach((item) => {
      const norm = normalizeBranchDoc(item);
      if (!norm || norm.active === false) return;
      const delTs = deletedMap[norm.id] || 0;
      const inTs = norm.updatedAt ? Date.parse(norm.updatedAt) || 0 : 0;
      if (delTs && (!inTs || inTs <= delTs)) return;
      byId.set(norm.id, norm);
    });
    (Array.isArray(incoming) ? incoming : []).forEach((item) => {
      const norm = normalizeBranchDoc(item);
      if (!norm || norm.active === false) return;
      const delTs = deletedMap[norm.id] || 0;
      const inTs = norm.updatedAt ? Date.parse(norm.updatedAt) || 0 : 0;
      if (delTs && (!inTs || inTs <= delTs)) return;
      const prev = byId.get(norm.id);
      if (!prev) {
        byId.set(norm.id, norm);
      } else {
        const prevTs = prev.updatedAt ? Date.parse(prev.updatedAt) || 0 : 0;
        if (inTs >= prevTs || !prev.updatedAt && norm.updatedAt || !prev.rootAncestorId && norm.rootAncestorId) {
          byId.set(norm.id, norm);
        }
      }
    });
    return Array.from(byId.values()).sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.name.localeCompare(b.name);
    });
  }
  function saveBranchesToLocalStorage() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(branchStore));
    } catch {
    }
  }
  function loadBranchesFromLocalStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return mergeBranchesWithCore(parsed);
        }
      }
    } catch {
    }
    return mergeBranchesWithCore([]);
  }
  function getBranchesStructureSignature() {
    return getAllBranches().map(
      (b) => [
        b.id,
        b.name,
        b.parentBranchId || "",
        b.color || "",
        b.rootAncestorId || "",
        b.tier || "",
        b.foundingEra || "",
        b.sortOrder ?? 100
      ].join(":")
    ).join("|");
  }
  function canManageBranchStructure() {
    const u = typeof w.currentUser !== "undefined" ? w.currentUser : null;
    if (!u) return false;
    const email = String(u.email || "").toLowerCase().trim();
    if (email === "deodatusmaliti2@gmail.com") return true;
    if (u.active === false) return false;
    const role = String(u.role || "viewer").toLowerCase().trim();
    return role === "admin";
  }
  function canEditClanRecords() {
    if (typeof w.canCurrentUserAddMembers === "function") {
      return Boolean(w.canCurrentUserAddMembers());
    }
    return canManageBranchStructure();
  }
  function getAllBranches() {
    if (!branchStore.length) {
      branchStore = loadBranchesFromLocalStorage();
    }
    return branchStore.slice();
  }
  function getBranchById(id) {
    const key = slugifyBranchId(id || "");
    if (!key) return null;
    return getAllBranches().find((b) => b.id === key) || null;
  }
  function getOrderedBranches() {
    const all = getAllBranches();
    const byId = /* @__PURE__ */ new Map();
    all.forEach((b) => byId.set(b.id, b));
    const childrenMap = /* @__PURE__ */ new Map();
    const roots = [];
    all.forEach((b) => {
      const pId = b.parentBranchId && byId.has(b.parentBranchId) && b.parentBranchId !== b.id ? b.parentBranchId : "";
      if (!pId) {
        roots.push(b);
      } else {
        const list = childrenMap.get(pId) || [];
        list.push(b);
        childrenMap.set(pId, list);
      }
    });
    const sortList = (arr) => arr.sort((a, b) => a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.name.localeCompare(b.name));
    sortList(roots);
    childrenMap.forEach((list) => sortList(list));
    const ordered = [];
    const visited = /* @__PURE__ */ new Set();
    function collectDescendants(branchId, seen) {
      const out = [];
      const kids = childrenMap.get(branchId) || [];
      for (const k of kids) {
        if (seen.has(k.id)) continue;
        seen.add(k.id);
        out.push(k.id);
        out.push(...collectDescendants(k.id, seen));
      }
      return out;
    }
    function visit(branch, depth, ancestorPath) {
      if (visited.has(branch.id)) return;
      visited.add(branch.id);
      const nextPath = [...ancestorPath, branch];
      const kids = childrenMap.get(branch.id) || [];
      const descendantIds = collectDescendants(branch.id, /* @__PURE__ */ new Set([branch.id]));
      ordered.push({
        branch,
        depth,
        path: nextPath,
        children: kids,
        descendantIds
      });
      kids.forEach((child) => visit(child, depth + 1, nextPath));
    }
    roots.forEach((r) => visit(r, 0, []));
    all.forEach((b) => {
      if (!visited.has(b.id)) {
        visit(b, 0, []);
      }
    });
    return ordered;
  }
  function getRecordsArray() {
    if (typeof w.getUniqueRecords === "function") {
      try {
        const u = w.getUniqueRecords();
        if (Array.isArray(u)) return u;
      } catch {
      }
    }
    return Array.isArray(w.records) ? w.records : [];
  }
  function getRecordFullName(rec) {
    if (!rec) return "";
    if (typeof w.fullName === "function") return w.fullName(rec);
    return [rec.firstName, rec.middleName, rec.lastName].filter(Boolean).join(" ").trim() || rec.id || "Unknown";
  }
  function getRecordGeneration(rec) {
    if (!rec) return 0;
    if (typeof w.generationNumber === "function") {
      const g = Number(w.generationNumber(rec));
      return Number.isFinite(g) ? g : 0;
    }
    return Number(rec.generation) || 0;
  }
  function normalizeIdKey(val) {
    return String(val ?? "").trim().replace(/\s+/g, "-").toLowerCase();
  }
  function normalizeNameText(val) {
    return String(val ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[.,;:'"`()\[\]]+/g, " ").replace(/^(?:mzee|dr|prof|rev|fr|sr|eng|hon|chief|mr|mrs|ms|miss|mama|baba)\s+/i, "").trim().replace(/\s+/g, " ").toLowerCase();
  }
  function extractAncestorQueryFromBranch(branch) {
    const cleanText = (raw) => normalizeNameText(raw).replace(/\b(?:house|family|branch|sub-branch|subbranch|lineage|clan|descendants|household|section|line|of|the)\b/g, " ").replace(/\s+/g, " ").trim();
    const fromName = cleanText(branch.name || "");
    if (fromName && fromName.length >= 3) return fromName;
    const fromId = cleanText(String(branch.id || "").replace(/[-_]+/g, " "));
    return fromId;
  }
  var _cachedLineageIndex = null;
  function computeRecordsLineageSig(recs) {
    const len = recs.length;
    let linkCount = 0;
    let branchHash = 0;
    for (let i = 0; i < len; i++) {
      const r = recs[i];
      if (!r) continue;
      if (r.fatherId) linkCount++;
      if (r.motherId) linkCount++;
      if (r.spouseId) linkCount++;
      const bt = String(r.branchType || r.familyClan || "");
      for (let c = 0; c < bt.length; c++) {
        branchHash = branchHash * 31 + bt.charCodeAt(c) | 0;
      }
    }
    const firstId = len > 0 && recs[0] ? String(recs[0].id || recs[0].recordId || "") : "";
    const lastId = len > 0 && recs[len - 1] ? String(recs[len - 1].id || recs[len - 1].recordId || "") : "";
    const bSig = getBranchesStructureSignature();
    return `${len}|${w._recordsVersion || 0}|${linkCount}|${branchHash}|${firstId}|${lastId}|${bSig}`;
  }
  function getBranchLineageIndex() {
    const recs = getRecordsArray();
    const sig = computeRecordsLineageSig(recs);
    if (_cachedLineageIndex && _cachedLineageIndex.sig === sig) {
      return _cachedLineageIndex;
    }
    const byId = /* @__PURE__ */ new Map();
    const childrenByParent = /* @__PURE__ */ new Map();
    const parentsByChild = /* @__PURE__ */ new Map();
    const spousesByMember = /* @__PURE__ */ new Map();
    const addToSetMap = (map, key, val) => {
      if (!key || !val || key === val) return;
      let s = map.get(key);
      if (!s) {
        s = /* @__PURE__ */ new Set();
        map.set(key, s);
      }
      s.add(val);
    };
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      if (!r) continue;
      const canonId = String(r.id || r.recordId || "").trim();
      if (!canonId) continue;
      byId.set(canonId, r);
      byId.set(canonId.toLowerCase(), r);
      const normSelf = normalizeIdKey(canonId);
      if (normSelf && !byId.has(normSelf)) byId.set(normSelf, r);
      if (r.recordId) {
        const rid = String(r.recordId).trim();
        if (rid) {
          if (!byId.has(rid)) byId.set(rid, r);
          const normRid = normalizeIdKey(rid);
          if (normRid && !byId.has(normRid)) byId.set(normRid, r);
        }
      }
    }
    const resolveCanonicalRec = (ref) => {
      const raw = String(ref ?? "").trim();
      if (!raw) return null;
      const direct = byId.get(raw) || byId.get(raw.toLowerCase()) || byId.get(normalizeIdKey(raw));
      if (direct) return direct;
      const bracket = raw.match(/\[([^\]]+)\]/);
      if (bracket && bracket[1]) {
        const inner = bracket[1].trim();
        const innerHit = byId.get(inner) || byId.get(inner.toLowerCase()) || byId.get(normalizeIdKey(inner));
        if (innerHit) return innerHit;
      }
      if (typeof w.findRecord === "function") {
        try {
          const found = w.findRecord(raw);
          if (found) return found;
        } catch {
        }
      }
      return null;
    };
    for (let i = 0; i < recs.length; i++) {
      const r = recs[i];
      if (!r) continue;
      const childId = String(r.id || r.recordId || "").trim();
      if (!childId) continue;
      const fatherRec = resolveCanonicalRec(r.fatherId);
      const motherRec = resolveCanonicalRec(r.motherId);
      const spouseRec = resolveCanonicalRec(r.spouseId);
      const fId = fatherRec ? String(fatherRec.id || fatherRec.recordId || "").trim() : "";
      const mId = motherRec ? String(motherRec.id || motherRec.recordId || "").trim() : "";
      const sId = spouseRec ? String(spouseRec.id || spouseRec.recordId || "").trim() : "";
      parentsByChild.set(childId, { fatherId: fId, motherId: mId });
      if (fId && fId !== childId) addToSetMap(childrenByParent, fId, childId);
      if (mId && mId !== childId) addToSetMap(childrenByParent, mId, childId);
      if (sId && sId !== childId) {
        addToSetMap(spousesByMember, childId, sId);
        addToSetMap(spousesByMember, sId, childId);
      }
      if (fId && mId && fId !== mId) {
        addToSetMap(spousesByMember, fId, mId);
        addToSetMap(spousesByMember, mId, fId);
      }
    }
    _cachedLineageIndex = {
      sig,
      records: recs,
      byId,
      childrenByParent,
      parentsByChild,
      spousesByMember,
      rootAncestorCache: /* @__PURE__ */ new Map(),
      rootHouseSetCache: /* @__PURE__ */ new Map(),
      branchMemberSetCache: /* @__PURE__ */ new Map()
    };
    return _cachedLineageIndex;
  }
  function findRecordSafe(id) {
    if (!id) return null;
    const idx = getBranchLineageIndex();
    const raw = String(id).trim();
    const hit = idx.byId.get(raw) || idx.byId.get(raw.toLowerCase()) || idx.byId.get(normalizeIdKey(raw));
    if (hit) return hit;
    if (typeof w.findRecord === "function") {
      const found = w.findRecord(raw);
      if (found) return found;
    }
    return idx.records.find((r) => r && (r.id === raw || r.recordId === raw)) || null;
  }
  function resolveBranchRootAncestor(branch) {
    if (!branch) return null;
    const idx = getBranchLineageIndex();
    const cacheKey = `${branch.id}::${branch.rootAncestorId || ""}::${branch.name || ""}`;
    if (idx.rootAncestorCache.has(cacheKey)) {
      return idx.rootAncestorCache.get(cacheKey) || null;
    }
    if (branch.rootAncestorId) {
      const direct = findRecordSafe(branch.rootAncestorId);
      if (direct) {
        idx.rootAncestorCache.set(cacheKey, direct);
        return direct;
      }
    }
    if (!branch.isCore && idx.records.length > 0) {
      const query = extractAncestorQueryFromBranch(branch);
      if (query) {
        const qTokens = query.split(/\s+/).filter((t) => t.length >= 2);
        const pickEarliest = (cands) => {
          if (cands.length === 0) return null;
          if (cands.length === 1) return cands[0];
          return cands.slice().sort((a, b) => {
            const ga = getRecordGeneration(a) || 999;
            const gb = getRecordGeneration(b) || 999;
            if (ga !== gb) return ga - gb;
            const ca = idx.childrenByParent.get(String(a.id || a.recordId || ""))?.size || 0;
            const cb = idx.childrenByParent.get(String(b.id || b.recordId || ""))?.size || 0;
            return cb - ca;
          })[0];
        };
        const exactFull = idx.records.filter((r) => {
          const fn = normalizeNameText(r.firstName);
          const mn = normalizeNameText(r.middleName);
          const ln = normalizeNameText(r.lastName);
          const full3 = [fn, mn, ln].filter(Boolean).join(" ");
          const alt = normalizeNameText(getRecordFullName(r));
          return full3 && full3 === query || alt && alt === query;
        });
        const hit1 = pickEarliest(exactFull);
        if (hit1) {
          idx.rootAncestorCache.set(cacheKey, hit1);
          return hit1;
        }
        if (qTokens.length >= 2) {
          const exact2 = idx.records.filter((r) => {
            const fn = normalizeNameText(r.firstName);
            const mn = normalizeNameText(r.middleName);
            const ln = normalizeNameText(r.lastName);
            const fl = [fn, ln].filter(Boolean).join(" ");
            const fm = [fn, mn].filter(Boolean).join(" ");
            return fl && fl === query || fm && fm === query;
          });
          const hit2 = pickEarliest(exact2);
          if (hit2) {
            idx.rootAncestorCache.set(cacheKey, hit2);
            return hit2;
          }
          const tokenHits = idx.records.filter((r) => {
            const toks = normalizeNameText(getRecordFullName(r)).split(/\s+/).filter(Boolean);
            return qTokens.every((qt) => toks.includes(qt));
          });
          const hit3 = pickEarliest(tokenHits);
          if (hit3) {
            idx.rootAncestorCache.set(cacheKey, hit3);
            return hit3;
          }
        }
      }
    }
    idx.rootAncestorCache.set(cacheKey, null);
    return null;
  }
  function getRootHouseMemberIdSet(rootRec, idx) {
    const rootId = String(rootRec?.id || rootRec?.recordId || "").trim();
    if (!rootId) return /* @__PURE__ */ new Set();
    const cached = idx.rootHouseSetCache.get(rootId);
    if (cached) return cached;
    const houseIds = /* @__PURE__ */ new Set();
    const descendantIds = /* @__PURE__ */ new Set();
    const queue = [];
    houseIds.add(rootId);
    descendantIds.add(rootId);
    queue.push(rootId);
    const rootSpouses = idx.spousesByMember.get(rootId);
    if (rootSpouses) {
      rootSpouses.forEach((spId) => {
        houseIds.add(spId);
        const spChildren = idx.childrenByParent.get(spId);
        if (spChildren) {
          spChildren.forEach((childId) => {
            const pInfo = idx.parentsByChild.get(childId);
            const otherParent = pInfo && pInfo.fatherId === spId ? pInfo.motherId : pInfo && pInfo.motherId === spId ? pInfo.fatherId : "";
            if (!otherParent || otherParent === rootId) {
              if (!descendantIds.has(childId)) {
                descendantIds.add(childId);
                houseIds.add(childId);
                queue.push(childId);
              }
            }
          });
        }
      });
    }
    let head = 0;
    while (head < queue.length) {
      const curId = queue[head++];
      const kids = idx.childrenByParent.get(curId);
      if (kids) {
        kids.forEach((kidId) => {
          if (!descendantIds.has(kidId)) {
            descendantIds.add(kidId);
            houseIds.add(kidId);
            queue.push(kidId);
          }
        });
      }
    }
    descendantIds.forEach((dId) => {
      const sp = idx.spousesByMember.get(dId);
      if (sp) {
        sp.forEach((spId) => houseIds.add(spId));
      }
    });
    idx.rootHouseSetCache.set(rootId, houseIds);
    return houseIds;
  }
  function getBranchMemberIdSet(branchId, includeSubBranches = true) {
    const targetId = slugifyBranchId(branchId);
    if (!targetId) return /* @__PURE__ */ new Set();
    const idx = getBranchLineageIndex();
    const cacheKey = `${targetId}::${includeSubBranches ? "1" : "0"}`;
    const cached = idx.branchMemberSetCache.get(cacheKey);
    if (cached) return cached;
    const memberIds = /* @__PURE__ */ new Set();
    const branch = getBranchById(targetId);
    const targetNameLower = branch ? branch.name.toLowerCase() : "";
    if (branch) {
      const rootRec = resolveBranchRootAncestor(branch);
      if (rootRec) {
        const rootHouse = getRootHouseMemberIdSet(rootRec, idx);
        rootHouse.forEach((id) => memberIds.add(id));
      }
    }
    for (let i = 0; i < idx.records.length; i++) {
      const r = idx.records[i];
      if (!r) continue;
      const rId = String(r.id || r.recordId || "").trim();
      if (!rId) continue;
      if (memberIds.has(rId)) continue;
      const raw = String(r.branchType || r.familyClan || r["Family Clan"] || "").trim();
      const rawSlug = slugifyBranchId(raw);
      if (rawSlug === targetId || targetNameLower && raw.toLowerCase() === targetNameLower) {
        memberIds.add(rId);
        continue;
      }
      if (targetId === "siara" && typeof w.isSiaraBranchMember === "function" && w.isSiaraBranchMember(r)) {
        memberIds.add(rId);
        continue;
      }
      if (targetId === "maina" && typeof w.isMainaBranchMember === "function" && w.isMainaBranchMember(r)) {
        memberIds.add(rId);
        continue;
      }
      if (targetId === "maliti" && typeof w.isMalitiBranchMember === "function" && w.isMalitiBranchMember(r)) {
        memberIds.add(rId);
        continue;
      }
      if (targetId === "masaki" && typeof w.isMasakiBranchMember === "function" && w.isMasakiBranchMember(r)) {
        memberIds.add(rId);
        continue;
      }
      if (branch && branch.rootAncestorId) {
        if (rId === branch.rootAncestorId || normalizeIdKey(rId) === normalizeIdKey(branch.rootAncestorId)) {
          memberIds.add(rId);
          continue;
        }
        if (typeof w.ancestorMap === "function") {
          const aMap = w.ancestorMap(rId);
          if (aMap && aMap[branch.rootAncestorId] !== void 0) {
            memberIds.add(rId);
            continue;
          }
        }
      }
    }
    if (includeSubBranches) {
      const node = getOrderedBranches().find((n) => n.branch.id === targetId);
      if (node && node.descendantIds.length > 0) {
        for (const descId of node.descendantIds) {
          const subSet = getBranchMemberIdSet(descId, false);
          subSet.forEach((id) => memberIds.add(id));
        }
      }
    }
    idx.branchMemberSetCache.set(cacheKey, memberIds);
    return memberIds;
  }
  function isRecordDeceased(rec) {
    return Boolean(rec && (rec.deceased === true || rec.deceased === "true" || rec.dod && String(rec.dod).trim() !== ""));
  }
  function resolveBranchKeyForRecord(record) {
    if (!record) return "heritage";
    const all = getAllBranches();
    const byId = /* @__PURE__ */ new Map();
    all.forEach((b) => byId.set(b.id, b));
    const raw = String(record.branchType || record.familyClan || record["Family Clan"] || "").trim();
    const slug = slugifyBranchId(raw);
    if (slug && byId.has(slug) && !CORE_IDS.has(slug)) {
      return slug;
    }
    if (raw) {
      const rawLower = raw.toLowerCase();
      const matchedByName = all.find((b) => !b.isCore && b.name.toLowerCase() === rawLower);
      if (matchedByName) return matchedByName.id;
    }
    const customNodes = getOrderedBranches().filter((n) => !n.branch.isCore).sort((a, b) => b.depth - a.depth);
    const recId = String(record.id || record.recordId || "").trim();
    if (customNodes.length > 0 && recId) {
      const idx = getBranchLineageIndex();
      for (const node of customNodes) {
        const rootRec = resolveBranchRootAncestor(node.branch);
        if (rootRec) {
          const houseSet = getRootHouseMemberIdSet(rootRec, idx);
          if (houseSet.has(recId)) {
            return node.branch.id;
          }
        }
      }
    }
    if (slug === "masaki" || typeof w.isMasakiBranchMember === "function" && w.isMasakiBranchMember(record)) return "masaki";
    if (slug === "maliti" || typeof w.isMalitiBranchMember === "function" && w.isMalitiBranchMember(record)) return "maliti";
    if (slug === "siara" || typeof w.isSiaraBranchMember === "function" && w.isSiaraBranchMember(record)) return "siara";
    if (slug === "maina" || typeof w.isMainaBranchMember === "function" && w.isMainaBranchMember(record)) return "maina";
    return "heritage";
  }
  function getBranchDisplayName(branchKeyOrRecord) {
    if (!branchKeyOrRecord) return "Not Recorded";
    const key = typeof branchKeyOrRecord === "string" ? slugifyBranchId(branchKeyOrRecord) : resolveBranchKeyForRecord(branchKeyOrRecord);
    if (typeof branchKeyOrRecord !== "string" && key === "heritage") {
      const explicitRaw = String(branchKeyOrRecord.branchType || branchKeyOrRecord.familyClan || branchKeyOrRecord["Family Clan"] || "").trim();
      if (!explicitRaw || explicitRaw.toLowerCase() === "not recorded") return "Not Recorded";
    }
    const found = getBranchById(key);
    if (found) return found.name;
    if (key === "maliti") return "Maliti Family";
    if (key === "siara") return "Siara Branch";
    if (key === "maina") return "Maina Branch";
    if (key === "masaki") return "Masaki Branch";
    if (key === "heritage") return "Foundational Ancestry";
    return typeof branchKeyOrRecord === "string" ? branchKeyOrRecord : "Not Recorded";
  }
  function recordBelongsToBranch(record, branchId, includeSubBranches = true) {
    if (!record || !branchId) return false;
    const targetId = slugifyBranchId(branchId);
    if (!targetId) return false;
    const recId = String(record.id || record.recordId || "").trim();
    if (recId) {
      const memberSet = getBranchMemberIdSet(targetId, includeSubBranches);
      if (memberSet.has(recId)) return true;
    }
    const directKey = resolveBranchKeyForRecord(record);
    if (directKey === targetId) return true;
    if (includeSubBranches) {
      const node = getOrderedBranches().find((n) => n.branch.id === targetId);
      if (node && node.descendantIds.includes(directKey)) return true;
    }
    return false;
  }
  function getBranchStats(branchId) {
    const allRecs = getRecordsArray();
    const branch = getBranchById(branchId);
    const directMembers = allRecs.filter((r) => resolveBranchKeyForRecord(r) === branchId);
    const lineageSet = getBranchMemberIdSet(branchId, true);
    const lineageMembers = allRecs.filter((r) => {
      const rId = String(r?.id || r?.recordId || "").trim();
      return rId && lineageSet.has(rId) || recordBelongsToBranch(r, branchId, true);
    });
    const living = lineageMembers.filter((r) => !isRecordDeceased(r)).length;
    const deceased = lineageMembers.length - living;
    const genCounts = /* @__PURE__ */ new Map();
    let minGen = null;
    let maxGen = null;
    lineageMembers.forEach((r) => {
      const g = getRecordGeneration(r);
      genCounts.set(g, (genCounts.get(g) || 0) + 1);
      if (minGen === null || g < minGen) minGen = g;
      if (maxGen === null || g > maxGen) maxGen = g;
    });
    const rootAncestor = branch ? resolveBranchRootAncestor(branch) : null;
    return {
      directMembers,
      lineageMembers,
      directCount: directMembers.length,
      totalCount: lineageMembers.length,
      living,
      deceased,
      minGen,
      maxGen,
      genCounts,
      rootAncestor
    };
  }
  function injectDynamicBranchStyles() {
    const styleId = "dynamicBranchStructureStyles";
    let styleEl = document.getElementById(styleId);
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    const rootEl = document.documentElement;
    const cssRules = [];
    getAllBranches().forEach((b) => {
      const col = w._customBranchColors && w._customBranchColors[b.id] || b.color || "#15803d";
      const soft = hexToTint(col);
      const deep = hexToDeep(col);
      rootEl.style.setProperty(`--branch-${b.id}`, col);
      rootEl.style.setProperty(`--${b.id}`, col);
      rootEl.style.setProperty(`--branch-border-${b.id}`, deep);
      rootEl.style.setProperty(`--branch-bg-${b.id}`, soft);
      cssRules.push(
        `.profile.${b.id}, .profile.lineage-${b.id} { border-top: 5px solid var(--branch-${b.id}, ${col}); }`,
        `.branch.${b.id} { background: var(--branch-bg-${b.id}, ${soft}); color: var(--branch-border-${b.id}, ${deep}); }`,
        `.tree-card.${b.id}, .tree-card.lineage-${b.id} { border-color: var(--branch-${b.id}, ${col}); background: var(--branch-bg-${b.id}, ${soft}); }`,
        `.bar.${b.id} span { background: var(--branch-${b.id}, ${col}); }`,
        `.d3-tree-link.branch-${b.id} { stroke: var(--branch-${b.id}, ${col}); }`,
        `.d3-node-group.branch-${b.id} .d3-node-card-bg { stroke: var(--branch-border-${b.id}, ${deep}); fill: var(--branch-bg-${b.id}, ${soft}); }`
      );
    });
    styleEl.textContent = cssRules.join("\n");
  }
  function syncGlobalBranchMetadataObjects() {
    const ordered = getOrderedBranches();
    if (typeof w.DEFAULT_BRANCH_COLORS === "object" && w.DEFAULT_BRANCH_COLORS) {
      ordered.forEach(({ branch }) => {
        w.DEFAULT_BRANCH_COLORS[branch.id] = branch.color;
      });
    }
    if (!w._customBranchColors) {
      w._customBranchColors = {};
    }
    ordered.forEach(({ branch }) => {
      if (!w._customBranchColors[branch.id]) {
        w._customBranchColors[branch.id] = branch.color;
      }
    });
    if (Array.isArray(w.BRANCH_METADATA)) {
      const nextMeta = ordered.map(({ branch }) => ({
        key: branch.id,
        name: branch.name,
        icon: branch.tier === "foundational" ? "\u{1F451}" : branch.tier === "sub-branch" ? "\u{1F3DB}\uFE0F" : "\u{1F33F}",
        defaultColor: branch.color
      }));
      w.BRANCH_METADATA.splice(0, w.BRANCH_METADATA.length, ...nextMeta);
    }
    if (typeof w.CSV_BRANCH_LABELS === "object" && w.CSV_BRANCH_LABELS) {
      ordered.forEach(({ branch }) => {
        w.CSV_BRANCH_LABELS[branch.id] = branch.name;
      });
    }
    if (typeof w.CSV_BRANCH_VALUES === "object" && w.CSV_BRANCH_VALUES) {
      ordered.forEach(({ branch }) => {
        w.CSV_BRANCH_VALUES[branch.id.toLowerCase()] = branch.id;
        w.CSV_BRANCH_VALUES[branch.name.toLowerCase()] = branch.id;
      });
    }
  }
  function populateSelectWithBranches(selectEl, options = {}) {
    if (!selectEl) return;
    const previousVal = selectEl.value;
    const ordered = getOrderedBranches();
    const frag = document.createDocumentFragment();
    (options.leadingOptions || []).forEach((opt) => {
      const o = document.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      frag.appendChild(o);
    });
    ordered.forEach(({ branch, depth }) => {
      const o = document.createElement("option");
      o.value = branch.id;
      const prefix = depth > 0 ? `${"\u2014 ".repeat(Math.min(depth, 3))}` : "";
      o.textContent = `${prefix}${branch.name}`;
      frag.appendChild(o);
    });
    (options.trailingOptions || []).forEach((opt) => {
      const o = document.createElement("option");
      o.value = opt.value;
      o.textContent = opt.label;
      frag.appendChild(o);
    });
    selectEl.innerHTML = "";
    selectEl.appendChild(frag);
    if (previousVal && Array.from(selectEl.options).some((o) => o.value === previousVal)) {
      selectEl.value = previousVal;
    }
  }
  function syncBranchMenusAndSelects() {
    populateSelectWithBranches(document.getElementById("branchType"), {
      leadingOptions: [{ value: "", label: "Not Recorded" }]
    });
    populateSelectWithBranches(document.getElementById("mapBranchFilter"), {
      leadingOptions: [{ value: "all", label: "All Branches" }]
    });
    populateSelectWithBranches(document.getElementById("filterBranch"), {
      leadingOptions: [{ value: "", label: "Any" }]
    });
    document.querySelectorAll("#bulkOutreachBranchFilter, #bulkBranchFilter").forEach((sel) => {
      populateSelectWithBranches(sel, {
        leadingOptions: [{ value: "all", label: "All Branches" }]
      });
    });
    populateSelectWithBranches(document.getElementById("registerBranch"), {
      leadingOptions: [{ value: "general", label: "General / Heritage" }]
    });
    populateSelectWithBranches(document.getElementById("treeBranchFilterSelect"), {
      leadingOptions: [{ value: "clan", label: "All Clan (Ngowi I Root)" }],
      trailingOptions: [{ value: "custom", label: "Custom Member Root..." }]
    });
    const catMenu = document.getElementById("catalogueMenu");
    if (catMenu) {
      const ordered = getOrderedBranches();
      const branchButtons = ordered.map(({ branch, depth }) => {
        const indent = depth > 0 ? `padding-left:${14 + depth * 12}px;` : "";
        return `<button type="button" style="${indent}display:flex;align-items:center;gap:8px;" onclick="navigateCatalogue('${esc(branch.id)}')"><span style="width:8px;height:8px;border-radius:2px;background:${esc(branch.color)};flex-shrink:0;"></span><span>${esc(branch.name)}</span></button>`;
      }).join("");
      catMenu.innerHTML = `<button type="button" onclick="navigateCatalogue('all')">All Members</button><button type="button" onclick="navigateCatalogue('living')">Living Members</button><button type="button" onclick="navigateCatalogue('deceased')">Deceased Members</button><div style="padding:6px 10px 4px;font-size:0.65rem;font-weight:800;color:var(--gold);text-transform:uppercase;letter-spacing:0.08em;border-top:1px solid rgba(255,255,255,0.12);margin-top:4px;">Lineage Branches</div>` + branchButtons + `<div style="border-top:1px solid rgba(255,255,255,0.12);margin-top:4px;padding-top:4px;"><button type="button" onclick="showBranchStructurePage()" style="font-weight:800;">Genealogy Branch Structure</button><button type="button" onclick="openCustomSearch()">Custom Search</button></div>`;
    }
    const treeBranchContainer = document.getElementById("treeMenuBranchesContainer");
    if (treeBranchContainer) {
      const ordered = getOrderedBranches();
      treeBranchContainer.innerHTML = ordered.filter(({ branch }) => branch.id !== "heritage").map(({ branch, depth }) => {
        const indent = depth > 1 ? `padding-left:${14 + (depth - 1) * 12}px;` : "";
        return `<button type="button" style="${indent}display:flex;align-items:center;gap:8px;" onclick="enterTreeFullscreen(); showTree('${esc(branch.id)}');"><span style="width:8px;height:8px;border-radius:2px;background:${esc(branch.color)};flex-shrink:0;"></span><span>${esc(branch.name)}</span></button>`;
      }).join("") + `<button type="button" onclick="showBranchStructurePage()" style="font-weight:800;border-top:1px solid rgba(255,255,255,0.12);margin-top:4px;padding-top:8px;">Manage Branch Structure</button><button type="button" onclick="openCustomTree();">Custom Member Root</button>`;
    }
    const metricsEl = document.querySelector("#cataloguePage section.metrics");
    if (metricsEl) {
      metricsEl.querySelectorAll("[data-dynamic-branch-metric='true']").forEach((el) => el.remove());
      const extraBranches = getOrderedBranches().filter(
        ({ branch }) => !["heritage", "siara", "maina"].includes(branch.id)
      );
      extraBranches.forEach(({ branch }) => {
        const stats = getBranchStats(branch.id);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "metric-button";
        btn.setAttribute("data-dynamic-branch-metric", "true");
        btn.setAttribute("data-branch-id", branch.id);
        btn.onclick = () => {
          if (typeof w.showCatalogue === "function") w.showCatalogue(branch.id);
        };
        btn.innerHTML = `<strong style="color:${esc(branch.color)};">${stats.totalCount}</strong><span>${esc(branch.name)}</span>`;
        metricsEl.appendChild(btn);
      });
    }
  }
  var _lastSyncedBranchUiSig = "";
  function syncAllBranchUI(force = false) {
    const recList = getRecordsArray();
    const page = document.getElementById("branchesPage");
    const isPageActive = Boolean(page && page.classList.contains("active"));
    const extraBranches = getOrderedBranches().filter(
      ({ branch }) => !["heritage", "siara", "maina"].includes(branch.id)
    );
    const extraCountsSig = extraBranches.map(({ branch }) => `${branch.id}=${getBranchStats(branch.id).totalCount}`).join(",");
    const branchSig = `${getBranchesStructureSignature()}|rc:${recList.length}|rv:${w._recordsVersion || 0}|ec:${extraCountsSig}`;
    let domMetricsStale = false;
    const metricsEl = document.querySelector("#cataloguePage section.metrics");
    if (metricsEl) {
      const renderedBtns = metricsEl.querySelectorAll("[data-dynamic-branch-metric='true']");
      if (renderedBtns.length !== extraBranches.length) {
        domMetricsStale = true;
      } else {
        for (let i = 0; i < extraBranches.length; i++) {
          const expectedCount = String(getBranchStats(extraBranches[i].branch.id).totalCount);
          const strongEl = renderedBtns[i]?.querySelector("strong");
          if (!strongEl || strongEl.textContent?.trim() !== expectedCount) {
            domMetricsStale = true;
            break;
          }
        }
      }
    }
    if (force || domMetricsStale || _lastSyncedBranchUiSig !== branchSig) {
      _lastSyncedBranchUiSig = branchSig;
      injectDynamicBranchStyles();
      syncGlobalBranchMetadataObjects();
      syncBranchMenusAndSelects();
    }
    if (isPageActive) {
      renderBranchStructureWorkspace();
    }
  }
  function getTierLabel(tier) {
    return TIER_LABELS[tier] || "Lineage Branch";
  }
  function openBranchTree(branchId) {
    const branch = getBranchById(branchId);
    if (!branch) {
      if (typeof w.showTree === "function") w.showTree("clan");
      return;
    }
    const resolvedRoot = resolveBranchRootAncestor(branch);
    const rootId = resolvedRoot ? String(resolvedRoot.id || resolvedRoot.recordId || "") : branch.rootAncestorId;
    if (typeof w.enterTreeFullscreen === "function") w.enterTreeFullscreen();
    if (typeof w.showTree === "function") {
      w.showTree(branch.id, rootId || void 0);
    }
  }
  function openBranchCatalogue(branchId) {
    if (typeof w.navigateCatalogue === "function") {
      w.navigateCatalogue(branchId);
    } else if (typeof w.showCatalogue === "function") {
      w.showCatalogue(branchId);
    }
  }
  function addMemberToBranch(branchId) {
    if (!canEditClanRecords()) {
      if (typeof w.showToast === "function") {
        w.showToast("Only Administrators and Editors can add clan members.", "error");
      }
      return;
    }
    if (typeof w.openProfile === "function") {
      w.openProfile(null);
      setTimeout(() => {
        const sel = document.getElementById("branchType");
        if (sel) {
          populateSelectWithBranches(sel, {
            leadingOptions: [{ value: "", label: "Not Recorded" }]
          });
          if (Array.from(sel.options).some((o) => o.value === branchId)) {
            sel.value = branchId;
          }
        }
      }, 60);
    }
  }
  function renderInspectorHTML(node) {
    if (!node) {
      return `<div class="bs-empty-state">Select a lineage branch from the hierarchy to inspect its provenance, ancestral anchor, and membership records.</div>`;
    }
    const { branch, path, children } = node;
    const stats = getBranchStats(branch.id);
    const isAdmin = canManageBranchStructure();
    const canAddMember = canEditClanRecords();
    const breadcrumbHtml = path.map(
      (p, idx) => `<button type="button" class="bs-crumb-link" onclick="window.selectGenealogyBranch('${esc(p.id)}')">${esc(p.name)}</button>` + (idx < path.length - 1 ? `<span class="bs-crumb-sep" aria-hidden="true">/</span>` : "")
    ).join("");
    const genRangeText = stats.minGen !== null && stats.maxGen !== null ? stats.minGen === stats.maxGen ? `Generation ${stats.minGen}` : `Gen ${stats.minGen} \u2013 Gen ${stats.maxGen}` : "No recorded generations";
    const ancestorHtml = stats.rootAncestor ? `<button type="button" class="bs-ancestor-link" onclick="openMemberDetailModal('${esc(stats.rootAncestor.id)}')">${esc(getRecordFullName(stats.rootAncestor))}</button>` : branch.rootAncestorId ? `<span class="bs-muted-val">Linked ID: ${esc(branch.rootAncestorId)}</span>` : `<span class="bs-muted-val">Not linked to a specific ancestor</span>`;
    const genBarsHtml = stats.genCounts.size > 0 ? Array.from(stats.genCounts.entries()).sort((a, b) => a[0] - b[0]).map(([gen, count]) => {
      const pct = stats.totalCount > 0 ? Math.max(4, Math.round(count / stats.totalCount * 100)) : 0;
      return `<div class="bs-gen-row">
              <span class="bs-gen-label">Gen ${gen}</span>
              <div class="bs-gen-track"><div class="bs-gen-fill" style="width:${pct}%;background:${esc(branch.color)};"></div></div>
              <span class="bs-gen-count">${count}</span>
            </div>`;
    }).join("") : `<p class="bs-muted-note">No members currently assigned to this branch.</p>`;
    const previewMembers = stats.lineageMembers.slice(0, 8);
    const membersListHtml = previewMembers.length > 0 ? `<ul class="bs-member-list">` + previewMembers.map((m) => {
      const mGen = getRecordGeneration(m);
      const lifeLabel = isRecordDeceased(m) ? "Deceased" : "Living";
      return `<li>
              <button type="button" class="bs-member-row" onclick="openMemberDetailModal('${esc(m.id)}')">
                <span class="bs-member-name">${esc(getRecordFullName(m))}</span>
                <span class="bs-member-meta">Gen ${mGen} \xB7 ${lifeLabel}</span>
              </button>
            </li>`;
    }).join("") + `</ul>` + (stats.lineageMembers.length > 8 ? `<button type="button" class="bs-link-btn" onclick="window.openGenealogyBranchCatalogue('${esc(branch.id)}')">View all ${stats.lineageMembers.length} members in catalogue \u2192</button>` : "") : `<p class="bs-muted-note">Assign existing profiles or add a new member to populate this branch.</p>`;
    const subBranchesSummary = children.length > 0 ? children.map(
      (c) => `<button type="button" class="bs-sub-link" onclick="window.selectGenealogyBranch('${esc(c.id)}')"><span class="bs-swatch-sm" style="background:${esc(c.color)};"></span>${esc(c.name)}</button>`
    ).join("") : `<span class="bs-muted-val">None</span>`;
    const adminControlsHtml = isAdmin ? `<div class="bs-inspector-admin-bar">
        <button type="button" class="button secondary" onclick="window.openBranchStructureModal(null, '${esc(branch.id)}')">+ Add Sub-Branch</button>
        <button type="button" class="button secondary" onclick="window.openBranchStructureModal('${esc(branch.id)}')">Edit Branch</button>
        ${!branch.isCore ? `<button type="button" class="button danger" onclick="window.promptDeleteGenealogyBranch('${esc(branch.id)}')">Delete Branch</button>` : ""}
      </div>` : "";
    const deleteConfirmHtml = isAdmin && pendingDeleteBranchId === branch.id && !branch.isCore ? `<div class="bs-delete-confirm" role="alert">
          <p><strong>Remove "${esc(branch.name)}"?</strong> Any members directly assigned to this branch will be safely reassigned to <strong>${esc(getBranchDisplayName(branch.parentBranchId || "heritage"))}</strong>, and child sub-branches will move up one level.</p>
          <div class="bs-delete-confirm-actions">
            <button type="button" class="button danger" onclick="window.confirmDeleteGenealogyBranch('${esc(branch.id)}')">Confirm Delete</button>
            <button type="button" class="button secondary" onclick="window.cancelDeleteGenealogyBranch()">Cancel</button>
          </div>
        </div>` : "";
    return `
    <div class="bs-inspector-head">
      <div class="bs-breadcrumb" aria-label="Lineage path">${breadcrumbHtml}</div>
      <div class="bs-inspector-title-row">
        <span class="bs-swatch-lg" style="background:${esc(branch.color)};"></span>
        <div>
          <h2 class="bs-inspector-title">${esc(branch.name)}</h2>
          <div class="bs-inspector-kicker">${esc(getTierLabel(branch.tier))} \xB7 ${esc(branch.foundingEra || "Era Unrecorded")} \xB7 ${esc(branch.isCore ? "Core Clan Lineage" : "Custom Archive Branch")}</div>
        </div>
      </div>
    </div>

    ${deleteConfirmHtml}

    <div class="bs-inspector-primary-actions">
      <button type="button" class="button primary" onclick="window.openGenealogyBranchCatalogue('${esc(branch.id)}')">Open Catalogue (${stats.totalCount})</button>
      <button type="button" class="button gold" onclick="window.openGenealogyBranchTree('${esc(branch.id)}')">Open Family Tree</button>
      ${canAddMember ? `<button type="button" class="button secondary" onclick="window.addMemberToGenealogyBranch('${esc(branch.id)}')">+ Add Member</button>` : ""}
    </div>

    ${adminControlsHtml}

    <dl class="bs-accession-grid">
      <div><dt>Branch Identifier</dt><dd><code>${esc(branch.id)}</code></dd></div>
      <div><dt>Founding Ancestor</dt><dd>${ancestorHtml}</dd></div>
      <div><dt>Geographic Origin</dt><dd>${esc(branch.originRegion || "Not Recorded")}</dd></div>
      <div><dt>Direct Members</dt><dd class="bs-num">${stats.directCount}</dd></div>
      <div><dt>Total Lineage (incl. Sub-Branches)</dt><dd class="bs-num">${stats.totalCount} (${stats.living} living \xB7 ${stats.deceased} deceased)</dd></div>
      <div><dt>Generational Span</dt><dd class="bs-num">${esc(genRangeText)}</dd></div>
      <div><dt>Child Sub-Branches</dt><dd class="bs-sub-links-wrap">${subBranchesSummary}</dd></div>
    </dl>

    ${branch.description ? `<div class="bs-provenance-block">
            <h3>Archival Provenance Notes</h3>
            <p>${esc(branch.description)}</p>
          </div>` : ""}

    <div class="bs-section-block">
      <h3>Generational Distribution</h3>
      ${genBarsHtml}
    </div>

    <div class="bs-section-block">
      <h3>Recorded Members Preview</h3>
      ${membersListHtml}
    </div>
  `;
  }
  function renderBranchStructureWorkspace() {
    const container = document.getElementById("branchesWorkspace");
    if (!container) return;
    const ordered = getOrderedBranches();
    const allRecords = getRecordsArray();
    const isAdmin = canManageBranchStructure();
    if (!ordered.some((n) => n.branch.id === selectedBranchId)) {
      selectedBranchId = ordered[0] ? ordered[0].branch.id : "heritage";
    }
    const totalBranches = ordered.length;
    const primaryCount = ordered.filter((n) => n.branch.tier === "primary" || n.branch.tier === "foundational").length;
    const subCount = ordered.filter((n) => n.branch.tier === "sub-branch" || n.branch.tier === "house" || n.branch.tier === "collateral").length;
    const summaryEl = document.getElementById("branchesArchivalSummary");
    if (summaryEl) {
      summaryEl.innerHTML = `<span><strong class="bs-num">${totalBranches}</strong> Lineage Branches</span><span aria-hidden="true">\xB7</span><span><strong class="bs-num">${primaryCount}</strong> Foundational &amp; Primary</span><span aria-hidden="true">\xB7</span><span><strong class="bs-num">${subCount}</strong> Sub-Branches &amp; Houses</span><span aria-hidden="true">\xB7</span><span><strong class="bs-num">${allRecords.length}</strong> Total Archived Profiles</span>`;
    }
    const addBtn = document.getElementById("branchesPageAddBtn");
    if (addBtn) {
      addBtn.style.display = isAdmin ? "inline-flex" : "none";
    }
    const q = activeSearchQuery.trim().toLowerCase();
    const filteredNodes = ordered.filter(({ branch }) => {
      if (activeTierFilter !== "all" && branch.tier !== activeTierFilter) return false;
      if (q) {
        const hay = `${branch.name} ${branch.id} ${branch.originRegion} ${branch.foundingEra} ${branch.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const rowsHtml = filteredNodes.length > 0 ? filteredNodes.map((node) => {
      const { branch, depth, children } = node;
      const stats = getBranchStats(branch.id);
      const isSelected = branch.id === selectedBranchId;
      const indentPx = q || activeTierFilter !== "all" ? 0 : Math.min(depth, 4) * 24;
      const metaParts = [
        getTierLabel(branch.tier),
        branch.foundingEra || null,
        branch.originRegion || null,
        `${stats.totalCount} ${stats.totalCount === 1 ? "member" : "members"}`
      ].filter(Boolean);
      return `
              <article class="bs-tree-row ${isSelected ? "is-selected" : ""}" style="margin-left:${indentPx}px;" onclick="window.selectGenealogyBranch('${esc(branch.id)}')">
                <div class="bs-tree-row-main">
                  <span class="bs-row-swatch" style="background:${esc(branch.color)};"></span>
                  <div class="bs-row-text">
                    <div class="bs-row-title-line">
                      <h3>${esc(branch.name)}</h3>
                      ${children.length > 0 ? `<span class="bs-row-subcount">${children.length} sub-${children.length === 1 ? "branch" : "branches"}</span>` : ""}
                    </div>
                    <div class="bs-row-meta">${esc(metaParts.join(" \xB7 "))}</div>
                  </div>
                </div>
                <div class="bs-tree-row-actions" onclick="event.stopPropagation()">
                  <button type="button" class="bs-row-btn" onclick="window.openGenealogyBranchCatalogue('${esc(branch.id)}')" title="View members in catalogue">Catalogue</button>
                  <button type="button" class="bs-row-btn" onclick="window.openGenealogyBranchTree('${esc(branch.id)}')" title="Open branch family tree">Tree</button>
                  ${isAdmin ? `<button type="button" class="bs-row-btn" onclick="window.openBranchStructureModal(null, '${esc(branch.id)}')" title="Add child sub-branch">+ Sub</button><button type="button" class="bs-row-btn" onclick="window.openBranchStructureModal('${esc(branch.id)}')" title="Edit branch details">Edit</button>` : ""}
                </div>
              </article>
            `;
    }).join("") : `<div class="bs-empty-state">No genealogy branches match the current search or tier filter.</div>`;
    const selectedNode = ordered.find((n) => n.branch.id === selectedBranchId) || ordered[0];
    const tierTabs = [
      { key: "all", label: "All Tiers" },
      { key: "foundational", label: "Foundational" },
      { key: "primary", label: "Primary" },
      { key: "sub-branch", label: "Sub-Branches" },
      { key: "house", label: "Houses" },
      { key: "collateral", label: "Collateral" }
    ];
    container.innerHTML = `
    <div class="bs-layout">
      <div class="bs-directory-col">
        <div class="bs-filter-bar">
          <input
            type="search"
            id="bsSearchInput"
            class="bs-search-input"
            value="${esc(activeSearchQuery)}"
            placeholder="Filter branches by name, region, or era..."
            oninput="window.setBranchStructureSearch(this.value)"
          >
          <div class="bs-tier-tabs" role="tablist" aria-label="Filter branches by classification tier">
            ${tierTabs.map(
      (t) => `<button type="button" role="tab" aria-selected="${activeTierFilter === t.key}" class="bs-tier-tab ${activeTierFilter === t.key ? "active" : ""}" onclick="window.setBranchStructureTier('${t.key}')">${t.label}</button>`
    ).join("")}
          </div>
        </div>
        <div class="bs-tree-list" role="list">
          ${rowsHtml}
        </div>
      </div>

      <aside class="bs-inspector-col" aria-label="Branch provenance details">
        ${renderInspectorHTML(selectedNode)}
      </aside>
    </div>
  `;
  }
  function showBranchStructurePage() {
    if (typeof w.openArchiveStaticPage === "function") {
      w.openArchiveStaticPage("branchesPage");
    } else {
      document.querySelectorAll(".page").forEach((p) => p.classList.remove("active"));
      const page = document.getElementById("branchesPage");
      if (page) page.classList.add("active");
    }
    renderBranchStructureWorkspace();
  }
  function openBranchStructureModal(editBranchId = null, defaultParentId = "") {
    if (!canManageBranchStructure()) {
      if (typeof w.showToast === "function") {
        w.showToast("Only Administrators can create or edit genealogy branches.", "error");
      }
      return;
    }
    const modal = document.getElementById("branchStructureModal");
    if (!modal) return;
    const existing = editBranchId ? getBranchById(editBranchId) : null;
    const isEditing = Boolean(existing);
    const titleEl = document.getElementById("branchModalTitle");
    if (titleEl) {
      titleEl.textContent = isEditing ? `Edit Branch: ${existing.name}` : "Add New Genealogy Branch";
    }
    const modeInput = document.getElementById("bsFormEditId");
    const nameInput = document.getElementById("bsFormName");
    const slugInput = document.getElementById("bsFormId");
    const parentSelect = document.getElementById("bsFormParent");
    const tierSelect = document.getElementById("bsFormTier");
    const ancestorSelect = document.getElementById("bsFormAncestor");
    const colorInput = document.getElementById("bsFormColor");
    const eraInput = document.getElementById("bsFormEra");
    const regionInput = document.getElementById("bsFormRegion");
    const descInput = document.getElementById("bsFormDescription");
    const sortInput = document.getElementById("bsFormSortOrder");
    if (modeInput) modeInput.value = existing ? existing.id : "";
    if (nameInput) nameInput.value = existing ? existing.name : "";
    if (slugInput) {
      slugInput.value = existing ? existing.id : "";
      slugInput.readOnly = isEditing;
      slugInput.style.opacity = isEditing ? "0.7" : "1";
      delete slugInput.dataset.manualEdit;
    }
    if (parentSelect) {
      const ordered = getOrderedBranches();
      const forbidden = /* @__PURE__ */ new Set();
      if (existing) {
        forbidden.add(existing.id);
        const existingNode = ordered.find((n) => n.branch.id === existing.id);
        if (existingNode) existingNode.descendantIds.forEach((d) => forbidden.add(d));
      }
      parentSelect.innerHTML = `<option value="">None (Top-Level Root)</option>`;
      ordered.forEach(({ branch, depth }) => {
        if (forbidden.has(branch.id)) return;
        const opt = document.createElement("option");
        opt.value = branch.id;
        opt.textContent = `${"\u2014 ".repeat(Math.min(depth, 3))}${branch.name}`;
        parentSelect.appendChild(opt);
      });
      const desiredParent = existing ? existing.parentBranchId : defaultParentId || "heritage";
      parentSelect.value = desiredParent && Array.from(parentSelect.options).some((o) => o.value === desiredParent) ? desiredParent : "";
    }
    if (tierSelect) {
      const defaultTier = defaultParentId && defaultParentId !== "heritage" ? "sub-branch" : "primary";
      tierSelect.value = existing ? existing.tier : defaultTier;
    }
    if (ancestorSelect) {
      const sorted = getRecordsArray().slice().sort((a, b) => getRecordFullName(a).localeCompare(getRecordFullName(b)));
      ancestorSelect.innerHTML = `<option value="">Not Linked (Manual Branch Assignment)</option>`;
      sorted.forEach((m) => {
        const opt = document.createElement("option");
        opt.value = m.id;
        const num = typeof w.clanMemberNumber === "function" ? w.clanMemberNumber(m) : m.id;
        opt.textContent = `${getRecordFullName(m)} (${num} \xB7 Gen ${getRecordGeneration(m)})`;
        ancestorSelect.appendChild(opt);
      });
      ancestorSelect.value = existing ? existing.rootAncestorId || "" : "";
    }
    if (colorInput) {
      colorInput.value = existing ? existing.color : CURATED_ARCHIVAL_COLORS[5].hex;
    }
    if (eraInput) eraInput.value = existing ? existing.foundingEra : "";
    if (regionInput) regionInput.value = existing ? existing.originRegion : "";
    if (descInput) descInput.value = existing ? existing.description : "";
    if (sortInput) sortInput.value = String(existing ? existing.sortOrder : (branchStore.length + 1) * 10);
    const swatchWrap = document.getElementById("bsColorSwatches");
    if (swatchWrap) {
      const currentHex = colorInput ? colorInput.value.toLowerCase() : "";
      swatchWrap.innerHTML = CURATED_ARCHIVAL_COLORS.map(
        (s) => `<button type="button" class="bs-swatch-pick ${currentHex === s.hex ? "active" : ""}" style="background:${s.hex};" title="${s.label}" onclick="window.pickBranchStructureColor('${s.hex}')"></button>`
      ).join("");
    }
    modal.classList.add("open");
    if (nameInput) setTimeout(() => {
      try {
        nameInput.focus({ preventScroll: true });
      } catch (_fErr) {
        nameInput.focus();
      }
    }, 40);
  }
  async function saveBranchStructureForm(event) {
    if (event && typeof event.preventDefault === "function") event.preventDefault();
    if (!canManageBranchStructure()) {
      if (typeof w.showToast === "function") {
        w.showToast("Only Administrators can save genealogy branch changes.", "error");
      }
      return;
    }
    const editId = (document.getElementById("bsFormEditId")?.value || "").trim();
    const name = (document.getElementById("bsFormName")?.value || "").trim().slice(0, 120);
    const rawSlug = (document.getElementById("bsFormId")?.value || "").trim();
    const id = editId || slugifyBranchId(rawSlug || name);
    if (!name) {
      if (typeof w.showToast === "function") w.showToast("Please enter a branch name.", "error");
      return;
    }
    if (!id || !/^[a-zA-Z0-9_\-]+$/.test(id) || id.length > 64) {
      if (typeof w.showToast === "function") {
        w.showToast("Branch identifier must contain only letters, numbers, hyphens, or underscores (max 64 chars).", "error");
      }
      return;
    }
    const existingById = getBranchById(id);
    if (!editId && existingById) {
      if (typeof w.showToast === "function") {
        w.showToast(`A branch with identifier "${id}" already exists. Choose a unique identifier.`, "error");
      }
      return;
    }
    const parentBranchId = (document.getElementById("bsFormParent")?.value || "").trim();
    if (parentBranchId === id) {
      if (typeof w.showToast === "function") w.showToast("A branch cannot be its own parent.", "error");
      return;
    }
    const tier = (document.getElementById("bsFormTier")?.value || "sub-branch").trim() || "sub-branch";
    const rootAncestorId = (document.getElementById("bsFormAncestor")?.value || "").trim().slice(0, 128);
    const color = sanitizeHexColor(document.getElementById("bsFormColor")?.value || "#15803d");
    const foundingEra = (document.getElementById("bsFormEra")?.value || "").trim().slice(0, 80);
    const originRegion = (document.getElementById("bsFormRegion")?.value || "").trim().slice(0, 200);
    const description = (document.getElementById("bsFormDescription")?.value || "").trim().slice(0, 2e3);
    const rawSort = Number(document.getElementById("bsFormSortOrder")?.value);
    const sortOrder = Number.isFinite(rawSort) && rawSort >= 0 && rawSort <= 9999 ? Math.round(rawSort) : 100;
    const actor = w.currentUser || {};
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const branchDoc = {
      id,
      name,
      parentBranchId: parentBranchId.slice(0, 64),
      tier,
      rootAncestorId,
      color,
      originRegion,
      foundingEra,
      description,
      sortOrder,
      isCore: existingById ? existingById.isCore : CORE_IDS.has(id),
      active: true,
      createdBy: existingById?.createdBy || String(actor.uid || "").slice(0, 128),
      createdByEmail: existingById?.createdByEmail || String(actor.email || "").toLowerCase().trim().slice(0, 254),
      updatedBy: String(actor.email || "").toLowerCase().trim().slice(0, 254),
      createdAt: existingById?.createdAt || nowIso,
      updatedAt: nowIso
    };
    unmarkLocalBranchDeleted(id);
    const idx = branchStore.findIndex((b) => b.id === id);
    if (idx > -1) {
      branchStore[idx] = branchDoc;
    } else {
      branchStore.push(branchDoc);
    }
    branchStore = mergeBranchesWithCore(branchStore);
    _cachedLineageIndex = null;
    saveBranchesToLocalStorage();
    broadcastBranchesChanged(branchStore);
    selectedBranchId = id;
    if (!w._customBranchColors) w._customBranchColors = {};
    w._customBranchColors[id] = color;
    let cloudSaved = false;
    if (typeof w.cloudFirestoreSaveBranch === "function") {
      try {
        cloudSaved = await w.cloudFirestoreSaveBranch(branchDoc);
      } catch (err) {
        console.warn("[BranchStructure] Firestore save warning:", err);
      }
    }
    let backendSaved = false;
    try {
      backendSaved = await saveBranchToBackend(branchDoc);
    } catch (err) {
      console.warn("[BranchStructure] Backend branch save notice:", err);
    }
    if (typeof w.closeModal === "function") {
      w.closeModal("branchStructureModal");
    } else {
      document.getElementById("branchStructureModal")?.classList.remove("open");
    }
    invalidateBranchDependentViewsAndRefresh(true);
    if (typeof w.showToast === "function") {
      w.showToast(
        cloudSaved || backendSaved ? `Saved genealogy branch "${name}" to the clan archive.` : `Saved genealogy branch "${name}" locally.`,
        "success"
      );
    }
  }
  async function confirmDeleteGenealogyBranch(branchId) {
    if (!canManageBranchStructure()) {
      if (typeof w.showToast === "function") {
        w.showToast("Only Administrators can delete genealogy branches.", "error");
      }
      return;
    }
    const target = getBranchById(branchId);
    if (!target) return;
    if (target.isCore) {
      if (typeof w.showToast === "function") {
        w.showToast("Core clan lineage branches cannot be deleted.", "error");
      }
      return;
    }
    const fallbackParent = target.parentBranchId || "heritage";
    const reparentedChildren = branchStore.filter((b) => b.parentBranchId === target.id);
    for (const child of reparentedChildren) {
      child.parentBranchId = fallbackParent;
      child.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      if (typeof w.cloudFirestoreSaveBranch === "function") {
        try {
          await w.cloudFirestoreSaveBranch(child);
        } catch {
        }
      }
      try {
        await saveBranchToBackend(child);
      } catch {
      }
    }
    const affectedMembers = getRecordsArray().filter(
      (r) => r && slugifyBranchId(String(r.branchType || "")) === target.id
    );
    for (const m of affectedMembers) {
      m.branchType = fallbackParent;
      m.familyClan = fallbackParent;
      m.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      if (typeof w.cloudFirestoreSaveMember === "function") {
        try {
          await w.cloudFirestoreSaveMember(m);
        } catch {
        }
      }
    }
    markLocalBranchDeleted(target.id);
    branchStore = branchStore.filter((b) => b.id !== target.id);
    _cachedLineageIndex = null;
    saveBranchesToLocalStorage();
    broadcastBranchesChanged(branchStore);
    pendingDeleteBranchId = "";
    selectedBranchId = fallbackParent;
    if (typeof w.cloudFirestoreDeleteBranch === "function") {
      try {
        await w.cloudFirestoreDeleteBranch(target.id);
      } catch (err) {
        console.warn("[BranchStructure] Firestore delete warning:", err);
      }
    }
    try {
      await deleteBranchFromBackend(target.id);
    } catch (err) {
      console.warn("[BranchStructure] Backend branch delete notice:", err);
    }
    invalidateBranchDependentViewsAndRefresh(true);
    if (typeof w.showToast === "function") {
      w.showToast(
        `Removed branch "${target.name}".${affectedMembers.length ? ` Reassigned ${affectedMembers.length} member(s) to ${getBranchDisplayName(fallbackParent)}.` : ""}`,
        "success"
      );
    }
  }
  function getBranchApiUrl(apiPath) {
    if (typeof w.getBackendApiUrl === "function") {
      try {
        return w.getBackendApiUrl(apiPath);
      } catch {
      }
    }
    return apiPath;
  }
  async function buildBranchAuthHeaders(includeJson = false) {
    const headers = {};
    if (includeJson) headers["Content-Type"] = "application/json";
    try {
      const sessionTok = localStorage.getItem("siara_session_token") || sessionStorage.getItem("siara_session_token") || "";
      if (sessionTok) headers["Authorization"] = `Bearer ${sessionTok}`;
    } catch {
    }
    try {
      const fbUser = w.auth && w.auth.currentUser ? w.auth.currentUser : null;
      if (fbUser && typeof fbUser.getIdToken === "function") {
        const idTok = await fbUser.getIdToken();
        if (idTok) {
          headers["X-Firebase-Id-Token"] = idTok;
          if (!headers["Authorization"]) headers["Authorization"] = `Bearer ${idTok}`;
        }
      }
    } catch {
    }
    return headers;
  }
  function broadcastBranchesChanged(branches) {
    try {
      if (typeof BroadcastChannel !== "undefined") {
        if (!w._clanBroadcastChannel) {
          w._clanBroadcastChannel = new BroadcastChannel("siara_clan_sync");
        }
        w._clanBroadcastChannel.postMessage({
          type: "BRANCHES_CHANGED",
          branches,
          timestamp: Date.now()
        });
      }
    } catch {
    }
  }
  function invalidateBranchDependentViewsAndRefresh(forceUi = true) {
    _cachedLineageIndex = null;
    w._lastRenderedStatisticsSignature = "";
    w._lastCatalogueWorkspaceFingerprint = "";
    syncAllBranchUI(forceUi);
    if (typeof w.updateMetrics === "function") {
      try {
        w.updateMetrics();
      } catch {
      }
    }
    const statsPage = document.getElementById("statisticsPage");
    if (statsPage && statsPage.classList.contains("active") && typeof w.showStatistics === "function") {
      try {
        w.showStatistics();
      } catch {
      }
    }
    const catPage = document.getElementById("cataloguePage");
    if (catPage && catPage.classList.contains("active") && w.currentFilter && w.currentFilter !== "all" && typeof w.showCatalogue === "function") {
      try {
        w.showCatalogue(w.currentFilter);
      } catch {
      }
    }
  }
  var _lastMirroredBranchesSig = "";
  async function mirrorBranchesToBackend(branches) {
    const customBranches = (Array.isArray(branches) ? branches : []).filter((b) => b && !b.isCore);
    if (customBranches.length === 0) return;
    const sig = getBranchesStructureSignature();
    if (sig === _lastMirroredBranchesSig) return;
    const headers = await buildBranchAuthHeaders(true);
    if (!headers["Authorization"] && !headers["X-Firebase-Id-Token"]) return;
    try {
      const res = await fetch(getBranchApiUrl("/api/branches/sync"), {
        method: "POST",
        headers,
        body: JSON.stringify({ branches })
      });
      if (res.ok) {
        _lastMirroredBranchesSig = sig;
        const json = await res.json().catch(() => null);
        if (json && json.branchesHash) {
          w._lastKnownBranchesHash = String(json.branchesHash);
        }
      }
    } catch {
    }
  }
  async function saveBranchToBackend(branchDoc) {
    const headers = await buildBranchAuthHeaders(true);
    if (!headers["Authorization"] && !headers["X-Firebase-Id-Token"]) return false;
    const res = await fetch(getBranchApiUrl(`/api/branches/${encodeURIComponent(branchDoc.id)}`), {
      method: "PUT",
      headers,
      body: JSON.stringify(branchDoc)
    });
    if (!res.ok) return false;
    const json = await res.json().catch(() => null);
    if (json && json.branchesHash) {
      w._lastKnownBranchesHash = String(json.branchesHash);
    }
    return true;
  }
  async function deleteBranchFromBackend(branchId) {
    const headers = await buildBranchAuthHeaders(false);
    if (!headers["Authorization"] && !headers["X-Firebase-Id-Token"]) return false;
    const res = await fetch(getBranchApiUrl(`/api/branches/${encodeURIComponent(branchId)}`), {
      method: "DELETE",
      headers
    });
    if (!res.ok) return false;
    const json = await res.json().catch(() => null);
    if (json && json.branchesHash) {
      w._lastKnownBranchesHash = String(json.branchesHash);
    }
    return true;
  }
  async function loadBranchesFromBackend() {
    try {
      const headers = await buildBranchAuthHeaders(false);
      const res = await fetch(getBranchApiUrl("/api/branches"), {
        headers,
        cache: "no-store"
      });
      if (!res.ok) return false;
      const json = await res.json();
      if (json && json.success && Array.isArray(json.branches)) {
        if (json.branchesHash) {
          w._lastKnownBranchesHash = String(json.branchesHash);
        }
        const serverIds = new Set(json.branches.map((b) => slugifyBranchId(b?.id || "")));
        const localMissingOnServer = branchStore.some((b) => b && !b.isCore && !serverIds.has(b.id));
        handleBackendBranchesSync(json.branches, json.branchesHash, false);
        if (localMissingOnServer) {
          mirrorBranchesToBackend(branchStore).catch(() => {
          });
        }
        return true;
      }
    } catch {
    }
    return false;
  }
  function handleBackendBranchesSync(incomingBranches, branchesHash, replaceDeleted = false) {
    if (!Array.isArray(incomingBranches) || incomingBranches.length === 0) return;
    const prevSig = getBranchesStructureSignature();
    if (branchesHash) {
      w._lastKnownBranchesHash = String(branchesHash);
    }
    branchStore = replaceDeleted ? mergeBranchesWithCore(incomingBranches) : mergeBranchesWithCore(incomingBranches, branchStore);
    saveBranchesToLocalStorage();
    const nextSig = getBranchesStructureSignature();
    if (nextSig !== prevSig) {
      invalidateBranchDependentViewsAndRefresh(true);
    } else {
      syncAllBranchUI(false);
    }
  }
  function handleFirestoreBranchesSnapshot(docs) {
    const incoming = Array.isArray(docs) ? docs : [];
    if (incoming.length === 0 && branchStore.some((b) => !b.isCore)) {
      syncAllBranchUI(false);
      return;
    }
    const prevSig = getBranchesStructureSignature();
    branchStore = mergeBranchesWithCore(incoming, branchStore);
    saveBranchesToLocalStorage();
    const nextSig = getBranchesStructureSignature();
    if (branchStore.some((b) => !b.isCore)) {
      mirrorBranchesToBackend(branchStore).catch(() => {
      });
    }
    if (nextSig !== prevSig) {
      broadcastBranchesChanged(branchStore);
      invalidateBranchDependentViewsAndRefresh(true);
    } else {
      syncAllBranchUI(true);
    }
  }
  function initBranchStructureEngine() {
    branchStore = loadBranchesFromLocalStorage();
    w.CORE_GENEALOGY_BRANCHES = CORE_GENEALOGY_BRANCHES;
    w.getAllGenealogyBranches = getAllBranches;
    w.getOrderedGenealogyBranches = getOrderedBranches;
    w.getGenealogyBranchById = getBranchById;
    w.resolveBranchRootAncestor = resolveBranchRootAncestor;
    w.getBranchesStructureSignature = getBranchesStructureSignature;
    w.resolveBranchKeyForRecord = resolveBranchKeyForRecord;
    w.getBranchDisplayName = getBranchDisplayName;
    w.recordBelongsToBranch = recordBelongsToBranch;
    w.getBranchStats = getBranchStats;
    w.canManageBranchStructure = canManageBranchStructure;
    w.syncAllBranchUI = syncAllBranchUI;
    w.handleFirestoreBranchesSnapshot = handleFirestoreBranchesSnapshot;
    w.handleBackendBranchesSync = handleBackendBranchesSync;
    w.loadBranchesFromBackend = loadBranchesFromBackend;
    w.showBranchStructurePage = showBranchStructurePage;
    w.renderBranchStructureWorkspace = renderBranchStructureWorkspace;
    w.openBranchStructureModal = openBranchStructureModal;
    w.saveBranchStructureForm = saveBranchStructureForm;
    w.openGenealogyBranchCatalogue = openBranchCatalogue;
    w.openGenealogyBranchTree = openBranchTree;
    w.addMemberToGenealogyBranch = addMemberToBranch;
    w.selectGenealogyBranch = (id) => {
      selectedBranchId = id;
      pendingDeleteBranchId = "";
      renderBranchStructureWorkspace();
    };
    w.setBranchStructureTier = (tier) => {
      activeTierFilter = tier || "all";
      renderBranchStructureWorkspace();
    };
    w.setBranchStructureSearch = (q) => {
      activeSearchQuery = q || "";
      renderBranchStructureWorkspace();
      const input = document.getElementById("bsSearchInput");
      if (input) {
        try {
          input.focus({ preventScroll: true });
        } catch (_fErr) {
          input.focus();
        }
        input.setSelectionRange(input.value.length, input.value.length);
      }
    };
    w.handleBranchNameAutoSlug = (val) => {
      const editId = document.getElementById("bsFormEditId")?.value || "";
      const slugEl = document.getElementById("bsFormId");
      if (!editId && slugEl && !slugEl.dataset.manualEdit) {
        slugEl.value = slugifyBranchId(val);
      }
    };
    w.pickBranchStructureColor = (hex) => {
      const colorInput = document.getElementById("bsFormColor");
      if (colorInput) colorInput.value = sanitizeHexColor(hex);
      document.querySelectorAll("#bsColorSwatches .bs-swatch-pick").forEach((btn) => {
        const el = btn;
        el.classList.toggle("active", el.style.backgroundColor !== "" && sanitizeHexColor(hex) === hex.toLowerCase());
      });
      const swatchWrap = document.getElementById("bsColorSwatches");
      if (swatchWrap) {
        swatchWrap.innerHTML = CURATED_ARCHIVAL_COLORS.map(
          (s) => `<button type="button" class="bs-swatch-pick ${hex.toLowerCase() === s.hex ? "active" : ""}" style="background:${s.hex};" title="${s.label}" onclick="window.pickBranchStructureColor('${s.hex}')"></button>`
        ).join("");
      }
    };
    w.promptDeleteGenealogyBranch = (id) => {
      pendingDeleteBranchId = id;
      renderBranchStructureWorkspace();
    };
    w.cancelDeleteGenealogyBranch = () => {
      pendingDeleteBranchId = "";
      renderBranchStructureWorkspace();
    };
    w.confirmDeleteGenealogyBranch = confirmDeleteGenealogyBranch;
    window.addEventListener("storage", (ev) => {
      if (!ev || ev.key !== STORAGE_KEY || !ev.newValue) return;
      try {
        const parsed = JSON.parse(ev.newValue);
        if (Array.isArray(parsed) && parsed.length > 0) {
          handleBackendBranchesSync(parsed, void 0, true);
        }
      } catch {
      }
    });
    const bootSync = () => {
      syncAllBranchUI(true);
      setTimeout(() => {
        loadBranchesFromBackend().catch(() => {
        });
      }, 180);
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bootSync);
    } else {
      bootSync();
    }
  }
  initBranchStructureEngine();
})();
