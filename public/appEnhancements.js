/* ============================================================================
 * SiaraMaina Clan Informatics — Platform Enhancements Module
 *  1. In-App Styled Dialog System (replaces native alert/confirm/prompt)
 *  2. PWA Service Worker, In-App Install Prompt (Desktop/Android/iOS), Offline Banner
 *  3. Admin Genealogy Data Health & One-Click Auto-Repair
 *  4. Unified Live Dual-Database Status Panels
 *  5. Scheduled Automated Local Backups Controls
 * ============================================================================ */
(function () {
  "use strict";

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function apiUrl(path) {
    if (typeof window.getBackendApiUrl === "function") return window.getBackendApiUrl(path);
    return path;
  }

  async function authHeaders(isJson) {
    if (typeof window.getAuthApiHeaders === "function") {
      return await window.getAuthApiHeaders(Boolean(isJson));
    }
    var h = {};
    if (isJson) h["Content-Type"] = "application/json";
    var tok = localStorage.getItem("siara_session_token") || sessionStorage.getItem("siara_session_token");
    if (tok) h["Authorization"] = "Bearer " + tok;
    return h;
  }

  function toast(msg, type) {
    if (typeof window.showToast === "function") {
      window.showToast(msg, type || "info");
    }
  }

  function isAdminUser() {
    var u = window.currentUser || (typeof currentUser !== "undefined" ? currentUser : null);
    if (!u) return false;
    var role = String(u.role || "").toLowerCase();
    var email = String(u.email || "").toLowerCase().trim();
    return role === "admin" || email === "deodatusmaliti2@gmail.com";
  }

  /* ==========================================================================
   * 1. IN-APP DIALOG SYSTEM (appAlert / appConfirm / appPrompt)
   * ========================================================================== */
  var dialogQueue = [];
  var dialogActive = false;

  function processNextDialog() {
    if (dialogActive || dialogQueue.length === 0) return;
    dialogActive = true;
    var req = dialogQueue.shift();

    var modal = document.getElementById("appDialogModal");
    if (!modal) {
      dialogActive = false;
      req.resolve(req.mode === "confirm" ? false : req.mode === "prompt" ? null : undefined);
      return;
    }

    var titleEl = document.getElementById("appDialogTitle");
    var iconEl = document.getElementById("appDialogIcon");
    var msgEl = document.getElementById("appDialogMessage");
    var inputWrap = document.getElementById("appDialogInputWrap");
    var inputEl = document.getElementById("appDialogInput");
    var cancelBtn = document.getElementById("appDialogCancelBtn");
    var okBtn = document.getElementById("appDialogOkBtn");

    var opts = req.options || {};
    var isDanger = Boolean(opts.danger) || /delete|purge|permanent|remove all|irreversible/i.test(String(req.message || ""));

    if (iconEl) {
      iconEl.textContent =
        opts.icon ||
        (req.mode === "prompt" ? "✏️" : isDanger ? "⚠️" : req.mode === "confirm" ? "❓" : "ℹ️");
    }
    if (titleEl) {
      titleEl.textContent =
        opts.title ||
        (req.mode === "prompt"
          ? "Input Required"
          : isDanger
          ? "Please Confirm Action"
          : req.mode === "confirm"
          ? "Confirm Action"
          : "Notice");
    }
    if (msgEl) {
      msgEl.textContent = String(req.message == null ? "" : req.message);
    }

    if (inputWrap && inputEl) {
      if (req.mode === "prompt") {
        inputWrap.style.display = "block";
        inputEl.value = req.defaultValue == null ? "" : String(req.defaultValue);
        inputEl.placeholder = opts.placeholder || "Enter value...";
      } else {
        inputWrap.style.display = "none";
        inputEl.value = "";
      }
    }

    if (cancelBtn) {
      cancelBtn.style.display = req.mode === "alert" ? "none" : "inline-flex";
      cancelBtn.textContent = opts.cancelText || "Cancel";
    }
    if (okBtn) {
      okBtn.textContent = opts.okText || (req.mode === "confirm" ? (isDanger ? "Confirm" : "Continue") : "OK");
      okBtn.style.background = isDanger ? "#dc2626" : "#065f46";
      okBtn.style.color = "#ffffff";
    }

    var settled = false;
    function finish(result) {
      if (settled) return;
      settled = true;
      modal.classList.remove("open");
      modal.style.display = "";
      document.removeEventListener("keydown", onKeyDown, true);
      if (okBtn) okBtn.onclick = null;
      if (cancelBtn) cancelBtn.onclick = null;
      dialogActive = false;
      req.resolve(result);
      setTimeout(processNextDialog, 20);
    }

    function onKeyDown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(req.mode === "confirm" ? false : req.mode === "prompt" ? null : undefined);
      } else if (e.key === "Enter" && req.mode !== "confirm") {
        if (req.mode === "prompt" && document.activeElement === inputEl) {
          e.preventDefault();
          finish(inputEl.value);
        } else if (req.mode === "alert") {
          e.preventDefault();
          finish(undefined);
        }
      }
    }

    if (okBtn) {
      okBtn.onclick = function () {
        if (req.mode === "confirm") finish(true);
        else if (req.mode === "prompt") finish(inputEl ? inputEl.value : "");
        else finish(undefined);
      };
    }
    if (cancelBtn) {
      cancelBtn.onclick = function () {
        finish(req.mode === "confirm" ? false : req.mode === "prompt" ? null : undefined);
      };
    }

    document.addEventListener("keydown", onKeyDown, true);
    modal.classList.add("open");

    setTimeout(function () {
      try {
        if (req.mode === "prompt" && inputEl) {
          try { inputEl.focus({ preventScroll: true }); } catch (_fErr) { inputEl.focus(); }
          inputEl.select();
        } else if (okBtn) {
          try { okBtn.focus({ preventScroll: true }); } catch (_fErr) { okBtn.focus(); }
        }
      } catch (_e) {}
    }, 30);
  }

  window.appAlert = function (message, options) {
    return new Promise(function (resolve) {
      dialogQueue.push({ mode: "alert", message: message, options: options || {}, resolve: resolve });
      processNextDialog();
    });
  };

  window.appConfirm = function (message, options) {
    return new Promise(function (resolve) {
      dialogQueue.push({ mode: "confirm", message: message, options: options || {}, resolve: resolve });
      processNextDialog();
    });
  };

  window.appPrompt = function (message, defaultValue, options) {
    return new Promise(function (resolve) {
      dialogQueue.push({
        mode: "prompt",
        message: message,
        defaultValue: defaultValue,
        options: options || {},
        resolve: resolve,
      });
      processNextDialog();
    });
  };

  /* ==========================================================================
   * 2. PWA SERVICE WORKER, INSTALL PROMPT & OFFLINE BANNER
   * ========================================================================== */
  var deferredInstallPrompt = null;

  var MOBILE_BANNER_DISMISS_KEY = "siara_pwa_banner_dismissed_at";

  function isStandalonePwa() {
    try {
      return (
        window.matchMedia("(display-mode: standalone)").matches ||
        window.navigator.standalone === true
      );
    } catch (_e) {
      return false;
    }
  }

  function isIosDevice() {
    var ua = navigator.userAgent || "";
    return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  function isIosSafari() {
    var ua = navigator.userAgent || "";
    var isWebkit = /WebKit/i.test(ua);
    var isOtherIosBrowser = /CriOS|FxiOS|OPiOS|EdgiOS|FBAN|FBAV|Instagram|Line|WhatsApp/i.test(ua);
    return isIosDevice() && isWebkit && !isOtherIosBrowser;
  }

  function isAndroidDevice() {
    return /Android/i.test(navigator.userAgent || "");
  }

  function isMobileOrTablet() {
    var ua = navigator.userAgent || "";
    var touchTabletOrPhone =
      /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Tablet|PlayBook|Silk/i.test(ua) ||
      isIosDevice() ||
      (window.innerWidth <= 1024 && (navigator.maxTouchPoints > 0 || "ontouchstart" in window));
    return Boolean(touchTabletOrPhone);
  }

  function isMobileBannerDismissedRecently() {
    try {
      var raw = localStorage.getItem(MOBILE_BANNER_DISMISS_KEY);
      if (!raw) return false;
      var ts = Number(raw);
      return Number.isFinite(ts) && Date.now() - ts < 7 * 24 * 60 * 60 * 1000;
    } catch (_e) {
      return false;
    }
  }

  function openDeviceTailoredInstallGuide() {
    var modal = document.getElementById("iosPwaInstallModal");
    var titleEl = document.getElementById("pwaGuideModalTitle");
    var badgeEl = document.getElementById("pwaGuideModalBadge");
    var bodyEl = document.getElementById("pwaGuideModalBody");
    if (!modal) return;

    if (isIosDevice() && isIosSafari()) {
      if (titleEl) titleEl.textContent = "📲 Install on iPhone / iPad (Safari)";
      if (badgeEl) badgeEl.textContent = "Apple iOS requires adding via Safari's Share menu";
      if (bodyEl) {
        bodyEl.innerHTML =
          '<ol style="margin:0 0 10px; padding-left:20px;">' +
          '<li>Tap the <strong>Share</strong> button (square with upward arrow <strong>⬆️</strong>) on Safari\'s toolbar.</li>' +
          '<li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>' +
          '<li>Ensure <strong>Open as Web App</strong> is ON (if shown), then tap <strong>Add</strong>.</li>' +
          "</ol>" +
          '<div style="background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; padding:8px 10px; font-size:0.76rem; color:#166534;">Apple does not allow websites on iOS to trigger a 1-tap popup, so these 3 quick taps install the full-screen app cleanly.</div>';
      }
    } else if (isIosDevice()) {
      if (titleEl) titleEl.textContent = "📲 Open in Safari to Install on iPhone / iPad";
      if (badgeEl) badgeEl.textContent = "Detected a non-Safari browser on iOS";
      if (bodyEl) {
        bodyEl.innerHTML =
          '<p style="margin:0 0 10px;">On iPhone and iPad, Apple only allows full-screen Home Screen app installation through <strong>Safari</strong>:</p>' +
          '<ol style="margin:0 0 10px; padding-left:20px;">' +
          '<li>Tap <strong>Copy App Link</strong> below.</li>' +
          '<li>Open <strong>Safari</strong>, paste the link into the address bar, and load the page.</li>' +
          '<li>Tap Safari\'s <strong>Share (⬆️)</strong> button → <strong>Add to Home Screen</strong> → <strong>Add</strong>.</li>' +
          "</ol>";
      }
    } else if (isAndroidDevice()) {
      if (titleEl) titleEl.textContent = "📲 Install on Android Phone / Tablet";
      if (badgeEl) badgeEl.textContent = "Chrome, Edge, Samsung Internet & Brave";
      if (bodyEl) {
        bodyEl.innerHTML =
          '<ol style="margin:0 0 10px; padding-left:20px;">' +
          '<li>Tap your browser menu (<strong>⋮</strong> or <strong>☰</strong>) in the top or bottom corner.</li>' +
          '<li>Tap <strong>Install app</strong> or <strong>Add to Home screen</strong>.</li>' +
          '<li>Confirm <strong>Install</strong> to place the SiaraMaina app icon on your Home Screen.</li>' +
          "</ol>";
      }
    } else {
      if (titleEl) titleEl.textContent = "📲 Install SiaraMaina App";
      if (badgeEl) badgeEl.textContent = "Quick access & offline archive browsing";
      if (bodyEl) {
        bodyEl.innerHTML =
          '<ol style="margin:0; padding-left:20px;">' +
          '<li>Open your browser menu (<strong>⋮</strong> or <strong>Share</strong>).</li>' +
          '<li>Choose <strong>Install SiaraMaina</strong> or <strong>Add to Home Screen</strong>.</li>' +
          "</ol>";
      }
    }
    modal.classList.add("open");
  }

  window.copyPwaAppLink = async function () {
    var link = window.location.origin + (window.location.pathname || "/");
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(link);
        toast("✅ App link copied! Paste it into Safari or your browser.", "success");
        return;
      }
    } catch (_e) {}
    if (typeof window.appPrompt === "function") {
      window.appPrompt("Copy the SiaraMaina app link below:", link, { title: "Copy App Link" });
    }
  };

  window.dismissPwaMobileBanner = function () {
    try {
      localStorage.setItem(MOBILE_BANNER_DISMISS_KEY, String(Date.now()));
    } catch (_e) {}
    var banner = document.getElementById("pwaMobileInstallBanner");
    if (banner) banner.style.display = "none";
    toast("You can still install anytime from Menu → Install App.", "info");
  };

  function syncInstallButtonVisibility() {
    var btn = document.getElementById("pwaInstallHeaderBtn");
    var mobileBanner = document.getElementById("pwaMobileInstallBanner");
    var mobileSub = document.getElementById("pwaMobileInstallSubtitle");
    var mobileBtn = document.getElementById("pwaMobileInstallActionBtn");

    if (isStandalonePwa()) {
      if (btn) btn.style.display = "none";
      if (mobileBanner) mobileBanner.style.display = "none";
      return;
    }

    var onMobileOrTablet = isMobileOrTablet();
    var isTabletOrMobileViewport = onMobileOrTablet || (typeof window !== "undefined" && window.innerWidth <= 1024);

    // Hide header/menu install button (including yellow "Install on iOS") on mobile, tablet, and iOS devices
    if (btn) {
      if (isTabletOrMobileViewport || isIosDevice()) {
        btn.style.display = "none";
      } else if (deferredInstallPrompt) {
        btn.style.display = "inline-flex";
        btn.innerHTML = "<span>📲</span><span>Install App</span>";
        btn.title = "One-tap install SiaraMaina Clan Informatics on your device";
      } else {
        btn.style.display = "none";
      }
    }

    // Dedicated Always-Visible Mobile & Tablet Install Banner (outside collapsed hamburger menu!)
    if (mobileBanner) {
      var shouldShowMobileBanner = onMobileOrTablet && !isMobileBannerDismissedRecently();
      if (shouldShowMobileBanner) {
        mobileBanner.style.display = "flex";
        if (deferredInstallPrompt) {
          if (mobileSub) mobileSub.textContent = "One-tap install for Home Screen & offline archive";
          if (mobileBtn) mobileBtn.innerHTML = "<span>📲</span><span>Install Now</span>";
        } else if (isIosDevice()) {
          if (mobileSub) mobileSub.textContent = isIosSafari() ? "Add to your iPhone / iPad Home Screen" : "Open in Safari to add to Home Screen";
          if (mobileBtn) mobileBtn.innerHTML = "<span>📲</span><span>Install</span>";
        } else {
          if (mobileSub) mobileSub.textContent = "Add to your Home Screen for quick & offline access";
          if (mobileBtn) mobileBtn.innerHTML = "<span>📲</span><span>Install App</span>";
        }
      } else {
        mobileBanner.style.display = "none";
      }
    }
  }

  window.handlePwaInstallClick = async function () {
    if (deferredInstallPrompt) {
      try {
        deferredInstallPrompt.prompt();
        var choice = await deferredInstallPrompt.userChoice;
        if (choice && choice.outcome === "accepted") {
          toast("✅ Installing SiaraMaina Clan Informatics...", "success");
          var banner = document.getElementById("pwaMobileInstallBanner");
          if (banner) banner.style.display = "none";
        }
      } catch (_e) {}
      deferredInstallPrompt = null;
      syncInstallButtonVisibility();
      return;
    }
    openDeviceTailoredInstallGuide();
  };

  function syncOfflineBanner() {
    var banner = document.getElementById("pwaOfflineBanner");
    if (!banner) return;
    if (navigator.onLine === false) {
      banner.style.display = "flex";
    } else {
      banner.style.display = "none";
    }
  }

  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferredInstallPrompt = e;
    syncInstallButtonVisibility();
  });

  var _resizeSyncTimer = null;
  window.addEventListener("resize", function () {
    if (_resizeSyncTimer) clearTimeout(_resizeSyncTimer);
    _resizeSyncTimer = setTimeout(syncInstallButtonVisibility, 150);
  }, { passive: true });

  window.addEventListener("appinstalled", function () {
    deferredInstallPrompt = null;
    try { localStorage.removeItem(MOBILE_BANNER_DISMISS_KEY); } catch (_e) {}
    syncInstallButtonVisibility();
    toast("✅ SiaraMaina Clan Informatics installed on your device!", "success");
  });

  window.addEventListener("online", function () {
    syncOfflineBanner();
    toast("🟢 Back online — syncing latest clan updates.", "success");
    if (typeof window.loadInbuiltBackendData === "function") {
      window.loadInbuiltBackendData({ force: false }).catch(function () {});
    }
  });

  window.addEventListener("offline", function () {
    syncOfflineBanner();
    toast("📡 You are offline. Viewing cached clan archive.", "info");
  });

  function registerPwaServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    var host = window.location.hostname || "";
    if (host.includes("github.io")) return;
    var hadExistingController = Boolean(navigator.serviceWorker.controller);
    var swReloadTriggered = false;
    navigator.serviceWorker.addEventListener("controllerchange", function () {
      if (!hadExistingController || swReloadTriggered) return;
      try {
        var lastReload = Number(sessionStorage.getItem("siara_sw_upgrade_reload_at") || 0);
        if (Date.now() - lastReload < 15000) return;
        sessionStorage.setItem("siara_sw_upgrade_reload_at", String(Date.now()));
      } catch (_e) {}
      swReloadTriggered = true;
      window.location.reload();
    });
    navigator.serviceWorker
      .register("./sw.js", { scope: "./", updateViaCache: "none" })
      .then(function (reg) {
        if (!reg) return;
        if (reg.waiting) {
          reg.waiting.postMessage({ type: "SKIP_WAITING" });
        }
        reg.addEventListener("updatefound", function () {
          var installing = reg.installing;
          if (!installing) return;
          installing.addEventListener("statechange", function () {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              installing.postMessage({ type: "SKIP_WAITING" });
            }
          });
        });
        try { reg.update().catch(function () {}); } catch (_e) {}
        var lastCheckAt = Date.now();
        document.addEventListener("visibilitychange", function () {
          if (document.visibilityState === "visible" && Date.now() - lastCheckAt > 60000) {
            lastCheckAt = Date.now();
            try { reg.update().catch(function () {}); } catch (_e) {}
          }
        });
      })
      .catch(function () {});
  }

  /* ==========================================================================
   * 3. ADMIN GENEALOGY DATA HEALTH & ONE-CLICK AUTO-REPAIR
   * ========================================================================== */
  window.openDataHealthModal = async function () {
    if (typeof window.closeAllMenus === "function") window.closeAllMenus();
    if (!isAdminUser()) {
      toast("🔒 Restricted: Only Administrators can run Genealogy Data Health & Repair.", "error");
      return;
    }
    var modal = document.getElementById("dataHealthModal");
    if (!modal) return;
    modal.classList.add("open");
    await window.runDataHealthScan();
  };

  function renderDataHealthReport(report) {
    var scoreEl = document.getElementById("dataHealthScoreVal");
    var membersEl = document.getElementById("dataHealthMembersVal");
    var danglingEl = document.getElementById("dataHealthDanglingVal");
    var asymEl = document.getElementById("dataHealthAsymVal");
    var datesEl = document.getElementById("dataHealthDatesVal");
    var dupsEl = document.getElementById("dataHealthDupsVal");
    var repairBtn = document.getElementById("dataHealthRepairBtn");
    var listEl = document.getElementById("dataHealthIssuesList");
    var scannedAtEl = document.getElementById("dataHealthScannedAt");

    if (!report || !report.summary) return;
    var s = report.summary;

    if (scoreEl) {
      scoreEl.textContent = report.healthScore + "%";
      scoreEl.style.color =
        report.healthScore >= 95 ? "#059669" : report.healthScore >= 75 ? "#d97706" : "#dc2626";
    }
    if (membersEl) membersEl.textContent = String(report.totalActiveMembers || 0);
    if (danglingEl) danglingEl.textContent = String(s.danglingReferences || 0);
    if (asymEl) asymEl.textContent = String(s.asymmetricLinks || 0);
    if (datesEl) datesEl.textContent = String(s.dateAnomalies || 0);
    if (dupsEl) dupsEl.textContent = String(s.potentialDuplicates || 0);
    if (scannedAtEl) {
      scannedAtEl.textContent = "Last scan: " + new Date(report.scannedAt || Date.now()).toLocaleTimeString();
    }

    if (repairBtn) {
      var fixable = Number(s.autoRepairableCount || 0);
      repairBtn.disabled = fixable === 0;
      repairBtn.style.opacity = fixable === 0 ? "0.55" : "1";
      repairBtn.style.cursor = fixable === 0 ? "not-allowed" : "pointer";
      repairBtn.innerHTML =
        fixable > 0
          ? "<span>🛠️</span><span>Auto-Repair " + fixable + " Fixable Link" + (fixable === 1 ? "" : "s") + "</span>"
          : "<span>✅</span><span>All Links Clean</span>";
    }

    if (!listEl) return;
    var issues = Array.isArray(report.issues) ? report.issues : [];
    if (issues.length === 0) {
      listEl.innerHTML =
        '<div style="padding:24px; text-align:center; color:#047857; font-weight:800; background:#ecfdf5; border-radius:8px;">✅ Excellent! Zero integrity issues found across all ' +
        esc(report.totalActiveMembers) +
        " active clan records.</div>";
      return;
    }

    var html = issues
      .map(function (issue) {
        var bg = issue.severity === "error" ? "#fef2f2" : issue.severity === "warning" ? "#fffbeb" : "#f0f9ff";
        var border = issue.severity === "error" ? "#fecaca" : issue.severity === "warning" ? "#fde68a" : "#bae6fd";
        var badgeBg = issue.severity === "error" ? "#dc2626" : issue.severity === "warning" ? "#d97706" : "#0284c7";
        var tag = issue.autoRepairable ? "Auto-Fixable" : "Manual Review";
        var tagColor = issue.autoRepairable ? "#047857" : "#475569";
        return (
          '<div style="display:flex; align-items:flex-start; justify-content:space-between; gap:10px; padding:10px 12px; border-bottom:1px solid ' +
          border +
          "; background:" +
          bg +
          '; font-size:0.78rem;">' +
          '<div style="flex:1;">' +
          '<div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:3px;">' +
          '<span style="background:' +
          badgeBg +
          '; color:#fff; padding:1px 7px; border-radius:99px; font-size:0.65rem; font-weight:800; text-transform:uppercase;">' +
          esc(issue.category.replace(/_/g, " ")) +
          "</span>" +
          '<span style="font-size:0.68rem; font-weight:800; color:' +
          tagColor +
          ';">• ' +
          tag +
          "</span>" +
          "</div>" +
          '<div style="color:#1e293b; font-weight:600; line-height:1.4;">' +
          esc(issue.message) +
          "</div>" +
          "</div>" +
          '<button type="button" onclick="closeModal(\'dataHealthModal\'); if(typeof openProfile===\'function\'){openProfile(\'' +
          esc(issue.memberId) +
          '\');}" style="flex-shrink:0; background:#fff; border:1px solid #cbd5e1; color:#0f172a; padding:4px 9px; border-radius:6px; font-size:0.7rem; font-weight:700; cursor:pointer;">Inspect</button>' +
          "</div>"
        );
      })
      .join("");
    listEl.innerHTML = html;
  }

  window.runDataHealthScan = async function () {
    var listEl = document.getElementById("dataHealthIssuesList");
    if (listEl) {
      listEl.innerHTML = '<div style="padding:20px; text-align:center; color:#64748b; font-size:0.82rem;">🔍 Scanning all clan records for broken links, duplicates, and date inconsistencies...</div>';
    }
    try {
      var headers = await authHeaders(false);
      var res = await fetch(apiUrl("/api/admin/data-health"), { headers: headers });
      var data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error((data && data.error) || "Failed to scan data health.");
      }
      renderDataHealthReport(data.report);
    } catch (err) {
      if (listEl) {
        listEl.innerHTML =
          '<div style="padding:16px; color:#b91c1c; background:#fef2f2; border-radius:8px; font-size:0.8rem;">⚠️ ' +
          esc(err.message) +
          "</div>";
      }
      toast("⚠️ Data Health Scan failed: " + err.message, "error");
    }
  };

  window.runDataHealthAutoRepair = async function () {
    if (!isAdminUser()) {
      toast("🔒 Administrator privileges required.", "error");
      return;
    }
    var ok = await window.appConfirm(
      "Auto-Repair will safely remove broken/dangling parent, spouse, and sibling IDs that point to deleted records, and restore missing reciprocal spouse/sibling links. Changes sync across active databases automatically. Continue?",
      { title: "Auto-Repair Clan Links", okText: "Run Auto-Repair", icon: "🛠️" }
    );
    if (!ok) return;

    var btn = document.getElementById("dataHealthRepairBtn");
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = "<span>⏳</span><span>Repairing...</span>";
    }

    try {
      var headers = await authHeaders(true);
      var res = await fetch(apiUrl("/api/admin/data-health/repair"), {
        method: "POST",
        headers: headers,
        body: JSON.stringify({}),
      });
      var data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error((data && data.error) || "Auto-repair failed.");
      }
      var r = data.result;
      renderDataHealthReport(r.reportAfter);
      toast(
        "✅ Repaired " +
          r.membersUpdated +
          " member record(s) (" +
          r.danglingReferencesRemoved +
          " broken links removed, " +
          (r.asymmetricSpousesFixed + r.asymmetricSiblingsFixed) +
          " reciprocal links restored).",
        "success"
      );
      if (typeof window.loadInbuiltBackendData === "function") {
        window.loadInbuiltBackendData({ force: true }).catch(function () {});
      }
    } catch (err) {
      toast("⚠️ Auto-Repair failed: " + err.message, "error");
      await window.runDataHealthScan();
    }
  };

  /* ==========================================================================
   * 4. UNIFIED LIVE DUAL-DATABASE STATUS PANELS
   * ========================================================================== */
  window.renderDualDbStatusPanels = function (syncMode) {
    var mode = syncMode || window._serverSyncMode || {};
    var fsOn = mode.firestoreEnabled !== false;
    var shOn = mode.sheetsEnabled !== false;
    var pendingFs = Number(mode.pendingFirestoreCount || 0);
    var pendingSh = Number(mode.pendingSheetCount || 0);
    var clients = mode.clientsConnected != null ? mode.clientsConnected : null;
    var updatedLabel = mode.updatedAt ? new Date(mode.updatedAt).toLocaleTimeString() : "Just now";

    var modeBadgeText, modeBadgeBg, modeBadgeColor, modeDesc;
    if (fsOn && shOn) {
      modeBadgeText = "🟢 Both Databases Active (Harmonized Dual-Sync)";
      modeBadgeBg = "#ecfdf5";
      modeBadgeColor = "#065f46";
      modeDesc = "Firestore & Google Sheets stay reconciled automatically through the server coordinator.";
    } else if (fsOn && !shOn) {
      modeBadgeText = "☁️ Firestore Only (Sheets Queued)";
      modeBadgeBg = "#eff6ff";
      modeBadgeColor = "#1d4ed8";
      modeDesc = "Cloud Firestore is live; Google Sheets changes are safely queued for lossless catch-up on resume.";
    } else if (!fsOn && shOn) {
      modeBadgeText = "📊 Google Sheets Only (Firestore Queued)";
      modeBadgeBg = "#fef3c7";
      modeBadgeColor = "#92400e";
      modeDesc = "Google Sheets is live; Firestore changes are queued and will reconcile automatically on resume.";
    } else {
      modeBadgeText = "💾 Local Server Cache Only (Both Cloud DBs Paused)";
      modeBadgeBg = "#fef2f2";
      modeBadgeColor = "#991b1b";
      modeDesc = "Edits save to the local server ledger and queue for automatic catch-up when either database resumes.";
    }

    var markup =
      '<div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-bottom:8px;">' +
      '<span style="font-size:0.72rem; font-weight:900; text-transform:uppercase; letter-spacing:0.05em; color:#334155;">⚡ Unified Dual-Database Operating Status</span>' +
      '<span style="background:' +
      modeBadgeBg +
      "; color:" +
      modeBadgeColor +
      '; padding:3px 10px; border-radius:99px; font-size:0.72rem; font-weight:800; border:1px solid rgba(15,23,42,0.12);">' +
      modeBadgeText +
      "</span>" +
      "</div>" +
      '<div style="font-size:0.74rem; color:#475569; margin-bottom:10px; line-height:1.4;">' +
      modeDesc +
      "</div>" +
      '<div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(135px, 1fr)); gap:8px; font-size:0.73rem;">' +
      '<div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px;">' +
      '<div style="color:#64748b; font-size:0.65rem; font-weight:800;">FIRESTORE DB</div>' +
      '<div style="font-weight:800; color:' +
      (fsOn ? "#059669" : "#d97706") +
      ';">' +
      (fsOn ? "● Active" : "⏸ Paused") +
      (pendingFs > 0 ? " (" + pendingFs + " queued)" : "") +
      "</div></div>" +
      '<div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px;">' +
      '<div style="color:#64748b; font-size:0.65rem; font-weight:800;">GOOGLE SHEETS DB</div>' +
      '<div style="font-weight:800; color:' +
      (shOn ? "#059669" : "#d97706") +
      ';">' +
      (shOn ? "● Active" : "⏸ Paused") +
      (pendingSh > 0 ? " (" + pendingSh + " queued)" : "") +
      "</div></div>" +
      '<div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px;">' +
      '<div style="color:#64748b; font-size:0.65rem; font-weight:800;">LIVE BROWSERS</div>' +
      '<div style="font-weight:800; color:#0f172a;">' +
      (clients != null ? clients + " connected" : "Synced via SSE") +
      "</div></div>" +
      '<div style="background:#fff; border:1px solid #e2e8f0; border-radius:8px; padding:8px 10px;">' +
      '<div style="color:#64748b; font-size:0.65rem; font-weight:800;">LAST MODE SYNC</div>' +
      '<div style="font-weight:800; color:#0f172a;">' +
      esc(updatedLabel) +
      "</div></div>" +
      "</div>";

    ["dualDbStatusPanelCloud", "dualDbStatusPanelSheets"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.innerHTML = markup;
    });
  };

  window.fetchLiveDualDbStatus = async function () {
    try {
      var headers = await authHeaders(false);
      var res = await fetch(apiUrl("/api/sync/mode"), { headers: headers });
      if (!res.ok) return;
      var data = await res.json();
      if (data && data.success) {
        window._serverSyncMode = Object.assign({}, window._serverSyncMode || {}, data);
        window.renderDualDbStatusPanels(window._serverSyncMode);
      }
    } catch (_e) {}
  };

  /* ==========================================================================
   * 5. SCHEDULED AUTOMATED LOCAL BACKUPS UI
   * ========================================================================== */
  function formatBytes(bytes) {
    var b = Number(bytes || 0);
    if (b < 1024) return b + " B";
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
    return (b / (1024 * 1024)).toFixed(2) + " MB";
  }

  function renderAutoBackupPanel(schedule, snapshots) {
    var enabledEl = document.getElementById("autoBackupEnabledToggle");
    var freqEl = document.getElementById("autoBackupFrequencySelect");
    var keepEl = document.getElementById("autoBackupRetentionSelect");
    var statusEl = document.getElementById("autoBackupStatusSummary");
    var listEl = document.getElementById("autoBackupSnapshotsList");

    if (schedule) {
      var keepDays = Number(schedule.retentionDays || schedule.retentionCount || 5);
      if (enabledEl) enabledEl.checked = Boolean(schedule.enabled);
      if (freqEl) freqEl.value = schedule.frequency === "weekly" ? "weekly" : "daily";
      if (keepEl) keepEl.value = String(keepDays);
      if (statusEl) {
        var driveTxt = schedule.lastDriveBackupAt
          ? "Last Google Drive Sheet copy: " +
            new Date(schedule.lastDriveBackupAt).toLocaleString() +
            (schedule.lastDriveDeletedCount > 0 ? " (auto-deleted " + schedule.lastDriveDeletedCount + " >" + keepDays + "d old)" : "")
          : (schedule.lastDriveError
            ? "Last Drive check notice: " + schedule.lastDriveError
            : "Scheduled daily full Google Sheet backup to Google Drive (keeps last " + keepDays + " days, auto-deletes >" + keepDays + " days).");
        statusEl.textContent = (schedule.enabled ? "🟢 Active (" + schedule.frequency + ", keep " + keepDays + " days) • " : "⏸️ Disabled • ") + driveTxt;
      }
    }

    if (!listEl) return;
    var items = Array.isArray(snapshots) ? snapshots : [];
    if (items.length === 0) {
      listEl.innerHTML =
        '<div style="padding:12px; text-align:center; color:#94a3b8; font-size:0.76rem;">No local auto-backup snapshots saved yet.</div>';
      return;
    }

    listEl.innerHTML = items
      .map(function (snap) {
        return (
          '<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:8px 12px; border-bottom:1px solid #f1f5f9; font-size:0.76rem;">' +
          '<div><strong style="color:#0f172a;">' +
          esc(snap.filename) +
          '</strong><div style="color:#64748b; font-size:0.68rem;">' +
          esc(new Date(snap.createdAt).toLocaleString()) +
          " • " +
          esc(formatBytes(snap.sizeBytes)) +
          (snap.memberCount != null ? " • " + esc(snap.memberCount) + " members" : "") +
          "</div></div>" +
          '<button type="button" onclick="downloadAutoBackupSnapshot(\'' +
          esc(snap.filename) +
          '\')" style="background:#f0fdf4; border:1px solid #86efac; color:#065f46; padding:5px 10px; border-radius:6px; font-size:0.72rem; font-weight:800; cursor:pointer;">⬇️ Download</button>' +
          "</div>"
        );
      })
      .join("");
  }

  window.loadAutoBackupSchedule = async function () {
    if (!isAdminUser()) return;
    try {
      var headers = await authHeaders(false);
      var res = await fetch(apiUrl("/api/db/backup/schedule"), { headers: headers });
      var data = await res.json();
      if (res.ok && data && data.success) {
        renderAutoBackupPanel(data.schedule, data.snapshots);
      }
    } catch (_e) {}
  };

  window.saveAutoBackupSchedule = async function (runNow) {
    if (!isAdminUser()) {
      toast("🔒 Administrator privileges required.", "error");
      return;
    }
    var enabledEl = document.getElementById("autoBackupEnabledToggle");
    var freqEl = document.getElementById("autoBackupFrequencySelect");
    var keepEl = document.getElementById("autoBackupRetentionSelect");
    var keepDays = keepEl ? Number(keepEl.value) || 5 : 5;
    var body = {
      enabled: enabledEl ? Boolean(enabledEl.checked) : true,
      driveBackupEnabled: true,
      frequency: freqEl ? freqEl.value : "daily",
      retentionCount: keepDays,
      retentionDays: keepDays,
      runNow: Boolean(runNow),
    };
    try {
      var headers = await authHeaders(true);
      var res = await fetch(apiUrl("/api/db/backup/schedule"), {
        method: "POST",
        headers: headers,
        body: JSON.stringify(body),
      });
      var data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error((data && data.error) || "Failed to save backup schedule.");
      }
      renderAutoBackupPanel(data.schedule, data.snapshots);
      if (runNow && typeof window.loadBackupModalSnapshots === "function") {
        window.loadBackupModalSnapshots();
      }
      if (runNow && data.snapshotResult) {
        var drv = data.snapshotResult.driveBackup;
        if (drv && drv.saved) {
          toast(
            "✅ Saved Google Drive backup (" + drv.title + ")" +
              (drv.deletedOldBackupsCount > 0 ? " & removed " + drv.deletedOldBackupsCount + " copy older than " + keepDays + " days." : "."),
            "success"
          );
        } else {
          toast(
            "✅ Local snapshot saved (" + data.snapshotResult.memberCount + " members)" +
              (drv && drv.error ? " — Drive notice: " + drv.error : "."),
            "info"
          );
        }
      } else {
        toast("✅ Daily Google Drive backup schedule updated (keep last " + keepDays + " days).", "success");
      }
    } catch (err) {
      toast("⚠️ " + err.message, "error");
    }
  };

  window.downloadAutoBackupSnapshot = async function (filename) {
    try {
      var headers = await authHeaders(false);
      var res = await fetch(apiUrl("/api/db/backup/auto/" + encodeURIComponent(filename)), { headers: headers });
      if (!res.ok) throw new Error("Unable to download snapshot.");
      var blob = await res.blob();
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 2000);
    } catch (err) {
      toast("⚠️ " + err.message, "error");
    }
  };

  /* ==========================================================================
   * 6. CLIENT-SIDE PHOTO COMPRESSION HELPER (used by loadPhoto)
   * ========================================================================== */
  window.optimizeMemberPhotoFile = function (file, maxDimension, quality) {
    var maxDim = maxDimension || 720;
    var q = quality || 0.8;
    return new Promise(function (resolve) {
      var origSize = file && file.size ? file.size : 0;
      if (!file || !/^image\//i.test(file.type || "") || /svg/i.test(file.type || "")) {
        var fallbackReader = new FileReader();
        fallbackReader.onload = function (ev) {
          resolve({ dataUrl: ev.target.result, file: file, originalBytes: origSize, optimizedBytes: origSize, compressed: false });
        };
        fallbackReader.readAsDataURL(file);
        return;
      }

      var objectUrl = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          if (w > maxDim || h > maxDim) {
            var ratio = Math.min(maxDim / w, maxDim / h);
            w = Math.max(1, Math.round(w * ratio));
            h = Math.max(1, Math.round(h * ratio));
          }
          var canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          var ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);

          var mime = "image/jpeg";
          var dataUrl = canvas.toDataURL(mime, q);
          // Second pass if still > 140 KB
          if (dataUrl.length * 0.75 > 140 * 1024) {
            dataUrl = canvas.toDataURL(mime, 0.68);
          }

          var base64Body = dataUrl.split(",")[1] || "";
          var optBytes = Math.round((base64Body.length * 3) / 4);

          canvas.toBlob(
            function (blob) {
              URL.revokeObjectURL(objectUrl);
              var optimizedFile = file;
              if (blob) {
                var cleanName = String(file.name || "member-photo.jpg").replace(/\.[^.]+$/, "") + ".jpg";
                try {
                  optimizedFile = new File([blob], cleanName, { type: mime, lastModified: Date.now() });
                } catch (_e) {
                  optimizedFile = blob;
                }
              }
              resolve({
                dataUrl: dataUrl,
                file: optimizedFile,
                originalBytes: origSize,
                optimizedBytes: blob ? blob.size : optBytes,
                compressed: origSize > 0 && (blob ? blob.size : optBytes) < origSize,
                width: w,
                height: h,
              });
            },
            mime,
            dataUrl.length * 0.75 > 140 * 1024 ? 0.68 : q
          );
        } catch (_err) {
          URL.revokeObjectURL(objectUrl);
          var r = new FileReader();
          r.onload = function (ev) {
            resolve({ dataUrl: ev.target.result, file: file, originalBytes: origSize, optimizedBytes: origSize, compressed: false });
          };
          r.readAsDataURL(file);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(objectUrl);
        var r = new FileReader();
        r.onload = function (ev) {
          resolve({ dataUrl: ev.target.result, file: file, originalBytes: origSize, optimizedBytes: origSize, compressed: false });
        };
        r.readAsDataURL(file);
      };
      img.src = objectUrl;
    });
  };

  /* ==========================================================================
   * INITIALIZE ON DOM READY
   * ========================================================================== */
  function initEnhancements() {
    registerPwaServiceWorker();
    syncInstallButtonVisibility();
    syncOfflineBanner();

    // Hook into applyRemoteSyncMode so Dual-DB panels update live on SSE events
    if (typeof window.applyRemoteSyncMode === "function" && !window.applyRemoteSyncMode.__enhanced) {
      var origApply = window.applyRemoteSyncMode;
      var wrappedApply = function (syncMode) {
        var res = origApply.apply(this, arguments);
        try {
          window.renderDualDbStatusPanels(Object.assign({}, window._serverSyncMode || {}, syncMode || {}));
        } catch (_e) {}
        return res;
      };
      wrappedApply.__enhanced = true;
      window.applyRemoteSyncMode = wrappedApply;
    }

    // Hook openCloudDbModal & openDataSheetsPortal to refresh dual-DB status panels
    ["openCloudDbModal", "openDataSheetsPortal"].forEach(function (fnName) {
      if (typeof window[fnName] === "function" && !window[fnName].__dualPanelHooked) {
        var origFn = window[fnName];
        var wrapped = function () {
          var res = origFn.apply(this, arguments);
          window.fetchLiveDualDbStatus();
          return res;
        };
        wrapped.__dualPanelHooked = true;
        window[fnName] = wrapped;
      }
    });

    // Hook openBackupDatabaseModal to also load automated backup schedule
    if (typeof window.openBackupDatabaseModal === "function" && !window.openBackupDatabaseModal.__schedHooked) {
      var origOpenBackup = window.openBackupDatabaseModal;
      var wrappedBackup = function () {
        var res = origOpenBackup.apply(this, arguments);
        window.loadAutoBackupSchedule();
        return res;
      };
      wrappedBackup.__schedHooked = true;
      window.openBackupDatabaseModal = wrappedBackup;
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initEnhancements);
  } else {
    initEnhancements();
  }
})();
