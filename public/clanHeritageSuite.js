/* ============================================================================
 * SiaraMaina Clan Informatics — Heritage Experience Suite (clanHeritageSuite.js)
 * ----------------------------------------------------------------------------
 * Self-contained, non-destructive, 1-click reversible enhancement module:
 *   1. Shareable "Lineage Certificate" / Heritage Card (Canvas PNG + WhatsApp + Print)
 *   2. Personal Hourglass View (Direct Ancestors to NGOWI I & Descendants Spotlight)
 *   3. Clan Skills, Profession & Diaspora Directory (One-Tap WhatsApp / Call / Email)
 *   4. Oral History & Memorial Tributes Wall (Persisted via existing narrative channel)
 *   5. Guided 3-Step "New Relative" Submission Wizard (Mobile-Friendly)
 *
 * REVERTING: Honors the same "Switch to Classic Mode" toggle
 * (localStorage "siara_ux_suite_disabled" = "1") or removing the single <script> tag.
 * Zero core app functions or database schemas are modified.
 * ============================================================================ */
(function () {
  "use strict";

  if (window.__CLAN_HERITAGE_SUITE_LOADED) return;
  window.__CLAN_HERITAGE_SUITE_LOADED = true;

  var DISABLE_KEY = "siara_ux_suite_disabled";
  function isClassicModeDisabled() {
    if (window.CLAN_UX_SUITE_ENABLED === false) return true;
    try {
      return localStorage.getItem(DISABLE_KEY) === "1";
    } catch (_e) {
      return false;
    }
  }

  // ==========================================================================
  // SHARED SAFE HELPERS (Read-only bridge to live app globals)
  // ==========================================================================
  function getActiveRecords() {
    var list = Array.isArray(window.records) ? window.records : [];
    if (!list.length) {
      try {
        var cachedRaw = localStorage.getItem("siaraMainaRecords") || localStorage.getItem("clanRecords");
        if (cachedRaw) {
          var parsed = JSON.parse(cachedRaw);
          if (Array.isArray(parsed) && parsed.length) list = parsed;
        }
      } catch (_e) {}
    }
    return list.filter(function (r) {
      return r && !r.deleted && r.active !== false && (r.id || r.recordId);
    });
  }

  async function ensureRecordsLoaded() {
    var existing = getActiveRecords();
    if (existing.length) return existing;
    try {
      var url = typeof window.getBackendApiUrl === "function"
        ? window.getBackendApiUrl("/api/members")
        : "/api/members";
      var headers = typeof window.getAuthApiHeaders === "function"
        ? await window.getAuthApiHeaders(false)
        : {};
      var res = await fetch(url, { headers: headers, cache: "no-store" });
      if (res && res.ok) {
        var data = await res.json();
        var arr = Array.isArray(data) ? data : (data.records || data.members || []);
        if (arr.length) {
          window.records = arr;
          return getActiveRecords();
        }
      }
    } catch (_e) {}
    return getActiveRecords();
  }

  function recId(r) {
    return r ? String(r.id || r.recordId || "").trim() : "";
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function memberName(r) {
    if (!r) return "Unknown Member";
    if (typeof window.fullName === "function") {
      var fn = String(window.fullName(r) || "").trim();
      if (fn) return fn;
    }
    return [r.firstName, r.middleName, r.lastName].filter(Boolean).join(" ").trim() || r.fullName || recId(r);
  }

  function memberBranch(r) {
    if (!r) return "";
    if (typeof window.branchLabel === "function") {
      try {
        return String(window.branchLabel(r) || "").trim();
      } catch (_e) {}
    }
    var map = {
      heritage: "Foundational Ancestry",
      siara: "Siara Branch",
      maina: "Maina Branch",
      maliti: "Maliti Family",
      masaki: "Masaki Branch"
    };
    return map[String(r.branchType || "").toLowerCase()] || String(r.branchType || "").trim();
  }

  function memberClanNo(r) {
    if (!r) return "";
    if (typeof window.clanMemberNumber === "function") {
      try {
        return String(window.clanMemberNumber(r) || "").trim();
      } catch (_e) {}
    }
    return String(r.clanMemberNumber || "").trim();
  }

  function memberGeneration(r) {
    if (!r) return null;
    if (typeof window.generationNumber === "function") {
      try {
        var g = window.generationNumber(r);
        if (typeof g === "number" && !isNaN(g)) return g;
      } catch (_e) {}
    }
    return null;
  }

  function memberPhoto(r) {
    if (!r) return "";
    var p = r.photo || r.photoUrl || r.storedPhoto || "";
    return typeof p === "string" ? p.trim() : "";
  }

  function memberInitials(r) {
    var name = memberName(r);
    var parts = name.split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function findById(id, poolOpt) {
    var clean = String(id || "").trim();
    if (!clean) return null;
    if (!poolOpt && typeof window.findRecord === "function") {
      var hit = window.findRecord(clean);
      if (hit) return hit;
    }
    var list = poolOpt || getActiveRecords();
    var low = clean.toLowerCase();
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      var mid = recId(m);
      if (mid === clean || mid.toLowerCase() === low) return m;
    }
    return null;
  }

  function buildMaps() {
    var list = getActiveRecords();
    var byId = new Map();
    var childrenOf = new Map();
    var spousesOf = new Map();

    list.forEach(function (m) {
      byId.set(recId(m), m);
    });

    function addToMap(map, key, val) {
      if (!key || !val || key === val) return;
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(val);
    }

    list.forEach(function (m) {
      var id = recId(m);
      var fId = String(m.fatherId || "").trim();
      var mId = String(m.motherId || "").trim();
      var sId = String(m.spouseId || "").trim();
      if (fId && byId.has(fId)) addToMap(childrenOf, fId, id);
      if (mId && byId.has(mId)) addToMap(childrenOf, mId, id);
      if (sId && byId.has(sId)) {
        addToMap(spousesOf, id, sId);
        addToMap(spousesOf, sId, id);
      }
    });

    return { list: list, byId: byId, childrenOf: childrenOf, spousesOf: spousesOf };
  }

  function getDirectAncestralChain(member, byId) {
    // Returns array from oldest known ancestor (e.g. NGOWI I) down to member,
    // choosing whichever parent line (father or mother) traces deepest into the clan archive.
    function traceUp(node, visited) {
      if (!node) return [];
      var nid = recId(node);
      if (!nid || visited.has(nid) || visited.size >= 24) return [];
      var nextVisited = new Set(visited);
      nextVisited.add(nid);

      var fId = String(node.fatherId || "").trim();
      var mId = String(node.motherId || "").trim();
      var father = fId && byId.has(fId) ? byId.get(fId) : null;
      var mother = mId && byId.has(mId) ? byId.get(mId) : null;

      var fChain = father ? traceUp(father, nextVisited) : [];
      var mChain = mother ? traceUp(mother, nextVisited) : [];

      var bestParentChain = mChain.length > fChain.length ? mChain : fChain;
      bestParentChain.push(node);
      return bestParentChain;
    }
    return traceUp(member, new Set());
  }

  function formatCertificateLineageSteps(member, chain, byId) {
    var father = member && member.fatherId ? byId.get(String(member.fatherId).trim()) : null;
    var mother = member && member.motherId ? byId.get(String(member.motherId).trim()) : null;
    var steps = [];
    for (var i = 0; i < chain.length; i++) {
      var anc = chain[i];
      var isRoot = i === 0 && chain.length > 1;
      var isDirectParentStep = i === chain.length - 2 && chain.length >= 2;
      if (isDirectParentStep && father && mother) {
        var ancId = recId(anc);
        var otherParent = ancId === recId(father) ? mother : (ancId === recId(mother) ? father : null);
        if (otherParent) {
          steps.push(memberName(anc) + " & " + memberName(otherParent));
          continue;
        }
      }
      steps.push(isRoot ? memberName(anc) + " (Root)" : memberName(anc));
    }
    return steps;
  }

  function getSiblings(member, maps) {
    var id = recId(member);
    var sibSet = new Set();
    if (Array.isArray(member.siblingIds)) {
      member.siblingIds.forEach(function (sid) {
        var clean = String(sid || "").trim();
        if (clean && clean !== id && maps.byId.has(clean)) sibSet.add(clean);
      });
    }
    var fId = String(member.fatherId || "").trim();
    var mId = String(member.motherId || "").trim();
    if (fId && maps.childrenOf.has(fId)) {
      maps.childrenOf.get(fId).forEach(function (cid) {
        if (cid !== id) sibSet.add(cid);
      });
    }
    if (mId && maps.childrenOf.has(mId)) {
      maps.childrenOf.get(mId).forEach(function (cid) {
        if (cid !== id) sibSet.add(cid);
      });
    }
    return Array.from(sibSet).map(function (sid) { return maps.byId.get(sid); }).filter(Boolean);
  }

  function canEditMembers() {
    if (typeof window.canCurrentUserAddMembers === "function") {
      try {
        return Boolean(window.canCurrentUserAddMembers());
      } catch (_e) {}
    }
    var u = window.currentUser;
    if (!u) return false;
    var role = String(u.role || "").toLowerCase().trim();
    var email = String(u.email || "").toLowerCase().trim();
    return role === "admin" || role === "editor" || email === "deodatusmaliti2@gmail.com";
  }

  function currentAuthorLabel() {
    var u = window.currentUser;
    if (u) {
      return String(u.displayName || u.name || u.email || "Clan Member").trim();
    }
    return "Family Contributor";
  }

  function toast(msg, type) {
    if (typeof window.showToast === "function") {
      window.showToast(msg, type || "info");
    }
  }

  function normSearch(s) {
    return String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[.,;:'"`()\[\]]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function formatYear(raw) {
    var s = String(raw || "").trim();
    if (!s) return "";
    var m = s.match(/(\d{4})/);
    return m ? m[1] : s;
  }

  function formatLifeSpan(r) {
    if (!r) return "";
    var by = formatYear(r.dob) || String(r.birthPeriod || "").trim();
    var dy = formatYear(r.dod);
    if (r.deceased) {
      if (by && dy) return by + " – " + dy;
      if (dy) return "d. " + dy;
      if (by) return "b. " + by + " (Deceased)";
      return "In Loving Memory";
    }
    return by ? "Born " + by : "Living";
  }

  function sanitizePhoneForTel(raw) {
    var s = String(raw || "").trim();
    if (!s) return "";
    var plus = s.charAt(0) === "+" ? "+" : "";
    var digits = s.replace(/\D+/g, "");
    if (!digits) return "";
    return plus + digits;
  }

  function sanitizePhoneForWhatsApp(raw) {
    var digits = String(raw || "").replace(/\D+/g, "");
    if (!digits) return "";
    // Convert Tanzanian local 07xx / 06xx numbers cleanly to 255xxx
    if (digits.length === 10 && digits.charAt(0) === "0") {
      digits = "255" + digits.slice(1);
    }
    return digits;
  }

  async function persistMemberUpdate(updatedRecord) {
    var id = recId(updatedRecord);
    if (!id) return false;
    updatedRecord.updatedAt = new Date().toISOString();

    if (Array.isArray(window.records)) {
      var idx = window.records.findIndex(function (r) { return r && recId(r) === id; });
      if (idx > -1) window.records[idx] = updatedRecord;
      else window.records.push(updatedRecord);
    }

    var persistedRemote = false;
    try {
      var headers = typeof window.getAuthApiHeaders === "function"
        ? await window.getAuthApiHeaders(true)
        : { "Content-Type": "application/json" };
      if (typeof window.getBackendApiUrl === "function") {
        var res = await fetch(window.getBackendApiUrl("/api/members/" + encodeURIComponent(id)), {
          method: "PUT",
          headers: headers,
          body: JSON.stringify(updatedRecord)
        });
        if (res && res.ok) persistedRemote = true;
      }
    } catch (_e) {}

    if (typeof window.cloudFirestoreSaveMember === "function") {
      try {
        await window.cloudFirestoreSaveMember(updatedRecord);
        persistedRemote = true;
      } catch (_e) {}
    }

    if (typeof window.saveRecords === "function") {
      try { window.saveRecords(); } catch (_e) {}
    }
    if (typeof window.refreshActiveClanViews === "function") {
      try { window.refreshActiveClanViews(true); } catch (_e) {}
    }
    return persistedRemote;
  }

  async function persistNewMember(newRecord) {
    var id = recId(newRecord);
    newRecord.id = id;
    newRecord.recordId = id;
    newRecord.active = true;
    newRecord.deleted = false;
    newRecord.createdAt = newRecord.createdAt || new Date().toISOString();
    newRecord.updatedAt = new Date().toISOString();
    newRecord.createdBy = currentAuthorLabel();
    newRecord.lastModifiedBy = currentAuthorLabel();
    newRecord.biography = newRecord.narrative || "";
    newRecord.historicalLocation = newRecord.narrative || "";

    var serverSavedRecord = null;
    try {
      var headers = typeof window.getAuthApiHeaders === "function"
        ? await window.getAuthApiHeaders(true)
        : { "Content-Type": "application/json" };
      headers["X-Submission-Id"] = "wiz-" + id;
      if (typeof window.getBackendApiUrl === "function") {
        var res = await fetch(window.getBackendApiUrl("/api/members"), {
          method: "POST",
          headers: headers,
          body: JSON.stringify(newRecord)
        });
        if (res && res.ok) {
          var body = await res.json().catch(function () { return null; });
          if (body && (body.member || body.record || body.id)) {
            serverSavedRecord = body.member || body.record || body;
          }
        }
      }
    } catch (_e) {}

    var finalRec = serverSavedRecord ? Object.assign({}, newRecord, serverSavedRecord) : newRecord;

    if (Array.isArray(window.records)) {
      var existingIdx = window.records.findIndex(function (r) { return r && recId(r) === recId(finalRec); });
      if (existingIdx > -1) window.records[existingIdx] = finalRec;
      else window.records.push(finalRec);
    }

    if (typeof window.cloudFirestoreSaveMember === "function") {
      try { await window.cloudFirestoreSaveMember(finalRec); } catch (_e) {}
    }
    if (typeof window.saveRecords === "function") {
      try { window.saveRecords(); } catch (_e) {}
    }
    if (typeof window.refreshActiveClanViews === "function") {
      try { window.refreshActiveClanViews(true); } catch (_e) {}
    }
    return finalRec;
  }

  // ==========================================================================
  // SCOPED STYLES (.chs-*) — COHESIVE HERITAGE FOREST & WARM GOLD SYSTEM
  // ==========================================================================
  function injectStyles() {
    if (document.getElementById("clanHeritageSuiteStyles")) return;
    var style = document.createElement("style");
    style.id = "clanHeritageSuiteStyles";
    style.textContent = [
      ".chs-overlay { position:fixed !important; inset:0 !important; z-index:2147483647 !important; background:rgba(7,26,18,0.65); backdrop-filter:blur(4px); display:flex !important; align-items:center; justify-content:center; padding:14px; animation:chsFadeIn .15s ease; box-sizing:border-box; }",
      "@keyframes chsFadeIn { from { opacity:0; } to { opacity:1; } }",
      ".chs-modal { background:#ffffff; color:#11261c; width:min(940px,100%); max-height:92vh; border-radius:14px; border:1px solid #d5e3d9; box-shadow:0 24px 60px rgba(4,24,15,0.3); display:flex; flex-direction:column; overflow:hidden; font-family:inherit; }",
      ".chs-modal-head { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:14px 20px; background:linear-gradient(135deg,#0f3c2a 0%,#18573d 100%); color:#ffffff; border-bottom:2px solid #e9bf52; }",
      ".chs-modal-title { margin:0; font-size:1.05rem; font-weight:800; letter-spacing:-0.01em; color:#ffffff; }",
      ".chs-modal-sub { margin:2px 0 0; font-size:0.76rem; color:#d2eadb; }",
      ".chs-close { border:1px solid rgba(255,255,255,0.28); background:rgba(255,255,255,0.12); color:#ffffff; width:32px; height:32px; border-radius:8px; font-size:1.15rem; font-weight:700; cursor:pointer; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; }",
      ".chs-close:hover { background:rgba(255,255,255,0.24); }",
      ".chs-modal-body { padding:16px 20px; overflow-y:auto; flex:1; background:#fbfdfb; }",
      ".chs-btn { display:inline-flex; align-items:center; justify-content:center; gap:6px; padding:7px 12px; border-radius:8px; border:1px solid #c6dacd; background:#ffffff; color:#103d2b; font-size:0.76rem; font-weight:800; cursor:pointer; transition:background-color .14s,border-color .14s,transform .12s; text-decoration:none; white-space:nowrap; }",
      ".chs-btn:hover { background:#edf7f0; border-color:#8cb89b; }",
      ".chs-btn-primary { background:#103d2b; color:#ffffff; border-color:#103d2b; }",
      ".chs-btn-primary:hover { background:#18573d; border-color:#18573d; }",
      ".chs-btn-gold { background:#e9bf52; color:#103d2b; border-color:#d4a738; }",
      ".chs-btn-gold:hover { background:#f0cb69; border-color:#c99c2f; }",
      ".chs-btn-wa { background:#16a34a; color:#ffffff; border-color:#15803d; }",
      ".chs-btn-wa:hover { background:#15803d; }",
      ".chs-btn-sm { padding:5px 9px; font-size:0.71rem; }",
      ".chs-input, .chs-select, .chs-textarea { width:100%; box-sizing:border-box; padding:8px 11px; border:1px solid #c7d9cc; border-radius:8px; font-size:0.84rem; color:#10251c; background:#ffffff; font-family:inherit; }",
      ".chs-input:focus, .chs-select:focus, .chs-textarea:focus { outline:none; border-color:#103d2b; box-shadow:0 0 0 3px rgba(16,61,43,0.12); }",
      ".chs-label { display:block; font-size:0.72rem; font-weight:800; color:#335243; text-transform:uppercase; letter-spacing:0.04em; margin-bottom:5px; }",
      ".chs-toolbar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:14px; padding:10px 12px; background:#ffffff; border:1px solid #dce8df; border-radius:10px; }",
      ".chs-stats-row { display:grid; grid-template-columns:repeat(auto-fit,minmax(130px,1fr)); gap:8px; margin-bottom:14px; }",
      ".chs-stat-box { background:#ffffff; border:1px solid #dce8df; border-radius:10px; padding:10px 12px; }",
      ".chs-stat-num { font-size:1.25rem; font-weight:900; color:#103d2b; line-height:1.1; }",
      ".chs-stat-lbl { font-size:0.7rem; font-weight:700; color:#5a7064; margin-top:2px; }",
      /* Certificate preview */
      ".chs-cert-grid { display:grid; grid-template-columns:minmax(0, 1.15fr) minmax(240px, 0.85fr); gap:16px; align-items:start; }",
      ".chs-cert-canvas-wrap { background:#eef4f0; border:1px solid #cfe0d4; border-radius:12px; padding:12px; display:flex; align-items:center; justify-content:center; }",
      ".chs-cert-canvas-wrap canvas { width:100%; max-width:440px; height:auto; border-radius:8px; box-shadow:0 12px 30px rgba(7,31,20,0.2); display:block; }",
      ".chs-cert-panel { background:#ffffff; border:1px solid #dce8df; border-radius:12px; padding:14px; display:flex; flex-direction:column; gap:12px; }",
      /* Hourglass view */
      ".chs-hg-section { margin-bottom:14px; }",
      ".chs-hg-heading { font-size:0.72rem; font-weight:900; text-transform:uppercase; letter-spacing:0.07em; color:#3e5c4d; margin:0 0 8px; display:flex; align-items:center; gap:8px; }",
      ".chs-hg-heading::after { content:''; flex:1; height:1px; background:#dbe7de; }",
      ".chs-hg-ancestors { display:flex; flex-direction:column; align-items:center; gap:0; }",
      ".chs-hg-connector { width:2px; height:16px; background:#c2a44c; }",
      ".chs-hg-card { display:flex; align-items:center; gap:10px; padding:9px 12px; background:#ffffff; border:1px solid #d4e3d8; border-radius:10px; cursor:pointer; transition:border-color .14s,box-shadow .14s,background-color .14s; text-align:left; min-width:0; }",
      ".chs-hg-card:hover { border-color:#103d2b; background:#f2f9f4; box-shadow:0 4px 12px rgba(16,61,43,0.09); }",
      ".chs-hg-card-focus { background:linear-gradient(135deg,#0f3c2a 0%,#1a5b40 100%); color:#ffffff; border:2px solid #e9bf52; box-shadow:0 10px 26px rgba(16,61,43,0.22); cursor:default; }",
      ".chs-hg-card-focus:hover { background:linear-gradient(135deg,#0f3c2a 0%,#1a5b40 100%); border-color:#e9bf52; }",
      ".chs-hg-avatar { width:38px; height:38px; border-radius:50%; object-fit:cover; border:2px solid #e9bf52; background:#e8f2eb; color:#103d2b; font-weight:900; font-size:0.78rem; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; }",
      ".chs-hg-row { display:grid; grid-template-columns:repeat(auto-fill,minmax(215px,1fr)); gap:8px; }",
      ".chs-hg-pair { display:grid; grid-template-columns:repeat(auto-fit,minmax(230px,1fr)); gap:10px; width:100%; }",
      ".chs-hg-name { font-size:0.84rem; font-weight:800; line-height:1.2; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }",
      ".chs-hg-meta { font-size:0.7rem; color:#577063; margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }",
      ".chs-hg-card-focus .chs-hg-meta { color:#d2eadb; }",
      /* Directory cards */
      ".chs-dir-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(275px,1fr)); gap:10px; }",
      ".chs-dir-card { background:#ffffff; border:1px solid #d7e5db; border-radius:11px; padding:12px; display:flex; flex-direction:column; gap:8px; }",
      ".chs-dir-card:hover { border-color:#93bea2; box-shadow:0 4px 14px rgba(16,61,43,0.06); }",
      /* Oral History & Tributes */
      ".chs-story-card { background:#ffffff; border:1px solid #d9e6dd; border-left:4px solid #103d2b; border-radius:10px; padding:13px 15px; display:flex; flex-direction:column; gap:7px; }",
      ".chs-story-card.tribute { border-left-color:#c99c2f; background:#fffdf7; }",
      ".chs-story-tag { display:inline-block; padding:2px 8px; border-radius:5px; font-size:0.67rem; font-weight:900; text-transform:uppercase; letter-spacing:0.05em; background:#e9f4ec; color:#103d2b; }",
      ".chs-story-card.tribute .chs-story-tag { background:#fef3c7; color:#92400e; }",
      ".chs-story-body { font-size:0.84rem; line-height:1.55; color:#1f3329; white-space:pre-line; }",
      /* Guided 3-step Wizard */
      ".chs-steps { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin-bottom:14px; }",
      ".chs-step { padding:8px 10px; border-radius:8px; border:1px solid #d5e3d9; background:#ffffff; font-size:0.74rem; font-weight:800; color:#5a7064; display:flex; align-items:center; gap:7px; }",
      ".chs-step.active { background:#103d2b; color:#ffffff; border-color:#103d2b; }",
      ".chs-step.done { background:#eaf6ee; color:#0f5132; border-color:#a7d7b8; }",
      ".chs-step-num { width:20px; height:20px; border-radius:50%; background:rgba(16,61,43,0.12); display:inline-flex; align-items:center; justify-content:center; font-size:0.7rem; font-weight:900; flex-shrink:0; }",
      ".chs-step.active .chs-step-num { background:#e9bf52; color:#103d2b; }",
      ".chs-form-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:12px; }",
      ".chs-picker-box { background:#ffffff; border:1px solid #d5e3d9; border-radius:10px; padding:10px; }",
      ".chs-picker-results { max-height:145px; overflow-y:auto; margin-top:6px; display:flex; flex-direction:column; gap:4px; }",
      ".chs-picker-item { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 8px; border-radius:7px; border:1px solid #e5efe8; background:#fafdfa; cursor:pointer; font-size:0.77rem; text-align:left; }",
      ".chs-picker-item:hover { background:#e9f5ec; border-color:#103d2b; }",
      ".chs-drawer-heritage-row { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; padding-top:8px; border-top:1px dashed #d5e3d9; }",
      "@media (max-width: 1024px) { .chs-overlay { -webkit-backdrop-filter:none !important; backdrop-filter:none !important; background:rgba(7,26,18,0.75) !important; animation:none !important; } }",
      "@media (max-width: 740px) { .chs-overlay { padding:0 !important; align-items:flex-end !important; } .chs-cert-grid { grid-template-columns:1fr; } .chs-modal { width:100% !important; max-height:94dvh !important; border-radius:16px 16px 0 0 !important; padding-bottom:env(safe-area-inset-bottom, 0px); } .chs-modal-head, .chs-modal-body { padding:12px 14px; } .chs-steps { grid-template-columns:1fr; } .chs-close { width:38px; height:38px; } .chs-btn { min-height:38px; } }"
    ].join("\n");
    document.head.appendChild(style);
  }

  // ==========================================================================
  // MODAL SHELL (SINGLE REUSABLE CENTERED OVERLAY — ZERO SCROLL NEEDED)
  // ==========================================================================
  var _chsEscHandler = null;
  var _chsFsHandler = null;

  function getChsModalHost() {
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement ||
      document.body
    );
  }

  function syncChsModalMount() {
    var existing = document.getElementById("chsModalOverlay");
    if (!existing) return;
    var host = getChsModalHost();
    if (host && existing.parentNode !== host) {
      host.appendChild(existing);
    }
  }

  function closeChsModal() {
    if (_chsEscHandler) {
      document.removeEventListener("keydown", _chsEscHandler);
      _chsEscHandler = null;
    }
    if (_chsFsHandler) {
      document.removeEventListener("fullscreenchange", _chsFsHandler);
      document.removeEventListener("webkitfullscreenchange", _chsFsHandler);
      _chsFsHandler = null;
    }
    var existing = document.getElementById("chsModalOverlay");
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }
  window.closeClanHeritageModal = closeChsModal;

  function openChsModal(title, subtitle, bodyHtml, onReady) {
    injectStyles();
    closeChsModal();
    if (typeof window.closeClanUxModal === "function") {
      try { window.closeClanUxModal(); } catch (_e) {}
    }
    if (typeof window.closeAllMenus === "function") {
      try { window.closeAllMenus(); } catch (_e) {}
    }
    if (typeof window.closeMobileMenu === "function") {
      try { window.closeMobileMenu(); } catch (_e) {}
    }
    var openDrawer = document.getElementById("memberDetailDrawerOverlay");
    if (openDrawer) {
      if (typeof window.closeMemberDetailDrawer === "function") {
        try { window.closeMemberDetailDrawer(true); } catch (_e) { openDrawer.remove(); }
      } else {
        openDrawer.remove();
      }
    }

    var overlay = document.createElement("div");
    overlay.id = "chsModalOverlay";
    overlay.className = "chs-overlay";
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;";
    overlay.innerHTML =
      '<div class="chs-modal" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
        '<div class="chs-modal-head">' +
          '<div style="min-width:0;">' +
            '<h2 class="chs-modal-title">' + esc(title) + '</h2>' +
            (subtitle ? '<p class="chs-modal-sub">' + esc(subtitle) + '</p>' : '') +
          '</div>' +
          '<button type="button" class="chs-close" id="chsModalCloseBtn" aria-label="Close">&times;</button>' +
        '</div>' +
        '<div class="chs-modal-body" id="chsModalBody">' + bodyHtml + '</div>' +
      '</div>';

    var openedAt = Date.now();
    overlay.addEventListener("click", function (ev) {
      if (ev.target === overlay && Date.now() - openedAt > 180) closeChsModal();
    });
    getChsModalHost().appendChild(overlay);
    var closeBtn = document.getElementById("chsModalCloseBtn");
    if (closeBtn) closeBtn.onclick = closeChsModal;

    _chsEscHandler = function (ev) {
      if (ev.key === "Escape") {
        closeChsModal();
      }
    };
    document.addEventListener("keydown", _chsEscHandler);

    _chsFsHandler = function () {
      syncChsModalMount();
    };
    document.addEventListener("fullscreenchange", _chsFsHandler);
    document.addEventListener("webkitfullscreenchange", _chsFsHandler);

    if (typeof onReady === "function") {
      try {
        onReady(document.getElementById("chsModalBody"));
      } catch (err) {
        console.error("[ClanHeritageSuite] Modal render error:", err);
        var b = document.getElementById("chsModalBody");
        if (b) {
          b.innerHTML = '<div style="padding:20px;color:#991b1b;background:#fef2f2;border:1px solid #fecaca;border-radius:10px;font-size:0.84rem;">Could not render this view: ' + esc(err && err.message ? err.message : String(err)) + '</div>';
        }
      }
    }
  }

  function renderAvatarHtml(r, size) {
    var sz = size || 38;
    var photo = memberPhoto(r);
    if (photo) {
      return '<img class="chs-hg-avatar" style="width:' + sz + 'px;height:' + sz + 'px;" src="' + esc(photo) + '" alt="' + esc(memberName(r)) + '" loading="lazy" onerror="this.style.display=\'none\'">';
    }
    return '<span class="chs-hg-avatar" style="width:' + sz + 'px;height:' + sz + 'px;">' + esc(memberInitials(r)) + '</span>';
  }

  function pickDefaultMember(memberIdOpt) {
    var list = getActiveRecords();
    if (!list.length) return null;
    if (memberIdOpt) {
      var found = findById(memberIdOpt, list);
      if (found) return found;
    }
    // Prefer a member with a rich ancestral chain if none specified
    var maps = buildMaps();
    var best = list[0];
    var bestLen = 0;
    for (var i = 0; i < list.length; i++) {
      var len = getDirectAncestralChain(list[i], maps.byId).length;
      if (len > bestLen) {
        bestLen = len;
        best = list[i];
      }
    }
    return best;
  }

  // ==========================================================================
  // 1. SHAREABLE "LINEAGE CERTIFICATE" / HERITAGE CARD (CANVAS PNG + PRINT)
  // ==========================================================================
  function loadImageSafe(src) {
    return new Promise(function (resolve) {
      if (!src) { resolve(null); return; }
      var img = new Image();
      img.crossOrigin = "anonymous";
      var settled = false;
      var finish = function (val) {
        if (!settled) { settled = true; resolve(val); }
      };
      img.onload = function () { finish(img); };
      img.onerror = function () { finish(null); };
      setTimeout(function () { finish(null); }, 2500);
      img.src = src;
    });
  }

  function measureWrappedLines(ctx, text, maxWidth) {
    var words = String(text || "").split(/\s+/).filter(Boolean);
    var line = "";
    var lines = [];
    for (var i = 0; i < words.length; i++) {
      var test = line ? line + " " + words[i] : words[i];
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = words[i];
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  function drawWrappedText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
    var lines = measureWrappedLines(ctx, text, maxWidth);
    if (maxLines && lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      var last = lines[maxLines - 1];
      while (last.length > 3 && ctx.measureText(last + "…").width > maxWidth) {
        last = last.slice(0, -1).trim();
      }
      lines[maxLines - 1] = last + "…";
    }
    for (var j = 0; j < lines.length; j++) {
      ctx.fillText(lines[j], x, y + j * lineHeight);
    }
    return y + lines.length * lineHeight;
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  async function renderLineageCertificateCanvas(canvas, member) {
    var W = 1080;
    var H = 1350;
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas.getContext("2d");
    var maps = buildMaps();
    var id = recId(member);
    var chain = getDirectAncestralChain(member, maps.byId);
    var father = member.fatherId ? maps.byId.get(String(member.fatherId).trim()) : null;
    var mother = member.motherId ? maps.byId.get(String(member.motherId).trim()) : null;
    var spouses = Array.from(maps.spousesOf.get(id) || []).map(function (sid) { return maps.byId.get(sid); }).filter(Boolean);
    var children = Array.from(maps.childrenOf.get(id) || []).map(function (cid) { return maps.byId.get(cid); }).filter(Boolean);

    // 1. Parchment Background
    var bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, "#fdfbf4");
    bgGrad.addColorStop(0.55, "#f9f6ec");
    bgGrad.addColorStop(1, "#f2efe2");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // Subtle Kilimanjaro ridge silhouette watermark near footer
    ctx.save();
    ctx.fillStyle = "rgba(16, 61, 43, 0.045)";
    ctx.beginPath();
    ctx.moveTo(0, H - 150);
    ctx.lineTo(240, H - 245);
    ctx.lineTo(395, H - 280);
    ctx.lineTo(540, H - 315);
    ctx.lineTo(680, H - 275);
    ctx.lineTo(870, H - 230);
    ctx.lineTo(W, H - 170);
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // 2. Outer Ornamental Double Border
    ctx.strokeStyle = "#103d2b";
    ctx.lineWidth = 8;
    drawRoundedRect(ctx, 28, 28, W - 56, H - 56, 22);
    ctx.stroke();

    ctx.strokeStyle = "#d4a738";
    ctx.lineWidth = 3;
    drawRoundedRect(ctx, 44, 44, W - 88, H - 88, 16);
    ctx.stroke();

    // 3. Top Emerald Crest Header Band
    var headGrad = ctx.createLinearGradient(44, 44, W - 44, 240);
    headGrad.addColorStop(0, "#0b2f20");
    headGrad.addColorStop(0.55, "#124832");
    headGrad.addColorStop(1, "#1a5e42");
    ctx.fillStyle = headGrad;
    drawRoundedRect(ctx, 44, 44, W - 88, 192, 14);
    ctx.fill();

    // Gold accent line under header
    ctx.fillStyle = "#e9bf52";
    ctx.fillRect(44, 230, W - 88, 7);

    ctx.textAlign = "center";
    ctx.fillStyle = "#e9bf52";
    ctx.font = "800 22px 'Segoe UI', Arial, sans-serif";
    ctx.fillText("SIARAMAINA CLAN INFORMATICS  •  KILIMANJARO HERITAGE", W / 2, 102);

    ctx.fillStyle = "#ffffff";
    ctx.font = "700 44px Georgia, 'Times New Roman', serif";
    ctx.fillText("Official Clan Lineage Card", W / 2, 158);

    ctx.fillStyle = "#c8e6d4";
    ctx.font = "600 21px 'Segoe UI', Arial, sans-serif";
    ctx.fillText("Lineage, Legacy & Belonging — Siara · Maina · Maliti", W / 2, 198);

    // 4. Portrait Medallion
    var cx = W / 2;
    var cy = 334;
    var radius = 84;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 7, 0, Math.PI * 2);
    ctx.fillStyle = "#e9bf52";
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = "#103d2b";
    ctx.fill();

    var loadedImg = await loadImageSafe(memberPhoto(member));
    if (loadedImg) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius - 3, 0, Math.PI * 2);
      ctx.clip();
      var scale = Math.max(((radius - 3) * 2) / loadedImg.width, ((radius - 3) * 2) / loadedImg.height);
      var dw = loadedImg.width * scale;
      var dh = loadedImg.height * scale;
      ctx.drawImage(loadedImg, cx - dw / 2, cy - dh / 2, dw, dh);
      ctx.restore();
    } else {
      ctx.fillStyle = "#e9bf52";
      ctx.font = "800 54px Georgia, serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(memberInitials(member), cx, cy + 3);
      ctx.textBaseline = "alphabetic";
    }
    ctx.restore();

    // 5. Member Full Name & Identity Metadata
    var fullTitle = (member.honorific ? member.honorific + " " : "") + memberName(member);
    ctx.textAlign = "center";
    ctx.fillStyle = "#0e3525";
    ctx.font = "700 44px Georgia, 'Times New Roman', serif";
    var nameEndY = drawWrappedText(ctx, fullTitle, W / 2, 472, W - 160, 50, 2);

    var clanNo = memberClanNo(member);
    var branch = memberBranch(member);
    var gen = memberGeneration(member);
    var life = formatLifeSpan(member);
    var badgeLine = [
      clanNo ? "Clan No. " + clanNo : "",
      branch || "",
      gen !== null ? "Generation " + gen : "",
      life
    ].filter(Boolean).join("   •   ");

    ctx.fillStyle = "#6c5317";
    ctx.font = "700 22px 'Segoe UI', Arial, sans-serif";
    ctx.fillText(badgeLine, W / 2, nameEndY + 8);

    // Subtle divider
    ctx.strokeStyle = "#dfd2aa";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(110, nameEndY + 34);
    ctx.lineTo(W - 110, nameEndY + 34);
    ctx.stroke();

    // 6. Direct Ancestral Lineage Chain Box (auto-fits full chain all the way through parents to member)
    var boxTop = nameEndY + 50;
    var boxX = 86;
    var boxW = W - 172;
    var lineageSteps = formatCertificateLineageSteps(member, chain, maps.byId);
    var chainText = lineageSteps.join("  →  ") || memberName(member);

    // Choose largest crisp font size so the ENTIRE lineage chain fits without ever cutting off
    var innerW = boxW - 56;
    var chosenFontSize = 23;
    var chosenLineHeight = 33;
    var wrappedChainLines = [];
    var fontSizes = [23, 21, 19, 17, 16, 15];
    for (var fsIdx = 0; fsIdx < fontSizes.length; fsIdx++) {
      var fs = fontSizes[fsIdx];
      var lh = Math.round(fs * 1.42);
      ctx.font = "600 " + fs + "px Georgia, 'Times New Roman', serif";
      var candidateLines = measureWrappedLines(ctx, chainText, innerW);
      chosenFontSize = fs;
      chosenLineHeight = lh;
      wrappedChainLines = candidateLines;
      if (candidateLines.length * lh <= 185) break;
    }

    var boxH = Math.max(190, Math.min(275, 76 + wrappedChainLines.length * chosenLineHeight + 20));

    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#cfe0d4";
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, boxX, boxTop, boxW, boxH, 14);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#103d2b";
    ctx.textAlign = "left";
    ctx.font = "800 20px 'Segoe UI', Arial, sans-serif";
    ctx.fillText("DIRECT ANCESTRAL LINEAGE (" + chain.length + " GENERATIONS TRACED)", boxX + 28, boxTop + 40);

    ctx.fillStyle = "#223b2e";
    ctx.font = "600 " + chosenFontSize + "px Georgia, 'Times New Roman', serif";
    for (var li = 0; li < wrappedChainLines.length; li++) {
      ctx.fillText(wrappedChainLines[li], boxX + 28, boxTop + 80 + li * chosenLineHeight);
    }

    // 7. Two-Column Family & Profile Details Grid
    var gridTop = boxTop + boxH + 20;
    var colGap = 24;
    var colW = (boxW - colGap) / 2;
    var maxCardH = Math.max(220, Math.min(278, (H - 122) - gridTop));
    var cardH = maxCardH;

    // Left Card: Immediate Family
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#cfe0d4";
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, boxX, gridTop, colW, cardH, 14);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#103d2b";
    ctx.font = "800 19px 'Segoe UI', Arial, sans-serif";
    ctx.fillText("IMMEDIATE FAMILY", boxX + 24, gridTop + 38);

    var famRows = [
      ["Father:", father ? memberName(father) : "Not recorded"],
      ["Mother:", mother ? memberName(mother) : "Not recorded"],
      ["Spouse:", spouses.length ? spouses.map(memberName).join(", ") : "Not recorded"],
      ["Children:", children.length ? children.length + " (" + children.slice(0, 3).map(function (c) { return c.firstName || memberName(c); }).join(", ") + (children.length > 3 ? " +" + (children.length - 3) : "") + ")" : "None recorded"]
    ];
    var rowStep = Math.max(36, Math.min(46, Math.floor((cardH - 78) / 4)));
    var fy = gridTop + 72;
    famRows.forEach(function (pair) {
      ctx.fillStyle = "#5c7466";
      ctx.font = "800 18px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(pair[0], boxX + 24, fy);
      ctx.fillStyle = "#11281d";
      ctx.font = "600 19px 'Segoe UI', Arial, sans-serif";
      var valText = pair[1].length > 32 ? pair[1].slice(0, 30) + "…" : pair[1];
      ctx.fillText(valText, boxX + 118, fy);
      fy += rowStep;
    });

    // Right Card: Heritage & Profile
    var rx = boxX + colW + colGap;
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#cfe0d4";
    drawRoundedRect(ctx, rx, gridTop, colW, cardH, 14);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#103d2b";
    ctx.font = "800 19px 'Segoe UI', Arial, sans-serif";
    ctx.fillText("HERITAGE & VITAL RECORD", rx + 24, gridTop + 38);

    var profRows = [
      ["Origin:", String(member.placeOfBirth || member.pob || "Kilimanjaro, Tanzania")],
      ["Residence:", String(member.location || member.residence || "Not recorded")],
      ["Vocation:", String(member.occupation || member.education || "Clan Member")],
      ["Branch:", branch || "SiaraMaina Clan"]
    ];
    var py = gridTop + 72;
    profRows.forEach(function (pair) {
      ctx.fillStyle = "#5c7466";
      ctx.font = "800 18px 'Segoe UI', Arial, sans-serif";
      ctx.fillText(pair[0], rx + 24, py);
      ctx.fillStyle = "#11281d";
      ctx.font = "600 19px 'Segoe UI', Arial, sans-serif";
      var valText = pair[1].length > 29 ? pair[1].slice(0, 27) + "…" : pair[1];
      ctx.fillText(valText, rx + 132, py);
      py += rowStep;
    });

    // 8. Footer Seal
    var dateStr = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
    ctx.textAlign = "center";
    ctx.fillStyle = "#4d6759";
    ctx.font = "700 19px 'Segoe UI', Arial, sans-serif";
    ctx.fillText("SiaraMaina Clan Informatics Living Archive  •  Generated " + dateStr, W / 2, H - 84);
  }

  window.openLineageCertificateModal = async function (memberIdOpt) {
    var list = getActiveRecords();
    if (!list.length) {
      list = await ensureRecordsLoaded();
    }
    if (!list.length) {
      openChsModal(
        "Shareable Lineage Certificate",
        "Waiting for clan records to finish loading.",
        '<div style="padding:24px;text-align:center;color:#4a6356;">No clan records are loaded yet. Please wait a moment and try again.</div>'
      );
      return;
    }
    var currentMember = pickDefaultMember(memberIdOpt);

    var optionsHtml = list
      .slice()
      .sort(function (a, b) { return memberName(a).localeCompare(memberName(b)); })
      .map(function (m) {
        var mid = recId(m);
        var cno = memberClanNo(m);
        var selected = mid === recId(currentMember) ? " selected" : "";
        return '<option value="' + esc(mid) + '"' + selected + '>' + esc(memberName(m) + (cno ? " (" + cno + ")" : "")) + '</option>';
      }).join("");

    var bodyHtml =
      '<div class="chs-toolbar">' +
        '<div style="flex:1;min-width:220px;">' +
          '<label class="chs-label" for="chsCertMemberSelect">Choose Clan Member</label>' +
          '<select id="chsCertMemberSelect" class="chs-select">' + optionsHtml + '</select>' +
        '</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;align-self:flex-end;">' +
          '<button type="button" class="chs-btn chs-btn-primary" id="chsCertDownloadBtn">Download PNG</button>' +
          '<button type="button" class="chs-btn chs-btn-wa" id="chsCertShareBtn">Share to WhatsApp</button>' +
          '<button type="button" class="chs-btn" id="chsCertPrintBtn">Print Card</button>' +
        '</div>' +
      '</div>' +
      '<div class="chs-cert-grid">' +
        '<div class="chs-cert-canvas-wrap"><canvas id="chsCertCanvas"></canvas></div>' +
        '<div class="chs-cert-panel">' +
          '<h3 style="margin:0;font-size:0.95rem;color:#103d2b;">WhatsApp &amp; Print Ready</h3>' +
          '<p style="margin:0;font-size:0.8rem;color:#4a6356;line-height:1.5;">This 1080×1350 heritage card traces direct ancestry all the way back to the clan root and summarizes immediate family in a dignified keepsake format.</p>' +
          '<div id="chsCertChainSummary" style="background:#f4f9f5;border:1px solid #d5e5da;border-radius:8px;padding:10px;font-size:0.78rem;color:#163829;line-height:1.5;"></div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:6px;">' +
            '<button type="button" class="chs-btn" id="chsCertHourglassBtn">Open Hourglass View</button>' +
            '<button type="button" class="chs-btn" id="chsCertStoriesBtn">Stories &amp; Tributes</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    openChsModal(
      "Shareable Lineage Certificate",
      "Download, print, or share a family heritage card for any clan member.",
      bodyHtml,
      function () {
        var sel = document.getElementById("chsCertMemberSelect");
        var canvas = document.getElementById("chsCertCanvas");
        var chainBox = document.getElementById("chsCertChainSummary");

        async function drawCurrent() {
          var m = findById(sel.value) || currentMember;
          if (!m || !canvas) return;
          currentMember = m;
          var maps = buildMaps();
          var chain = getDirectAncestralChain(m, maps.byId);
          if (chainBox) {
            var steps = formatCertificateLineageSteps(m, chain, maps.byId);
            chainBox.innerHTML =
              '<strong style="display:block;margin-bottom:4px;color:#103d2b;">Ancestral Chain (' + chain.length + ' generations):</strong>' +
              esc(steps.join(" → "));
          }
          await renderLineageCertificateCanvas(canvas, m);
        }

        sel.onchange = drawCurrent;

        document.getElementById("chsCertDownloadBtn").onclick = function () {
          try {
            var safeName = memberName(currentMember).replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "");
            var a = document.createElement("a");
            a.download = "SiaraMaina_Lineage_" + (safeName || "Card") + ".png";
            a.href = canvas.toDataURL("image/png");
            a.click();
            toast("Lineage Certificate downloaded!", "success");
          } catch (_err) {
            toast("Could not export PNG (external photo restricted). Try Print Card.", "error");
          }
        };

        document.getElementById("chsCertShareBtn").onclick = async function () {
          var maps = buildMaps();
          var chain = getDirectAncestralChain(currentMember, maps.byId);
          var steps = formatCertificateLineageSteps(currentMember, chain, maps.byId);
          var summaryText =
            "SiaraMaina Clan Lineage Card — " + memberName(currentMember) + "\n" +
            (memberClanNo(currentMember) ? "Clan No.: " + memberClanNo(currentMember) + "\n" : "") +
            "Lineage: " + steps.join(" → ");

          try {
            if (navigator.share && canvas.toBlob) {
              canvas.toBlob(async function (blob) {
                if (blob) {
                  var file = new File([blob], "SiaraMaina_Lineage_Card.png", { type: "image/png" });
                  if (navigator.canShare && navigator.canShare({ files: [file] })) {
                    await navigator.share({ title: "SiaraMaina Lineage Card", text: summaryText, files: [file] });
                    return;
                  }
                }
                if (navigator.clipboard && navigator.clipboard.writeText) {
                  await navigator.clipboard.writeText(summaryText);
                  toast("Lineage summary copied! Paste directly into WhatsApp.", "success");
                }
              }, "image/png");
              return;
            }
          } catch (_e) {}

          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(summaryText);
              toast("Lineage text copied! Download the PNG and share both in WhatsApp.", "success");
            }
          } catch (_e) {
            toast("Use Download PNG to share the image card directly in WhatsApp.", "info");
          }
        };

        document.getElementById("chsCertPrintBtn").onclick = function () {
          try {
            var dataUrl = canvas.toDataURL("image/png");
            var iframe = document.createElement("iframe");
            iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
            document.body.appendChild(iframe);
            var doc = iframe.contentWindow.document;
            doc.open();
            doc.write(
              '<!doctype html><html><head><title>Lineage Certificate</title>' +
              '<style>@page{margin:10mm;}body{margin:0;display:flex;align-items:center;justify-content:center;background:#fff;}img{max-width:100%;max-height:95vh;display:block;}</style>' +
              '</head><body><img src="' + dataUrl + '" onload="window.focus();window.print();"></body></html>'
            );
            doc.close();
            setTimeout(function () { iframe.remove(); }, 60000);
          } catch (_e) {
            toast("Download the PNG first to print from your device.", "info");
          }
        };

        document.getElementById("chsCertHourglassBtn").onclick = function () {
          window.openHourglassViewModal(recId(currentMember));
        };
        document.getElementById("chsCertStoriesBtn").onclick = function () {
          window.openOralHistoryModal(recId(currentMember));
        };

        drawCurrent();
      }
    );
  };

  // ==========================================================================
  // 2. PERSONAL HOURGLASS VIEW (DIRECT ANCESTORS & DESCENDANTS SPOTLIGHT)
  // ==========================================================================
  window.openHourglassViewModal = async function (memberIdOpt) {
    var list = getActiveRecords();
    if (!list.length) {
      list = await ensureRecordsLoaded();
    }
    if (!list.length) {
      openChsModal(
        "Personal Hourglass Lineage",
        "Waiting for clan records to finish loading.",
        '<div style="padding:24px;text-align:center;color:#4a6356;">No clan records are loaded yet. Please wait a moment and try again.</div>'
      );
      return;
    }
    var historyStack = [];
    var activeMember = pickDefaultMember(memberIdOpt);

    var optionsHtml = list
      .slice()
      .sort(function (a, b) { return memberName(a).localeCompare(memberName(b)); })
      .map(function (m) {
        var mid = recId(m);
        var cno = memberClanNo(m);
        return '<option value="' + esc(mid) + '"' + (mid === recId(activeMember) ? " selected" : "") + '>' + esc(memberName(m) + (cno ? " (" + cno + ")" : "")) + '</option>';
      }).join("");

    var bodyHtml =
      '<div class="chs-toolbar">' +
        '<div style="flex:1;min-width:210px;">' +
          '<label class="chs-label" for="chsHgSelect">Focus Spotlight On</label>' +
          '<select id="chsHgSelect" class="chs-select">' + optionsHtml + '</select>' +
        '</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;align-self:flex-end;">' +
          '<button type="button" class="chs-btn" id="chsHgBackBtn" style="display:none;">← Previous</button>' +
          '<button type="button" class="chs-btn chs-btn-gold" id="chsHgCertBtn">Lineage Card</button>' +
          '<button type="button" class="chs-btn chs-btn-primary" id="chsHgProfileBtn">Full Profile</button>' +
        '</div>' +
      '</div>' +
      '<div id="chsHgCanvas"></div>';

    openChsModal(
      "Personal Hourglass Lineage",
      "Tap any relative below to recenter the spotlight on their direct ancestors and descendants.",
      bodyHtml,
      function () {
        var sel = document.getElementById("chsHgSelect");
        var backBtn = document.getElementById("chsHgBackBtn");
        var container = document.getElementById("chsHgCanvas");

        function memberCardHtml(m, roleTag, isFocus) {
          var mid = recId(m);
          var cno = memberClanNo(m);
          var meta = [roleTag, cno, formatLifeSpan(m)].filter(Boolean).join(" · ");
          return (
            '<button type="button" class="chs-hg-card' + (isFocus ? " chs-hg-card-focus" : "") + '" data-hg-id="' + esc(mid) + '">' +
              renderAvatarHtml(m, isFocus ? 48 : 36) +
              '<div style="min-width:0;flex:1;">' +
                '<div class="chs-hg-name">' + esc(memberName(m)) + '</div>' +
                '<div class="chs-hg-meta">' + esc(meta) + '</div>' +
              '</div>' +
            '</button>'
          );
        }

        function renderHourglass(targetId, pushHistory) {
          var maps = buildMaps();
          var m = maps.byId.get(String(targetId || "")) || activeMember;
          if (!m) return;
          if (pushHistory && activeMember && recId(activeMember) !== recId(m)) {
            historyStack.push(recId(activeMember));
          }
          activeMember = m;
          if (sel) sel.value = recId(m);
          if (backBtn) backBtn.style.display = historyStack.length ? "inline-flex" : "none";

          var id = recId(m);
          var chain = getDirectAncestralChain(m, maps.byId);
          // Ancestors above parents (oldest -> grandparents)
          var upperAncestors = chain.length > 2 ? chain.slice(0, chain.length - 2) : [];
          var father = m.fatherId ? maps.byId.get(String(m.fatherId).trim()) : null;
          var mother = m.motherId ? maps.byId.get(String(m.motherId).trim()) : null;
          var spouses = Array.from(maps.spousesOf.get(id) || []).map(function (sid) { return maps.byId.get(sid); }).filter(Boolean);
          var siblings = getSiblings(m, maps);
          var children = Array.from(maps.childrenOf.get(id) || []).map(function (cid) { return maps.byId.get(cid); }).filter(Boolean);

          // Collect grandchildren grouped neatly
          var grandchildren = [];
          var seenGc = new Set();
          children.forEach(function (ch) {
            var chKids = Array.from(maps.childrenOf.get(recId(ch)) || []).map(function (gcId) { return maps.byId.get(gcId); }).filter(Boolean);
            chKids.forEach(function (gc) {
              if (!seenGc.has(recId(gc))) {
                seenGc.add(recId(gc));
                grandchildren.push({ child: gc, parentName: ch.firstName || memberName(ch) });
              }
            });
          });

          var html = "";

          // Tier 1: Direct Ancestors up to NGOWI I
          html += '<div class="chs-hg-section"><h3 class="chs-hg-heading">Direct Ancestors (' + (chain.length - 1) + ' Generations Above)</h3>';
          if (upperAncestors.length || father || mother) {
            html += '<div class="chs-hg-ancestors">';
            upperAncestors.forEach(function (anc, idx) {
              var tag = idx === 0 ? "Foundational Root" : ("Ancestor · Gen " + (memberGeneration(anc) != null ? memberGeneration(anc) : idx));
              html += '<div style="width:min(420px,100%);">' + memberCardHtml(anc, tag, false) + '</div>';
              html += '<div class="chs-hg-connector"></div>';
            });
            if (father || mother) {
              html += '<div class="chs-hg-pair" style="max-width:680px;">';
              if (father) html += memberCardHtml(father, "Father", false);
              if (mother) html += memberCardHtml(mother, "Mother", false);
              html += '</div>';
              html += '<div class="chs-hg-connector"></div>';
            }
            html += '</div>';
          } else {
            html += '<div style="font-size:0.8rem;color:#5a7064;padding:6px 0;">This member is a foundational root ancestor (no parent records above).</div>';
          }
          html += '</div>';

          // Tier 2: Focus Member + Spouse(s) + Siblings
          html += '<div class="chs-hg-section"><h3 class="chs-hg-heading">Spotlight Member &amp; Generation</h3>';
          html += '<div class="chs-hg-pair">';
          html += memberCardHtml(m, memberBranch(m) || "Spotlight Member", true);
          spouses.forEach(function (sp) {
            html += memberCardHtml(sp, "Spouse", false);
          });
          html += '</div>';
          if (siblings.length) {
            html += '<div style="margin-top:10px;"><div style="font-size:0.72rem;font-weight:800;color:#4a6356;margin-bottom:6px;">Siblings (' + siblings.length + ')</div>';
            html += '<div class="chs-hg-row">' + siblings.map(function (sib) { return memberCardHtml(sib, "Sibling", false); }).join("") + '</div></div>';
          }
          html += '</div>';

          // Tier 3: Children & Grandchildren
          html += '<div class="chs-hg-section"><h3 class="chs-hg-heading">Direct Descendants (' + children.length + ' Children' + (grandchildren.length ? ', ' + grandchildren.length + ' Grandchildren' : '') + ')</h3>';
          if (children.length) {
            html += '<div class="chs-hg-row">' + children.map(function (ch) { return memberCardHtml(ch, "Child", false); }).join("") + '</div>';
          } else {
            html += '<div style="font-size:0.8rem;color:#5a7064;padding:4px 0;">No children recorded yet for ' + esc(memberName(m)) + '.</div>';
          }
          if (grandchildren.length) {
            html += '<div style="margin-top:12px;"><div style="font-size:0.72rem;font-weight:800;color:#4a6356;margin-bottom:6px;">Grandchildren (' + grandchildren.length + ')</div>';
            html += '<div class="chs-hg-row">' + grandchildren.map(function (g) {
              return memberCardHtml(g.child, "Child of " + g.parentName, false);
            }).join("") + '</div></div>';
          }
          html += '</div>';

          container.innerHTML = html;

          container.querySelectorAll("[data-hg-id]").forEach(function (btn) {
            var bid = btn.getAttribute("data-hg-id");
            if (bid && bid !== recId(activeMember)) {
              btn.onclick = function () { renderHourglass(bid, true); };
            }
          });
        }

        sel.onchange = function () { renderHourglass(sel.value, true); };
        backBtn.onclick = function () {
          if (historyStack.length) {
            renderHourglass(historyStack.pop(), false);
          }
        };
        document.getElementById("chsHgCertBtn").onclick = function () {
          window.openLineageCertificateModal(recId(activeMember));
        };
        document.getElementById("chsHgProfileBtn").onclick = function () {
          var targetId = recId(activeMember);
          closeChsModal();
          if (typeof window.openMemberDetailModal === "function") {
            window.openMemberDetailModal(targetId);
          }
        };

        renderHourglass(recId(activeMember), false);
      }
    );
  };

  // ==========================================================================
  // 3. CLAN SKILLS, PROFESSION & DIASPORA DIRECTORY (LIVING MEMBERS)
  // ==========================================================================
  window.openClanDirectoryModal = async function () {
    var all = getActiveRecords();
    if (!all.length) all = await ensureRecordsLoaded();
    var living = all.filter(function (m) { return !m.deceased; });

    var branches = new Set();
    var locations = new Set();
    var vocations = new Set();
    var contactable = 0;

    living.forEach(function (m) {
      var b = memberBranch(m);
      if (b) branches.add(b);
      var loc = String(m.location || m.residence || "").trim();
      if (loc) locations.add(loc);
      var voc = String(m.occupation || m.courseOfStudy || m.course || "").trim();
      if (voc && voc.toLowerCase() !== "not recorded") vocations.add(voc);
      if (m.phone || m.whatsapp || m.email) contactable++;
    });

    function optsFromSet(set, allLabel) {
      return '<option value="">' + esc(allLabel) + '</option>' +
        Array.from(set).sort().map(function (v) {
          return '<option value="' + esc(v) + '">' + esc(v) + '</option>';
        }).join("");
    }

    var bodyHtml =
      '<div class="chs-stats-row">' +
        '<div class="chs-stat-box"><div class="chs-stat-num">' + living.length + '</div><div class="chs-stat-lbl">Living Members</div></div>' +
        '<div class="chs-stat-box"><div class="chs-stat-num">' + locations.size + '</div><div class="chs-stat-lbl">Cities &amp; Locations</div></div>' +
        '<div class="chs-stat-box"><div class="chs-stat-num">' + vocations.size + '</div><div class="chs-stat-lbl">Professions &amp; Fields</div></div>' +
        '<div class="chs-stat-box"><div class="chs-stat-num">' + contactable + '</div><div class="chs-stat-lbl">Direct Contacts</div></div>' +
      '</div>' +
      '<div class="chs-toolbar">' +
        '<input type="search" id="chsDirSearch" class="chs-input" style="flex:2;min-width:190px;" placeholder="Search name, profession, employer, study, city...">' +
        '<select id="chsDirBranch" class="chs-select" style="flex:1;min-width:140px;">' + optsFromSet(branches, "All Branches") + '</select>' +
        '<select id="chsDirLocation" class="chs-select" style="flex:1;min-width:145px;">' + optsFromSet(locations, "All Locations") + '</select>' +
        '<label style="display:inline-flex;align-items:center;gap:5px;font-size:0.75rem;font-weight:800;color:#103d2b;cursor:pointer;white-space:nowrap;">' +
          '<input type="checkbox" id="chsDirContactsOnly" style="accent-color:#103d2b;"> Has Contact' +
        '</label>' +
      '</div>' +
      '<div id="chsDirCount" style="font-size:0.76rem;font-weight:800;color:#4a6356;margin-bottom:8px;"></div>' +
      '<div id="chsDirGrid" class="chs-dir-grid"></div>';

    openChsModal(
      "Clan Skills, Profession & Diaspora Directory",
      "Find living relatives by city, profession, education, or branch with one-tap WhatsApp, call, and email.",
      bodyHtml,
      function () {
        var searchEl = document.getElementById("chsDirSearch");
        var branchEl = document.getElementById("chsDirBranch");
        var locEl = document.getElementById("chsDirLocation");
        var contactEl = document.getElementById("chsDirContactsOnly");
        var countEl = document.getElementById("chsDirCount");
        var gridEl = document.getElementById("chsDirGrid");

        function renderDir() {
          var q = normSearch(searchEl.value);
          var bFilter = branchEl.value;
          var lFilter = locEl.value;
          var onlyContacts = contactEl.checked;

          var filtered = living.filter(function (m) {
            if (bFilter && memberBranch(m) !== bFilter) return false;
            var loc = String(m.location || m.residence || "").trim();
            if (lFilter && loc !== lFilter) return false;
            var hasContact = Boolean(String(m.phone || "").trim() || String(m.whatsapp || "").trim() || String(m.email || "").trim());
            if (onlyContacts && !hasContact) return false;
            if (q) {
              var hay = normSearch([
                memberName(m), memberClanNo(m), memberBranch(m),
                m.occupation, m.employer, m.organization, m.education, m.courseOfStudy, m.course,
                m.location, m.residence, m.placeOfBirth, m.email
              ].filter(Boolean).join(" "));
              if (hay.indexOf(q) === -1) return false;
            }
            return true;
          }).sort(function (a, b) {
            return memberName(a).localeCompare(memberName(b));
          });

          countEl.textContent = "Showing " + filtered.length + " of " + living.length + " living clan members";

          if (!filtered.length) {
            gridEl.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:28px;color:#5a7064;background:#fff;border:1px dashed #c7d9cc;border-radius:10px;">No living members match those filters.</div>';
            return;
          }

          gridEl.innerHTML = filtered.slice(0, 120).map(function (m) {
            var mid = recId(m);
            var loc = String(m.location || m.residence || "").trim();
            var voc = String(m.occupation || "").trim();
            var emp = String(m.employer || m.organization || "").trim();
            var edu = String(m.courseOfStudy || m.course || m.education || "").trim();
            var waNum = sanitizePhoneForWhatsApp(m.whatsapp || m.phone);
            var telNum = sanitizePhoneForTel(m.phone || m.whatsapp);
            var email = String(m.email || "").trim();

            return (
              '<div class="chs-dir-card">' +
                '<div style="display:flex;align-items:center;gap:10px;min-width:0;">' +
                  renderAvatarHtml(m, 42) +
                  '<div style="min-width:0;flex:1;">' +
                    '<div style="font-size:0.88rem;font-weight:900;color:#103d2b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(memberName(m)) + '</div>' +
                    '<div style="font-size:0.71rem;font-weight:700;color:#5c7466;">' + esc([memberClanNo(m), memberBranch(m)].filter(Boolean).join(" · ")) + '</div>' +
                  '</div>' +
                '</div>' +
                '<div style="font-size:0.77rem;color:#274234;display:flex;flex-direction:column;gap:3px;">' +
                  (voc ? '<div><strong>Profession:</strong> ' + esc(voc + (emp ? " · " + emp : "")) + '</div>' : '') +
                  (edu && edu.toLowerCase() !== "not recorded" ? '<div><strong>Education:</strong> ' + esc(edu) + '</div>' : '') +
                  (loc ? '<div><strong>Location:</strong> ' + esc(loc) + '</div>' : '') +
                  (!voc && !loc && (!edu || edu.toLowerCase() === "not recorded") ? '<div style="color:#6c8276;">No profession or residence recorded yet.</div>' : '') +
                '</div>' +
                '<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:auto;padding-top:6px;border-top:1px solid #ebf2ed;">' +
                  (waNum ? '<a class="chs-btn chs-btn-sm chs-btn-wa" href="https://wa.me/' + esc(waNum) + '" target="_blank" rel="noopener">WhatsApp</a>' : '') +
                  (telNum ? '<a class="chs-btn chs-btn-sm" href="tel:' + esc(telNum) + '">Call</a>' : '') +
                  (email ? '<a class="chs-btn chs-btn-sm" href="mailto:' + esc(email) + '">Email</a>' : '') +
                  '<button type="button" class="chs-btn chs-btn-sm" data-dir-profile="' + esc(mid) + '">Profile</button>' +
                  '<button type="button" class="chs-btn chs-btn-sm" data-dir-hg="' + esc(mid) + '">Lineage</button>' +
                '</div>' +
              '</div>'
            );
          }).join("");

          gridEl.querySelectorAll("[data-dir-profile]").forEach(function (btn) {
            btn.onclick = function () {
              var id = btn.getAttribute("data-dir-profile");
              closeChsModal();
              if (typeof window.openMemberDetailModal === "function") window.openMemberDetailModal(id);
            };
          });
          gridEl.querySelectorAll("[data-dir-hg]").forEach(function (btn) {
            btn.onclick = function () {
              window.openHourglassViewModal(btn.getAttribute("data-dir-hg"));
            };
          });
        }

        searchEl.oninput = renderDir;
        branchEl.onchange = renderDir;
        locEl.onchange = renderDir;
        contactEl.onchange = renderDir;
        renderDir();
      }
    );
  };

  // ==========================================================================
  // 4. ORAL HISTORY & MEMORIAL TRIBUTES WALL
  //    Reads & persists cleanly inside member.narrative (synced everywhere!)
  // ==========================================================================
  function parseMemberStories(member) {
    var raw = String(member.narrative || member.biography || "").trim();
    if (!raw) return [];
    var entries = [];
    // Split structured blocks starting with [Category · Date · by Author]
    var blockRegex = /\[(Memorial Tribute|Family Story|Village & Origins|Life Milestone)\s*[·•-]\s*([^\]·•]+?)\s*[·•-]\s*by\s+([^\]]+)\]\s*\n?([\s\S]*?)(?=\n?\[(?:Memorial Tribute|Family Story|Village & Origins|Life Milestone)\s*[·•-]|$)/gi;
    var match;
    var matchedAny = false;
    var firstMatchIdx = -1;

    while ((match = blockRegex.exec(raw)) !== null) {
      if (firstMatchIdx === -1) firstMatchIdx = match.index;
      matchedAny = true;
      var body = String(match[4] || "").trim();
      if (body) {
        entries.push({
          member: member,
          category: match[1].trim(),
          date: match[2].trim(),
          author: match[3].trim(),
          text: body
        });
      }
    }

    // Preserve any existing plain biography/narrative written before structured entries
    var leadingText = matchedAny ? raw.slice(0, firstMatchIdx).trim() : raw;
    if (leadingText) {
      entries.push({
        member: member,
        category: member.deceased ? "Memorial Tribute" : "Family Story",
        date: "Archive Record",
        author: "SiaraMaina Archive",
        text: leadingText
      });
    }
    return entries;
  }

  window.openOralHistoryModal = async function (memberIdOpt) {
    var list = getActiveRecords();
    if (!list.length) list = await ensureRecordsLoaded();
    var filterMemberId = memberIdOpt ? String(memberIdOpt).trim() : "";
    var sortedMembers = list.slice().sort(function (a, b) {
      return memberName(a).localeCompare(memberName(b));
    });
    var memberOpts = '<option value="">All Clan Members</option>' + sortedMembers.map(function (m) {
      var mid = recId(m);
      return '<option value="' + esc(mid) + '"' + (mid === filterMemberId ? " selected" : "") + '>' + esc(memberName(m) + (m.deceased ? " (In Memoriam)" : "")) + '</option>';
    }).join("");

    var composeMemberOpts = sortedMembers.map(function (m) {
      var mid = recId(m);
      return '<option value="' + esc(mid) + '"' + (mid === filterMemberId ? " selected" : "") + '>' + esc(memberName(m) + (m.deceased ? " (In Memoriam)" : "")) + '</option>';
    }).join("");

    var canWrite = canEditMembers();

    var bodyHtml =
      '<div class="chs-toolbar">' +
        '<input type="search" id="chsStorySearch" class="chs-input" style="flex:1.4;min-width:170px;" placeholder="Search stories, places, memories...">' +
        '<select id="chsStoryMemberFilter" class="chs-select" style="flex:1;min-width:165px;">' + memberOpts + '</select>' +
        '<select id="chsStoryCatFilter" class="chs-select" style="flex:0.8;min-width:140px;">' +
          '<option value="">All Categories</option>' +
          '<option value="Memorial Tribute">Memorial Tributes</option>' +
          '<option value="Family Story">Family Stories</option>' +
          '<option value="Village & Origins">Village &amp; Origins</option>' +
          '<option value="Life Milestone">Life Milestones</option>' +
        '</select>' +
        (canWrite ? '<button type="button" class="chs-btn chs-btn-gold" id="chsToggleComposerBtn">+ Add Story / Tribute</button>' : '') +
      '</div>' +
      (canWrite
        ? '<div id="chsStoryComposer" style="display:none;background:#ffffff;border:1.5px solid #e9bf52;border-radius:11px;padding:14px;margin-bottom:14px;">' +
            '<div class="chs-form-grid" style="margin-bottom:10px;">' +
              '<div><label class="chs-label">About Clan Member</label><select id="chsCompMember" class="chs-select">' + composeMemberOpts + '</select></div>' +
              '<div><label class="chs-label">Category</label><select id="chsCompCat" class="chs-select">' +
                '<option value="Family Story">Family Story</option>' +
                '<option value="Memorial Tribute">Memorial Tribute</option>' +
                '<option value="Village & Origins">Village &amp; Origins</option>' +
                '<option value="Life Milestone">Life Milestone</option>' +
              '</select></div>' +
            '</div>' +
            '<label class="chs-label">Story, Memory, or Tribute</label>' +
            '<textarea id="chsCompText" class="chs-textarea" rows="3" placeholder="Share a cherished memory, historical note, village origin, or tribute for future generations..."></textarea>' +
            '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">' +
              '<button type="button" class="chs-btn" id="chsCompCancelBtn">Cancel</button>' +
              '<button type="button" class="chs-btn chs-btn-primary" id="chsCompSaveBtn">Save to Living Archive</button>' +
            '</div>' +
          '</div>'
        : '<div style="font-size:0.75rem;color:#4f685b;margin-bottom:10px;">Sign in with an Editor or Administrator account to contribute new stories and memorial tributes to the archive.</div>'
      ) +
      '<div id="chsStoryList" style="display:flex;flex-direction:column;gap:10px;"></div>';

    openChsModal(
      "Oral History & Memorial Tributes Wall",
      "Preserving the stories, village roots, and loving remembrances behind every clan name.",
      bodyHtml,
      function () {
        var searchEl = document.getElementById("chsStorySearch");
        var memFilterEl = document.getElementById("chsStoryMemberFilter");
        var catFilterEl = document.getElementById("chsStoryCatFilter");
        var listEl = document.getElementById("chsStoryList");

        function renderStories() {
          var q = normSearch(searchEl.value);
          var mId = memFilterEl.value;
          var cat = catFilterEl.value;

          var allEntries = [];
          getActiveRecords().forEach(function (m) {
            if (mId && recId(m) !== mId) return;
            var entries = parseMemberStories(m);
            entries.forEach(function (e) { allEntries.push(e); });
          });

          var filtered = allEntries.filter(function (entry) {
            if (cat && entry.category !== cat) return false;
            if (q) {
              var hay = normSearch(memberName(entry.member) + " " + entry.category + " " + entry.author + " " + entry.text);
              if (hay.indexOf(q) === -1) return false;
            }
            return true;
          });

          if (!filtered.length) {
            listEl.innerHTML =
              '<div style="text-align:center;padding:30px;background:#ffffff;border:1px dashed #c7d9cc;border-radius:10px;color:#526a5d;">' +
                '<strong style="display:block;color:#103d2b;margin-bottom:4px;">No stories or tributes recorded here yet</strong>' +
                (canWrite ? 'Click <strong>+ Add Story / Tribute</strong> above to preserve the first memory.' : 'Stories added by family editors will appear here.') +
              '</div>';
            return;
          }

          listEl.innerHTML = filtered.slice(0, 80).map(function (entry) {
            var isTribute = entry.category === "Memorial Tribute";
            var mid = recId(entry.member);
            return (
              '<article class="chs-story-card' + (isTribute ? " tribute" : "") + '">' +
                '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">' +
                  '<div style="display:flex;align-items:center;gap:8px;">' +
                    renderAvatarHtml(entry.member, 32) +
                    '<div>' +
                      '<div style="font-size:0.86rem;font-weight:900;color:#103d2b;">' + esc(memberName(entry.member)) + '</div>' +
                      '<div style="font-size:0.7rem;color:#5c7466;">' + esc(entry.date + " · " + entry.author) + '</div>' +
                    '</div>' +
                  '</div>' +
                  '<div style="display:flex;align-items:center;gap:6px;">' +
                    '<span class="chs-story-tag">' + esc(entry.category) + '</span>' +
                    '<button type="button" class="chs-btn chs-btn-sm" data-story-profile="' + esc(mid) + '">Profile</button>' +
                  '</div>' +
                '</div>' +
                '<div class="chs-story-body">' + esc(entry.text) + '</div>' +
              '</article>'
            );
          }).join("");

          listEl.querySelectorAll("[data-story-profile]").forEach(function (btn) {
            btn.onclick = function () {
              var id = btn.getAttribute("data-story-profile");
              closeChsModal();
              if (typeof window.openMemberDetailModal === "function") window.openMemberDetailModal(id);
            };
          });
        }

        searchEl.oninput = renderStories;
        memFilterEl.onchange = renderStories;
        catFilterEl.onchange = renderStories;

        if (canWrite) {
          var composer = document.getElementById("chsStoryComposer");
          var toggleBtn = document.getElementById("chsToggleComposerBtn");
          var cancelBtn = document.getElementById("chsCompCancelBtn");
          var saveBtn = document.getElementById("chsCompSaveBtn");
          var compMem = document.getElementById("chsCompMember");
          var compCat = document.getElementById("chsCompCat");
          var compText = document.getElementById("chsCompText");

          toggleBtn.onclick = function () {
            composer.style.display = composer.style.display === "none" ? "block" : "none";
            if (composer.style.display === "block") {
              if (memFilterEl.value) compMem.value = memFilterEl.value;
              var selM = findById(compMem.value);
              if (selM && selM.deceased) compCat.value = "Memorial Tribute";
              compText.focus();
            }
          };
          cancelBtn.onclick = function () { composer.style.display = "none"; };

          saveBtn.onclick = async function () {
            var targetId = compMem.value;
            var txt = String(compText.value || "").trim();
            if (!targetId || !txt) {
              toast("Please select a clan member and write a story or tribute.", "error");
              return;
            }
            var rec = findById(targetId);
            if (!rec) return;
            saveBtn.disabled = true;
            saveBtn.textContent = "Saving...";

            var today = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
            var entryBlock = "[" + compCat.value + " · " + today + " · by " + currentAuthorLabel() + "]\n" + txt;
            var prev = String(rec.narrative || rec.biography || "").trim();
            var combined = prev ? (entryBlock + "\n\n" + prev) : entryBlock;

            var updated = Object.assign({}, rec, {
              narrative: combined,
              biography: combined,
              historicalLocation: combined
            });

            await persistMemberUpdate(updated);
            compText.value = "";
            composer.style.display = "none";
            saveBtn.disabled = false;
            saveBtn.textContent = "Save to Living Archive";
            toast("Story saved to the clan archive!", "success");
            renderStories();
          };
        }

        renderStories();
      }
    );
  };

  // ==========================================================================
  // 5. GUIDED 3-STEP "NEW RELATIVE" SUBMISSION WIZARD (MOBILE-FRIENDLY)
  // ==========================================================================
  function compressImageFile(file) {
    return new Promise(function (resolve) {
      if (!file) { resolve(""); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var img = new Image();
        img.onload = function () {
          var maxDim = 360;
          var w = img.width;
          var h = img.height;
          if (w > maxDim || h > maxDim) {
            var ratio = Math.min(maxDim / w, maxDim / h);
            w = Math.round(w * ratio);
            h = Math.round(h * ratio);
          }
          var c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          c.getContext("2d").drawImage(img, 0, 0, w, h);
          try {
            resolve(c.toDataURL("image/jpeg", 0.82));
          } catch (_e) {
            resolve(String(reader.result || ""));
          }
        };
        img.onerror = function () { resolve(""); };
        img.src = reader.result;
      };
      reader.onerror = function () { resolve(""); };
      reader.readAsDataURL(file);
    });
  }

  window.openGuidedRelativeWizard = function (presetOpt) {
    if (!canEditMembers()) {
      openChsModal(
        "Guided Add New Relative",
        "Editor or Administrator sign-in is required to save new clan profiles.",
        '<div style="text-align:center;padding:24px 14px;">' +
          '<div style="font-size:2rem;margin-bottom:8px;">🔐</div>' +
          '<h3 style="margin:0 0 8px;color:#103d2b;font-size:1.05rem;">Sign In Required to Add a Relative</h3>' +
          '<p style="margin:0 0 16px;font-size:0.84rem;color:#4a6356;max-width:440px;margin-left:auto;margin-right:auto;">Please sign in with an approved Editor or Administrator account to add new clan members using the 3-step guided wizard.</p>' +
          '<button type="button" class="chs-btn chs-btn-gold" id="chsWizSignInBtn">Sign In Now</button>' +
        '</div>',
        function () {
          var sb = document.getElementById("chsWizSignInBtn");
          if (sb) {
            sb.onclick = function () {
              closeChsModal();
              if (typeof window.toggleFirebaseGoogleAuth === "function") {
                window.toggleFirebaseGoogleAuth();
              }
            };
          }
        }
      );
      return;
    }

    var preset = presetOpt || {};
    var state = {
      step: 1,
      firstName: preset.firstName || "",
      middleName: preset.middleName || "",
      lastName: preset.lastName || "",
      sex: preset.sex || "",
      deceased: Boolean(preset.deceased),
      dob: "",
      dod: "",
      branchType: preset.branchType || "",
      photo: "",
      fatherId: preset.fatherId || "",
      motherId: preset.motherId || "",
      spouseId: preset.spouseId || "",
      phone: "",
      whatsapp: "",
      email: "",
      location: "",
      occupation: "",
      education: "",
      narrative: ""
    };

    openChsModal(
      "Guided Add New Relative",
      "Simple 3-step profile creation — no clan IDs or spreadsheets needed.",
      '<div id="chsWizRoot"></div>',
      function (body) {
        var root = body.querySelector("#chsWizRoot");

        function renderStepHeader() {
          var labels = ["1. Identity & Photo", "2. Family Links", "3. Contact & Save"];
          return '<div class="chs-steps">' + labels.map(function (lbl, idx) {
            var num = idx + 1;
            var cls = state.step === num ? "chs-step active" : (state.step > num ? "chs-step done" : "chs-step");
            return '<div class="' + cls + '"><span class="chs-step-num">' + (state.step > num ? "✓" : num) + '</span><span>' + lbl + '</span></div>';
          }).join("") + '</div>';
        }

        function renderPicker(fieldKey, title, sexHint) {
          var current = state[fieldKey] ? findById(state[fieldKey]) : null;
          return (
            '<div class="chs-picker-box">' +
              '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">' +
                '<span class="chs-label" style="margin:0;">' + esc(title) + '</span>' +
                (current ? '<button type="button" class="chs-btn chs-btn-sm" data-wiz-clear="' + fieldKey + '">Clear</button>' : '') +
              '</div>' +
              (current
                ? '<div style="display:flex;align-items:center;gap:8px;padding:7px 9px;background:#eaf6ee;border:1px solid #a7d7b8;border-radius:8px;margin-bottom:6px;">' +
                    renderAvatarHtml(current, 30) +
                    '<div style="min-width:0;flex:1;"><div style="font-size:0.8rem;font-weight:800;color:#103d2b;">' + esc(memberName(current)) + '</div>' +
                    '<div style="font-size:0.69rem;color:#4a6356;">' + esc([memberClanNo(current), memberBranch(current)].filter(Boolean).join(" · ")) + '</div></div>' +
                  '</div>'
                : '') +
              '<input type="search" class="chs-input" data-wiz-search="' + fieldKey + '" data-wiz-sex="' + (sexHint || "") + '" placeholder="Type name or clan number to find ' + esc(title.toLowerCase()) + '...">' +
              '<div class="chs-picker-results" id="chsWizRes-' + fieldKey + '"></div>' +
            '</div>'
          );
        }

        function bindPickers() {
          var maps = buildMaps();
          root.querySelectorAll("[data-wiz-clear]").forEach(function (btn) {
            btn.onclick = function () {
              state[btn.getAttribute("data-wiz-clear")] = "";
              render();
            };
          });
          root.querySelectorAll("[data-wiz-search]").forEach(function (input) {
            var fKey = input.getAttribute("data-wiz-search");
            var sexHint = input.getAttribute("data-wiz-sex");
            var resBox = document.getElementById("chsWizRes-" + fKey);

            function updateList() {
              var q = normSearch(input.value);
              var candidates = maps.list.filter(function (m) {
                if (sexHint && m.sex && m.sex.toLowerCase() !== sexHint.toLowerCase()) return false;
                if (!q) return true;
                var hay = normSearch(memberName(m) + " " + memberClanNo(m) + " " + memberBranch(m));
                return hay.indexOf(q) > -1;
              }).slice(0, q ? 12 : 6);

              if (!candidates.length) {
                resBox.innerHTML = '<div style="font-size:0.74rem;color:#6c8276;padding:4px;">No matching members found.</div>';
                return;
              }
              resBox.innerHTML = candidates.map(function (m) {
                var f = m.fatherId ? maps.byId.get(String(m.fatherId)) : null;
                var sub = [memberClanNo(m), memberBranch(m), f ? "Father: " + memberName(f) : ""].filter(Boolean).join(" · ");
                return (
                  '<button type="button" class="chs-picker-item" data-pick-key="' + fKey + '" data-pick-id="' + esc(recId(m)) + '">' +
                    '<div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>' + esc(memberName(m)) + '</strong>' +
                    (sub ? '<div style="font-size:0.68rem;color:#5a7064;">' + esc(sub) + '</div>' : '') + '</div>' +
                    '<span style="color:#103d2b;font-weight:900;font-size:0.72rem;">Select</span>' +
                  '</button>'
                );
              }).join("");

              resBox.querySelectorAll("[data-pick-id]").forEach(function (btn) {
                btn.onclick = function () {
                  var key = btn.getAttribute("data-pick-key");
                  var pid = btn.getAttribute("data-pick-id");
                  state[key] = pid;
                  var picked = maps.byId.get(pid);
                  if (picked && !state.lastName && picked.lastName && key === "fatherId") {
                    state.lastName = picked.lastName;
                  }
                  if (picked && picked.branchType && (key === "fatherId" || key === "motherId")) {
                    state.branchType = picked.branchType;
                  }
                  render();
                };
              });
            }

            input.oninput = updateList;
            updateList();
          });
        }

        function captureStep1() {
          var g = function (id) { var el = document.getElementById(id); return el ? el.value.trim() : ""; };
          state.firstName = g("chsWFirst");
          state.middleName = g("chsWMiddle");
          state.lastName = g("chsWLast");
          state.sex = g("chsWSex");
          var decEl = document.getElementById("chsWDeceased");
          state.deceased = Boolean(decEl && decEl.checked);
          state.dob = g("chsWDob");
          state.dod = g("chsWDod");
          state.branchType = g("chsWBranch");
        }

        function captureStep3() {
          var g = function (id) { var el = document.getElementById(id); return el ? el.value.trim() : ""; };
          state.phone = g("chsWPhone");
          state.whatsapp = g("chsWWa");
          state.email = g("chsWEmail");
          state.location = g("chsWLoc");
          state.occupation = g("chsWOcc");
          state.education = g("chsWEdu");
          state.narrative = g("chsWStory");
        }

        function renderSuccess(savedRec) {
          root.innerHTML =
            '<div style="text-align:center;padding:24px 12px;">' +
              '<div style="font-size:2.4rem;margin-bottom:6px;">🌿</div>' +
              '<h3 style="margin:0 0 6px;color:#103d2b;font-size:1.15rem;">' + esc(memberName(savedRec)) + ' Added to the Clan Archive!</h3>' +
              '<p style="margin:0 0 18px;font-size:0.84rem;color:#4a6356;">Saved cleanly and synced with the live directory and family tree.</p>' +
              '<div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;">' +
                '<button type="button" class="chs-btn chs-btn-gold" id="chsWizDoneCert">Generate Lineage Card</button>' +
                '<button type="button" class="chs-btn chs-btn-primary" id="chsWizDoneProfile">Open Full Profile</button>' +
                '<button type="button" class="chs-btn" id="chsWizDoneAnother">+ Add Another Relative</button>' +
              '</div>' +
            '</div>';
          document.getElementById("chsWizDoneCert").onclick = function () {
            window.openLineageCertificateModal(recId(savedRec));
          };
          document.getElementById("chsWizDoneProfile").onclick = function () {
            closeChsModal();
            if (typeof window.openMemberDetailModal === "function") window.openMemberDetailModal(recId(savedRec));
          };
          document.getElementById("chsWizDoneAnother").onclick = function () {
            window.openGuidedRelativeWizard();
          };
        }

        function render() {
          if (state.step === 1) {
            root.innerHTML =
              renderStepHeader() +
              '<div class="chs-form-grid">' +
                '<div><label class="chs-label">First Name *</label><input id="chsWFirst" class="chs-input" value="' + esc(state.firstName) + '" placeholder="e.g. Anna"></div>' +
                '<div><label class="chs-label">Middle Name</label><input id="chsWMiddle" class="chs-input" value="' + esc(state.middleName) + '" placeholder="e.g. Vincent"></div>' +
                '<div><label class="chs-label">Last / Surname *</label><input id="chsWLast" class="chs-input" value="' + esc(state.lastName) + '" placeholder="e.g. Maliti"></div>' +
                '<div><label class="chs-label">Sex</label><select id="chsWSex" class="chs-select">' +
                  '<option value=""' + (!state.sex ? " selected" : "") + '>Not Recorded</option>' +
                  '<option value="Male"' + (state.sex === "Male" ? " selected" : "") + '>Male</option>' +
                  '<option value="Female"' + (state.sex === "Female" ? " selected" : "") + '>Female</option>' +
                '</select></div>' +
                '<div><label class="chs-label">Clan Branch</label><select id="chsWBranch" class="chs-select">' +
                  '<option value=""' + (!state.branchType ? " selected" : "") + '>Not Recorded</option>' +
                  '<option value="siara"' + (state.branchType === "siara" ? " selected" : "") + '>Siara Branch</option>' +
                  '<option value="maina"' + (state.branchType === "maina" ? " selected" : "") + '>Maina Branch</option>' +
                  '<option value="maliti"' + (state.branchType === "maliti" ? " selected" : "") + '>Maliti Family</option>' +
                  '<option value="heritage"' + (state.branchType === "heritage" ? " selected" : "") + '>Foundational Ancestry</option>' +
                '</select></div>' +
                '<div><label class="chs-label">Date of Birth</label><input id="chsWDob" type="date" class="chs-input" value="' + esc(state.dob) + '"></div>' +
              '</div>' +
              '<div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin-top:12px;padding:10px 12px;background:#ffffff;border:1px solid #d5e3d9;border-radius:10px;">' +
                '<label style="display:inline-flex;align-items:center;gap:6px;font-size:0.82rem;font-weight:800;color:#103d2b;cursor:pointer;">' +
                  '<input type="checkbox" id="chsWDeceased" style="accent-color:#103d2b;"' + (state.deceased ? " checked" : "") + '> Deceased (In Memoriam)' +
                '</label>' +
                '<div id="chsWDodWrap" style="display:' + (state.deceased ? "flex" : "none") + ';align-items:center;gap:8px;">' +
                  '<span class="chs-label" style="margin:0;">Date of Passing:</span>' +
                  '<input id="chsWDod" type="date" class="chs-input" style="width:auto;" value="' + esc(state.dod) + '">' +
                '</div>' +
              '</div>' +
              '<div style="margin-top:12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:10px 12px;background:#ffffff;border:1px solid #d5e3d9;border-radius:10px;">' +
                (state.photo ? '<img src="' + esc(state.photo) + '" style="width:48px;height:48px;border-radius:50%;object-fit:cover;border:2px solid #e9bf52;">' : '<span class="chs-hg-avatar" style="width:48px;height:48px;">📷</span>') +
                '<div style="flex:1;min-width:180px;">' +
                  '<label class="chs-label" style="margin-bottom:3px;">Portrait Photo (Optional)</label>' +
                  '<input type="file" id="chsWPhoto" accept="image/*" style="font-size:0.78rem;">' +
                '</div>' +
              '</div>' +
              '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:16px;">' +
                '<button type="button" class="chs-btn" id="chsWizCancel">Cancel</button>' +
                '<button type="button" class="chs-btn chs-btn-primary" id="chsWizNext1">Next: Family Connections →</button>' +
              '</div>';

            document.getElementById("chsWDeceased").onchange = function (e) {
              document.getElementById("chsWDodWrap").style.display = e.target.checked ? "flex" : "none";
            };
            document.getElementById("chsWPhoto").onchange = async function (e) {
              var f = e.target.files && e.target.files[0];
              if (f) {
                captureStep1();
                state.photo = await compressImageFile(f);
                render();
              }
            };
            document.getElementById("chsWizCancel").onclick = closeChsModal;
            document.getElementById("chsWizNext1").onclick = function () {
              captureStep1();
              if (!state.firstName) {
                toast("Please enter at least the First Name.", "error");
                return;
              }
              state.step = 2;
              render();
            };
            return;
          }

          if (state.step === 2) {
            root.innerHTML =
              renderStepHeader() +
              '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px;">' +
                renderPicker("fatherId", "Father", "Male") +
                renderPicker("motherId", "Mother", "Female") +
                renderPicker("spouseId", "Spouse", "") +
              '</div>' +
              '<div style="display:flex;justify-content:space-between;gap:8px;margin-top:16px;">' +
                '<button type="button" class="chs-btn" id="chsWizBack2">← Back</button>' +
                '<button type="button" class="chs-btn chs-btn-primary" id="chsWizNext2">Next: Contact &amp; Review →</button>' +
              '</div>';

            bindPickers();
            document.getElementById("chsWizBack2").onclick = function () { state.step = 1; render(); };
            document.getElementById("chsWizNext2").onclick = function () { state.step = 3; render(); };
            return;
          }

          // Step 3: Contact, Story & Final Review
          var fRec = state.fatherId ? findById(state.fatherId) : null;
          var mRec = state.motherId ? findById(state.motherId) : null;
          var sRec = state.spouseId ? findById(state.spouseId) : null;
          var previewName = [state.firstName, state.middleName, state.lastName].filter(Boolean).join(" ");

          root.innerHTML =
            renderStepHeader() +
            '<div class="chs-form-grid">' +
              '<div><label class="chs-label">Phone Number</label><input id="chsWPhone" class="chs-input" value="' + esc(state.phone) + '" placeholder="+255 7xx xxx xxx"></div>' +
              '<div><label class="chs-label">WhatsApp Number</label><input id="chsWWa" class="chs-input" value="' + esc(state.whatsapp) + '" placeholder="Same as phone if blank"></div>' +
              '<div><label class="chs-label">Email Address</label><input id="chsWEmail" type="email" class="chs-input" value="' + esc(state.email) + '" placeholder="name@example.com"></div>' +
              '<div><label class="chs-label">City / Residence</label><input id="chsWLoc" class="chs-input" value="' + esc(state.location) + '" placeholder="e.g. Moshi, Dar es Salaam"></div>' +
              '<div><label class="chs-label">Occupation / Profession</label><input id="chsWOcc" class="chs-input" value="' + esc(state.occupation) + '" placeholder="e.g. Doctor, Engineer, Teacher"></div>' +
              '<div><label class="chs-label">Education / Field of Study</label><input id="chsWEdu" class="chs-input" value="' + esc(state.education) + '" placeholder="e.g. BSc Medicine"></div>' +
            '</div>' +
            '<div style="margin-top:12px;">' +
              '<label class="chs-label">Short Life Note or Family Story (Optional)</label>' +
              '<textarea id="chsWStory" class="chs-textarea" rows="2" placeholder="Optional note, village origin, or milestone...">' + esc(state.narrative) + '</textarea>' +
            '</div>' +
            '<div style="margin-top:12px;padding:10px 12px;background:#eef7f1;border:1px solid #bfd9c8;border-radius:10px;font-size:0.79rem;color:#143828;">' +
              '<strong style="display:block;margin-bottom:4px;">Quick Review Before Saving:</strong>' +
              '<strong>' + esc(previewName) + '</strong> (' + esc(state.sex) + (state.deceased ? " · Deceased" : " · Living") + ') · ' +
              'Father: <strong>' + esc(fRec ? memberName(fRec) : "None") + '</strong> · ' +
              'Mother: <strong>' + esc(mRec ? memberName(mRec) : "None") + '</strong>' +
              (sRec ? ' · Spouse: <strong>' + esc(memberName(sRec)) + '</strong>' : '') +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;gap:8px;margin-top:16px;">' +
              '<button type="button" class="chs-btn" id="chsWizBack3">← Back</button>' +
              '<button type="button" class="chs-btn chs-btn-gold" id="chsWizSubmitBtn">Save New Clan Member</button>' +
            '</div>';

          document.getElementById("chsWizBack3").onclick = function () { captureStep3(); state.step = 2; render(); };
          document.getElementById("chsWizSubmitBtn").onclick = async function () {
            captureStep3();
            var btn = document.getElementById("chsWizSubmitBtn");
            btn.disabled = true;
            btn.textContent = "Saving...";

            var newId = "member-" + Date.now();
            var record = {
              id: newId,
              recordId: newId,
              firstName: state.firstName,
              middleName: state.middleName,
              lastName: state.lastName,
              sex: state.sex,
              deceased: state.deceased,
              lifeStatus: state.deceased ? "Deceased" : "",
              dob: state.dob,
              dod: state.deceased ? state.dod : "",
              branchType: state.branchType,
              fatherId: state.fatherId,
              motherId: state.motherId,
              spouseId: state.spouseId,
              siblingIds: [],
              phone: state.phone,
              whatsapp: state.whatsapp,
              email: state.email,
              location: state.location,
              residence: state.location,
              occupation: state.occupation,
              education: state.education,
              photo: state.photo,
              narrative: state.narrative
            };

            var saved = await persistNewMember(record);
            toast("New clan member saved!", "success");
            renderSuccess(saved);
          };
        }

        render();
      }
    );
  };

  // ==========================================================================
  // NON-DESTRUCTIVE UI MOUNTING (QUICK STRIP + MEMBER DETAIL DRAWER)
  // ==========================================================================
  function enhanceQuickStrip() {
    var strip = document.getElementById("clanUxQuickStrip");
    if (!strip || document.getElementById("chsStripHourglassBtn")) return;
    var leftGroup = strip.querySelector(".cux-strip-group");
    if (!leftGroup) return;

    var tools = [
      { id: "chsStripHourglassBtn", label: "Hourglass Lineage", fn: function () { window.openHourglassViewModal(); } },
      { id: "chsStripCertBtn", label: "Lineage Card", fn: function () { window.openLineageCertificateModal(); } },
      { id: "chsStripDirBtn", label: "Skills & Diaspora", fn: function () { window.openClanDirectoryModal(); } },
      { id: "chsStripStoriesBtn", label: "Stories & Tributes", fn: function () { window.openOralHistoryModal(); } }
    ];

    tools.forEach(function (t) {
      var b = document.createElement("button");
      b.type = "button";
      b.id = t.id;
      b.className = "cux-btn";
      b.textContent = t.label;
      b.onclick = t.fn;
      leftGroup.appendChild(b);
    });

    // Add Guided Add button on right group when Editor/Admin
    var groups = strip.querySelectorAll(".cux-strip-group");
    var rightGroup = groups.length > 1 ? groups[1] : leftGroup;
    var wizBtn = document.createElement("button");
    wizBtn.type = "button";
    wizBtn.id = "chsStripWizardBtn";
    wizBtn.className = "cux-btn cux-btn-gold";
    wizBtn.textContent = "+ Guided Add";
    wizBtn.style.display = canEditMembers() ? "inline-flex" : "none";
    wizBtn.onclick = function () { window.openGuidedRelativeWizard(); };
    rightGroup.insertBefore(wizBtn, rightGroup.firstChild);
  }

  function refreshWizardBtnVisibility() {
    var wizBtn = document.getElementById("chsStripWizardBtn");
    if (wizBtn) wizBtn.style.display = canEditMembers() ? "inline-flex" : "none";
  }

  function extractDrawerMemberId(overlayEl) {
    if (!overlayEl) return "";
    var attr = overlayEl.getAttribute("data-member-id") || "";
    if (attr) return attr;
    var html = overlayEl.innerHTML || "";
    var m = html.match(/(?:editRecord|openMemberDetailModal|openProfile|showTree\([^,]+,)\s*\(\s*['"]([^'"]+)['"]/);
    if (m && m[1]) return m[1];
    // Fallback: match heading text against active records
    var h = overlayEl.querySelector("h2, h3");
    if (h) {
      var titleNorm = normSearch(h.textContent);
      var all = getActiveRecords();
      for (var i = 0; i < all.length; i++) {
        if (normSearch(memberName(all[i])) === titleNorm) return recId(all[i]);
      }
    }
    return "";
  }

  function enhanceMemberDrawer(overlayEl) {
    if (!overlayEl || overlayEl.querySelector(".chs-drawer-heritage-row")) return;
    var memberId = extractDrawerMemberId(overlayEl);
    if (!memberId) return;

    var host =
      overlayEl.querySelector(".cux-quick-add-bar") ||
      overlayEl.querySelector(".drawer-actions") ||
      overlayEl.querySelector("[id*='DetailBody']") ||
      overlayEl.querySelector("div > div");
    if (!host) return;

    var row = document.createElement("div");
    row.className = "chs-drawer-heritage-row";
    row.innerHTML =
      '<button type="button" class="chs-btn chs-btn-sm chs-btn-gold" data-chs-act="cert">Lineage Card</button>' +
      '<button type="button" class="chs-btn chs-btn-sm chs-btn-primary" data-chs-act="hg">Hourglass Lineage</button>' +
      '<button type="button" class="chs-btn chs-btn-sm" data-chs-act="stories">Stories &amp; Tributes</button>';

    row.querySelector("[data-chs-act='cert']").onclick = function () {
      window.openLineageCertificateModal(memberId);
    };
    row.querySelector("[data-chs-act='hg']").onclick = function () {
      window.openHourglassViewModal(memberId);
    };
    row.querySelector("[data-chs-act='stories']").onclick = function () {
      window.openOralHistoryModal(memberId);
    };

    if (host.classList && host.classList.contains("cux-quick-add-bar") && host.parentNode) {
      host.parentNode.insertBefore(row, host.nextSibling);
    } else {
      host.appendChild(row);
    }
  }

  function initHeritageSuite() {
    injectStyles();
    if (isClassicModeDisabled()) return;
    enhanceQuickStrip();
    setTimeout(enhanceQuickStrip, 200);
    setTimeout(enhanceQuickStrip, 700);
    setTimeout(enhanceQuickStrip, 1600);
    setTimeout(refreshWizardBtnVisibility, 1400);
    setTimeout(refreshWizardBtnVisibility, 3600);

    var obs = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var added = mutations[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var node = added[j];
          if (!node || node.nodeType !== 1) continue;
          if (node.id === "clanUxQuickStrip") {
            enhanceQuickStrip();
          } else if (node.id === "memberDetailDrawerOverlay") {
            setTimeout(function (n) { return function () { enhanceMemberDrawer(n); }; }(node), 40);
          }
        }
      }
    });
    obs.observe(document.body, { childList: true, subtree: false });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initHeritageSuite);
  } else {
    initHeritageSuite();
  }
})();
