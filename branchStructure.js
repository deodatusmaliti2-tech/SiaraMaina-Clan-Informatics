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
  function mergeBranchesWithCore(incoming) {
    const byId = /* @__PURE__ */ new Map();
    CORE_GENEALOGY_BRANCHES.forEach((b) => byId.set(b.id, { ...b }));
    (Array.isArray(incoming) ? incoming : []).forEach((item) => {
      const norm = normalizeBranchDoc(item);
      if (norm && norm.active !== false) {
        byId.set(norm.id, norm);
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
  function findRecordSafe(id) {
    if (!id) return null;
    if (typeof w.findRecord === "function") {
      const found = w.findRecord(id);
      if (found) return found;
    }
    return getRecordsArray().find((r) => r && (r.id === id || r.recordId === id)) || null;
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
    const customWithRoot = getOrderedBranches().filter((n) => !n.branch.isCore && n.branch.rootAncestorId).sort((a, b) => b.depth - a.depth);
    if (customWithRoot.length > 0) {
      const aMap = typeof w.ancestorMap === "function" ? w.ancestorMap(record.id) : {};
      for (const node of customWithRoot) {
        const rootRef = node.branch.rootAncestorId;
        if (record.id === rootRef || aMap && aMap[rootRef] !== void 0) {
          return node.branch.id;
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
    if (!branchKeyOrRecord) return "Foundational Ancestry";
    const key = typeof branchKeyOrRecord === "string" ? slugifyBranchId(branchKeyOrRecord) : resolveBranchKeyForRecord(branchKeyOrRecord);
    const found = getBranchById(key);
    if (found) return found.name;
    if (key === "maliti") return "Maliti Family";
    if (key === "siara") return "Siara Branch";
    if (key === "maina") return "Maina Branch";
    if (key === "masaki") return "Masaki Branch";
    if (key === "heritage") return "Foundational Ancestry";
    return typeof branchKeyOrRecord === "string" ? branchKeyOrRecord : "Foundational Ancestry";
  }
  function recordBelongsToBranch(record, branchId, includeSubBranches = true) {
    if (!record || !branchId) return false;
    const targetId = slugifyBranchId(branchId);
    if (!targetId) return false;
    const directKey = resolveBranchKeyForRecord(record);
    if (directKey === targetId) return true;
    const rawSlug = slugifyBranchId(String(record.branchType || record.familyClan || ""));
    if (rawSlug === targetId) return true;
    if (targetId === "siara" && typeof w.isSiaraBranchMember === "function" && w.isSiaraBranchMember(record)) return true;
    if (targetId === "maina" && typeof w.isMainaBranchMember === "function" && w.isMainaBranchMember(record)) return true;
    if (targetId === "maliti" && typeof w.isMalitiBranchMember === "function" && w.isMalitiBranchMember(record)) return true;
    if (targetId === "masaki" && typeof w.isMasakiBranchMember === "function" && w.isMasakiBranchMember(record)) return true;
    const branch = getBranchById(targetId);
    if (branch && branch.rootAncestorId) {
      if (record.id === branch.rootAncestorId) return true;
      const aMap = typeof w.ancestorMap === "function" ? w.ancestorMap(record.id) : {};
      if (aMap && aMap[branch.rootAncestorId] !== void 0) return true;
    }
    if (includeSubBranches) {
      const node = getOrderedBranches().find((n) => n.branch.id === targetId);
      if (node && node.descendantIds.length > 0) {
        if (node.descendantIds.includes(directKey) || node.descendantIds.includes(rawSlug)) {
          return true;
        }
        for (const descId of node.descendantIds) {
          const descBranch = getBranchById(descId);
          if (descBranch && descBranch.rootAncestorId) {
            if (record.id === descBranch.rootAncestorId) return true;
            const aMap = typeof w.ancestorMap === "function" ? w.ancestorMap(record.id) : {};
            if (aMap && aMap[descBranch.rootAncestorId] !== void 0) return true;
          }
        }
      }
    }
    return false;
  }
  function getBranchStats(branchId) {
    const allRecs = getRecordsArray();
    const branch = getBranchById(branchId);
    const directMembers = allRecs.filter((r) => resolveBranchKeyForRecord(r) === branchId);
    const lineageMembers = allRecs.filter((r) => recordBelongsToBranch(r, branchId, true));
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
    const rootAncestor = branch && branch.rootAncestorId ? findRecordSafe(branch.rootAncestorId) : null;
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
    populateSelectWithBranches(document.getElementById("branchType"));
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
        btn.onclick = () => {
          if (typeof w.showCatalogue === "function") w.showCatalogue(branch.id);
        };
        btn.innerHTML = `<strong style="color:${esc(branch.color)};">${stats.totalCount}</strong><span>${esc(branch.name)}</span>`;
        metricsEl.appendChild(btn);
      });
    }
  }
  var _lastSyncedBranchUiSig = "";
  function syncAllBranchUI(force) {
    var recList = Array.isArray(w.records) ? w.records : [];
    var page = document.getElementById("branchesPage");
    var isPageActive = Boolean(page && page.classList.contains("active"));
    var branchSig = (branchStore || []).map(function(b) {
      return [b.id, b.name, b.parentBranchId || "", b.color || "", b.rootAncestorId || "", b.tier || "", b.foundingEra || ""].join(":");
    }).join("|") + "|rc:" + recList.length + "|rv:" + (w._recordsVersion || 0);

    if (force || _lastSyncedBranchUiSig !== branchSig) {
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
    if (typeof w.enterTreeFullscreen === "function") w.enterTreeFullscreen();
    if (typeof w.showTree === "function") {
      w.showTree(branch.id, branch.rootAncestorId || void 0);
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
          populateSelectWithBranches(sel);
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
    if (nameInput) setTimeout(() => { try { nameInput.focus({ preventScroll: true }); } catch (_fErr) { nameInput.focus(); } }, 40);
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
    const idx = branchStore.findIndex((b) => b.id === id);
    if (idx > -1) {
      branchStore[idx] = branchDoc;
    } else {
      branchStore.push(branchDoc);
    }
    branchStore = mergeBranchesWithCore(branchStore);
    saveBranchesToLocalStorage();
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
    if (typeof w.closeModal === "function") {
      w.closeModal("branchStructureModal");
    } else {
      document.getElementById("branchStructureModal")?.classList.remove("open");
    }
    syncAllBranchUI();
    if (typeof w.updateMetrics === "function") w.updateMetrics();
    if (typeof w.showToast === "function") {
      w.showToast(
        cloudSaved ? `Saved genealogy branch "${name}" to the clan archive.` : `Saved genealogy branch "${name}" locally.`,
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
    branchStore = branchStore.filter((b) => b.id !== target.id);
    saveBranchesToLocalStorage();
    pendingDeleteBranchId = "";
    selectedBranchId = fallbackParent;
    if (typeof w.cloudFirestoreDeleteBranch === "function") {
      try {
        await w.cloudFirestoreDeleteBranch(target.id);
      } catch (err) {
        console.warn("[BranchStructure] Firestore delete warning:", err);
      }
    }
    syncAllBranchUI();
    if (typeof w.updateMetrics === "function") w.updateMetrics();
    if (typeof w.showToast === "function") {
      w.showToast(
        `Removed branch "${target.name}".${affectedMembers.length ? ` Reassigned ${affectedMembers.length} member(s) to ${getBranchDisplayName(fallbackParent)}.` : ""}`,
        "success"
      );
    }
  }
  function handleFirestoreBranchesSnapshot(docs) {
    branchStore = mergeBranchesWithCore(docs);
    saveBranchesToLocalStorage();
    syncAllBranchUI();
  }
  function initBranchStructureEngine() {
    branchStore = loadBranchesFromLocalStorage();
    w.CORE_GENEALOGY_BRANCHES = CORE_GENEALOGY_BRANCHES;
    w.getAllGenealogyBranches = getAllBranches;
    w.getOrderedGenealogyBranches = getOrderedBranches;
    w.getGenealogyBranchById = getBranchById;
    w.resolveBranchKeyForRecord = resolveBranchKeyForRecord;
    w.getBranchDisplayName = getBranchDisplayName;
    w.recordBelongsToBranch = recordBelongsToBranch;
    w.getBranchStats = getBranchStats;
    w.canManageBranchStructure = canManageBranchStructure;
    w.syncAllBranchUI = syncAllBranchUI;
    w.handleFirestoreBranchesSnapshot = handleFirestoreBranchesSnapshot;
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
        try { input.focus({ preventScroll: true }); } catch (_fErr) { input.focus(); }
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
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => syncAllBranchUI());
    } else {
      syncAllBranchUI();
    }
  }
  initBranchStructureEngine();
})();
