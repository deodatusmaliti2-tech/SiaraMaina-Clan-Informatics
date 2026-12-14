/* ============================================================================
 * SiaraMaina Clan Informatics — Modular UX Enhancement Suite (clanUxSuite.js)
 * ----------------------------------------------------------------------------
 * Self-contained, non-destructive, 1-click reversible enhancement layer:
 *   1. Searchable Father / Mother / Spouse Comboboxes (with namesake context)
 *   2. One-Click Quick-Add Relative (Child / Spouse / Sibling / Parent)
 *   3. "How Are We Related?" Visual Kinship Path Finder (BFS shortest path)
 *   4. Upcoming Birthdays & Family Remembrances Calendar
 *   5. Ambiguous / Unresolved Link Review & One-Click Confirm Queue
 *   6. Unified Admin Control Hub + Instant Classic-Mode Revert Toggle
 *
 * REVERTING: Set localStorage "siara_ux_suite_disabled" = "1", OR set
 * window.CLAN_UX_SUITE_ENABLED = false, OR remove the single <script> tag.
 * Zero core app functions or database schemas are modified.
 * ============================================================================ */
(function () {
  "use strict";

  if (window.__CLAN_UX_SUITE_LOADED) return;
  window.__CLAN_UX_SUITE_LOADED = true;

  var DISABLE_KEY = "siara_ux_suite_disabled";
  if (window.CLAN_UX_SUITE_ENABLED === false) return;

  function isSuiteDisabled() {
    try {
      return localStorage.getItem(DISABLE_KEY) === "1";
    } catch (e) {
      return false;
    }
  }

  window.setClanUxSuiteEnabled = function (enabled) {
    try {
      if (enabled) localStorage.removeItem(DISABLE_KEY);
      else localStorage.setItem(DISABLE_KEY, "1");
    } catch (e) {}
    window.location.reload();
  };

  // If user switched to Classic Mode, render only a tiny unobtrusive restore link in footer/corner
  if (isSuiteDisabled()) {
    document.addEventListener("DOMContentLoaded", function () {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Enable Enhanced Tools";
      btn.title = "Re-enable the SiaraMaina UX Enhancement Suite";
      btn.style.cssText =
        "position:fixed;bottom:14px;right:14px;z-index:8000;background:#ffffff;color:#0e3a28;border:1px solid #cbd5e1;border-radius:8px;padding:6px 12px;font-size:0.75rem;font-weight:700;cursor:pointer;box-shadow:0 2px 8px rgba(15,23,42,0.12);";
      btn.onclick = function () {
        window.setClanUxSuiteEnabled(true);
      };
      document.body.appendChild(btn);
    });
    return;
  }

  // ==========================================================================
  // SHARED SAFE HELPERS (Read-only bridge to live app globals)
  // ==========================================================================
  function getActiveRecords() {
    var list = Array.isArray(window.records) ? window.records : [];
    return list.filter(function (r) {
      return r && !r.deleted && r.active !== false && (r.id || r.recordId);
    });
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
      } catch (e) {}
    }
    var map = { heritage: "Foundational Ancestry", siara: "Siara Branch", maina: "Maina Branch", maliti: "Maliti Family" };
    return map[String(r.branchType || "").toLowerCase()] || String(r.branchType || "").trim();
  }

  function memberClanNo(r) {
    if (!r) return "";
    if (typeof window.clanMemberNumber === "function") {
      try {
        return String(window.clanMemberNumber(r) || "").trim();
      } catch (e) {}
    }
    return String(r.clanMemberNumber || "").trim();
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

  function canEditMembers() {
    if (typeof window.canCurrentUserAddMembers === "function") {
      try {
        return Boolean(window.canCurrentUserAddMembers());
      } catch (e) {}
    }
    var u = window.currentUser;
    if (!u) return false;
    var role = String(u.role || "").toLowerCase().trim();
    var email = String(u.email || "").toLowerCase().trim();
    return role === "admin" || role === "editor" || email === "deodatusmaliti2@gmail.com";
  }

  function isAdminUser() {
    var u = window.currentUser;
    if (!u) return false;
    var role = String(u.role || "").toLowerCase().trim();
    var email = String(u.email || "").toLowerCase().trim();
    return role === "admin" || email === "deodatusmaliti2@gmail.com";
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

  function damerauLev(a, b) {
    var m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    var dp = new Array(m + 1);
    for (var i = 0; i <= m; i++) {
      dp[i] = new Array(n + 1);
      dp[i][0] = i;
    }
    for (var j = 0; j <= n; j++) dp[0][j] = j;
    for (var r = 1; r <= m; r++) {
      for (var c = 1; c <= n; c++) {
        var cost = a.charAt(r - 1) === b.charAt(c - 1) ? 0 : 1;
        var v = Math.min(dp[r - 1][c] + 1, dp[r][c - 1] + 1, dp[r - 1][c - 1] + cost);
        if (r > 1 && c > 1 && a.charAt(r - 1) === b.charAt(c - 2) && a.charAt(r - 2) === b.charAt(c - 1)) {
          v = Math.min(v, dp[r - 2][c - 2] + 1);
        }
        dp[r][c] = v;
      }
    }
    return dp[m][n];
  }

  function fuzzyScoreQuery(queryStr, member, byIdMap) {
    var q = normSearch(queryStr);
    if (!q) return 1;
    var name = normSearch(memberName(member));
    var cno = normSearch(memberClanNo(member));
    var idLow = normSearch(recId(member));
    var father = member.fatherId && byIdMap ? byIdMap.get(String(member.fatherId)) : null;
    var fatherName = father ? normSearch(memberName(father)) : "";
    var haystack = name + " " + cno + " " + idLow + " " + fatherName;

    if (name === q || cno === q || idLow === q) return 1.0;
    if (name.indexOf(q) === 0) return 0.96;
    if (name.indexOf(q) > -1) return 0.91;
    if (cno && cno.indexOf(q) > -1) return 0.9;

    var qTokens = q.split(/\s+/).filter(Boolean);
    var mTokens = name.split(/\s+/).filter(Boolean);
    if (qTokens.length > 0 && qTokens.every(function (qt) { return haystack.indexOf(qt) > -1; })) {
      return 0.87;
    }

    // Typo-tolerant token scoring (>= 0.65 for live search suggestions)
    if (qTokens.length > 0 && mTokens.length > 0) {
      var sum = 0;
      for (var i = 0; i < qTokens.length; i++) {
        var qt = qTokens[i];
        var bestT = 0;
        for (var j = 0; j < mTokens.length; j++) {
          var mt = mTokens[j];
          if (mt === qt) { bestT = 1; break; }
          if (mt.indexOf(qt) === 0 && qt.length >= 2) {
            bestT = Math.max(bestT, 0.78 + 0.18 * (qt.length / mt.length));
          } else if (qt.length >= 3 && mt.length >= 3) {
            var d = damerauLev(qt, mt);
            var sim = 1 - d / Math.max(qt.length, mt.length);
            if (sim > bestT) bestT = sim;
          }
        }
        sum += bestT;
      }
      var avg = sum / qTokens.length;
      if (avg >= 0.62) return avg;
    }
    return 0;
  }

  function parseFlexibleDate(raw) {
    var s = String(raw || "").trim();
    if (!s) return null;
    // ISO YYYY-MM-DD (or ISO timestamp)
    var iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (iso) {
      var y = parseInt(iso[1], 10), m = parseInt(iso[2], 10), d = parseInt(iso[3], 10);
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return { year: y, month: m, day: d };
    }
    // DD/MM/YYYY or DD-MM-YYYY
    var dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmy) {
      var a = parseInt(dmy[1], 10), b = parseInt(dmy[2], 10), y2 = parseInt(dmy[3], 10);
      if (b >= 1 && b <= 12 && a >= 1 && a <= 31) return { year: y2, month: b, day: a };
      if (a >= 1 && a <= 12 && b >= 1 && b <= 31) return { year: y2, month: a, day: b };
    }
    // Natural date with month name (e.g. "26 Oct 1931" or "October 26, 1931")
    if (/[a-zA-Z]{3,}/.test(s) && /\d{1,2}/.test(s)) {
      var dt = new Date(s);
      if (!isNaN(dt.getTime())) {
        return { year: dt.getFullYear(), month: dt.getMonth() + 1, day: dt.getDate() };
      }
    }
    return null;
  }

  function daysUntilMonthDay(month, day) {
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var target = new Date(now.getFullYear(), month - 1, day);
    if (target < today) {
      target = new Date(now.getFullYear() + 1, month - 1, day);
    }
    return Math.round((target.getTime() - today.getTime()) / 86400000);
  }

  // ==========================================================================
  // INJECT SCOPED, REFINED STYLES (Emerald + Gold + Crisp Neutral Surfaces)
  // ==========================================================================
  function injectStyles() {
    if (document.getElementById("clanUxSuiteStyles")) return;
    var style = document.createElement("style");
    style.id = "clanUxSuiteStyles";
    style.textContent = [
      /* Quick Companion Strip (sits calmly under header in normal flow — zero mobile sticky bloat) */
      ".cux-strip { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; background:#f8faf8; border-bottom:1px solid #d9e5dc; padding:7px 18px; font-family:inherit; }",
      ".cux-strip-group { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }",
      ".cux-strip-label { font-size:0.72rem; font-weight:700; color:#4b6356; letter-spacing:0.01em; margin-right:4px; white-space:nowrap; }",
      ".cux-btn { display:inline-flex; align-items:center; gap:6px; padding:6px 12px; border-radius:7px; border:1px solid #cddcd1; background:#ffffff; color:#0f3a28; font-size:0.76rem; font-weight:700; cursor:pointer; white-space:nowrap; transition:background 0.16s ease, border-color 0.16s ease, transform 0.16s ease; min-height:32px; }",
      ".cux-btn:hover { background:#eef6f0; border-color:#8fb89d; }",
      ".cux-btn:focus-visible { outline:2px solid #0f3a28; outline-offset:2px; }",
      ".cux-btn-primary { background:#0f3a28; color:#ffffff; border-color:#0f3a28; }",
      ".cux-btn-primary:hover { background:#16523a; border-color:#16523a; }",
      ".cux-btn-gold { background:#fef9e7; color:#784f08; border-color:#e4c064; }",
      ".cux-btn-gold:hover { background:#fcf1c8; border-color:#c9982a; }",
      ".cux-meta-sep { color:#94a3b8; margin:0 4px; }",
      ".cux-num { font-variant-numeric:tabular-nums; }",

      /* Searchable Parent/Spouse Combobox */
      ".cux-combo { position:relative; width:100%; margin-bottom:2px; }",
      ".cux-combo-row { display:flex; align-items:center; gap:6px; position:relative; }",
      ".cux-combo-input { width:100%; padding:9px 62px 9px 11px; border:1px solid #cbd5d1; border-radius:8px; font-size:0.84rem; color:#0f291e; background:#ffffff; transition:border-color 0.15s ease, box-shadow 0.15s ease; }",
      ".cux-combo-input:focus { outline:none; border-color:#0f3a28; box-shadow:0 0 0 3px rgba(15,58,40,0.12); }",
      ".cux-combo-input:disabled { background:#f1f5f4; color:#64748b; cursor:not-allowed; }",
      ".cux-combo-clear { position:absolute; right:8px; top:50%; transform:translateY(-50%); background:#f1f5f4; border:1px solid #d5e0da; color:#475569; border-radius:6px; padding:2px 8px; font-size:0.72rem; font-weight:700; cursor:pointer; }",
      ".cux-combo-clear:hover { background:#fee2e2; color:#991b1b; border-color:#fca5a5; }",
      ".cux-combo-menu { display:none; position:absolute; left:0; right:0; top:calc(100% + 4px); max-height:240px; overflow-y:auto; background:#ffffff; border:1px solid #b9cfc0; border-radius:9px; box-shadow:0 10px 28px rgba(10,41,29,0.16); z-index:12000; padding:4px; }",
      ".cux-combo-menu.open { display:block; }",
      ".cux-combo-item { width:100%; text-align:left; background:transparent; border:none; border-radius:6px; padding:8px 10px; cursor:pointer; display:flex; flex-direction:column; gap:2px; transition:background 0.12s ease; }",
      ".cux-combo-item:hover, .cux-combo-item.active { background:#eef6f0; }",
      ".cux-combo-item.selected { background:#e2f2e7; }",
      ".cux-combo-item-name { font-size:0.82rem; font-weight:700; color:#0f291e; }",
      ".cux-combo-item-meta { font-size:0.71rem; color:#52695c; font-variant-numeric:tabular-nums; }",
      ".cux-combo-empty { padding:12px 10px; font-size:0.78rem; color:#64748b; text-align:center; }",
      ".cux-combo-selected-note { font-size:0.72rem; color:#335c46; margin-top:4px; display:flex; align-items:center; justify-content:space-between; gap:8px; }",

      /* Quick-Add Relative Bar in Member Detail Drawer */
      ".cux-quick-add-bar { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; padding-top:8px; border-top:1px solid rgba(255,255,255,0.12); align-items:center; }",
      ".cux-quick-add-btn { background:rgba(255,255,255,0.11); color:#f0fdf4; border:1px solid rgba(255,255,255,0.22); border-radius:6px; padding:5px 10px; font-size:0.72rem; font-weight:700; cursor:pointer; white-space:nowrap; transition:background 0.15s ease; }",
      ".cux-quick-add-btn:hover { background:rgba(233,191,82,0.24); border-color:#e9bf52; color:#ffffff; }",

      /* Unified Modal Shell */
      ".cux-modal-backdrop { position:fixed !important; inset:0 !important; background:rgba(7,28,19,0.56); backdrop-filter:blur(3px); z-index:2147483647 !important; display:flex !important; align-items:center; justify-content:center; padding:16px; }",
      ".cux-modal { width:min(780px, 100%); max-height:min(86vh, 820px); background:#ffffff; border:1px solid #d4e2d8; border-radius:14px; box-shadow:0 22px 54px rgba(4,24,16,0.28); display:flex; flex-direction:column; overflow:hidden; color:#102a1f; }",
      ".cux-modal-head { display:flex; align-items:flex-start; justify-content:space-between; gap:16px; padding:18px 22px 14px; border-bottom:1px solid #e3ece5; background:#f8fbf9; }",
      ".cux-modal-title { margin:0; font-size:1.08rem; font-weight:800; color:#0b2f20; letter-spacing:-0.01em; }",
      ".cux-modal-sub { margin:3px 0 0; font-size:0.78rem; color:#4f685b; }",
      ".cux-modal-close { background:#ffffff; border:1px solid #cddcd1; color:#334155; border-radius:8px; padding:6px 12px; font-size:0.76rem; font-weight:700; cursor:pointer; white-space:nowrap; }",
      ".cux-modal-close:hover { background:#fef2f2; border-color:#fca5a5; color:#991b1b; }",
      ".cux-modal-body { padding:18px 22px 22px; overflow-y:auto; flex:1; }",
      ".cux-tabs { display:inline-flex; gap:4px; padding:4px; background:#edf3ef; border-radius:9px; margin-bottom:16px; }",
      ".cux-tab { border:none; background:transparent; color:#3e584b; padding:7px 14px; border-radius:6px; font-size:0.78rem; font-weight:700; cursor:pointer; white-space:nowrap; transition:background 0.15s ease, color 0.15s ease; }",
      ".cux-tab.active { background:#ffffff; color:#0b2f20; box-shadow:0 1px 3px rgba(0,0,0,0.08); }",

      /* Lists, Tables, Grids */
      ".cux-grid-2 { display:grid; grid-template-columns:repeat(auto-fit, minmax(250px, 1fr)); gap:14px; }",
      ".cux-list { display:flex; flex-direction:column; border-top:1px solid #e5ede7; }",
      ".cux-row { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:11px 4px; border-bottom:1px solid #e5ede7; flex-wrap:wrap; }",
      ".cux-row-main { min-width:0; flex:1; }",
      ".cux-row-title { font-size:0.86rem; font-weight:700; color:#0f291e; }",
      ".cux-row-meta { font-size:0.75rem; color:#52695c; margin-top:2px; font-variant-numeric:tabular-nums; }",
      ".cux-row-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }",
      ".cux-empty { padding:28px 18px; text-align:center; color:#52695c; font-size:0.84rem; background:#f8fbf9; border:1px dashed #cbd8ce; border-radius:10px; }",

      /* Kinship Chain */
      ".cux-kin-result { margin-top:16px; padding-top:16px; border-top:1px solid #e3ece5; }",
      ".cux-kin-headline { font-size:1.12rem; font-weight:800; color:#0b2f20; margin:0 0 4px; }",
      ".cux-kin-summary { font-size:0.82rem; color:#475569; margin:0 0 14px; line-height:1.5; }",
      ".cux-kin-chain { display:flex; flex-direction:column; gap:0; border:1px solid #dbe7de; border-radius:10px; overflow:hidden; }",
      ".cux-kin-step { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 14px; background:#ffffff; border-bottom:1px solid #e8f0ea; }",
      ".cux-kin-step:last-child { border-bottom:none; }",
      ".cux-kin-step.is-lca { background:#f5faf6; }",
      ".cux-kin-edge { font-size:0.73rem; font-weight:700; color:#0f5132; background:#f1f7f3; padding:5px 14px; border-bottom:1px solid #e8f0ea; }",

      /* Admin Hub Sections */
      ".cux-hub-section { margin-bottom:20px; }",
      ".cux-hub-section:last-child { margin-bottom:0; }",
      ".cux-hub-heading { font-size:0.78rem; font-weight:800; color:#335443; margin:0 0 8px; padding-bottom:6px; border-bottom:1px solid #e2ece5; }",
      ".cux-hub-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(210px, 1fr)); gap:8px; }",
      ".cux-hub-tile { text-align:left; background:#ffffff; border:1px solid #d5e2d9; border-radius:9px; padding:11px 13px; cursor:pointer; display:flex; flex-direction:column; gap:3px; transition:background 0.14s ease, border-color 0.14s ease; }",
      ".cux-hub-tile:hover { background:#f2f8f4; border-color:#8cb89b; }",
      ".cux-hub-tile-title { font-size:0.82rem; font-weight:800; color:#0f291e; }",
      ".cux-hub-tile-desc { font-size:0.72rem; color:#576f62; line-height:1.35; }",

      /* Parent Picker Popover & Mobile Performance/Ergonomics */
      "@media (max-width: 1024px) { .cux-modal-backdrop { -webkit-backdrop-filter:none !important; backdrop-filter:none !important; background:rgba(7,28,19,0.72) !important; } }",
      "@media (max-width: 768px) { .cux-strip { padding:6px 10px; gap:6px; flex-wrap:nowrap; overflow-x:auto; -webkit-overflow-scrolling:touch; scrollbar-width:none; } .cux-strip::-webkit-scrollbar { display:none; } .cux-strip-group { flex-wrap:nowrap; flex-shrink:0; } .cux-strip-label { display:none; } .cux-btn { min-height:36px; padding:6px 10px; font-size:0.74rem; } }",
      "@media (max-width: 640px) { .cux-modal-backdrop { padding:0 !important; align-items:flex-end !important; } .cux-modal { width:100% !important; max-height:92dvh !important; border-radius:16px 16px 0 0 !important; padding-bottom:env(safe-area-inset-bottom, 0px); } .cux-modal-head, .cux-modal-body { padding:14px 16px; } .cux-modal-close { min-height:38px; padding:6px 12px; } }"
    ].join("\n");
    document.head.appendChild(style);
  }

  // ==========================================================================
  // MODAL HELPER (Esc to close, backdrop click to close, zero body lock bugs)
  // ==========================================================================
  var _cuxKeyHandler = null;
  var _cuxFsHandler = null;

  function getCuxModalHost() {
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement ||
      document.body
    );
  }

  function syncCuxModalMount() {
    var existing = document.getElementById("cuxModalBackdrop");
    if (!existing) return;
    var host = getCuxModalHost();
    if (host && existing.parentNode !== host) {
      host.appendChild(existing);
    }
  }

  function closeCuxModal() {
    if (_cuxKeyHandler) {
      document.removeEventListener("keydown", _cuxKeyHandler);
      _cuxKeyHandler = null;
    }
    if (_cuxFsHandler) {
      document.removeEventListener("fullscreenchange", _cuxFsHandler);
      document.removeEventListener("webkitfullscreenchange", _cuxFsHandler);
      _cuxFsHandler = null;
    }
    var existing = document.getElementById("cuxModalBackdrop");
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }
  window.closeClanUxModal = closeCuxModal;

  function openCuxModal(title, subtitle, bodyHtml, onReady) {
    closeCuxModal();
    if (typeof window.closeClanHeritageModal === "function") {
      try { window.closeClanHeritageModal(); } catch (_e) {}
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

    var backdrop = document.createElement("div");
    backdrop.id = "cuxModalBackdrop";
    backdrop.className = "cux-modal-backdrop";
    backdrop.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.innerHTML =
      '<div class="cux-modal">' +
        '<div class="cux-modal-head">' +
          '<div>' +
            '<h2 class="cux-modal-title">' + esc(title) + '</h2>' +
            (subtitle ? '<p class="cux-modal-sub">' + esc(subtitle) + '</p>' : '') +
          '</div>' +
          '<button type="button" class="cux-modal-close" id="cuxModalCloseBtn">Close</button>' +
        '</div>' +
        '<div class="cux-modal-body" id="cuxModalBody">' + bodyHtml + '</div>' +
      '</div>';

    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) closeCuxModal();
    });
    getCuxModalHost().appendChild(backdrop);

    var closeBtn = document.getElementById("cuxModalCloseBtn");
    if (closeBtn) closeBtn.onclick = closeCuxModal;

    _cuxKeyHandler = function (e) {
      if (e.key === "Escape") {
        closeCuxModal();
      }
    };
    document.addEventListener("keydown", _cuxKeyHandler);

    _cuxFsHandler = function () {
      syncCuxModalMount();
    };
    document.addEventListener("fullscreenchange", _cuxFsHandler);
    document.addEventListener("webkitfullscreenchange", _cuxFsHandler);

    if (typeof onReady === "function") {
      onReady(document.getElementById("cuxModalBody"));
    }
  }

  // ==========================================================================
  // 1. SEARCHABLE FATHER / MOTHER / SPOUSE COMBOBOXES (NON-DESTRUCTIVE)
  // ==========================================================================
  var COMBO_CONFIG = [
    { selectId: "fatherId", placeholder: "Search Father by name, parent, or Clan No...", role: "father" },
    { selectId: "motherId", placeholder: "Search Mother by name, parent, or Clan No...", role: "mother" },
    { selectId: "spouseId", placeholder: "Search Spouse by name, parent, or Clan No...", role: "spouse" }
  ];

  function createMemberCombobox(cfg) {
    var selectEl = document.getElementById(cfg.selectId);
    if (!selectEl || !selectEl.parentNode) return;
    if (document.getElementById("cuxCombo_" + cfg.selectId)) {
      syncComboboxFromSelect(cfg.selectId);
      return;
    }

    var wrap = document.createElement("div");
    wrap.id = "cuxCombo_" + cfg.selectId;
    wrap.className = "cux-combo";
    wrap.innerHTML =
      '<div class="cux-combo-row">' +
        '<input type="text" class="cux-combo-input" id="cuxComboInput_' + cfg.selectId + '" autocomplete="off" placeholder="' + esc(cfg.placeholder) + '" aria-label="' + esc(cfg.placeholder) + '">' +
        '<button type="button" class="cux-combo-clear" id="cuxComboClear_' + cfg.selectId + '" title="Clear selection" style="display:none;">Clear</button>' +
      '</div>' +
      '<div class="cux-combo-menu" id="cuxComboMenu_' + cfg.selectId + '" role="listbox"></div>' +
      '<div class="cux-combo-selected-note" id="cuxComboNote_' + cfg.selectId + '"></div>';

    // Hide native select visually while keeping it 100% active in DOM for form save & live Sheet sync
    selectEl.style.display = "none";
    selectEl.parentNode.insertBefore(wrap, selectEl);

    var inputEl = document.getElementById("cuxComboInput_" + cfg.selectId);
    var clearBtn = document.getElementById("cuxComboClear_" + cfg.selectId);
    var menuEl = document.getElementById("cuxComboMenu_" + cfg.selectId);
    var activeIdx = -1;
    var currentMatches = [];

    function getSelfId() {
      var rid = document.getElementById("recordId");
      return rid ? String(rid.value || "").trim() : "";
    }

    function renderDropdown(query) {
      var list = getActiveRecords();
      var selfId = getSelfId();
      var byId = new Map();
      list.forEach(function (m) { byId.set(recId(m), m); });

      var scored = [];
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        var mid = recId(m);
        if (!mid || (selfId && mid === selfId)) continue;
        var s = fuzzyScoreQuery(query, m, byId);
        if (s > 0) {
          // Gentle role sex preference (never hides valid records, just ranks likely sex higher)
          var sexLow = String(m.sex || "").toLowerCase();
          var roleBoost = 0;
          if (cfg.role === "father" && sexLow === "male") roleBoost = 0.04;
          else if (cfg.role === "mother" && sexLow === "female") roleBoost = 0.04;
          scored.push({ member: m, score: s + roleBoost });
        }
      }
      scored.sort(function (a, b) {
        if (Math.abs(b.score - a.score) > 0.005) return b.score - a.score;
        return memberName(a.member).localeCompare(memberName(b.member));
      });

      currentMatches = scored.slice(0, 40).map(function (x) { return x.member; });
      activeIdx = currentMatches.length > 0 ? 0 : -1;

      if (currentMatches.length === 0) {
        menuEl.innerHTML = '<div class="cux-combo-empty">No matching clan members found for "' + esc(query) + '".</div>';
      } else {
        var curVal = String(selectEl.value || "").trim();
        var html = "";
        for (var k = 0; k < currentMatches.length; k++) {
          var cm = currentMatches[k];
          var cid = recId(cm);
          var fRec = cm.fatherId ? byId.get(String(cm.fatherId)) : null;
          var metaParts = [];
          if (memberClanNo(cm)) metaParts.push(memberClanNo(cm));
          if (memberBranch(cm)) metaParts.push(memberBranch(cm));
          if (fRec) metaParts.push("Father: " + memberName(fRec));
          if (cm.dob) metaParts.push("b. " + String(cm.dob).slice(0, 4));
          html +=
            '<button type="button" class="cux-combo-item' + (cid === curVal ? ' selected' : '') + (k === activeIdx ? ' active' : '') + '" data-cux-idx="' + k + '" data-cux-id="' + esc(cid) + '" role="option">' +
              '<span class="cux-combo-item-name">' + esc(memberName(cm)) + '</span>' +
              '<span class="cux-combo-item-meta">' + esc(metaParts.join(" · ") || "Clan Member") + '</span>' +
            '</button>';
        }
        menuEl.innerHTML = html;
      }
      menuEl.classList.add("open");
    }

    function selectValue(memberId) {
      var val = String(memberId || "").trim();
      // Ensure option exists on underlying select
      if (val) {
        var hasOpt = false;
        for (var oi = 0; oi < selectEl.options.length; oi++) {
          if (selectEl.options[oi].value === val) { hasOpt = true; break; }
        }
        if (!hasOpt) {
          var hit = findById(val);
          var opt = document.createElement("option");
          opt.value = val;
          opt.textContent = hit ? memberName(hit) : val;
          selectEl.appendChild(opt);
        }
      }
      selectEl.value = val;
      selectEl.dispatchEvent(new Event("change", { bubbles: true }));
      if (typeof window.handleProfileParentOrSpouseChange === "function") {
        try { window.handleProfileParentOrSpouseChange(); } catch (e) {}
      }
      menuEl.classList.remove("open");
      syncComboboxFromSelect(cfg.selectId);
    }

    inputEl.addEventListener("focus", function () {
      if (inputEl.disabled) return;
      renderDropdown(inputEl.dataset.isBoundLabel === "1" ? "" : inputEl.value);
    });
    inputEl.addEventListener("input", function () {
      inputEl.dataset.isBoundLabel = "0";
      renderDropdown(inputEl.value);
    });
    inputEl.addEventListener("keydown", function (e) {
      if (!menuEl.classList.contains("open")) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          renderDropdown("");
        }
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (currentMatches.length > 0) {
          activeIdx = (activeIdx + 1) % currentMatches.length;
          highlightMenuIdx(menuEl, activeIdx);
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (currentMatches.length > 0) {
          activeIdx = (activeIdx - 1 + currentMatches.length) % currentMatches.length;
          highlightMenuIdx(menuEl, activeIdx);
        }
      } else if (e.key === "Enter") {
        if (activeIdx >= 0 && currentMatches[activeIdx]) {
          e.preventDefault();
          selectValue(recId(currentMatches[activeIdx]));
        }
      } else if (e.key === "Escape") {
        menuEl.classList.remove("open");
        syncComboboxFromSelect(cfg.selectId);
      }
    });

    menuEl.addEventListener("mousedown", function (e) {
      var btn = e.target.closest ? e.target.closest(".cux-combo-item") : null;
      if (!btn) return;
      e.preventDefault();
      selectValue(btn.getAttribute("data-cux-id") || "");
    });

    clearBtn.addEventListener("click", function () {
      if (inputEl.disabled) return;
      selectValue("");
    });

    document.addEventListener("click", function (e) {
      if (!wrap.contains(e.target)) {
        if (menuEl.classList.contains("open")) {
          menuEl.classList.remove("open");
          syncComboboxFromSelect(cfg.selectId);
        }
      }
    });

    selectEl.addEventListener("change", function () {
      syncComboboxFromSelect(cfg.selectId);
    });

    syncComboboxFromSelect(cfg.selectId);
  }

  function highlightMenuIdx(menuEl, idx) {
    var items = menuEl.querySelectorAll(".cux-combo-item");
    for (var i = 0; i < items.length; i++) {
      if (i === idx) {
        items[i].classList.add("active");
        try { items[i].scrollIntoView({ block: "nearest" }); } catch (e) {}
      } else {
        items[i].classList.remove("active");
      }
    }
  }

  function syncComboboxFromSelect(selectId) {
    var selectEl = document.getElementById(selectId);
    var inputEl = document.getElementById("cuxComboInput_" + selectId);
    var clearBtn = document.getElementById("cuxComboClear_" + selectId);
    var noteEl = document.getElementById("cuxComboNote_" + selectId);
    if (!selectEl || !inputEl) return;

    var isDisabled = Boolean(selectEl.disabled);
    inputEl.disabled = isDisabled;

    var val = String(selectEl.value || "").trim();
    if (!val) {
      inputEl.value = "";
      inputEl.dataset.isBoundLabel = "0";
      if (clearBtn) clearBtn.style.display = "none";
      if (noteEl) noteEl.textContent = "";
      return;
    }
    var rec = findById(val);
    var labelText = rec ? memberName(rec) : (selectEl.options[selectEl.selectedIndex] ? selectEl.options[selectEl.selectedIndex].textContent : val);
    inputEl.value = labelText;
    inputEl.dataset.isBoundLabel = "1";
    if (clearBtn) clearBtn.style.display = isDisabled ? "none" : "inline-block";
    if (noteEl) {
      if (rec) {
        var f = rec.fatherId ? findById(rec.fatherId) : null;
        var parts = [memberClanNo(rec), memberBranch(rec), f ? "Father: " + memberName(f) : ""].filter(Boolean);
        noteEl.textContent = parts.join(" · ");
      } else {
        noteEl.textContent = "Unlinked reference: " + val;
      }
    }
  }

  function syncAllComboboxes() {
    COMBO_CONFIG.forEach(function (cfg) {
      createMemberCombobox(cfg);
      syncComboboxFromSelect(cfg.selectId);
    });
  }

  // ==========================================================================
  // 2. ONE-CLICK QUICK-ADD RELATIVE (CHILD / SPOUSE / SIBLING / PARENT)
  // ==========================================================================
  function prefillSelectValue(selectId, val) {
    var sel = document.getElementById(selectId);
    if (!sel || !val) return;
    var hasOpt = false;
    for (var i = 0; i < sel.options.length; i++) {
      if (sel.options[i].value === val) { hasOpt = true; break; }
    }
    if (!hasOpt) {
      var hit = findById(val);
      var opt = document.createElement("option");
      opt.value = val;
      opt.textContent = hit ? memberName(hit) : val;
      sel.appendChild(opt);
    }
    sel.value = val;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    syncComboboxFromSelect(selectId);
  }

  function prefillField(id, val) {
    var el = document.getElementById(id);
    if (el && val !== undefined && val !== null && String(val).trim() !== "") {
      el.value = String(val);
    }
  }

  window.cuxQuickAddRelative = function (anchorMemberId, relType) {
    if (!canEditMembers()) {
      toast("Administrator or Editor permissions are required to add clan members.", "error");
      return;
    }
    var anchor = findById(anchorMemberId);
    if (!anchor) return;
    if (typeof window.closeMemberDetailDrawer === "function") window.closeMemberDetailDrawer(true);
    if (typeof window.openProfile !== "function") return;

    if (relType === "parent") {
      openCuxModal(
        "Add Parent for " + memberName(anchor),
        "Choose whether you are adding a Father or Mother. After saving the new parent, we will remind you or link automatically.",
        '<div class="cux-grid-2">' +
          '<button type="button" class="cux-hub-tile" id="cuxAddFatherBtn">' +
            '<span class="cux-hub-tile-title">Add Father</span>' +
            '<span class="cux-hub-tile-desc">Pre-fills Male gender, ' + esc(anchor.lastName || "clan") + ' surname, and ' + esc(memberBranch(anchor) || "branch") + '.</span>' +
          '</button>' +
          '<button type="button" class="cux-hub-tile" id="cuxAddMotherBtn">' +
            '<span class="cux-hub-tile-title">Add Mother</span>' +
            '<span class="cux-hub-tile-desc">Pre-fills Female gender and ' + esc(memberBranch(anchor) || "branch") + '.</span>' +
          '</button>' +
        '</div>',
        function () {
          var fBtn = document.getElementById("cuxAddFatherBtn");
          var mBtn = document.getElementById("cuxAddMotherBtn");
          if (fBtn) fBtn.onclick = function () { closeCuxModal(); openQuickParentForm(anchor, "father"); };
          if (mBtn) mBtn.onclick = function () { closeCuxModal(); openQuickParentForm(anchor, "mother"); };
        }
      );
      return;
    }

    window.openProfile(null);
    setTimeout(function () {
      prefillField("branchType", anchor.branchType || "");
      if (relType === "child") {
        prefillField("lastName", anchor.lastName || "");
        if (String(anchor.sex || "").toLowerCase() === "female") {
          prefillSelectValue("motherId", recId(anchor));
          if (anchor.spouseId) prefillSelectValue("fatherId", anchor.spouseId);
        } else {
          prefillSelectValue("fatherId", recId(anchor));
          if (anchor.spouseId) prefillSelectValue("motherId", anchor.spouseId);
        }
        toast("Pre-filled parent & surname from " + memberName(anchor) + ".", "success");
      } else if (relType === "spouse") {
        prefillSelectValue("spouseId", recId(anchor));
        prefillField("maritalStatus", "Married");
        var anchorSex = String(anchor.sex || "").toLowerCase();
        if (anchorSex === "male") prefillField("sex", "Female");
        else if (anchorSex === "female") prefillField("sex", "Male");
        toast("Pre-filled spouse link to " + memberName(anchor) + ".", "success");
      } else if (relType === "sibling") {
        prefillField("lastName", anchor.lastName || "");
        if (anchor.fatherId) prefillSelectValue("fatherId", anchor.fatherId);
        if (anchor.motherId) prefillSelectValue("motherId", anchor.motherId);
        if (window._profileSelectedSiblingIds instanceof Set) {
          window._profileSelectedSiblingIds.add(recId(anchor));
          if (typeof window.renderProfileSiblingPicker === "function") window.renderProfileSiblingPicker();
        }
        toast("Pre-filled parents & sibling link from " + memberName(anchor) + ".", "success");
      }
      syncAllComboboxes();
      var fnEl = document.getElementById("firstName");
      if (fnEl) fnEl.focus();
    }, 60);
  };

  function openQuickParentForm(childRec, parentRole) {
    window.openProfile(null);
    setTimeout(function () {
      prefillField("branchType", childRec.branchType || "");
      if (parentRole === "father") {
        prefillField("sex", "Male");
        prefillField("lastName", childRec.lastName || "");
        if (childRec.middleName) prefillField("firstName", childRec.middleName);
        if (childRec.motherId) prefillSelectValue("spouseId", childRec.motherId);
      } else {
        prefillField("sex", "Female");
        if (childRec.fatherId) prefillSelectValue("spouseId", childRec.fatherId);
      }
      syncAllComboboxes();
      toast("Adding " + parentRole + " for " + memberName(childRec) + ". After saving, link them on " + memberName(childRec) + "'s profile.", "info");
    }, 60);
  }

  function enhanceOpenMemberDrawer(overlay) {
    if (!overlay || overlay.dataset.cuxEnhanced === "1") return;
    overlay.dataset.cuxEnhanced = "1";
    var memberId = String(overlay.dataset.memberId || window._openMemberDetailId || "").trim();
    if (!memberId) return;

    // Locate the fast-action shortcut container inside the drawer banner
    var panel = overlay.querySelector(".member-drawer-panel");
    if (!panel) return;
    var headerBanner = panel.firstElementChild;
    if (!headerBanner) return;

    var bar = document.createElement("div");
    bar.className = "cux-quick-add-bar";

    if (canEditMembers()) {
      var safeId = memberId.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      bar.innerHTML =
        '<button type="button" class="cux-quick-add-btn" onclick="event.stopPropagation(); cuxQuickAddRelative(\'' + safeId + '\', \'spouse\')">+ Add Spouse</button>' +
        '<button type="button" class="cux-quick-add-btn" onclick="event.stopPropagation(); cuxQuickAddRelative(\'' + safeId + '\', \'sibling\')">+ Add Sibling</button>' +
        '<button type="button" class="cux-quick-add-btn" onclick="event.stopPropagation(); cuxQuickAddRelative(\'' + safeId + '\', \'parent\')">+ Add Parent</button>' +
        '<button type="button" class="cux-quick-add-btn" onclick="event.stopPropagation(); closeMemberDetailDrawer(true); openClanKinshipExplorer(\'' + safeId + '\')">How Related?</button>';
    } else {
      var safeViewerId = memberId.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      bar.innerHTML =
        '<button type="button" class="cux-quick-add-btn" onclick="event.stopPropagation(); closeMemberDetailDrawer(true); openClanKinshipExplorer(\'' + safeViewerId + '\')">How Are We Related?</button>';
    }
    headerBanner.appendChild(bar);
  }

  // ==========================================================================
  // 3. "HOW ARE WE RELATED?" VISUAL KINSHIP PATH FINDER (BFS GRAPH ENGINE)
  // ==========================================================================
  function buildKinshipGraph(list) {
    var byId = new Map();
    var adj = new Map();
    function addEdge(from, to, type) {
      if (!from || !to || from === to) return;
      if (!adj.has(from)) adj.set(from, []);
      var arr = adj.get(from);
      for (var i = 0; i < arr.length; i++) {
        if (arr[i].to === to && arr[i].type === type) return;
      }
      arr.push({ to: to, type: type });
    }

    list.forEach(function (m) {
      var id = recId(m);
      if (!id) return;
      byId.set(id, m);
    });

    list.forEach(function (m) {
      var id = recId(m);
      if (!id) return;
      if (m.fatherId && byId.has(String(m.fatherId))) {
        addEdge(id, String(m.fatherId), "parent");
        addEdge(String(m.fatherId), id, "child");
      }
      if (m.motherId && byId.has(String(m.motherId))) {
        addEdge(id, String(m.motherId), "parent");
        addEdge(String(m.motherId), id, "child");
      }
      if (m.spouseId && byId.has(String(m.spouseId))) {
        addEdge(id, String(m.spouseId), "spouse");
        addEdge(String(m.spouseId), id, "spouse");
      }
      if (Array.isArray(m.siblingIds)) {
        m.siblingIds.forEach(function (sid) {
          var cleanSid = String(sid || "").trim();
          if (cleanSid && byId.has(cleanSid)) {
            addEdge(id, cleanSid, "sibling");
            addEdge(cleanSid, id, "sibling");
          }
        });
      }
    });
    return { byId: byId, adj: adj };
  }

  function findShortestKinshipPath(idA, idB, graph) {
    if (!idA || !idB) return null;
    if (idA === idB) return { nodes: [idA], edges: [] };
    var queue = [{ id: idA, nodes: [idA], edges: [] }];
    var visited = new Set([idA]);

    while (queue.length > 0) {
      var cur = queue.shift();
      var neighbors = graph.adj.get(cur.id) || [];
      for (var i = 0; i < neighbors.length; i++) {
        var nb = neighbors[i];
        if (visited.has(nb.to)) continue;
        var nextNodes = cur.nodes.concat([nb.to]);
        var nextEdges = cur.edges.concat([nb.type]);
        if (nb.to === idB) {
          return { nodes: nextNodes, edges: nextEdges };
        }
        visited.add(nb.to);
        if (nextNodes.length <= 16) {
          queue.push({ id: nb.to, nodes: nextNodes, edges: nextEdges });
        }
      }
    }
    return null;
  }

  function ordinalWord(n) {
    if (n === 1) return "1st";
    if (n === 2) return "2nd";
    if (n === 3) return "3rd";
    return n + "th";
  }

  function describeKinshipRelation(path, byId) {
    if (!path || path.edges.length === 0) {
      return { title: "Same Person", summary: "You selected the same clan member on both sides.", lcaIdx: 0 };
    }
    var edges = path.edges;
    var target = byId.get(path.nodes[path.nodes.length - 1]);
    var source = byId.get(path.nodes[0]);
    var tSex = String((target && target.sex) || "").toLowerCase();
    var isMale = tSex === "male";
    var isFemale = tSex === "female";

    // Direct 1-step relationships
    if (edges.length === 1) {
      if (edges[0] === "parent") return { title: isFemale ? "Mother" : (isMale ? "Father" : "Parent"), summary: memberName(target) + " is the " + (isFemale ? "mother" : (isMale ? "father" : "parent")) + " of " + memberName(source) + ".", lcaIdx: 1 };
      if (edges[0] === "child") return { title: isFemale ? "Daughter" : (isMale ? "Son" : "Child"), summary: memberName(target) + " is the " + (isFemale ? "daughter" : (isMale ? "son" : "child")) + " of " + memberName(source) + ".", lcaIdx: 0 };
      if (edges[0] === "spouse") return { title: isFemale ? "Wife" : (isMale ? "Husband" : "Spouse"), summary: memberName(target) + " and " + memberName(source) + " are spouses.", lcaIdx: -1 };
      if (edges[0] === "sibling") return { title: isFemale ? "Sister" : (isMale ? "Brother" : "Sibling"), summary: memberName(target) + " is a " + (isFemale ? "sister" : (isMale ? "brother" : "sibling")) + " of " + memberName(source) + ".", lcaIdx: -1 };
    }

    // Pure bloodline (up* then optional sibling then down*)
    var idx = 0, up = 0, sib = 0, down = 0;
    while (idx < edges.length && edges[idx] === "parent") { up++; idx++; }
    if (idx < edges.length && edges[idx] === "sibling") { sib = 1; idx++; }
    while (idx < edges.length && edges[idx] === "child") { down++; idx++; }

    if (idx === edges.length) {
      var lcaIdx = sib === 0 ? up : -1;
      if (sib === 1) { up += 1; down += 1; }

      if (up > 0 && down === 0) {
        var prefix = up === 2 ? "Grand" : (up === 3 ? "Great-Grand" : (up - 2) + "x Great-Grand");
        var base = isFemale ? "mother" : (isMale ? "father" : "parent");
        return { title: prefix + base, summary: memberName(target) + " is " + up + " generation" + (up > 1 ? "s" : "") + " above " + memberName(source) + ".", lcaIdx: lcaIdx };
      }
      if (up === 0 && down > 0) {
        var dPrefix = down === 2 ? "Grand" : (down === 3 ? "Great-Grand" : (down - 2) + "x Great-Grand");
        var dBase = isFemale ? "daughter" : (isMale ? "son" : "child");
        return { title: dPrefix + dBase, summary: memberName(target) + " is " + down + " generation" + (down > 1 ? "s" : "") + " below " + memberName(source) + ".", lcaIdx: lcaIdx };
      }
      if (up === 1 && down === 1) {
        return { title: isFemale ? "Sister" : (isMale ? "Brother" : "Sibling"), summary: memberName(target) + " and " + memberName(source) + " share a parent.", lcaIdx: lcaIdx };
      }
      if (up >= 2 && down === 1) {
        var uPrefix = up === 2 ? "" : (up === 3 ? "Great-" : (up - 2) + "x Great-");
        var uBase = isFemale ? "Aunt" : (isMale ? "Uncle" : "Aunt / Uncle");
        return { title: uPrefix + uBase, summary: memberName(target) + " is the " + (uPrefix + uBase).toLowerCase() + " of " + memberName(source) + ".", lcaIdx: lcaIdx };
      }
      if (up === 1 && down >= 2) {
        var nPrefix = down === 2 ? "" : (down === 3 ? "Grand-" : (down - 2) + "x Great-");
        var nBase = isFemale ? "Niece" : (isMale ? "Nephew" : "Niece / Nephew");
        return { title: nPrefix + nBase, summary: memberName(target) + " is the " + (nPrefix + nBase).toLowerCase() + " of " + memberName(source) + ".", lcaIdx: lcaIdx };
      }
      if (up >= 2 && down >= 2) {
        var degree = Math.min(up, down) - 1;
        var removed = Math.abs(up - down);
        var cTitle = ordinalWord(degree) + " Cousin" + (removed > 0 ? " (" + removed + "x Removed)" : "");
        return { title: cTitle, summary: memberName(target) + " and " + memberName(source) + " are " + cTitle.toLowerCase() + ".", lcaIdx: lcaIdx };
      }
    }

    // Marriage / In-law paths
    if (edges.length === 2) {
      if (edges[0] === "spouse" && edges[1] === "parent") return { title: isFemale ? "Mother-in-Law" : (isMale ? "Father-in-Law" : "Parent-in-Law"), summary: memberName(target) + " is the parent of " + memberName(source) + "'s spouse.", lcaIdx: -1 };
      if (edges[0] === "child" && edges[1] === "spouse") return { title: isFemale ? "Daughter-in-Law" : (isMale ? "Son-in-Law" : "Child-in-Law"), summary: memberName(target) + " is married to " + memberName(source) + "'s child.", lcaIdx: -1 };
      if ((edges[0] === "sibling" && edges[1] === "spouse") || (edges[0] === "spouse" && edges[1] === "sibling")) {
        return { title: isFemale ? "Sister-in-Law" : (isMale ? "Brother-in-Law" : "Sibling-in-Law"), summary: memberName(target) + " is connected to " + memberName(source) + " by marriage.", lcaIdx: -1 };
      }
    }
    return {
      title: "Extended Clan Relative (" + edges.length + " steps)",
      summary: memberName(target) + " and " + memberName(source) + " are connected through " + edges.length + " documented family links.",
      lcaIdx: -1
    };
  }

  function edgeLabel(type, fromRec, toRec) {
    var toSex = String((toRec && toRec.sex) || "").toLowerCase();
    if (type === "parent") return "Child of  →  " + (toSex === "female" ? "Mother" : (toSex === "male" ? "Father" : "Parent"));
    if (type === "child") return "Parent of  →  " + (toSex === "female" ? "Daughter" : (toSex === "male" ? "Son" : "Child"));
    if (type === "spouse") return "Married to  →  Spouse";
    if (type === "sibling") return "Sibling of  →  " + (toSex === "female" ? "Sister" : (toSex === "male" ? "Brother" : "Sibling"));
    return "Related to";
  }

  window.openClanKinshipExplorer = function (preselectIdA, preselectIdB) {
    var list = getActiveRecords();
    var byId = new Map();
    list.forEach(function (m) { byId.set(recId(m), m); });

    var defaultA = preselectIdA || (list[0] ? recId(list[0]) : "");
    var defaultB = preselectIdB || (list[1] ? recId(list[1]) : "");

    openCuxModal(
      "How Are We Related?",
      "Select any two clan members to trace their exact genealogical relationship and common ancestor.",
      '<div class="cux-grid-2">' +
        '<div>' +
          '<label style="display:block;font-size:0.75rem;font-weight:700;color:#335443;margin-bottom:5px;">Person A</label>' +
          '<div class="cux-combo" id="cuxKinWrapA">' +
            '<input type="text" class="cux-combo-input" id="cuxKinInputA" placeholder="Type a member name..." autocomplete="off">' +
            '<div class="cux-combo-menu" id="cuxKinMenuA"></div>' +
          '</div>' +
        '</div>' +
        '<div>' +
          '<label style="display:block;font-size:0.75rem;font-weight:700;color:#335443;margin-bottom:5px;">Person B</label>' +
          '<div class="cux-combo" id="cuxKinWrapB">' +
            '<input type="text" class="cux-combo-input" id="cuxKinInputB" placeholder="Type a member name..." autocomplete="off">' +
            '<div class="cux-combo-menu" id="cuxKinMenuB"></div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:12px;flex-wrap:wrap;">' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;" id="cuxKinPresets"></div>' +
        '<button type="button" class="cux-btn" id="cuxKinSwapBtn">Swap A &amp; B</button>' +
      '</div>' +
      '<div class="cux-kin-result" id="cuxKinResult"></div>',
      function () {
        var selA = defaultA;
        var selB = defaultB;
        var graph = buildKinshipGraph(list);

        function bindKinPicker(slot, initialId, onPick) {
          var inp = document.getElementById("cuxKinInput" + slot);
          var menu = document.getElementById("cuxKinMenu" + slot);
          var wrap = document.getElementById("cuxKinWrap" + slot);
          var initRec = initialId ? byId.get(initialId) : null;
          if (initRec) inp.value = memberName(initRec);

          function showMenu(q) {
            var hits = [];
            for (var i = 0; i < list.length; i++) {
              var s = fuzzyScoreQuery(q, list[i], byId);
              if (s > 0) hits.push({ m: list[i], s: s });
            }
            hits.sort(function (a, b) { return b.s - a.s || memberName(a.m).localeCompare(memberName(b.m)); });
            var top = hits.slice(0, 30);
            if (!top.length) {
              menu.innerHTML = '<div class="cux-combo-empty">No member found.</div>';
            } else {
              menu.innerHTML = top.map(function (item) {
                var id = recId(item.m);
                var f = item.m.fatherId ? byId.get(String(item.m.fatherId)) : null;
                var meta = [memberClanNo(item.m), memberBranch(item.m), f ? "Father: " + memberName(f) : ""].filter(Boolean).join(" · ");
                return '<button type="button" class="cux-combo-item" data-id="' + esc(id) + '">' +
                  '<span class="cux-combo-item-name">' + esc(memberName(item.m)) + '</span>' +
                  '<span class="cux-combo-item-meta">' + esc(meta) + '</span>' +
                '</button>';
              }).join("");
            }
            menu.classList.add("open");
          }

          inp.addEventListener("focus", function () { showMenu(""); });
          inp.addEventListener("input", function () { showMenu(inp.value); });
          menu.addEventListener("mousedown", function (e) {
            var btn = e.target.closest ? e.target.closest(".cux-combo-item") : null;
            if (!btn) return;
            e.preventDefault();
            var pickedId = btn.getAttribute("data-id") || "";
            var rec = byId.get(pickedId);
            if (rec) inp.value = memberName(rec);
            menu.classList.remove("open");
            onPick(pickedId);
          });
          document.addEventListener("click", function (e) {
            if (!wrap.contains(e.target)) menu.classList.remove("open");
          });
        }

        function renderKinResult() {
          var box = document.getElementById("cuxKinResult");
          if (!box) return;
          if (!selA || !selB) {
            box.innerHTML = '<div class="cux-empty">Select two members above to trace how they are related.</div>';
            return;
          }
          var path = findShortestKinshipPath(selA, selB, graph);
          if (!path) {
            box.innerHTML =
              '<div class="cux-empty">' +
                'No documented family path currently connects <strong>' + esc(memberName(byId.get(selA))) + '</strong> and <strong>' + esc(memberName(byId.get(selB))) + '</strong>. Linking missing parent or spouse records will connect their branches.' +
              '</div>';
            return;
          }
          var info = describeKinshipRelation(path, byId);
          var chainHtml = '<div class="cux-kin-chain">';
          for (var i = 0; i < path.nodes.length; i++) {
            var m = byId.get(path.nodes[i]);
            var mid = recId(m);
            var safeMid = mid.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
            var isLca = info.lcaIdx === i && i > 0 && i < path.nodes.length - 1;
            var metaParts = [memberClanNo(m), memberBranch(m), isLca ? "Common Ancestor" : ""].filter(Boolean);
            chainHtml +=
              '<div class="cux-kin-step' + (isLca ? ' is-lca' : '') + '">' +
                '<div>' +
                  '<div class="cux-row-title">' + esc(memberName(m)) + '</div>' +
                  '<div class="cux-row-meta">' + esc(metaParts.join(" · ")) + '</div>' +
                '</div>' +
                '<div class="cux-row-actions">' +
                  '<button type="button" class="cux-btn" onclick="closeClanUxModal(); openMemberDetailModal(\'' + safeMid + '\')">Profile</button>' +
                  '<button type="button" class="cux-btn" onclick="closeClanUxModal(); showTree(\'custom\', \'' + safeMid + '\')">View in Tree</button>' +
                '</div>' +
              '</div>';
            if (i < path.edges.length) {
              var nextM = byId.get(path.nodes[i + 1]);
              chainHtml += '<div class="cux-kin-edge">' + esc(edgeLabel(path.edges[i], m, nextM)) + '</div>';
            }
          }
          chainHtml += '</div>';

          box.innerHTML =
            '<h3 class="cux-kin-headline">' + esc(info.title) + '</h3>' +
            '<p class="cux-kin-summary">' + esc(info.summary) + '</p>' +
            chainHtml;
        }

        bindKinPicker("A", selA, function (id) { selA = id; renderKinResult(); });
        bindKinPicker("B", selB, function (id) { selB = id; renderKinResult(); });

        // Quick ancestor presets
        var presetsEl = document.getElementById("cuxKinPresets");
        var presetCandidates = ["ngowi1", "siara", "josephMaliti", "member-1787937457121"].filter(function (id) { return byId.has(id); });
        if (presetsEl && presetCandidates.length > 0) {
          presetsEl.innerHTML = '<span class="cux-strip-label">Compare to:</span>' + presetCandidates.map(function (pid) {
            return '<button type="button" class="cux-btn" data-preset-id="' + esc(pid) + '">' + esc(memberName(byId.get(pid)).split(" ").slice(0, 2).join(" ")) + '</button>';
          }).join("");
          presetsEl.addEventListener("click", function (e) {
            var b = e.target.closest ? e.target.closest("[data-preset-id]") : null;
            if (!b) return;
            selB = b.getAttribute("data-preset-id");
            var inpB = document.getElementById("cuxKinInputB");
            if (inpB && byId.get(selB)) inpB.value = memberName(byId.get(selB));
            renderKinResult();
          });
        }

        var swapBtn = document.getElementById("cuxKinSwapBtn");
        if (swapBtn) {
          swapBtn.onclick = function () {
            var tmp = selA; selA = selB; selB = tmp;
            var iA = document.getElementById("cuxKinInputA");
            var iB = document.getElementById("cuxKinInputB");
            if (iA && byId.get(selA)) iA.value = memberName(byId.get(selA));
            if (iB && byId.get(selB)) iB.value = memberName(byId.get(selB));
            renderKinResult();
          };
        }

        renderKinResult();
      }
    );
  };

  // ==========================================================================
  // 4. UPCOMING BIRTHDAYS & FAMILY REMEMBRANCES
  // ==========================================================================
  function computeMilestones() {
    var list = getActiveRecords();
    var birthdays = [];
    var memorials = [];
    var nowYear = new Date().getFullYear();
    var monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    list.forEach(function (m) {
      var dobParsed = parseFlexibleDate(m.dob);
      if (dobParsed && !m.deceased) {
        var days = daysUntilMonthDay(dobParsed.month, dobParsed.day);
        var nextYear = days === 0 ? nowYear : (new Date(nowYear, dobParsed.month - 1, dobParsed.day) < new Date(nowYear, new Date().getMonth(), new Date().getDate()) ? nowYear + 1 : nowYear);
        birthdays.push({
          member: m,
          days: days,
          dateLabel: monthNames[dobParsed.month - 1] + " " + dobParsed.day,
          turningAge: dobParsed.year > 1850 ? (nextYear - dobParsed.year) : null
        });
      }
      var dodParsed = parseFlexibleDate(m.dod);
      if (dodParsed && (m.deceased || m.dod)) {
        var mDays = daysUntilMonthDay(dodParsed.month, dodParsed.day);
        var nextMemYear = mDays === 0 ? nowYear : (new Date(nowYear, dodParsed.month - 1, dodParsed.day) < new Date(nowYear, new Date().getMonth(), new Date().getDate()) ? nowYear + 1 : nowYear);
        memorials.push({
          member: m,
          days: mDays,
          dateLabel: monthNames[dodParsed.month - 1] + " " + dodParsed.day + ", " + dodParsed.year,
          yearsSince: dodParsed.year > 1800 ? Math.max(0, nextMemYear - dodParsed.year) : null
        });
      }
    });

    birthdays.sort(function (a, b) { return a.days - b.days || memberName(a.member).localeCompare(memberName(b.member)); });
    memorials.sort(function (a, b) { return a.days - b.days || memberName(a.member).localeCompare(memberName(b.member)); });
    return { birthdays: birthdays, memorials: memorials };
  }

  function formatDaysLabel(days) {
    if (days === 0) return "Today";
    if (days === 1) return "Tomorrow";
    if (days <= 30) return "In " + days + " days";
    return "In " + days + " days";
  }

  window.openClanMilestonesModal = function (initialTab) {
    var data = computeMilestones();
    var activeTab = initialTab === "memorials" ? "memorials" : "birthdays";

    openCuxModal(
      "Family Milestones & Remembrances",
      "Upcoming birthdays for living clan members and remembrance dates for beloved ancestors.",
      '<div class="cux-tabs" role="tablist">' +
        '<button type="button" class="cux-tab" id="cuxTabBirthdays" role="tab">Upcoming Birthdays (' + data.birthdays.length + ')</button>' +
        '<button type="button" class="cux-tab" id="cuxTabMemorials" role="tab">Remembrances (' + data.memorials.length + ')</button>' +
      '</div>' +
      '<div id="cuxMilestonesList"></div>',
      function () {
        function render() {
          var bBtn = document.getElementById("cuxTabBirthdays");
          var mBtn = document.getElementById("cuxTabMemorials");
          var container = document.getElementById("cuxMilestonesList");
          if (bBtn) bBtn.classList.toggle("active", activeTab === "birthdays");
          if (mBtn) mBtn.classList.toggle("active", activeTab === "memorials");
          if (!container) return;

          var items = activeTab === "birthdays" ? data.birthdays : data.memorials;
          if (!items.length) {
            container.innerHTML =
              '<div class="cux-empty">' +
                (activeTab === "birthdays"
                  ? "No full birth dates (YYYY-MM-DD) are recorded for living members yet. Add dates of birth to member profiles to see upcoming birthdays here."
                  : "No passing dates are recorded yet. Add passing dates to deceased ancestor profiles to track annual remembrances.") +
              '</div>';
            return;
          }

          var html = '<div class="cux-list">';
          for (var i = 0; i < Math.min(items.length, 60); i++) {
            var it = items[i];
            var mid = recId(it.member);
            var safeMid = mid.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
            var detailLine = activeTab === "birthdays"
              ? [formatDaysLabel(it.days), it.dateLabel, it.turningAge ? "Turning " + it.turningAge : "", memberBranch(it.member)].filter(Boolean).join(" · ")
              : [formatDaysLabel(it.days), it.dateLabel, it.yearsSince ? it.yearsSince + " years in memory" : "", memberBranch(it.member)].filter(Boolean).join(" · ");
            html +=
              '<div class="cux-row">' +
                '<div class="cux-row-main">' +
                  '<div class="cux-row-title">' + esc(memberName(it.member)) + '</div>' +
                  '<div class="cux-row-meta">' + esc(detailLine) + '</div>' +
                '</div>' +
                '<div class="cux-row-actions">' +
                  '<button type="button" class="cux-btn" onclick="closeClanUxModal(); openMemberDetailModal(\'' + safeMid + '\')">View Profile</button>' +
                '</div>' +
              '</div>';
          }
          html += '</div>';
          container.innerHTML = html;
        }

        document.getElementById("cuxTabBirthdays").onclick = function () { activeTab = "birthdays"; render(); };
        document.getElementById("cuxTabMemorials").onclick = function () { activeTab = "memorials"; render(); };
        render();
      }
    );
  };

  // ==========================================================================
  // 5. AMBIGUOUS & UNRESOLVED LINK REVIEW QUEUE (1-CLICK CONFIRM OR CLEAR)
  // ==========================================================================
  function scanUnresolvedLinks() {
    var list = getActiveRecords();
    var byId = new Map();
    list.forEach(function (m) { byId.set(recId(m), m); });
    var issues = [];

    function inspectField(member, fieldKey, roleLabel, rawVal) {
      var val = String(rawVal || "").trim();
      if (!val || byId.has(val)) return;
      // Compute top 3 candidate matches from active clan pool
      var selfId = recId(member);
      var scored = [];
      for (var i = 0; i < list.length; i++) {
        var cand = list[i];
        var cid = recId(cand);
        if (!cid || cid === selfId) continue;
        var score = fuzzyScoreQuery(val, cand, byId);
        if (score >= 0.5) {
          var sexLow = String(cand.sex || "").toLowerCase();
          var bonus = 0;
          if (roleLabel === "Father" && sexLow === "male") bonus = 0.05;
          if (roleLabel === "Mother" && sexLow === "female") bonus = 0.05;
          scored.push({ member: cand, pct: Math.min(99, Math.round(score * 100)), rank: score + bonus });
        }
      }
      scored.sort(function (a, b) { return b.rank - a.rank; });
      issues.push({
        member: member,
        fieldKey: fieldKey,
        roleLabel: roleLabel,
        rawValue: val,
        candidates: scored.slice(0, 3)
      });
    }

    list.forEach(function (m) {
      inspectField(m, "fatherId", "Father", m.fatherId);
      inspectField(m, "motherId", "Mother", m.motherId);
      inspectField(m, "spouseId", "Spouse", m.spouseId);
      if (Array.isArray(m.siblingIds)) {
        m.siblingIds.forEach(function (sid) {
          var s = String(sid || "").trim();
          if (s && !byId.has(s)) {
            inspectField(m, "siblingIds", "Sibling", s);
          }
        });
      }
    });

    return issues;
  }

  async function applyReviewedLinkFix(memberId, fieldKey, rawValue, replacementId) {
    var rec = findById(memberId);
    if (!rec) return false;
    var updated = Object.assign({}, rec);

    if (fieldKey === "siblingIds") {
      var nextSibs = (Array.isArray(updated.siblingIds) ? updated.siblingIds : [])
        .map(function (s) { return String(s || "").trim() === rawValue ? replacementId : String(s || "").trim(); })
        .filter(function (s) { return s && s !== recId(updated); });
      updated.siblingIds = Array.from(new Set(nextSibs));
    } else {
      updated[fieldKey] = replacementId || "";
    }
    updated.updatedAt = new Date().toISOString();

    // Update live records array
    if (Array.isArray(window.records)) {
      var idx = window.records.findIndex(function (r) { return r && recId(r) === recId(updated); });
      if (idx > -1) window.records[idx] = updated;
    }

    // Persist via existing backend PUT + Firestore write (identical to normal profile edits)
    try {
      var headers = typeof window.getAuthApiHeaders === "function"
        ? await window.getAuthApiHeaders(true)
        : { "Content-Type": "application/json" };
      if (typeof window.getBackendApiUrl === "function") {
        await fetch(window.getBackendApiUrl("/api/members/" + encodeURIComponent(recId(updated))), {
          method: "PUT",
          headers: headers,
          body: JSON.stringify(updated)
        });
      }
    } catch (e) {}

    if (typeof window.cloudFirestoreSaveMember === "function") {
      try { await window.cloudFirestoreSaveMember(updated); } catch (e) {}
    }
    if (typeof window.saveRecords === "function") {
      try { window.saveRecords(); } catch (e) {}
    }
    if (typeof window.refreshActiveClanViews === "function") {
      try { window.refreshActiveClanViews(true); } catch (e) {}
    }
    return true;
  }

  window.openLinkReviewQueueModal = function () {
    if (!canEditMembers()) {
      toast("Administrator or Editor permissions are required to review family links.", "error");
      return;
    }
    var issues = scanUnresolvedLinks();
    openCuxModal(
      "Family Link Review Queue",
      "Ambiguous names or typos from Google Sheets or imports that need one-click confirmation.",
      '<div id="cuxReviewBody"></div>',
      function () {
        function renderQueue() {
          var currentIssues = scanUnresolvedLinks();
          var box = document.getElementById("cuxReviewBody");
          if (!box) return;
          if (!currentIssues.length) {
            box.innerHTML =
              '<div class="cux-empty">' +
                '<strong style="color:#0f5132;display:block;margin-bottom:4px;">All family associations are cleanly linked</strong>' +
                'Every Father, Mother, Spouse, and Sibling reference resolves cleanly to an active clan member.' +
              '</div>';
            updateStripCounters();
            return;
          }

          var html = '<div class="cux-list">';
          for (var i = 0; i < currentIssues.length; i++) {
            var iss = currentIssues[i];
            var mid = recId(iss.member);
            html +=
              '<div class="cux-row" style="align-items:flex-start;">' +
                '<div class="cux-row-main">' +
                  '<div class="cux-row-title">' + esc(memberName(iss.member)) + ' <span class="cux-meta-sep">·</span> ' + esc(iss.roleLabel) + '</div>' +
                  '<div class="cux-row-meta">Unresolved entry: <strong>"' + esc(iss.rawValue) + '"</strong></div>' +
                  '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;">';

            if (iss.candidates.length > 0) {
              for (var c = 0; c < iss.candidates.length; c++) {
                var cand = iss.candidates[c];
                html +=
                  '<button type="button" class="cux-btn cux-btn-primary" data-cux-fix="' + i + '" data-cux-target="' + esc(recId(cand.member)) + '">' +
                    'Link to ' + esc(memberName(cand.member)) + ' (' + cand.pct + '%)' +
                  '</button>';
              }
            }
            html +=
                    '<button type="button" class="cux-btn" data-cux-fix="' + i + '" data-cux-target="">Clear Link</button>' +
                    '<button type="button" class="cux-btn" onclick="closeClanUxModal(); editRecord(\'' + mid.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + '\')">Open Form</button>' +
                  '</div>' +
                '</div>' +
              '</div>';
          }
          html += '</div>';
          box.innerHTML = html;

          box.querySelectorAll("[data-cux-fix]").forEach(function (btn) {
            btn.onclick = async function () {
              var idx = parseInt(btn.getAttribute("data-cux-fix"), 10);
              var targetId = btn.getAttribute("data-cux-target") || "";
              var item = currentIssues[idx];
              if (!item) return;
              btn.disabled = true;
              btn.textContent = "Saving...";
              await applyReviewedLinkFix(recId(item.member), item.fieldKey, item.rawValue, targetId);
              toast(targetId ? "Family link confirmed and synced." : "Unresolved link cleared.", "success");
              renderQueue();
            };
          });
        }
        renderQueue();
      }
    );
  };

  // ==========================================================================
  // 6. UNIFIED ADMIN HUB MODAL (GROUPED LAUNCHER + INSTANT REVERT TOGGLE)
  // ==========================================================================
  function callExisting(fnName, args) {
    closeCuxModal();
    setTimeout(function () {
      var fn = window[fnName];
      if (typeof fn === "function") {
        fn.apply(window, args || []);
      } else {
        toast("That tool is not currently available in this view.", "info");
      }
    }, 30);
  }

  window.openAdminControlHub = function () {
    var canAdmin = isAdminUser();
    var canEdit = canEditMembers();
    var reviewCount = scanUnresolvedLinks().length;
    var recycleText = document.querySelector(".recycleCount") ? document.querySelector(".recycleCount").textContent : "0";

    var bodyHtml =
      '<div class="cux-hub-section">' +
        '<h3 class="cux-hub-heading">People &amp; Access</h3>' +
        '<div class="cux-hub-grid">' +
          (canAdmin ? '<button type="button" class="cux-hub-tile" data-hub-fn="openUserManagement"><span class="cux-hub-tile-title">User Management</span><span class="cux-hub-tile-desc">Approve members and assign Admin, Editor, or Viewer roles.</span></button>' : '') +
          (canAdmin ? '<button type="button" class="cux-hub-tile" data-hub-fn="openMemberInviteModal"><span class="cux-hub-tile-title">Send Member Invite Link</span><span class="cux-hub-tile-desc">Share direct profile submission links with relatives.</span></button>' : '') +
          (canAdmin ? '<button type="button" class="cux-hub-tile" data-hub-fn="openBulkOutreachModal"><span class="cux-hub-tile-title">Bulk WhatsApp Outreach</span><span class="cux-hub-tile-desc">Send updates and invitations across clan contacts.</span></button>' : '') +
          '<button type="button" class="cux-hub-tile" data-hub-fn="showBranchStructurePage"><span class="cux-hub-tile-title">Branch Structure</span><span class="cux-hub-tile-desc">Manage clan roots and branch hierarchy settings.</span></button>' +
        '</div>' +
      '</div>' +

      '<div class="cux-hub-section">' +
        '<h3 class="cux-hub-heading">Sync &amp; Cloud Data</h3>' +
        '<div class="cux-hub-grid">' +
          (canEdit ? '<button type="button" class="cux-hub-tile" data-hub-fn="openDirectGoogleSheet"><span class="cux-hub-tile-title">Open Live Google Sheet</span><span class="cux-hub-tile-desc">Jump straight to the connected spreadsheet ledger.</span></button>' : '') +
          (canEdit ? '<button type="button" class="cux-hub-tile" data-hub-fn="openDataSheetsPortal"><span class="cux-hub-tile-title">Data Sheets Portal</span><span class="cux-hub-tile-desc">Configure sync rules, imports, and sheet columns.</span></button>' : '') +
          (canAdmin ? '<button type="button" class="cux-hub-tile" data-hub-fn="openCloudDbModal"><span class="cux-hub-tile-title">Cloud Firestore DB</span><span class="cux-hub-tile-desc">Inspect real-time database connection and counts.</span></button>' : '') +
          '<button type="button" class="cux-hub-tile" data-hub-fn="openInbuiltDiagnosticsModal"><span class="cux-hub-tile-title">Sync Diagnostics</span><span class="cux-hub-tile-desc">Check live Google Sheets and Cloud Firestore status.</span></button>' +
          (canAdmin ? '<button type="button" class="cux-hub-tile" data-hub-fn="synchronizeProjectDataWithGitHub"><span class="cux-hub-tile-title">Synchronize with GitHub</span><span class="cux-hub-tile-desc">Push or pull full app files and clan configuration.</span></button>' : '') +
        '</div>' +
      '</div>' +

      '<div class="cux-hub-section">' +
        '<h3 class="cux-hub-heading">Data Quality &amp; Recovery</h3>' +
        '<div class="cux-hub-grid">' +
          (canEdit ? '<button type="button" class="cux-hub-tile" id="cuxHubReviewBtn"><span class="cux-hub-tile-title">Link Review Queue (' + reviewCount + ')</span><span class="cux-hub-tile-desc">Confirm ambiguous names or typo links in one click.</span></button>' : '') +
          (canAdmin ? '<button type="button" class="cux-hub-tile" data-hub-fn="openDataHealthModal"><span class="cux-hub-tile-title">Data Health &amp; Repair</span><span class="cux-hub-tile-desc">Audit circular links, duplicates, and orphan records.</span></button>' : '') +
          (canEdit ? '<button type="button" class="cux-hub-tile" data-hub-fn="openRecycleBinModal"><span class="cux-hub-tile-title">Recycle Bin (' + esc(recycleText) + ')</span><span class="cux-hub-tile-desc">Restore deleted clan profiles or permanently purge.</span></button>' : '') +
          (canAdmin ? '<button type="button" class="cux-hub-tile" data-hub-fn="openBackupDatabaseModal"><span class="cux-hub-tile-title">Backups &amp; Snapshots</span><span class="cux-hub-tile-desc">Create or restore point-in-time archive snapshots.</span></button>' : '') +
        '</div>' +
      '</div>' +

      '<div class="cux-hub-section" style="padding-top:12px;border-top:1px solid #e2ece5;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">' +
        '<div style="font-size:0.75rem;color:#52695c;">Prefer the previous interface? You can switch back to Classic Mode instantly at any time.</div>' +
        '<button type="button" class="cux-btn" id="cuxRevertClassicBtn">Switch to Classic Mode</button>' +
      '</div>';

    openCuxModal(
      "Admin & Tools Hub",
      "All clan administration, sync, recovery, and data quality tools organized in one place.",
      bodyHtml,
      function (body) {
        body.querySelectorAll("[data-hub-fn]").forEach(function (btn) {
          btn.onclick = function () {
            var fnName = btn.getAttribute("data-hub-fn");
            callExisting(fnName, fnName === "openBackupDatabaseModal" ? [true] : []);
          };
        });
        var revBtn = document.getElementById("cuxHubReviewBtn");
        if (revBtn) revBtn.onclick = function () { window.openLinkReviewQueueModal(); };
        var revertBtn = document.getElementById("cuxRevertClassicBtn");
        if (revertBtn) revertBtn.onclick = function () { window.setClanUxSuiteEnabled(false); };
      }
    );
  };

  // ==========================================================================
  // CLEAN QUICK-TOOLS STRIP (BELOW EXISTING HEADER — NON-INVASIVE)
  // ==========================================================================
  function updateStripCounters() {
    var msBtn = document.getElementById("cuxStripMilestonesBtn");
    var revBtn = document.getElementById("cuxStripReviewBtn");
    var hubBtn = document.getElementById("cuxStripHubBtn");
    if (!msBtn && !revBtn) return;

    var ms = computeMilestones();
    var soonCount = ms.birthdays.filter(function (x) { return x.days <= 30; }).length +
                    ms.memorials.filter(function (x) { return x.days <= 30; }).length;
    if (msBtn) {
      msBtn.textContent = soonCount > 0
        ? "Birthdays & Remembrances (" + soonCount + " soon)"
        : "Birthdays & Remembrances";
    }

    if (revBtn) {
      if (canEditMembers()) {
        var issuesCount = scanUnresolvedLinks().length;
        revBtn.style.display = "inline-flex";
        revBtn.textContent = issuesCount > 0 ? "Link Review (" + issuesCount + ")" : "Link Review";
        revBtn.className = issuesCount > 0 ? "cux-btn cux-btn-gold" : "cux-btn";
      } else {
        revBtn.style.display = "none";
      }
    }

    if (hubBtn) {
      hubBtn.style.display = canEditMembers() ? "inline-flex" : "none";
    }
  }

  function mountQuickStrip() {
    if (document.getElementById("clanUxQuickStrip")) return;
    var header = document.querySelector("header");
    if (!header || !header.parentNode) return;

    var strip = document.createElement("div");
    strip.id = "clanUxQuickStrip";
    strip.className = "cux-strip";
    strip.setAttribute("role", "region");
    strip.setAttribute("aria-label", "Quick Family Tools");
    strip.innerHTML =
      '<div class="cux-strip-group">' +
        '<span class="cux-strip-label">Family Tools</span>' +
        '<button type="button" class="cux-btn" id="cuxStripKinBtn">How Are We Related?</button>' +
        '<button type="button" class="cux-btn" id="cuxStripMilestonesBtn">Birthdays &amp; Remembrances</button>' +
      '</div>' +
      '<div class="cux-strip-group">' +
        '<button type="button" class="cux-btn" id="cuxStripReviewBtn" style="display:none;">Link Review</button>' +
        '<button type="button" class="cux-btn cux-btn-primary" id="cuxStripHubBtn" style="display:none;">Admin Hub</button>' +
      '</div>';

    header.parentNode.insertBefore(strip, header.nextSibling);

    document.getElementById("cuxStripKinBtn").onclick = function () { window.openClanKinshipExplorer(); };
    document.getElementById("cuxStripMilestonesBtn").onclick = function () { window.openClanMilestonesModal("birthdays"); };
    document.getElementById("cuxStripReviewBtn").onclick = function () { window.openLinkReviewQueueModal(); };
    document.getElementById("cuxStripHubBtn").onclick = function () { window.openAdminControlHub(); };

    updateStripCounters();
  }

  // ==========================================================================
  // NON-DESTRUCTIVE LIFECYCLE OBSERVERS (ZERO CORE CODE OVERWRITES)
  // ==========================================================================
  function initClanUxSuite() {
    injectStyles();
    mountQuickStrip();
    syncAllComboboxes();

    // Observe Profile Modal opening/updates and Member Detail Drawer opening
    var profileModal = document.getElementById("profileModal");
    if (profileModal) {
      var pObs = new MutationObserver(function () {
        if (profileModal.classList.contains("open")) {
          setTimeout(syncAllComboboxes, 30);
        }
      });
      pObs.observe(profileModal, { attributes: true, attributeFilter: ["class"] });
    }

    // Wrap refreshOpenProfileModalFromRecords non-destructively so live Sheet updates refresh comboboxes too
    if (typeof window.refreshOpenProfileModalFromRecords === "function" && !window.__cuxWrappedProfileRefresh) {
      window.__cuxWrappedProfileRefresh = true;
      var origRefresh = window.refreshOpenProfileModalFromRecords;
      window.refreshOpenProfileModalFromRecords = function () {
        var res = origRefresh.apply(this, arguments);
        setTimeout(syncAllComboboxes, 20);
        setTimeout(updateStripCounters, 80);
        return res;
      };
    }

    // Observe Member Detail Drawer overlay appearing as direct child of document.body (subtree:false avoids scanning every card/SVG insertion)
    var bodyObs = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var added = mutations[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var node = added[j];
          if (node && node.nodeType === 1 && node.id === "memberDetailDrawerOverlay") {
            enhanceOpenMemberDrawer(node);
          }
        }
      }
    });
    bodyObs.observe(document.body, { childList: true, subtree: false });

    // Refresh counters cleanly after initial auth & data loads settle
    setTimeout(updateStripCounters, 1200);
    setTimeout(updateStripCounters, 3500);
    setInterval(function () {
      if (!document.hidden) updateStripCounters();
    }, 15000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initClanUxSuite);
  } else {
    initClanUxSuite();
  }
})();
