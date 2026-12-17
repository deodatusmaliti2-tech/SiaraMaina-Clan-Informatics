(function () {
  "use strict";

  var ADMIN_BUTTON_SPECS = [
    { id: "topbarUserMgmtBtn", section: "governance" },
    { id: "topbarRecycleBinBtn", section: "governance" },
    { id: "topbarDataSheetsBtn", section: "sync" },
    { id: "cloudDbBtn", section: "sync" },
    { id: "topbarAppsScriptBtn", section: "sync" },
    { id: "topbarDiagnosticsBtn", section: "sync" }
  ];

  var menuInitialized = false;
  var syncObserver = null;

  function ensureSyncCenterCloseButton() {
    var syncSec = document.getElementById("syncDashboardSection");
    if (!syncSec || document.getElementById("syncCenterCloseBtn")) return;
    var headerRow = syncSec.firstElementChild;
    if (!headerRow) return;
    var btn = document.createElement("button");
    btn.id = "syncCenterCloseBtn";
    btn.type = "button";
    btn.textContent = "Hide Sync Center";
    btn.onclick = function () {
      syncSec.classList.remove("sync-center-revealed");
      updateSyncCenterToggleLabel();
    };
    headerRow.appendChild(btn);
  }

  function updateSyncCenterToggleLabel() {
    var toggleBtn = document.getElementById("adminToggleSyncCenterBtn");
    var syncSec = document.getElementById("syncDashboardSection");
    if (!toggleBtn || !syncSec) return;
    var isOpen = syncSec.classList.contains("sync-center-revealed");
    toggleBtn.textContent = isOpen ? "Hide Sync & Backup Center" : "Open Sync & Backup Center";
  }

  function syncAdminMenuVisibilityAndBadge() {
    var wrap = document.getElementById("adminToolsMenuWrap");
    var trigger = document.getElementById("adminToolsMenuBtn");
    var badge = document.getElementById("adminToolsPendingCount");
    if (!wrap || !trigger) return;

    var user = typeof window.currentUser !== "undefined" ? window.currentUser : null;
    var role = user && user.role ? String(user.role).toLowerCase().trim() : "";
    var isPrivileged = Boolean(user && user.approved !== false && (role === "admin" || role === "administrator" || role === "editor"));

    var anyButtonVisible = false;
    ADMIN_BUTTON_SPECS.forEach(function (spec) {
      var el = document.getElementById(spec.id);
      if (!el) return;
      var st = el.style;
      var isHidden = st.display === "none";
      var isDisabled = el.getAttribute("aria-disabled") === "true";
      if (!isHidden && !isDisabled) {
        anyButtonVisible = true;
      }
    });

    // Only show Admin & Sync dropdown when signed in as Admin/Editor
    var shouldShow = isPrivileged || (Boolean(user) && role !== "viewer" && anyButtonVisible);
    wrap.classList.toggle("is-visible", shouldShow);

    // Mirror pending user approvals count onto the Admin & Sync trigger button
    var pendingBadge = document.getElementById("topbarPendingApprovalBadge");
    var pendingText = pendingBadge ? String(pendingBadge.textContent || "").trim() : "";
    var pendingMatch = pendingText.match(/(\d+)/);
    var pendingNum = pendingMatch ? parseInt(pendingMatch[1], 10) : 0;

    if (badge) {
      if (pendingNum > 0) {
        badge.textContent = "(" + pendingNum + ")";
        trigger.classList.add("has-pending");
      } else {
        badge.textContent = "";
        trigger.classList.remove("has-pending");
      }
    }
  }

  function placeAdminToolsForViewport() {
    var wrap = document.getElementById("adminToolsMenuWrap");
    if (!wrap) return;
    var isMobile = window.matchMedia && window.matchMedia("(max-width: 1024px)").matches;
    if (isMobile) {
      var utilitiesMenu = document.getElementById("utilitiesMenu");
      var toolsGroup = utilitiesMenu && utilitiesMenu.closest ? utilitiesMenu.closest(".command-group") : null;
      if (toolsGroup && wrap.parentNode !== toolsGroup) {
        toolsGroup.appendChild(wrap);
      }
    } else {
      var actionGroup = document.querySelector("header.topbar .command-group.action-group");
      if (actionGroup) {
        var addBtn = actionGroup.querySelector(".command-add");
        if (addBtn && addBtn.parentNode === actionGroup) {
          if (addBtn.nextSibling !== wrap) {
            actionGroup.insertBefore(wrap, addBtn.nextSibling);
          }
        } else if (wrap.parentNode !== actionGroup) {
          actionGroup.appendChild(wrap);
        }
      }
    }
  }

  function buildAdminToolsMenu() {
    if (menuInitialized) return;
    var actionGroup = document.querySelector("header.topbar .command-group.action-group");
    if (!actionGroup) return;

    ensureSyncCenterCloseButton();

    var wrap = document.createElement("div");
    wrap.id = "adminToolsMenuWrap";
    wrap.className = "dropdown";

    var trigger = document.createElement("button");
    trigger.id = "adminToolsMenuBtn";
    trigger.type = "button";
    trigger.setAttribute("aria-haspopup", "true");
    trigger.setAttribute("aria-expanded", "false");
    trigger.innerHTML =
      '<span class="admin-tools-trigger-label">Admin &amp; Sync<span id="adminToolsPendingCount"></span></span>' +
      '<span class="admin-tools-caret" aria-hidden="true">▾</span>';
    trigger.onclick = function (ev) {
      if (ev) ev.stopPropagation();
      if (typeof window.toggleMenu === "function") {
        window.toggleMenu("adminToolsMenu");
      } else {
        var m = document.getElementById("adminToolsMenu");
        if (m) m.classList.toggle("open");
      }
      var panel = document.getElementById("adminToolsMenu");
      trigger.setAttribute("aria-expanded", panel && panel.classList.contains("open") ? "true" : "false");
    };

    var panel = document.createElement("div");
    panel.id = "adminToolsMenu";
    panel.className = "dropdown-menu admin-tools-panel";
    panel.innerHTML =
      '<div class="admin-tools-mobile-header">' +
        '<span>Admin &amp; Sync</span>' +
        '<button id="adminToolsMobileCloseBtn" type="button" aria-label="Close Admin &amp; Sync menu">✕</button>' +
      '</div>' +
      '<div class="admin-tools-section" id="adminToolsSecGovernance">' +
        '<div class="admin-tools-heading">People &amp; Governance</div>' +
        '<div class="admin-tools-grid" id="adminToolsGridGovernance"></div>' +
      '</div>' +
      '<div class="admin-tools-section" id="adminToolsSecSync">' +
        '<div class="admin-tools-heading">Databases &amp; Sync</div>' +
        '<div class="admin-tools-grid" id="adminToolsGridSync"></div>' +
      '</div>' +
      '<div class="admin-tools-section" id="adminToolsSecPrefs">' +
        '<div class="admin-tools-heading">Sync &amp; Backup Center</div>' +
        '<div class="admin-tools-grid admin-tools-grid-prefs" id="adminToolsGridPrefs">' +
          '<button id="adminToggleSyncCenterBtn" type="button" class="admin-panel-item">Open Sync &amp; Backup Center</button>' +
        '</div>' +
      '</div>';

    wrap.appendChild(trigger);
    wrap.appendChild(panel);

    // Mount into DOM, then position responsively (next to + Add Member on PC, 4x2 Tools grid on Mobile)
    actionGroup.appendChild(wrap);
    placeAdminToolsForViewport();

    if (window.matchMedia) {
      var mq = window.matchMedia("(max-width: 1024px)");
      if (typeof mq.addEventListener === "function") {
        mq.addEventListener("change", placeAdminToolsForViewport);
      } else if (typeof mq.addListener === "function") {
        mq.addListener(placeAdminToolsForViewport);
      }
    }

    // Wire mobile close button inside Admin & Sync panel
    var mobileCloseBtn = document.getElementById("adminToolsMobileCloseBtn");
    if (mobileCloseBtn) {
      mobileCloseBtn.onclick = function (ev) {
        if (ev) ev.stopPropagation();
        panel.classList.remove("open");
        trigger.setAttribute("aria-expanded", "false");
      };
    }

    // Wire Sync Center toggle
    var syncToggleBtn = document.getElementById("adminToggleSyncCenterBtn");
    if (syncToggleBtn) {
      syncToggleBtn.onclick = function () {
        var syncSec = document.getElementById("syncDashboardSection");
        if (!syncSec) return;
        var willOpen = !syncSec.classList.contains("sync-center-revealed");
        syncSec.classList.toggle("sync-center-revealed", willOpen);
        updateSyncCenterToggleLabel();
        panel.classList.remove("open");
        trigger.setAttribute("aria-expanded", "false");
        if (willOpen) {
          if (typeof window.showHomeOverview === "function") {
            var catPage = document.getElementById("cataloguePage");
            if (catPage && !catPage.classList.contains("active")) {
              window.showHomeOverview();
            }
          }
          try {
            syncSec.scrollIntoView({ behavior: "smooth", block: "start" });
          } catch (_sErr) {}
        }
      };
    }

    // Close menu cleanly when clicking any reparented action button inside it
    panel.addEventListener("click", function (ev) {
      var targetBtn = ev.target && ev.target.closest ? ev.target.closest("button") : null;
      if (targetBtn && targetBtn.id !== "adminToolsMenuBtn") {
        setTimeout(function () {
          panel.classList.remove("open");
          trigger.setAttribute("aria-expanded", "false");
        }, 40);
      }
    });

    // Close Admin & Sync dropdown immediately whenever clicking any other button or area outside #adminToolsMenuWrap
    document.addEventListener("click", function (ev) {
      if (panel.classList.contains("open") && (!ev.target || !wrap.contains(ev.target))) {
        panel.classList.remove("open");
        trigger.setAttribute("aria-expanded", "false");
      }
    }, true);

    // Also close on Escape key
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && panel.classList.contains("open")) {
        panel.classList.remove("open");
        trigger.setAttribute("aria-expanded", "false");
      }
    });

    // Keep aria-expanded synced whenever another menu or outside click closes adminToolsMenu
    document.addEventListener("click", function () {
      setTimeout(function () {
        trigger.setAttribute("aria-expanded", panel.classList.contains("open") ? "true" : "false");
      }, 20);
    });

    menuInitialized = true;
  }

  function reparentButtonsForModern() {
    var govGrid = document.getElementById("adminToolsGridGovernance");
    var syncGrid = document.getElementById("adminToolsGridSync");
    if (!govGrid || !syncGrid) return;
    ADMIN_BUTTON_SPECS.forEach(function (spec) {
      var el = document.getElementById(spec.id);
      if (!el) return;
      var target = spec.section === "governance" ? govGrid : syncGrid;
      if (el.parentNode !== target) {
        target.appendChild(el);
      }
    });
  }

  function startObserver() {
    if (syncObserver || typeof MutationObserver === "undefined") return;
    var targets = [
      document.getElementById("adminToolsMenu"),
      document.getElementById("accountArea"),
      document.getElementById("firebaseAuthBtn")
    ].filter(Boolean);

    syncObserver = new MutationObserver(function () {
      syncAdminMenuVisibilityAndBadge();
    });

    targets.forEach(function (t) {
      syncObserver.observe(t, {
        attributes: true,
        childList: true,
        subtree: true,
        characterData: true
      });
    });

    // Periodic lightweight sync for initial auth hydration
    var ticks = 0;
    var bootTimer = setInterval(function () {
      syncAdminMenuVisibilityAndBadge();
      ticks++;
      if (ticks >= 12) clearInterval(bootTimer);
    }, 800);
  }

  function initModernHeritageShell() {
    try {
      localStorage.removeItem("siara_ui_layout_mode");
    } catch (_e) {}
    document.body.classList.add("modern-heritage-ui");
    buildAdminToolsMenu();
    reparentButtonsForModern();
    syncAdminMenuVisibilityAndBadge();
    updateSyncCenterToggleLabel();
    startObserver();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initModernHeritageShell);
  } else {
    initModernHeritageShell();
  }
})();
