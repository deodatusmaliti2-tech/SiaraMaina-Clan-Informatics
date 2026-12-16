    window.openGoogleDriveFolder = function() {
      var folderId = localStorage.getItem("siara_google_drive_folder_id") || "1FmpGhvi2xjl8MVILRIHiGC2x6wpXg2a3";
      var driveFolderUrl = "https://drive.google.com/drive/folders/" + folderId;
      try {
        var a = document.createElement("a");
        a.href = driveFolderUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        if (typeof showToast === "function") showToast("📁 Opening Google Drive Member Photos folder in a new tab...", "success");
      } catch(e) {
        window.open(driveFolderUrl, "_blank");
      }
    };

    window.openDirectGoogleSheet = function() {
      var userEmail = (currentUser && currentUser.email) ? String(currentUser.email).toLowerCase().trim() : "";
      var userRole = !currentUser ? "viewer" : ((userEmail.indexOf("deodatusmaliti") !== -1) ? "admin" : String(currentUser.role || "viewer").toLowerCase().trim());
      if (!currentUser || (userRole !== "admin" && userRole !== "editor")) {
        if (typeof showToast === "function") {
          showToast("🔒 Access Restricted: Open Live Google Sheet is only accessible to Administrators and Editors.", "error");
        }
        return;
      }
      var savedDirect = localStorage.getItem("siara_google_sheet_direct_url") || "";
      var savedUrl = localStorage.getItem("siara_google_sheet_url") || "";
      var webAppUrl = localStorage.getItem("siara_google_webapp_url") || "";
      var defaultSpreadsheetId = window.SIARA_DEFAULT_SPREADSHEET_ID || "1vL7c7VnL1k8QTtF5pmgk0vY5TGHnRfB6RVSJoFeWdvk";
      var defaultSheetUrl = window.SIARA_DEFAULT_SPREADSHEET_URL || ("https://docs.google.com/spreadsheets/d/" + defaultSpreadsheetId + "/edit");

      var spreadsheetId = "";
      [savedDirect, savedUrl, webAppUrl].forEach(function(u) {
        if (!spreadsheetId && u && typeof u === "string") {
          var m = u.match(/\/spreadsheets\/d\/([a-zA-Z0-9_\-]+)/);
          if (m && m[1]) spreadsheetId = m[1];
        }
      });

      // Guarantee for all remote browsers: ALWAYS open the Google Sheet data sheet (NEVER Google Drive)
      if (!spreadsheetId) {
        spreadsheetId = defaultSpreadsheetId;
      }

      var targetEditUrl = "https://docs.google.com/spreadsheets/d/" + spreadsheetId + "/edit";
      localStorage.setItem("siara_google_sheet_direct_url", targetEditUrl);

      try {
        var a = document.createElement("a");
        a.href = targetEditUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        if (typeof showToast === "function") showToast("📊 Opening clan Google Sheet in a new tab...", "success");
      } catch(e) {
        window.open(targetEditUrl, "_blank");
      }
    };

    window.openLinkGoogleSheetConfigModal = function() {
      if (!requirePermission("manageUsers", "🔒 Access Restricted: Only Administrators can configure the linked Google Sheet.")) return;
      var modal = document.getElementById("linkGoogleSheetConfigModal");
      var input = document.getElementById("directSheetUrlModalInput");
      if (input) {
        input.value = localStorage.getItem("siara_google_sheet_direct_url") || window.SIARA_DEFAULT_SPREADSHEET_URL || "https://docs.google.com/spreadsheets/d/1vL7c7VnL1k8QTtF5pmgk0vY5TGHnRfB6RVSJoFeWdvk/edit";
      }
      if (modal) {
        modal.classList.add("open");
        modal.style.removeProperty("display");
        modal.style.setProperty("display", "flex", "important");
      } else {
        openGoogleSheetsImportModal();
      }
    };

    window.saveAndOpenLinkedSheetFromModal = async function() {
      if (!requirePermission("manageUsers", "🔒 Access Restricted: Only Administrators can update the linked Google Sheet.")) return;
      var input = document.getElementById("directSheetUrlModalInput");
      var val = input ? input.value.trim() : "";
      if (!val) {
        val = window.SIARA_DEFAULT_SPREADSHEET_URL || "https://docs.google.com/spreadsheets/d/1vL7c7VnL1k8QTtF5pmgk0vY5TGHnRfB6RVSJoFeWdvk/edit";
      }

      var match = val.match(/\/spreadsheets\/d\/([a-zA-Z0-9_\-]+)/);
      var sheetId = (match && match[1]) ? match[1] : (window.SIARA_DEFAULT_SPREADSHEET_ID || "1vL7c7VnL1k8QTtF5pmgk0vY5TGHnRfB6RVSJoFeWdvk");
      var targetEditUrl = "https://docs.google.com/spreadsheets/d/" + sheetId + "/edit";
      localStorage.setItem("siara_google_sheet_direct_url", targetEditUrl);
      localStorage.setItem("siara_google_sheet_url", targetEditUrl);
      window.SIARA_DEFAULT_SPREADSHEET_URL = targetEditUrl;
      window.SIARA_DEFAULT_SPREADSHEET_ID = sheetId;

      closeModal("linkGoogleSheetConfigModal");

      try {
        var authHeaders = (typeof getAuthApiHeaders === "function") ? await getAuthApiHeaders(true) : { "Content-Type": "application/json" };
        fetch(getBackendApiUrl("/api/db/spreadsheet"), {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ spreadsheetId: sheetId, sheetUrl: targetEditUrl })
        }).catch(function() {});
      } catch(e) {}

      try {
        var a = document.createElement("a");
        a.href = targetEditUrl;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } catch(e) {
        window.open(targetEditUrl, "_blank");
      }

      if (typeof showToast === "function") showToast("✅ Linked Google Sheet opened!", "success");
    };

    window.openDataSheetsPortal = function() {
      var email = (currentUser && currentUser.email) ? String(currentUser.email).toLowerCase().trim() : "";
      var role = !currentUser ? "viewer" : ((email.indexOf("deodatusmaliti") !== -1) ? "admin" : String(currentUser.role || "viewer").toLowerCase().trim());
      if (!currentUser || (role !== "admin" && role !== "editor")) {
        if (typeof showToast === "function") {
          showToast("🔒 Access Restricted: Data Sheets is only accessible to Administrators and Editors.", "error");
        }
        return;
      }
      if (typeof openGoogleSheetsImportModal === "function") {
        openGoogleSheetsImportModal();
      }
      if (typeof window.updateSheetsAutoSyncUI === "function") {
        window.updateSheetsAutoSyncUI();
      }
    };

    window.exportAllMembersToGoogleWebApp = async function() {
      if (!canCurrentUserAddMembers()) {
        if (typeof showToast === "function") showToast("🔒 Access Restricted: Sign in as an Administrator or Editor to export to Google Sheets.", "error");
        return;
      }
      var webAppUrl = window.getGoogleWebAppUrl();
      if (!webAppUrl) {
        showToast("Please set up your Google Apps Script Web App URL first.", "error");
        openGoogleAppsScriptModal();
        return;
      }
      if (!Array.isArray(records) || records.length === 0) {
        showToast("No member records found to export.", "info");
        return;
      }

      showToast("🔍 Checking Google Sheet data for differences...", "info");
      var sheetRecords = [];
      try {
        if (typeof window.GoogleSheetsDB !== "undefined" && typeof window.GoogleSheetsDB.readAllMembers === "function") {
          sheetRecords = await window.GoogleSheetsDB.readAllMembers();
        }
      } catch(e) {
        console.warn("Could not read sheet records for comparison (proceeding with export):", e);
      }

      var activeMembers = records.filter(function(m) {
        if (!m || typeof m !== "object") return false;
        if (m.deleted || m.active === false) return false;
        if (!m.firstName && !m.lastName && !m.email && !m.clanMemberNumber && !m.first_name && !m.last_name) return false;
        return true;
      }).map(function(m) {
        var copy = Object.assign({}, m);
        var rawId = String(copy.id || copy.recordId || copy["Member ID"] || "").trim();
        var uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (uuidRegex.test(rawId) || !rawId) {
          if (uuidRegex.test(rawId)) {
            console.warn("🛡️ Strict export validation: Rejecting random UUID from Member ID column:", rawId);
          }
          copy.id = copy.clanMemberNumber || copy["Clan Member Number"] || (copy.firstName ? (String(copy.firstName).toLowerCase() + (copy.lastName ? '_' + String(copy.lastName).toLowerCase() : '')) : 'rec_member');
          copy.recordId = copy.id;
        }
        return copy;
      });

      var sheetMapById = {};
      var sheetMapByEmail = {};
      sheetRecords.forEach(function(sr) {
        var sId = String(sr.id || sr.clanMemberNumber || "").trim().toLowerCase();
        var sEmail = String(sr.email || "").trim().toLowerCase();
        if (sId) sheetMapById[sId] = sr;
        if (sEmail) sheetMapByEmail[sEmail] = sr;
      });

      var differences = [];
      activeMembers.forEach(function(am) {
        var amId = String(am.id || am.clanMemberNumber || "").trim().toLowerCase();
        var amEmail = String(am.email || "").trim().toLowerCase();

        var existingSheetRec = (amId && sheetMapById[amId]) || (amEmail && sheetMapByEmail[amEmail]);

        if (!existingSheetRec) {
          differences.push(am);
        } else {
          var isDifferent = 
            String(am.firstName || "").trim() !== String(existingSheetRec.firstName || "").trim() ||
            String(am.lastName || "").trim() !== String(existingSheetRec.lastName || "").trim() ||
            String(am.clanMemberNumber || "").trim() !== String(existingSheetRec.clanMemberNumber || "").trim() ||
            String(am.sex || am.gender || "").trim() !== String(existingSheetRec.sex || existingSheetRec.gender || "").trim() ||
            String(am.dob || "").trim() !== String(existingSheetRec.dob || "").trim() ||
            String(am.phone || "").trim() !== String(existingSheetRec.phone || "").trim() ||
            String(am.email || "").trim() !== String(existingSheetRec.email || "").trim() ||
            String(am.occupation || "").trim() !== String(existingSheetRec.occupation || "").trim();

          if (isDifferent) {
            differences.push(am);
          }
        }
      });

      if (sheetRecords.length > 0 && differences.length === 0) {
        showToast("✅ App data and Google Sheet data are already exactly the same. No differences to export!", "success");
        closeModal('googleSheetsExportModal');
        return;
      }

      var membersToExport = sheetRecords.length === 0 ? activeMembers : differences;

      showToast("🚀 Exporting " + membersToExport.length + " member difference(s) to Google Sheet...", "info");

      try {
        var batchPushRes = await window.pushMemberToGoogleWebApp(membersToExport);
        if (batchPushRes && batchPushRes.success) {
          showToast("✅ Successfully exported " + membersToExport.length + " member difference(s) to Google Sheet!", "success");
          closeModal('googleSheetsExportModal');
          return;
        }
        throw new Error((batchPushRes && batchPushRes.error) || "Batch export returned unsuccessful status");
      } catch (err) {
        console.warn("Batch export notice, trying sequential export fallback:", err);
        var successCount = 0;
        for (var i = 0; i < membersToExport.length; i++) {
          try {
            var singleRes = await window.pushMemberToGoogleWebApp(membersToExport[i]);
            if (singleRes && singleRes.success) successCount++;
          } catch (e) {}
        }
        showToast(
          successCount > 0
            ? ("✅ Export complete: " + successCount + " of " + membersToExport.length + " record(s) saved to Google Sheet.")
            : "⚠️ Could not reach Google Sheet Web App right now. Please try again in a moment.",
          successCount > 0 ? "success" : "error"
        );
        closeModal('googleSheetsExportModal');
      }
    };

    window.openGoogleSheetsExportModal = function() {
      if (!canCurrentUserAddMembers()) {
        if (typeof showToast === "function") showToast("🔒 Access Restricted: Sign in as an Administrator or Editor to export to Google Sheets.", "error");
        return;
      }
      var modal = document.getElementById("googleSheetsExportModal");
      var input = document.getElementById("googleSheetExportUrlInput");
      if (input) {
        input.value = localStorage.getItem("siara_google_webapp_url") || localStorage.getItem("siara_google_sheet_url") || "";
      }
      if (modal) {
        modal.classList.add("open");
        modal.style.removeProperty("display");
        modal.style.setProperty("display", "flex", "important");
      }
    };

    window.openGoogleSheetsImportModal = function() {
      var email = (currentUser && currentUser.email) ? String(currentUser.email).toLowerCase().trim() : "";
      var role = !currentUser ? "viewer" : ((email.indexOf("deodatusmaliti") !== -1) ? "admin" : String(currentUser.role || "viewer").toLowerCase().trim());
      if (!currentUser || (role !== "admin" && role !== "editor") || !requirePermission("importCsv", "You do not have permission to access Data Sheets.")) {
        if (typeof showToast === "function" && (!currentUser || (role !== "admin" && role !== "editor"))) {
          showToast("🔒 Access Restricted: Data Sheets is only accessible to Administrators and Editors.", "error");
        }
        return;
      }
      var modal = document.getElementById("googleSheetsImportModal");
      var input = document.getElementById("googleSheetUrlInput");
      if (input) {
        var defUrl = "https://script.google.com/macros/s/AKfycbyLlYZ3pw4-5ENtn_wf6tInqNRAPmHCdDmzJx40g2hUPNVyK3XOcleP9_MaGqktg6V2/exec";
        var val = localStorage.getItem("siara_google_sheet_url") || localStorage.getItem("siara_google_webapp_url") || defUrl;
        if (!localStorage.getItem("siara_google_sheet_url")) {
          localStorage.setItem("siara_google_sheet_url", defUrl);
        }
        input.value = val;
      }
      if (typeof window.updateSheetsAutoSyncUI === "function") {
        window.updateSheetsAutoSyncUI();
      }
      if (modal) {
        modal.classList.add("open");
        modal.style.removeProperty("display");
        modal.style.setProperty("display", "flex", "important");
      }
    };

    window.openGoogleAppsScriptModal = function() {
      var role = (typeof currentUser !== "undefined" && currentUser && currentUser.role) ? currentUser.role.toLowerCase() : "viewer";
      if (role === "viewer") {
        if (typeof showToast === "function") showToast("❌ Permission Denied: Viewers do not have access to Google Apps Script & Drive setup.", "error");
        return;
      }
      var modal = document.getElementById("googleAppsScriptModal");
      var input = document.getElementById("googleWebAppUrlInput");
      if (input) {
        var existing = localStorage.getItem("siara_google_webapp_url") || "";
        if (!existing) {
          existing = "https://script.google.com/macros/s/AKfycbyLlYZ3pw4-5ENtn_wf6tInqNRAPmHCdDmzJx40g2hUPNVyK3XOcleP9_MaGqktg6V2/exec";
          localStorage.setItem("siara_google_webapp_url", existing);
        }
        input.value = existing;
      }
      if (modal) {
        modal.classList.add("open");
        modal.style.removeProperty("display");
        modal.style.setProperty("display", "flex", "important");
      }
    };

    window.getGoogleWebAppUrl = function() {
      var url = localStorage.getItem("siara_google_webapp_url") || "";
      if (!url || url.includes("YOUR_SHEET_ID")) {
        var sheetUrl = localStorage.getItem("siara_google_sheet_url") || "";
        if (sheetUrl && (sheetUrl.includes("script.google.com") || sheetUrl.startsWith("/api/sheets"))) {
          url = sheetUrl;
        }
      }
      if (!url || url.includes("YOUR_SHEET_ID")) {
        url = window.SIARA_DEFAULT_GOOGLE_SHEET_URL || "https://script.google.com/macros/s/AKfycbyLlYZ3pw4-5ENtn_wf6tInqNRAPmHCdDmzJx40g2hUPNVyK3XOcleP9_MaGqktg6V2/exec";
        try {
          localStorage.setItem("siara_google_webapp_url", url);
          localStorage.setItem("siara_google_sheet_url", url);
        } catch(e) {}
      }
      return url;
    };

    function sanitizeMemberForExport(m) {
      if (!m || typeof m !== "object") return m;
      var copy = Object.assign({}, m);

      var cNum = String(copy.clanMemberNumber || copy["Clan Member Number"] || "").trim();
      if (!cNum || cNum === "Assigned when saved" || cNum.includes("Assigned")) {
        if (typeof clanMemberNumber === "function") {
          cNum = clanMemberNumber(copy);
        } else {
          cNum = "CLAN " + String((records ? records.length : 0) + 1).padStart(6, "0");
        }
      }
      copy.clanMemberNumber = cNum;
      copy["Clan Member Number"] = cNum;

      var rawId = String(copy.id || copy.recordId || copy["Member ID"] || "").trim();
      if (!rawId || rawId.includes("Assigned")) {
        copy.id = cNum || ("rec_" + Date.now());
        copy.recordId = copy.id;
        copy["Member ID"] = copy.id;
      } else {
        copy.id = rawId;
        copy.recordId = rawId;
        copy["Member ID"] = rawId;
      }

      var p = String(copy.photo || copy.storedPhoto || copy.photoUrl || copy.photoFile || copy["Photo"] || copy["Photo URL"] || "").trim();
      // Google Sheets cells reject payloads >50,000 chars and duplicating inline base64 across 6 fields bloats HTTP requests
      if (p.startsWith("data:image/") && p.length > 40000) {
        p = "";
      }
      copy.photo = p;
      copy.storedPhoto = p;
      copy.photoUrl = p;
      copy["Photo"] = p;
      copy["Photo URL"] = p;
      copy["Passport-Style Image"] = p;

      var cleanSheetVal = function(v) {
        if (v === undefined || v === null) return "";
        var s = String(v).trim();
        return s.toLowerCase() === "not recorded" ? "" : s;
      };

      var branchDisplayMap = {
        heritage: "Foundational Ancestry",
        siara: "Siara Branch",
        maina: "Maina Branch",
        maliti: "Maliti Family"
      };
      var rawBranch = cleanSheetVal(copy.branchType !== undefined ? copy.branchType : (copy.familyClan !== undefined ? copy.familyClan : copy["Family Clan"]));
      var branchDisplay = rawBranch ? (branchDisplayMap[rawBranch.toLowerCase()] || rawBranch) : "";
      copy.branchType = branchDisplay;
      copy.familyClan = branchDisplay;
      copy["Family Clan"] = branchDisplay;

      var orgVal = cleanSheetVal(copy.organization !== undefined && copy.organization !== null ? copy.organization : (copy.employer || ""));
      copy.organization = orgVal;
      copy.employer = orgVal;
      copy["Organisation / Employer"] = orgVal;

      var locVal = cleanSheetVal(copy.location !== undefined && copy.location !== null ? copy.location : (copy.residence || ""));
      copy.location = locVal;
      copy.residence = locVal;
      copy["Current Location"] = locVal;

      var narVal = cleanSheetVal(copy.narrative !== undefined && copy.narrative !== null ? copy.narrative : (copy.biography || copy.historicalLocation || ""));
      copy.narrative = narVal;
      copy.biography = narVal;
      copy.historicalLocation = narVal;
      copy["Historical Narrative"] = narVal;
      copy["Historical Location"] = narVal;

      var crsVal = cleanSheetVal(copy.course !== undefined && copy.course !== null ? copy.course : (copy.courseOfStudy || ""));
      copy.course = crsVal;
      copy.courseOfStudy = crsVal;
      copy["Course / Area of Study"] = crsVal;

      var empVal = cleanSheetVal(copy.employment !== undefined && copy.employment !== null ? copy.employment : (copy.employmentStatus || ""));
      copy.employment = empVal;
      copy.employmentStatus = empVal;
      copy["Employment Status"] = empVal;

      var pobVal = cleanSheetVal(copy.placeOfBirth !== undefined && copy.placeOfBirth !== null ? copy.placeOfBirth : (copy.pob || ""));
      copy.placeOfBirth = pobVal;
      copy.pob = pobVal;
      copy["Place of Birth"] = pobVal;

      copy.sex = cleanSheetVal(copy.sex !== undefined ? copy.sex : copy["Sex"]);
      copy["Sex"] = copy.sex;
      copy.causeOfDeath = cleanSheetVal(copy.causeOfDeath !== undefined ? copy.causeOfDeath : copy["Cause of Death"]);
      copy["Cause of Death"] = copy.causeOfDeath;
      copy.maritalStatus = cleanSheetVal(copy.maritalStatus !== undefined ? copy.maritalStatus : copy["Marital Status"]);
      copy["Marital Status"] = copy.maritalStatus;
      copy.education = cleanSheetVal(copy.education !== undefined ? copy.education : copy["Education Level"]);
      copy["Education Level"] = copy.education;
      copy.religion = cleanSheetVal(copy.religion !== undefined ? copy.religion : copy["Religious Affiliation"]);
      copy["Religious Affiliation"] = copy.religion;
      copy.denomination = cleanSheetVal(copy.denomination !== undefined ? copy.denomination : copy["Denomination / Tradition"]);
      copy["Denomination / Tradition"] = copy.denomination;

      var hasExplicitLife = Object.prototype.hasOwnProperty.call(copy, "lifeStatus") || Object.prototype.hasOwnProperty.call(copy, "Life Status");
      var rawLife = cleanSheetVal(copy.lifeStatus !== undefined ? copy.lifeStatus : copy["Life Status"]);
      var rawLifeLow = rawLife.toLowerCase();
      var isDec = copy.deceased === true || copy.deceased === "true" || String(copy.deceased || "").trim().toLowerCase() === "deceased" || rawLifeLow === "deceased";
      var resolvedLife = "";
      if (isDec) {
        resolvedLife = "Deceased";
      } else if (rawLifeLow === "living" || rawLifeLow === "alive") {
        resolvedLife = "Living";
      } else if (hasExplicitLife && rawLife === "") {
        resolvedLife = "";
      } else if (!hasExplicitLife && (copy.deceased === false || copy.deceased === "false")) {
        resolvedLife = "Living";
      }
      copy.lifeStatus = resolvedLife;
      copy["Life Status"] = resolvedLife;
      copy.deceased = resolvedLife === "Deceased" ? true : (resolvedLife === "Living" ? false : "");

      copy["First Name"] = String(copy.firstName || "").trim();
      copy["Middle Name"] = String(copy.middleName || "").trim();
      copy["Last Name"] = String(copy.lastName || "").trim();
      copy["Occupation / Profession"] = cleanSheetVal(copy.occupation);
      copy["Telephone"] = String(copy.phone || "").trim();
      copy["WhatsApp"] = String(copy.whatsapp || "").trim();
      copy["Email Address"] = String(copy.email || "").trim();

      return copy;
    }

    async function parseSheetsProxyResponse(res) {
      var rawText = "";
      try {
        rawText = await res.text();
      } catch (readErr) {
        return { isJson: false, isHtml: false, status: res.status, data: null, error: "Could not read server response" };
      }
      var trimmed = String(rawText || "").trim();
      if (trimmed) {
        try {
          var parsed = JSON.parse(trimmed);
          return { isJson: true, isHtml: false, status: res.status, data: parsed, error: parsed && parsed.error ? String(parsed.error) : "" };
        } catch (parseErr) {}
      }
      var isHtml = /^\s*<(!doctype|html|head|body)/i.test(trimmed);
      var titleMatch = isHtml ? trimmed.match(/<title[^>]*>([\s\S]*?)<\/title>/i) : null;
      var cleanSummary = (titleMatch && titleMatch[1])
        ? titleMatch[1].replace(/\s+/g, " ").trim()
        : (trimmed.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || ("HTTP " + res.status));
      return { isJson: false, isHtml: isHtml, status: res.status, data: null, error: cleanSummary };
    }

    async function directPushToGoogleWebApp(webAppUrl, sanitizedChunk) {
      await fetch(webAppUrl, {
        method: "POST",
        mode: "no-cors",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(sanitizedChunk)
      });
      return { success: true, fallback: "direct_no_cors" };
    }

    window.pushMemberToGoogleWebApp = async function(memberOrMembers) {
      if (!canCurrentUserAddMembers()) return { success: false, error: "Administrator or Editor permissions required." };
      var webAppUrl = window.getGoogleWebAppUrl();
      if (!webAppUrl) return { success: false, reason: "No webAppUrl configured" };
      try {
        var host = window.location.hostname;
        var isStaticHost = host && host.includes("github.io");
        var isArray = Array.isArray(memberOrMembers);
        var sanitizedAll = isArray
          ? memberOrMembers.filter(Boolean).map(sanitizeMemberForExport)
          : [sanitizeMemberForExport(memberOrMembers)].filter(Boolean);
        if (sanitizedAll.length === 0) return { success: false, error: "No valid member records to push." };

        // Chunk large batches into small slices to prevent Cloud Run 413 payload or 504 gateway timeout HTML responses
        var CHUNK_SIZE = 15;
        var chunks = [];
        for (var ci = 0; ci < sanitizedAll.length; ci += CHUNK_SIZE) {
          chunks.push(sanitizedAll.slice(ci, ci + CHUNK_SIZE));
        }

        if (typeof getBackendApiUrl !== "function") {
          for (var sIdx = 0; sIdx < chunks.length; sIdx++) {
            var directChunk = chunks[sIdx].length === 1 && !isArray ? chunks[sIdx][0] : chunks[sIdx];
            await directPushToGoogleWebApp(webAppUrl, directChunk);
          }
          console.log("Pushed to Google Sheets Web App directly (no-cors mode)");
          return { success: true, fallback: "direct_no_cors", count: sanitizedAll.length };
        }

        var pushHeaders = (typeof getAuthApiHeaders === "function") ? await getAuthApiHeaders(true) : { "Content-Type": "application/json" };
        var lastResult = { success: true, count: sanitizedAll.length };
        var pushTimeoutMs = isStaticHost ? 11000 : 15000;

        for (var idx = 0; idx < chunks.length; idx++) {
          var chunk = chunks[idx];
          var bodyPayload = (chunk.length === 1 && !isArray)
            ? { webAppUrl: webAppUrl, member: chunk[0] }
            : { webAppUrl: webAppUrl, members: chunk };

          var chunkOk = false;
          var chunkErr = "";

          for (var attempt = 0; attempt < 2; attempt++) {
            try {
              var pushCtrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
              var pushTimer = pushCtrl ? setTimeout(function() { try { pushCtrl.abort(); } catch(_) {} }, pushTimeoutMs) : null;
              var res;
              try {
                res = await fetch(getBackendApiUrl("/api/sheets/push"), {
                  method: "POST",
                  headers: pushHeaders,
                  body: JSON.stringify(bodyPayload),
                  signal: pushCtrl ? pushCtrl.signal : undefined
                });
              } finally {
                if (pushTimer) clearTimeout(pushTimer);
              }
              var parsedRes = await parseSheetsProxyResponse(res);
              if (parsedRes.isJson && parsedRes.data) {
                lastResult = parsedRes.data;
                if (res.ok && parsedRes.data.success !== false) {
                  chunkOk = true;
                  break;
                }
                chunkErr = parsedRes.error || ("HTTP " + res.status);
                if (res.status < 500 && res.status !== 429) break;
              } else {
                // Received non-JSON/HTML gateway response (e.g. 502/503/504/413 from proxy)
                chunkErr = parsedRes.error || ("HTTP " + res.status);
                if (attempt === 0 && (res.status === 502 || res.status === 503 || res.status === 504)) {
                  await new Promise(function(r) { setTimeout(r, 1200); });
                  continue;
                }
                break;
              }
            } catch (netErr) {
              chunkErr = (netErr && netErr.message) || String(netErr);
              if (attempt === 0) {
                await new Promise(function(r) { setTimeout(r, 1000); });
                continue;
              }
            }
          }

          if (!chunkOk) {
            // Graceful direct fallback when backend proxy is unreachable or returned a transient gateway error
            try {
              var fallbackPayload = (chunk.length === 1 && !isArray) ? chunk[0] : chunk;
              await directPushToGoogleWebApp(webAppUrl, fallbackPayload);
              console.warn("[pushMemberToGoogleWebApp] Proxy returned non-JSON/transient error (" + chunkErr + "); delivered via direct Google Web App fallback.");
              lastResult = { success: true, fallback: "direct_no_cors", count: sanitizedAll.length };
            } catch (fbErr) {
              console.warn("[pushMemberToGoogleWebApp] Sync notice:", chunkErr || fbErr.message);
              return { success: false, error: chunkErr || fbErr.message || "Google Sheets sync failed" };
            }
          }
        }

        console.log("Pushed to Google Sheets Web App via Proxy:", lastResult);
        return lastResult;
      } catch (err) {
        console.warn("[pushMemberToGoogleWebApp] Notice:", err && err.message ? err.message : err);
        return { success: false, error: (err && err.message) || String(err) };
      }
    };

    window.deleteMemberFromGoogleWebApp = async function(id, email, name, memberObj) {
      if (!canCurrentUserAddMembers()) return { success: false, error: "Administrator or Editor permissions required." };
      var webAppUrl = window.getGoogleWebAppUrl();
      if (!webAppUrl) return { success: false, reason: "No webAppUrl configured" };
      try {
        var host = window.location.hostname;
        var isStaticHost = host && host.includes("github.io");
        var controller = new AbortController();
        var timeout = setTimeout(function() { controller.abort(); }, isStaticHost ? 11000 : 15000);

        var rec = memberObj || (typeof findRecord === "function" ? findRecord(id) : null) || (typeof records !== "undefined" && Array.isArray(records) ? records.find(function(r) { return r && (r.id === id || r.recordId === id); }) : null);
        var cNum = rec ? (rec.clanMemberNumber || rec["Clan Member Number"] || "") : "";
        var emailVal = email || (rec ? rec.email : "") || "";
        var firstNameVal = rec ? (rec.firstName || rec.first_name || "") : "";
        var middleNameVal = rec ? (rec.middleName || rec.middle_name || "") : "";
        var lastNameVal = rec ? (rec.lastName || rec.last_name || "") : "";
        var fullNameVal = name || (firstNameVal + " " + middleNameVal + " " + lastNameVal).replace(/\s+/g, " ").trim();
        var simpleFullNameVal = (firstNameVal + " " + lastNameVal).replace(/\s+/g, " ").trim();

        var idsToMatch = [id, cNum, emailVal, fullNameVal, simpleFullNameVal, firstNameVal].filter(function(v) {
          return Boolean(v && String(v).trim());
        });

        if (typeof getBackendApiUrl === "function") {
          try {
            var delHeaders = (typeof getAuthApiHeaders === "function") ? await getAuthApiHeaders(true) : { "Content-Type": "application/json" };
            var res = await fetch(getBackendApiUrl("/api/sheets/delete"), {
              method: "POST",
              headers: delHeaders,
              body: JSON.stringify({
                webAppUrl: webAppUrl,
                id: idsToMatch.join(",") || id,
                clanMemberNumber: cNum,
                email: emailVal,
                firstName: firstNameVal,
                lastName: lastNameVal,
                name: fullNameVal,
                ids: idsToMatch,
                action: "delete"
              }),
              signal: controller.signal
            });
            clearTimeout(timeout);
            var parsedDel = await parseSheetsProxyResponse(res);
            if (res.ok && parsedDel.isJson && parsedDel.data && parsedDel.data.success !== false) {
              console.log("Deleted member from Google Sheets via Proxy:", parsedDel.data);
              return parsedDel.data;
            }
          } catch (proxyDelErr) {
            clearTimeout(timeout);
            console.warn("Google Web App proxy delete notice, falling back to direct:", proxyDelErr);
          }
        } else {
          clearTimeout(timeout);
        }
        var fallbackDelUrl = webAppUrl + "?action=delete&id=" + encodeURIComponent(id || "") + "&clanMemberNumber=" + encodeURIComponent(cNum) + "&email=" + encodeURIComponent(emailVal) + "&ids=" + encodeURIComponent(idsToMatch.join(","));
        await fetch(fallbackDelUrl, { method: "GET", mode: "no-cors" });
        return { success: true, fallback: "direct_no_cors" };
      } catch (err) {
        console.warn("Google Web App delete notice (non-blocking):", err);
        return { success: false, error: err.message };
      }
    };

    window.batchDeleteMembersFromGoogleWebApp = async function(ids, memberObjects) {
      if (!canCurrentUserAddMembers()) return { success: false, error: "Administrator or Editor permissions required." };
      if (!Array.isArray(ids) || ids.length === 0) return { success: true, count: 0 };
      var webAppUrl = window.getGoogleWebAppUrl();
      if (!webAppUrl) return { success: false, reason: "No webAppUrl configured" };
      try {
        var host = window.location.hostname;
        var isStaticHost = host && host.includes("github.io");
        var controller = new AbortController();
        var timeout = setTimeout(function() { controller.abort(); }, isStaticHost ? 15000 : 45000);

        var expandedIds = new Set();
        var recsList = Array.isArray(memberObjects) ? memberObjects : [];
        ids.forEach(function(targetId) {
          if (!targetId) return;
          expandedIds.add(String(targetId).trim());
          var rec = recsList.find(function(r) { return r && (r.id === targetId || r.recordId === targetId); }) ||
                    (typeof findRecord === "function" ? findRecord(targetId) : null) ||
                    (typeof records !== "undefined" && Array.isArray(records) ? records.find(function(r) { return r && (r.id === targetId || r.recordId === targetId); }) : null);
          if (rec) {
            if (rec.id) expandedIds.add(String(rec.id).trim());
            if (rec.recordId) expandedIds.add(String(rec.recordId).trim());
            if (rec.clanMemberNumber) expandedIds.add(String(rec.clanMemberNumber).trim());
            if (rec["Clan Member Number"]) expandedIds.add(String(rec["Clan Member Number"]).trim());
            if (rec.email) expandedIds.add(String(rec.email).trim());
            if (rec["Email Address"]) expandedIds.add(String(rec["Email Address"]).trim());
            var fn = String(rec.firstName || rec.first_name || "").trim();
            var mn = String(rec.middleName || rec.middle_name || "").trim();
            var ln = String(rec.lastName || rec.last_name || "").trim();
            var full = (fn + " " + mn + " " + ln).replace(/\s+/g, " ").trim();
            var simpleFull = (fn + " " + ln).replace(/\s+/g, " ").trim();
            if (full && full.length > 2) expandedIds.add(full);
            if (simpleFull && simpleFull.length > 2) expandedIds.add(simpleFull);
            if (fn && ln) {
              expandedIds.add((fn + "_" + ln).toLowerCase());
            }
            if (fn && !rec.clanMemberNumber && !rec.email) {
              expandedIds.add(fn);
            }
          }
        });
        var allIdsArray = Array.from(expandedIds).filter(Boolean);

        if (typeof getBackendApiUrl === "function") {
          try {
            var batchDelHeaders = (typeof getAuthApiHeaders === "function") ? await getAuthApiHeaders(true) : { "Content-Type": "application/json" };
            var res = await fetch(getBackendApiUrl("/api/sheets/delete"), {
              method: "POST",
              headers: batchDelHeaders,
              body: JSON.stringify({ webAppUrl: webAppUrl, id: allIdsArray.join(","), ids: allIdsArray, action: "delete" }),
              signal: controller.signal
            });
            clearTimeout(timeout);
            var parsedBatchDel = await parseSheetsProxyResponse(res);
            if (res.ok && parsedBatchDel.isJson && parsedBatchDel.data && parsedBatchDel.data.success !== false) {
              return parsedBatchDel.data;
            }
          } catch (proxyBatchErr) {
            clearTimeout(timeout);
            console.warn("Google Web App proxy batch delete notice, falling back to direct:", proxyBatchErr);
          }
        } else {
          clearTimeout(timeout);
        }
        var fallbackBatchUrl = webAppUrl + "?action=delete&id=" + encodeURIComponent(allIdsArray.join(",")) + "&ids=" + encodeURIComponent(allIdsArray.join(","));
        await fetch(fallbackBatchUrl, { method: "GET", mode: "no-cors" });
        return { success: true, count: allIdsArray.length, fallback: "direct_no_cors" };
      } catch (err) {
        console.warn("Google Web App batch delete notice (non-blocking):", err);
        return { success: false, error: err.message };
      }
    };


    function canonicalMemberIdKey(val) {
      return String(val || "").trim().replace(/\s+/g, "-").toLowerCase();
    }
    window.canonicalMemberIdKey = canonicalMemberIdKey;

    function deduplicateClanRecords(list) {
      if (!Array.isArray(list)) return [];
      var idMap = new Map();
      var clanNumMap = new Map();
      var emailMap = new Map();
      var cleaned = [];

      list.forEach(function(r) {
        if (!r) return;
        var rId = String(r.id || r.recordId || "").trim();
        var normIdKey = canonicalMemberIdKey(rId);
        var rawClan = String(r.clanMemberNumber || "").trim().toUpperCase();
        var isExplicitClanNum = /^CLAN/i.test(rawClan) || (/^[0-9]+$/.test(rawClan) && !rawClan.includes("MALITI") && !rawClan.includes("SIARA"));
        var clanNum = isExplicitClanNum ? rawClan.replace(/\s+/g, "-") : "";
        var emailKey = String(r.email || "").trim().toLowerCase();
        var fn = normalizedName(r.firstName);
        var ln = normalizedName(r.lastName);
        var mn = normalizedName(r.middleName);

        // Ensure James Siara and Helena Shayo are never spouses
        var isJames = (rId === "siara" || (fn === "james" && ln === "siara"));
        var isHelena = (fn === "helena" && (ln === "shayo" || mn.indexOf("elias") !== -1));
        if (isJames && r.spouseId) {
          r.spouseId = "";
        }
        if (isHelena && r.spouseId) {
          r.spouseId = "";
        }

        // Filter out accidental empty draft row "BY"
        if (fn === "by" && !ln && !clanNum && !emailKey) {
          return;
        }

        // Strict persistent deletion suppression
        if (r.deleted === true || r.active === false || r.status === "deleted") {
          return;
        }
        if (typeof isMemberDeleted === "function" && isMemberDeleted(rId, emailKey, clanNum, fn, ln)) {
          return;
        }
        if (window._recentlyDeletedMemberIds && (
          window._recentlyDeletedMemberIds.has(rId) ||
          (rId && window._recentlyDeletedMemberIds.has(rId.replace(/\s+/g, "-"))) ||
          (clanNum && window._recentlyDeletedMemberIds.has(clanNum)) ||
          (emailKey && window._recentlyDeletedMemberIds.has(emailKey))
        )) {
          return;
        }

        if (/^CLAN\s+\d+$/i.test(rId)) {
          rId = rId.replace(/\s+/g, "-").toUpperCase();
          r.id = rId;
          normIdKey = canonicalMemberIdKey(rId);
        }
        if (!rId) {
          rId = "rec_" + Math.random().toString(36).substring(2, 9);
          r.id = rId;
          normIdKey = canonicalMemberIdKey(rId);
        }
        r.recordId = rId;

        var existing = null;
        if (clanNum && clanNumMap.has(clanNum)) existing = clanNumMap.get(clanNum);
        else if (normIdKey && idMap.has(normIdKey)) existing = idMap.get(normIdKey);
        else if (emailKey && emailMap.has(emailKey)) existing = emailMap.get(emailKey);

        if (existing) {
          Object.keys(r).forEach(function(k) {
            if (r[k] !== undefined && r[k] !== "" && r[k] !== null && r[k] !== "Not Recorded") {
              if (k === "id" || k === "recordId") {
                if (!existing.id) existing.id = r[k];
              } else {
                if (!existing[k] || existing[k] === "Not Recorded") {
                  existing[k] = r[k];
                }
              }
            }
          });
        } else {
          if (normIdKey) idMap.set(normIdKey, r);
          if (clanNum) clanNumMap.set(clanNum, r);
          if (emailKey) emailMap.set(emailKey, r);
          cleaned.push(r);
        }
      });
      return cleaned;
    }
    window.deduplicateClanRecords = deduplicateClanRecords;

    function mergeServerAndLocalRecords(serverList, localList) {
      if (Array.isArray(serverList) && serverList.length > 0) {
        var map = new Map();
        serverList.forEach(function(m) {
          if (!m) return;
          var mId = String(m.id || m.recordId || "").trim();
          if (!mId) return;
          if (m.deleted === true || m.active === false || m.status === "deleted") return;
          if (typeof isMemberDeleted === "function" && isMemberDeleted(mId, m.email, m.clanMemberNumber, m.firstName, m.lastName)) return;
          map.set(mId, m);
        });

        // Only overlay active pending unpushed local modifications
        if (window._pendingDebouncedMembersToPush && window._pendingDebouncedMembersToPush.size > 0) {
          window._pendingDebouncedMembersToPush.forEach(function(pMem) {
            if (!pMem) return;
            var pId = String(pMem.id || pMem.recordId || "").trim();
            if (pId) {
              if (map.has(pId)) {
                map.set(pId, Object.assign({}, map.get(pId), pMem));
              } else {
                map.set(pId, pMem);
              }
            }
          });
        }

        var mergedServer = deduplicateClanRecords(Array.from(map.values()));
        if (typeof window.resolveAllClientRecordRelationships === "function") {
          window.resolveAllClientRecordRelationships(mergedServer, { symmetrize: true });
        }
        return mergedServer;
      }

      // Offline fallback when server is unreachable
      var fallbackMap = new Map();
      (localList || []).forEach(function(m) {
        if (!m) return;
        var mId = String(m.id || m.recordId || "").trim();
        if (!mId) return;
        if (m.deleted === true || m.active === false || m.status === "deleted") return;
        if (typeof isMemberDeleted === "function" && isMemberDeleted(mId, m.email, m.clanMemberNumber, m.firstName, m.lastName)) return;
        fallbackMap.set(mId, m);
      });
      var mergedFallback = deduplicateClanRecords(Array.from(fallbackMap.values()));
      if (typeof window.resolveAllClientRecordRelationships === "function") {
        window.resolveAllClientRecordRelationships(mergedFallback, { symmetrize: true });
      }
      return mergedFallback;
    }
    window.mergeServerAndLocalRecords = mergeServerAndLocalRecords;



    function upsertMemberRecord(list, incoming, opts) {
      opts = opts || {};
      var hasName = Boolean((incoming.firstName && String(incoming.firstName).trim()) || (incoming.middleName && String(incoming.middleName).trim()) || (incoming.lastName && String(incoming.lastName).trim()));
      if (!incoming || !hasName) {
        return { record: null, isNew: false, isDeleted: false };
      }
      
      var incId = csvText(incoming.id || incoming.recordId || "").trim();
      var incClan = csvText(incoming.clanMemberNumber || "").trim().toUpperCase();
      var incEmail = csvText(incoming.email || "").trim().toLowerCase();
      var incFn = normalizedName(incoming.firstName);
      var incLn = normalizedName(incoming.lastName);
      var incMn = normalizedName(incoming.middleName);
      var incPhone = csvText(incoming.phone || incoming.mobile || "").trim();

      // Filter out accidental empty draft row "BY"
      if (incFn === "by" && !incLn && !incClan && !incEmail) {
        return { record: null, isNew: false, isDeleted: false };
      }

      if (opts.forceImport || incoming.forceImport) {
        if (typeof removePersistentDeletedId === "function") {
          removePersistentDeletedId(incId, incEmail, incClan, incFn, incLn);
        }
        incoming.deleted = false;
        incoming.active = true;
      } else if (incoming.deleted === true || incoming.active === false || incoming.status === "deleted" || (typeof isMemberDeleted === "function" && isMemberDeleted(incId, incEmail, incClan, incFn, incLn)) || (window._recentlyDeletedMemberIds && (window._recentlyDeletedMemberIds.has(incId) || (incId && window._recentlyDeletedMemberIds.has(incId.replace(/\s+/g, "-"))) || (incClan && window._recentlyDeletedMemberIds.has(incClan)) || (incEmail && window._recentlyDeletedMemberIds.has(incEmail))))) {
        return { record: null, isNew: false, isDeleted: true };
      }

      var foundIdx = -1;
      var incNormId = canonicalMemberIdKey(incId);
      var incNormClan = incClan ? incClan.replace(/\s+/g, "-") : "";
      var incIsSpaceAutoId = /^CLAN\s+\d+$/i.test(incId);

      for (var i = 0; i < list.length; i++) {
        var r = list[i];
        if (!r) continue;
        var rId = csvText(r.id || r.recordId || "").trim();
        var rNormId = canonicalMemberIdKey(rId);
        var rClan = csvText(r.clanMemberNumber || "").trim().toUpperCase();
        var rNormClan = rClan ? rClan.replace(/\s+/g, "-") : "";
        var rEmail = csvText(r.email || "").trim().toLowerCase();
        var rFn = normalizedName(r.firstName);
        var rLn = normalizedName(r.lastName);
        var rMn = normalizedName(r.middleName);
        var rPhone = csvText(r.phone || r.mobile || "").trim();

        // 1. Exact Clan Member Number match (highest priority to prevent duplicates)
        if (incNormClan && rNormClan && incNormClan === rNormClan) {
          foundIdx = i;
          break;
        }
        // 2. Canonical ID match (treats "CLAN 000147" and "CLAN-000147" as identical)
        if (incNormId && rNormId && incNormId === rNormId) {
          foundIdx = i;
          break;
        }
        // 3. Exact Email match
        if (incEmail && rEmail && incEmail === rEmail) {
          foundIdx = i;
          break;
        }
        // 4. Name match: when at least one lacks an explicit ID, IDs match, incoming has spaced CLAN ID, OR both have synthetic auto-IDs
        var bothSyntheticIds = Boolean(incId && rId && /^(rec[-_]|member-)/i.test(incId) && /^(rec[-_]|member-)/i.test(rId));
        if (!incId || !rId || incNormId === rNormId || incIsSpaceAutoId || bothSyntheticIds) {
          if (incFn && rFn && incFn === rFn) {
            if ((incLn && rLn && incLn === rLn) || (!incLn && !rLn)) {
              if (!incMn || !rMn || incMn === rMn) {
                foundIdx = i;
                break;
              }
            }
          }
        }
        // 5. First Name + Phone match (only if IDs match or absent)
        if ((!incId || !rId || incNormId === rNormId) && incFn && rFn && incPhone && rPhone && incFn === rFn && incPhone === rPhone) {
          foundIdx = i;
          break;
        }
      }

      if (foundIdx > -1) {
        var existing = list[foundIdx];
        var isUpdated = false;

        var incHasPhoto = Boolean((incoming.photo && incoming.photo.trim()) || (incoming.storedPhoto && incoming.storedPhoto.trim()) || (incoming.photoUrl && incoming.photoUrl.trim()) || (incoming.photoFile && incoming.photoFile.trim()));
        var exHasPhoto = Boolean((existing.photo && existing.photo.trim()) || (existing.storedPhoto && existing.storedPhoto.trim()) || (existing.photoUrl && existing.photoUrl.trim()) || (existing.photoFile && existing.photoFile.trim()));

        if (!incHasPhoto && exHasPhoto) {
          incoming.photo = existing.photo || existing.storedPhoto || existing.photoUrl || "";
          incoming.storedPhoto = existing.storedPhoto || existing.photo || "";
          incoming.photoUrl = existing.photoUrl || existing.photo || "";
          incoming.photoFile = existing.photoFile || "";
        }

        var clearableFields = [
          "middleName", "lastName", "honorific", "dob", "birthPeriod", "placeOfBirth",
          "dod", "deathAge", "causeOfDeath", "fatherId", "motherId", "spouseId",
          "maritalStatus", "education", "course", "employment", "occupation",
          "organization", "religion", "denomination", "phone", "whatsapp",
          "email", "location", "narrative"
        ];
        var allowEmptyClear = Boolean(incoming.isAutoSync || opts.forceImport);

        Object.keys(incoming).forEach(function(k) {
          if (k === "id" || k === "recordId" || k === "isAutoSync" || k === "forceImport") return;
          var val = incoming[k];
          if (val === undefined || val === null) return;
          if ((k === "dob" || k === "dod") && typeof val === "string" && /^\d{4}-\d{2}-\d{2}T/.test(val.trim())) {
            var dt = new Date(val.trim());
            if (!isNaN(dt.getTime())) {
              val = new Date(dt.getTime() + 12 * 3600 * 1000).toISOString().slice(0, 10);
            }
          }
          if (Array.isArray(val)) {
            var cleanArr = Array.from(new Set(val.map(function(v) { return String(v || "").trim(); }).filter(Boolean))).sort();
            var prevArr = Array.isArray(existing[k])
              ? Array.from(new Set(existing[k].map(function(v) { return String(v || "").trim(); }).filter(Boolean))).sort()
              : [];
            if (JSON.stringify(cleanArr) !== JSON.stringify(prevArr)) {
              existing[k] = cleanArr;
              isUpdated = true;
            }
            return;
          }
          if (val === "") {
            if (allowEmptyClear && clearableFields.indexOf(k) > -1 && existing[k] !== "") {
              existing[k] = "";
              isUpdated = true;
            }
            return;
          }
          if (existing[k] !== val) {
            if ((k === "branchType" || k === "familyClan") && typeof getCanonicalBranchValue === "function" && getCanonicalBranchValue({ branchType: existing[k] }) === getCanonicalBranchValue({ branchType: val })) {
              existing[k] = val;
            } else {
              existing[k] = val;
              isUpdated = true;
            }
          }
        });
        // Strip legacy relation alias keys whenever canonical relation keys are present so cleared relations never resurrect
        if ("fatherId" in incoming) { delete existing.father; delete existing.fatherName; delete existing["Father Profile"]; }
        if ("motherId" in incoming) { delete existing.mother; delete existing.motherName; delete existing["Mother Profile"]; }
        if ("spouseId" in incoming) { delete existing.spouse; delete existing.spouseName; delete existing["Spouse Profile"]; }
        if ("siblingIds" in incoming) { delete existing.siblings; delete existing.siblingNames; delete existing["Sibling Profiles"]; }
        // Keep legacy display aliases synchronized with canonical fields
        if (incoming.organization !== undefined) existing.employer = existing.organization || "";
        if (incoming.location !== undefined) existing.residence = existing.location || "";
        if (incoming.placeOfBirth !== undefined) existing.pob = existing.placeOfBirth || "";
        if (incoming.course !== undefined) existing.courseOfStudy = existing.course || "";
        if (incoming.employment !== undefined) existing.employmentStatus = existing.employment || "";
        if (incoming.narrative !== undefined) existing.biography = existing.narrative || "";
        if (incoming.branch !== undefined) {
          var bLow = String(existing.branch || "").trim().toLowerCase();
          existing.familyClan = bLow === "siara" ? "Siara" : bLow === "maina" ? "Maina" : bLow === "maliti" ? "Maliti" : (bLow === "heritage" ? "Foundational Ancestry" : (existing.branch || existing.familyClan || ""));
        }
        if (incId && !existing.id) {
          existing.id = incId;
          isUpdated = true;
        }
        if (isUpdated) {
          existing.updatedAt = new Date().toISOString();
          existing.lastModifiedBy = existing.lastModifiedBy || "google_sheets_sync";
        }
        list[foundIdx] = existing;
        return { record: existing, isNew: false, isUpdated: isUpdated };
      } else {
        if (!incoming.id) {
          incoming.id = (typeof computeDeterministicSheetRowId === "function")
            ? computeDeterministicSheetRowId(incoming)
            : uniqueImportedId();
        }
        incoming.recordId = incoming.id;
        var nowImportIso = new Date().toISOString();
        if (!incoming.createdAt) incoming.createdAt = nowImportIso;
        if (!incoming.updatedAt) incoming.updatedAt = nowImportIso;
        if (incoming.deceased === undefined) incoming.deceased = false;
        if (!incoming.fatherId) incoming.fatherId = "";
        if (!incoming.motherId) incoming.motherId = "";
        if (!incoming.spouseId) incoming.spouseId = "";
        if (!Array.isArray(incoming.siblingIds)) incoming.siblingIds = [];
        list.push(incoming);
        return { record: incoming, isNew: true };
      }
    }



    window._isSyncingFromSheet = false;
    window._lastSheetSyncTimestamp = 0;

    window.syncFromGoogleSheetUrl = async function(opts) {
      opts = opts || {};
      var isSilent = !!opts.silent;

      if (window._isSyncingFromSheet) {
        if (isSilent) return;
        if (Date.now() - (window._lastSheetSyncTimestamp || 0) < 8000) {
          if (typeof showToast === "function") showToast("⏳ A Google Sheet sync is already running. Please wait a moment...", "info");
          return;
        }
        window._isSyncingFromSheet = false;
      }

      if (!isSilent && typeof requirePermission === "function") {
        if (!requirePermission("importCsv", "You do not have permission to sync member records from Google Sheets.")) return;
      }

      var input = document.getElementById("googleSheetUrlInput");
      var url = input ? input.value.trim() : "";
      if (!url || url.includes("YOUR_SHEET_ID") || url.includes("...")) {
        url = localStorage.getItem("siara_google_sheet_url") || localStorage.getItem("siara_google_webapp_url") || (typeof window.getGoogleWebAppUrl === "function" ? window.getGoogleWebAppUrl() : "");
      }
      if (!url || url.includes("YOUR_SHEET_ID") || url.includes("...")) {
        url = window.SIARA_DEFAULT_GOOGLE_SHEET_URL || "https://script.google.com/macros/s/AKfycbyLlYZ3pw4-5ENtn_wf6tInqNRAPmHCdDmzJx40g2hUPNVyK3XOcleP9_MaGqktg6V2/exec";
        try {
          localStorage.setItem("siara_google_sheet_url", url);
          localStorage.setItem("siara_google_webapp_url", url);
        } catch(e) {}
      }
      if (input && !input.value) {
        input.value = url;
      }

      var progArea = document.getElementById("googleSheetImportProgressArea");
      var progTitle = document.getElementById("googleSheetImportStatusTitle");
      var progDesc = document.getElementById("googleSheetImportStatusDesc");
      var syncBtn = document.getElementById("googleSheetSyncBtn");
      var cancelBtn = document.getElementById("googleSheetCancelBtn");

      if (!isSilent && progArea) {
        progArea.style.display = "block";
        progArea.style.background = "#f0fdf4";
        progArea.style.borderColor = "#bbf7d0";
        progArea.style.color = "#166534";
        if (progTitle) progTitle.textContent = "⏳ Syncing with Google Sheet...";
        if (progDesc) progDesc.textContent = "Fetching and downloading spreadsheet records...";
        if (syncBtn) { syncBtn.disabled = true; syncBtn.style.opacity = "0.65"; }
        if (cancelBtn) { cancelBtn.disabled = true; cancelBtn.style.opacity = "0.65"; }
      }

      window._isSyncingFromSheet = true;
      window._lastSheetSyncTimestamp = Date.now();

      if (!isSilent && typeof showToast === "function") showToast("⏳ Fetching and syncing member data from Google Sheet...", "info");

      try {
        var parsedJsonArray = null;
        var fetchUrl = (typeof formatGoogleSheetCsvUrl === "function") ? formatGoogleSheetCsvUrl(url) : url;
        if (fetchUrl.includes("/edit") || fetchUrl.includes("/view")) {
          fetchUrl = fetchUrl.replace(/\/edit.*$/, "").replace(/\/view.*$/, "") + "/export?format=csv";
        }

        var csvTextContent = "";
        var host = window.location.hostname;
        var isStaticHost = host && host.includes("github.io");

        // 1. Try server-side proxy first (on ALL hosts including GitHub Pages, with fast timeout and direct Apps Script fallback)
        if (typeof getBackendApiUrl === "function") {
          try {
            var proxyHeaders = (typeof getAuthApiHeaders === "function")
              ? await getAuthApiHeaders(true)
              : { "Content-Type": "application/json" };
            var fetchCtrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
            var fetchTimer = fetchCtrl ? setTimeout(function() { try { fetchCtrl.abort(); } catch(_) {} }, isStaticHost ? 10000 : 18000) : null;
            var proxyRes;
            try {
              proxyRes = await fetch(getBackendApiUrl("/api/sheets/fetch-csv"), {
                method: "POST",
                headers: proxyHeaders,
                body: JSON.stringify({ url: fetchUrl }),
                cache: "no-store",
                signal: fetchCtrl ? fetchCtrl.signal : undefined
              });
            } finally {
              if (fetchTimer) clearTimeout(fetchTimer);
            }
            var pData = await proxyRes.json().catch(function() { return null; });
            if (proxyRes.ok && pData && pData.success !== false) {
              if (pData.isJson && Array.isArray(pData.data)) {
                parsedJsonArray = pData.data;
              }
              if (pData.csv || pData.text) {
                csvTextContent = pData.csv || pData.text;
              }
            } else if (!isStaticHost && (proxyRes.status === 401 || proxyRes.status === 403)) {
              // On Express hosts, unprivileged viewers rely on server-synced /api/members rather than raw direct Sheet reads
              if (isSilent) {
                window._isSyncingFromSheet = false;
                return { skipped: true, reason: "viewer_server_synced" };
              }
              throw new Error((pData && pData.error) || "Sign in as an Administrator or Editor to sync directly from Google Sheets.");
            } else {
              console.warn("Proxy CSV fetch returned non-OK, falling back to direct Google Sheet fetch:", proxyRes.status, pData && pData.error);
            }
          } catch (proxyErr) {
            if (!isStaticHost && !isSilent && proxyErr && /Sign in as an Administrator/i.test(String(proxyErr.message || ""))) {
              throw proxyErr;
            }
            console.warn("Proxy CSV fetch notice, trying direct Google Sheet fallback:", proxyErr);
          }
        }

        // 2. Direct fetch fallback (works natively on all remote browsers, GitHub Pages, and AI Studio subpaths because Apps Script returns ACAO: *)
        if (!csvTextContent && !parsedJsonArray) {
          try {
            var directBase = fetchUrl;
            if (directBase.includes("script.google.com/macros/s/") && !directBase.includes("action=")) {
              directBase += (directBase.includes("?") ? "&" : "?") + "action=read";
            }
            var cacheBusterUrl = directBase + (directBase.includes("?") ? "&" : "?") + "_cb=" + Date.now();
            var res = await fetch(cacheBusterUrl, { cache: "no-store" });
            if (!res.ok) {
              throw new Error("HTTP status " + res.status + " - Could not fetch spreadsheet data.");
            }
            csvTextContent = await res.text();
          } catch(directErr) {
            if (directErr && directErr.message && directErr.message.includes("Failed to fetch")) {
              throw new Error("Could not connect to Google Sheet. Please verify your Google Sheet link is shared with 'Anyone with the link can view'.");
            }
            throw directErr;
          }
        }

        if ((!csvTextContent || csvTextContent.trim().length === 0) && !parsedJsonArray) {
          throw new Error("The fetched spreadsheet content is empty.");
        }

        var rawSheetPayload = csvTextContent || JSON.stringify(parsedJsonArray || []);
        var sheetChecksum = 0;
        for (var si = 0; si < rawSheetPayload.length; si++) {
          sheetChecksum = ((sheetChecksum << 5) - sheetChecksum + rawSheetPayload.charCodeAt(si)) | 0;
        }
        var sheetChecksumStr = rawSheetPayload.length + "_" + sheetChecksum.toString(36);

        // If silent auto-sync and Google Sheet content is 100% identical to previous fetch AND local records have NOT diverged (e.g. via stale cache/Firestore resurrection), exit early
        var localMatchesAuthoritativeSheet = Boolean(
          window._lastLiveSheetAuthoritativeCount > 0 &&
          Array.isArray(records) &&
          records.length === window._lastLiveSheetAuthoritativeCount &&
          (!window._lastLiveSheetRecordsFingerprint || typeof window.computeClanRecordsFingerprint !== "function" || window.computeClanRecordsFingerprint(records) === window._lastLiveSheetRecordsFingerprint)
        );
        if (isSilent && !opts.forceFresh && window._lastSheetContentChecksum && window._lastSheetContentChecksum === sheetChecksumStr && localMatchesAuthoritativeSheet) {
          // Even when local memory matches Sheet, ensure Cloud Firestore is also reconciled if an Admin/Editor recently signed in
          if (typeof window.reconcileCloudFirestoreWithLiveSheet === "function" && window._lastFirestoreReconciledSheetChecksum !== sheetChecksumStr && window._lastLiveSheetAuthoritativeIds instanceof Set) {
            window.reconcileCloudFirestoreWithLiveSheet(records, window._lastLiveSheetAuthoritativeIds, window._lastLiveSheetBlankNameKeys, sheetChecksumStr).catch(function() {});
          }
          console.log("[Google Sheets Sync] Sheet payload checksum unchanged (" + sheetChecksumStr + "). Zero mutations in Google Sheets. Skipping processing.");
          window._isSyncingFromSheet = false;
          return { unchanged: true };
        }
        window._lastSheetContentChecksum = sheetChecksumStr;

        if (!isSilent && progTitle) {
          progTitle.textContent = "⏳ Processing Spreadsheet Records...";
          if (progDesc) progDesc.textContent = "Normalizing and merging rows with clan database...";
        }

        if (!parsedJsonArray) {
          try {
            var trimmedContent = csvTextContent.trim();
            if ((trimmedContent.startsWith("[") && trimmedContent.endsWith("]")) || (trimmedContent.startsWith("{") && trimmedContent.endsWith("}"))) {
              var maybeJson = JSON.parse(trimmedContent);
              if (Array.isArray(maybeJson)) parsedJsonArray = maybeJson;
              else if (maybeJson && Array.isArray(maybeJson.members)) parsedJsonArray = maybeJson.members;
              else if (maybeJson && Array.isArray(maybeJson.records)) parsedJsonArray = maybeJson.records;
              else if (maybeJson && Array.isArray(maybeJson.data)) parsedJsonArray = maybeJson.data;
            }
          } catch(e) {}
        }

        var headers, dataRows;

        if (parsedJsonArray && parsedJsonArray.length >= 0) {
          if (parsedJsonArray.length === 0) {
            dataRows = [];
            headers = ["id", "firstName", "lastName", "email"];
          } else {
            var allKeys = [];
            var keySet = new Set();
            parsedJsonArray.forEach(function(item) {
              if (item && typeof item === "object") {
                Object.keys(item).forEach(function(k) {
                  if (!keySet.has(k)) { keySet.add(k); allKeys.push(k); }
                });
              }
            });
            headers = allKeys.map(normalizeCsvHeader);
            dataRows = parsedJsonArray.map(function(item) {
              return allKeys.map(function(k) {
                var v = item[k];
                if (v === undefined || v === null) return "";
                if (Array.isArray(v)) return v.join("; ");
                return String(v);
              });
            });
          }
        } else {
          var rawRows = parseCsvText(csvTextContent);
          if (rawRows.length < 1) {
            throw new Error("No data rows found in spreadsheet.");
          }

          var headerRowIndex = 0;
          var headerKeywords = ["id", "first", "last", "name", "given", "surname", "sex", "gender", "branch", "clan", "phone", "mobile", "tel", "contact", "email", "dob", "born", "birthday", "status", "period", "title", "occupation", "profession", "role", "job", "location", "address", "father", "mother", "spouse", "sibling", "family", "marital", "education", "religion", "faith"];
          var hasHeader = false;

          for (var rIdx = 0; rIdx < Math.min(10, rawRows.length); rIdx++) {
            var rowText = rawRows[rIdx].join(" ").toLowerCase();
            var keywordHits = headerKeywords.filter(function(kw) { return rowText.indexOf(kw) > -1; }).length;
            if (keywordHits >= 1) {
              headerRowIndex = rIdx;
              hasHeader = true;
              break;
            }
          }

          var firstRow = rawRows[headerRowIndex] || rawRows[0];
          if (!hasHeader) {
            headers = firstRow.map(function(_, i) { return "column" + i; });
            dataRows = rawRows;
          } else {
            headers = firstRow.map(normalizeCsvHeader);
            dataRows = rawRows.slice(headerRowIndex + 1);
          }
        }

        if (dataRows.length === 0) {
          throw new Error("The spreadsheet has no member records.");
        }

        var added = 0, updated = 0;
        var sheetPendingRelationships = [];
        csvPendingRelationships = []; csvImportWarnings = []; csvRelationshipCount = 0;

        var recordIdMap = {};
        var recordNameKeyMap = {};
        records.forEach(function(rec, idx) {
          if (rec && rec.id) recordIdMap[rec.id] = idx;
          var fn = normalizedName(rec && rec.firstName);
          var ln = normalizedName(rec && rec.lastName);
          if (fn && ln) {
            var nk = "name:" + fn + "|" + normalizedName(rec.middleName) + "|" + ln;
            if (recordNameKeyMap[nk] === undefined) recordNameKeyMap[nk] = idx;
          }
        });

        var newlyImportedOrUpdatedMembers = [];
        var matchedMemberKeys = new Set();
        var matchedBlankIdNameKeys = new Set();

        dataRows.forEach(function(values, index) {
          var isRowEmpty = !values.some(function(v) { return csvText(v).trim().length > 0; });
          if (isRowEmpty) return;

          var row = {};
          headers.forEach(function(field, fieldIndex) {
            var val = csvText(values[fieldIndex]).trim();
            if (field) {
              row[field] = val;
            }
          });

          if (!row.firstName && !row.lastName) {
            if (values.length > 0 && values[0]) {
              var c0 = csvText(values[0]).trim();
              if (/^(rec|member|ngowi|siara|maina|maliti|[0-9a-f\-]+$)/i.test(c0) || c0.length > 15) {
                if (!row.id) row.id = c0;
                if (values[1] && !row.firstName) row.firstName = csvText(values[1]).trim();
                if (values[2] && !row.middleName && !row.lastName) row.middleName = csvText(values[2]).trim();
                if (values[3] && !row.lastName) row.lastName = csvText(values[3]).trim();
              } else {
                row.firstName = c0;
              }
            }
          }

          var hasRowName = Boolean((row.firstName && String(row.firstName).trim()) || (row.middleName && String(row.middleName).trim()) || (row.lastName && String(row.lastName).trim()));
          if (!hasRowName) return;

          var rawRowHadExplicitId = Boolean(String(row.id || row.recordId || "").trim());

          var normalized = normalizeImportedMember(row, records);
          normalized.member.forceImport = true;
          normalized.member.isAutoSync = isSilent;

          // Protect recently saved local profile edits from being overwritten by a stale silent Sheet read
          var skipSilentOverwrite = false;
          var protectedLocalMatch = null;
          if (isSilent && window._recentlySavedMemberTimestamps instanceof Map && window._recentlySavedMemberTimestamps.size > 0) {
            var candId = String(normalized.member.id || normalized.member.recordId || "").trim();
            var savedAtMs = candId ? (window._recentlySavedMemberTimestamps.get(candId) || 0) : 0;
            if (savedAtMs > 0 && Date.now() - savedAtMs < 18000) {
              protectedLocalMatch = records.find(function(r) { return r && (r.id === candId || r.recordId === candId); }) || null;
              if (protectedLocalMatch) skipSilentOverwrite = true;
            }
          }

          var res = skipSilentOverwrite
            ? { record: protectedLocalMatch, isNew: false, isUpdated: false }
            : upsertMemberRecord(records, normalized.member, { forceImport: true });
          if (!res.record) return;

          var mRec = res.record;
          if (mRec.id) {
            matchedMemberKeys.add(mRec.id);
            matchedMemberKeys.add("norm:" + canonicalMemberIdKey(mRec.id));
          }
          if (mRec.recordId) {
            matchedMemberKeys.add(mRec.recordId);
            matchedMemberKeys.add("norm:" + canonicalMemberIdKey(mRec.recordId));
          }
          if (mRec.clanMemberNumber) matchedMemberKeys.add("clan:" + String(mRec.clanMemberNumber).trim().replace(/\s+/g, "-").toUpperCase());
          if (mRec.email) matchedMemberKeys.add("email:" + String(mRec.email).trim().toLowerCase());
          if (!rawRowHadExplicitId) {
            var mFn = normalizedName(mRec.firstName);
            var mLn = normalizedName(mRec.lastName);
            var mMn = normalizedName(mRec.middleName);
            if (mFn && mLn) matchedBlankIdNameKeys.add("name:" + mFn + "|" + mMn + "|" + mLn);
            if (mFn && mLn) matchedBlankIdNameKeys.add("name:" + mFn + "||" + mLn);
            if (mFn && mMn && !mLn) matchedBlankIdNameKeys.add("name:" + mFn + "|" + mMn + "|");
            if (!mFn && mMn && mLn) matchedBlankIdNameKeys.add("name:|" + mMn + "|" + mLn);
            if (mFn && !mMn && !mLn) matchedBlankIdNameKeys.add("only_fn:" + mFn);
            if (!mFn && !mMn && mLn) matchedBlankIdNameKeys.add("only_ln:" + mLn);
            if (!mFn && mMn && !mLn) matchedBlankIdNameKeys.add("only_mn:" + mMn);
          }

          if (res.isNew || res.isUpdated) {
            newlyImportedOrUpdatedMembers.push(mRec);
            if (res.isNew) added++; else updated++;
          }

          if (!skipSilentOverwrite) {
            sheetPendingRelationships.push({
              record: mRec,
              values: normalized.relationships,
              rowIndex: index + 2,
              wasNewOrUpdated: Boolean(res.isNew || res.isUpdated)
            });
          }
        });

        // Pass 2: Resolve Google Sheet father/mother/spouse/sibling links by Member Name, Clan Member Number, or Member ID
        // after all rows in the batch are present in `records` (supports referencing newly added rows in the same batch).
        if (sheetPendingRelationships.length > 0) {
          if (typeof rebuildRecordIndexes === "function") {
            try { rebuildRecordIndexes(); } catch (e) {}
          }
          var normRelKey = function(v) {
            return typeof canonicalMemberIdKey === "function"
              ? canonicalMemberIdKey(v)
              : String(v || "").trim().replace(/\s+/g, "-").toLowerCase();
          };
          var sheetSpouseChanges = new Map();
          var sheetSiblingChanges = new Map();
          var anySheetRelChanged = false;

          sheetPendingRelationships.forEach(function(item) {
            var rec = item.record;
            if (!rec || !rec.id) return;
            var vals = item.values || {};
            var relChanged = false;
            var recNorm = normRelKey(rec.id);

            if (vals.fatherId !== undefined) {
              var rawF = csvText(vals.fatherId).trim();
              var nextF = "";
              if (rawF) {
                nextF = typeof resolveClanMemberReference === "function"
                  ? resolveClanMemberReference(rawF, records, { selfMember: rec, roleHint: "father" })
                  : "";
                if (!nextF) nextF = typeof extractMemberRefId === "function" ? extractMemberRefId(rawF) : rawF;
                if (nextF === rec.id || (nextF && typeof createsParentCycle === "function" && createsParentCycle(rec.id, nextF))) {
                  nextF = "";
                }
              }
              if ((rec.fatherId || "") !== nextF) {
                rec.fatherId = nextF;
                relChanged = true;
              }
              delete rec.father; delete rec.fatherName; delete rec["Father Profile"];
            }

            if (vals.motherId !== undefined) {
              var rawM = csvText(vals.motherId).trim();
              var nextM = "";
              if (rawM) {
                nextM = typeof resolveClanMemberReference === "function"
                  ? resolveClanMemberReference(rawM, records, { selfMember: rec, roleHint: "mother" })
                  : "";
                if (!nextM) nextM = typeof extractMemberRefId === "function" ? extractMemberRefId(rawM) : rawM;
                if (nextM === rec.id || (nextM && typeof createsParentCycle === "function" && createsParentCycle(rec.id, nextM))) {
                  nextM = "";
                }
              }
              if ((rec.motherId || "") !== nextM) {
                rec.motherId = nextM;
                relChanged = true;
              }
              delete rec.mother; delete rec.motherName; delete rec["Mother Profile"];
            }

            if (vals.spouseId !== undefined) {
              var prevSpNorm = rec.spouseId ? normRelKey(rec.spouseId) : "";
              var rawSp = csvText(vals.spouseId).trim();
              var nextSp = "";
              if (rawSp) {
                nextSp = typeof resolveClanMemberReference === "function"
                  ? resolveClanMemberReference(rawSp, records, { selfMember: rec, roleHint: "spouse" })
                  : "";
                if (!nextSp) nextSp = typeof extractMemberRefId === "function" ? extractMemberRefId(rawSp) : rawSp;
                if (nextSp === rec.id) nextSp = "";
              }
              var nextSpNorm = nextSp ? normRelKey(nextSp) : "";
              if ((rec.spouseId || "") !== nextSp) {
                rec.spouseId = nextSp;
                relChanged = true;
                if (recNorm && prevSpNorm !== nextSpNorm) {
                  sheetSpouseChanges.set(recNorm, { rec: rec, prevNorm: prevSpNorm, nextNorm: nextSpNorm });
                }
              }
              delete rec.spouse; delete rec.spouseName; delete rec["Spouse Profile"];
            }

            if (vals.siblingIds !== undefined) {
              var prevSibs = Array.isArray(rec.siblingIds) ? rec.siblingIds.slice() : [];
              var prevSibNorms = new Set(prevSibs.map(normRelKey).filter(Boolean));
              var rawSibText = Array.isArray(vals.siblingIds) ? vals.siblingIds.join("; ") : csvText(vals.siblingIds).trim();
              var rawSibTokens = rawSibText ? rawSibText.split(/[;,\r\n]+/).map(function(s) { return s.trim(); }).filter(Boolean) : [];
              var nextSibs = [];
              rawSibTokens.forEach(function(tok) {
                var rSib = typeof resolveClanMemberReference === "function"
                  ? resolveClanMemberReference(tok, records, { selfMember: rec, roleHint: "sibling" })
                  : "";
                if (!rSib) rSib = typeof extractMemberRefId === "function" ? extractMemberRefId(tok) : tok;
                if (rSib && rSib !== rec.id && nextSibs.indexOf(rSib) === -1) {
                  nextSibs.push(rSib);
                }
              });
              var nextSibNorms = new Set(nextSibs.map(normRelKey).filter(Boolean));
              var sibDiff = nextSibNorms.size !== prevSibNorms.size || Array.from(prevSibNorms).some(function(s) { return !nextSibNorms.has(s); });
              if (sibDiff || nextSibs.length !== prevSibs.length) {
                rec.siblingIds = nextSibs;
                relChanged = true;
                if (recNorm) {
                  sheetSiblingChanges.set(recNorm, { rec: rec, prevNorms: prevSibNorms, nextNorms: nextSibNorms });
                }
              }
              delete rec.siblings; delete rec.siblingNames; delete rec["Sibling Profiles"];
            }

            if (relChanged) {
              anySheetRelChanged = true;
              rec.updatedAt = new Date().toISOString();
              rec.lastModifiedBy = rec.lastModifiedBy || "google_sheets_sync";
              if (!item.wasNewOrUpdated) updated++;
              if (!newlyImportedOrUpdatedMembers.some(function(m) { return m === rec || (m && rec && m.id === rec.id); })) {
                newlyImportedOrUpdatedMembers.push(rec);
              }
            }
          });

          // Unlink removed/changed spouse and sibling reciprocals so removed Sheet links never reappear from the partner/sibling row
          var unlinkedSpousePairs = new Set();
          var clearedSpouseTargets = new Set();
          var unlinkedSiblingPairs = new Set();
          var recByNorm = new Map();
          (records || []).forEach(function(r) {
            if (!r || !r.id) return;
            var rk = normRelKey(r.id);
            if (rk) recByNorm.set(rk, r);
          });

          sheetSpouseChanges.forEach(function(info, aNorm) {
            if (!info.nextNorm) clearedSpouseTargets.add(aNorm);
            if (info.prevNorm && info.prevNorm !== info.nextNorm) {
              unlinkedSpousePairs.add(aNorm + "|" + info.prevNorm);
              unlinkedSpousePairs.add(info.prevNorm + "|" + aNorm);
              var oldSpRec = recByNorm.get(info.prevNorm);
              var oldSpChange = sheetSpouseChanges.get(info.prevNorm);
              var oldSpNewlyLinkedA = Boolean(oldSpChange && oldSpChange.nextNorm === aNorm && oldSpChange.prevNorm !== aNorm);
              if (oldSpRec && !oldSpNewlyLinkedA && normRelKey(oldSpRec.spouseId) === aNorm) {
                oldSpRec.spouseId = "";
                delete oldSpRec.spouse; delete oldSpRec.spouseName; delete oldSpRec["Spouse Profile"];
                oldSpRec.updatedAt = new Date().toISOString();
                oldSpRec.lastModifiedBy = "google_sheets_sync";
                updated++;
                anySheetRelChanged = true;
                if (!newlyImportedOrUpdatedMembers.some(function(m) { return m === oldSpRec || (m && m.id === oldSpRec.id); })) {
                  newlyImportedOrUpdatedMembers.push(oldSpRec);
                }
              }
            }
          });

          sheetSiblingChanges.forEach(function(info, aNorm) {
            info.prevNorms.forEach(function(prevSibNorm) {
              if (!prevSibNorm || info.nextNorms.has(prevSibNorm)) return;
              unlinkedSiblingPairs.add(aNorm + "|" + prevSibNorm);
              unlinkedSiblingPairs.add(prevSibNorm + "|" + aNorm);
              var oldSibRec = recByNorm.get(prevSibNorm);
              if (!oldSibRec || !Array.isArray(oldSibRec.siblingIds)) return;
              var oldSibChange = sheetSiblingChanges.get(prevSibNorm);
              var oldSibNewlyAddedA = Boolean(oldSibChange && !oldSibChange.prevNorms.has(aNorm) && oldSibChange.nextNorms.has(aNorm));
              if (oldSibNewlyAddedA) return;
              var filtered = oldSibRec.siblingIds.filter(function(s) { return normRelKey(s) !== aNorm; });
              if (filtered.length !== oldSibRec.siblingIds.length) {
                oldSibRec.siblingIds = filtered;
                delete oldSibRec.siblings; delete oldSibRec.siblingNames; delete oldSibRec["Sibling Profiles"];
                oldSibRec.updatedAt = new Date().toISOString();
                oldSibRec.lastModifiedBy = "google_sheets_sync";
                updated++;
                anySheetRelChanged = true;
                if (!newlyImportedOrUpdatedMembers.some(function(m) { return m === oldSibRec || (m && m.id === oldSibRec.id); })) {
                  newlyImportedOrUpdatedMembers.push(oldSibRec);
                }
              }
            });
          });

          if (anySheetRelChanged) {
            window._lastFirestoreReconciledSheetChecksum = "";
          }

          if (typeof window.resolveAllClientRecordRelationships === "function") {
            try {
              if (window.resolveAllClientRecordRelationships(records, {
                symmetrize: true,
                skipSpousePairs: unlinkedSpousePairs,
                skipSpouseTargets: clearedSpouseTargets,
                skipSiblingPairs: unlinkedSiblingPairs
              })) {
                updated++;
              }
            } catch (e) {}
          }
          if (typeof rebuildRecordIndexes === "function") {
            try { rebuildRecordIndexes(); } catch (e) {}
          }
        }

        // Clear any stale deletion suppression for rows actively restored on the live Google Sheet
        if (typeof window.clearStaleDeletedSuppressionForActiveMembers === "function") {
          var activeSheetMatchedList = (records || []).filter(function(rec) {
            if (!rec) return false;
            var rId = rec.id || rec.recordId;
            var rNormKey = rId ? ("norm:" + canonicalMemberIdKey(rId)) : "";
            var rClan = rec.clanMemberNumber ? ("clan:" + String(rec.clanMemberNumber).trim().replace(/\s+/g, "-").toUpperCase()) : "";
            var rEmail = rec.email ? ("email:" + String(rec.email).trim().toLowerCase()) : "";
            return Boolean(
              (rId && matchedMemberKeys.has(rId)) ||
              (rNormKey && matchedMemberKeys.has(rNormKey)) ||
              (rClan && matchedMemberKeys.has(rClan)) ||
              (rEmail && matchedMemberKeys.has(rEmail))
            );
          });
          if (window.clearStaleDeletedSuppressionForActiveMembers(activeSheetMatchedList)) {
            window._lastFirestoreReconciledSheetChecksum = "";
          }
        }

        // Global deduplication pass to ensure zero duplicates and zero deleted members
        var cleanRecords = deduplicateClanRecords(records).filter(function(rec) {
          if (!rec) return false;
          var rId = rec.id || rec.recordId;
          return !(typeof isMemberDeleted === "function" && isMemberDeleted(rId, rec.email, rec.clanMemberNumber, rec.firstName, rec.lastName));
        });
        records = cleanRecords;

        // Reconcile Deletions (Sheet -> App)
        var deleteSyncEnabled = isSilent ? true : true;
        var delCheckEl = document.getElementById("syncDeletionsFromSheetCheckbox");
        if (delCheckEl && !isSilent) deleteSyncEnabled = delCheckEl.checked;
        if (isSilent && (window._profileSaveInFlight > 0 || (Date.now() - (window._lastLocalUserMutationTime || 0) < 30000))) {
          deleteSyncEnabled = false;
        }

        var deletedFromSheetIds = [];
        var deletedFromSheetRecords = [];

        if (deleteSyncEnabled) {
          cleanRecords.forEach(function(rec) {
            if (!rec) return;
            var rId = rec.id || rec.recordId;
            var rNormKey = rId ? ("norm:" + canonicalMemberIdKey(rId)) : "";
            var rClan = rec.clanMemberNumber ? ("clan:" + String(rec.clanMemberNumber).trim().replace(/\s+/g, "-").toUpperCase()) : "";
            var rEmail = rec.email ? ("email:" + String(rec.email).trim().toLowerCase()) : "";
            var fn = normalizedName(rec.firstName);
            var ln = normalizedName(rec.lastName);
            var mn = normalizedName(rec.middleName);
            var nKey1 = (fn && ln) ? ("name:" + fn + "|" + mn + "|" + ln) : "";
            var nKey2 = (fn && ln) ? ("name:" + fn + "||" + ln) : "";
            var nFnMn = (fn && mn && !ln) ? ("name:" + fn + "|" + mn + "|") : "";
            var nMnLn = (!fn && mn && ln) ? ("name:|" + mn + "|" + ln) : "";
            var onlyFnKey = (fn && !mn && !ln) ? ("only_fn:" + fn) : "";
            var onlyLnKey = (!fn && !mn && ln) ? ("only_ln:" + ln) : "";
            var onlyMnKey = (!fn && mn && !ln) ? ("only_mn:" + mn) : "";

            var matchedById = (rId && matchedMemberKeys.has(rId)) ||
                              (rNormKey && matchedMemberKeys.has(rNormKey)) ||
                              (rClan && matchedMemberKeys.has(rClan)) ||
                              (rEmail && matchedMemberKeys.has(rEmail));

            var matchedByBlankIdName = matchedBlankIdNameKeys.size > 0 && (
                              (nKey1 && matchedBlankIdNameKeys.has(nKey1)) ||
                              (nKey2 && matchedBlankIdNameKeys.has(nKey2)) ||
                              (nFnMn && matchedBlankIdNameKeys.has(nFnMn)) ||
                              (nMnLn && matchedBlankIdNameKeys.has(nMnLn)) ||
                              (onlyFnKey && matchedBlankIdNameKeys.has(onlyFnKey)) ||
                              (onlyLnKey && matchedBlankIdNameKeys.has(onlyLnKey)) ||
                              (onlyMnKey && matchedBlankIdNameKeys.has(onlyMnKey))
                            );

            var inSheet = Boolean(matchedById || matchedByBlankIdName);

            var isRecentlySaved = false;
            if (window._pendingDebouncedMembersToPush && rId && window._pendingDebouncedMembersToPush.has(rId)) {
              isRecentlySaved = true;
            }
            if (!isRecentlySaved && window._recentlySavedMemberTimestamps instanceof Map && rId) {
              var recentTs = window._recentlySavedMemberTimestamps.get(String(rId)) || 0;
              if (recentTs > 0 && Date.now() - recentTs < 10000) {
                isRecentlySaved = true;
              }
            }
            if (!isRecentlySaved && (rec.createdAt || rec.updatedAt)) {
              var alreadySeenOnSheet = Boolean(
                window._serverSheetSeenIds instanceof Set &&
                ((rId && window._serverSheetSeenIds.has(String(rId).toLowerCase())) ||
                 (rNormKey && window._serverSheetSeenIds.has(String(rNormKey).toLowerCase())))
              );
              if (!alreadySeenOnSheet) {
                var touchedMs = Math.max(
                  rec.createdAt ? new Date(rec.createdAt).getTime() : 0,
                  rec.updatedAt ? new Date(rec.updatedAt).getTime() : 0
                );
                if (touchedMs > 0 && Date.now() - touchedMs < 8000) {
                  isRecentlySaved = true;
                }
              }
            }

            if (!inSheet && !isRecentlySaved && !newlyImportedOrUpdatedMembers.some(function(m) { return m.id === rId || m.recordId === rId; })) {
              if (rId) {
                deletedFromSheetIds.push(rId);
                deletedFromSheetRecords.push(rec);
              }
            }
          });
        }

        var missingCount = deletedFromSheetIds.length;
        if (!isSilent && missingCount > 0 && (missingCount > 10 || missingCount > records.length * 0.3)) {
          var proceed = await appConfirm("⚠️ SAFETY WARNING: Syncing with this Google Sheet will remove " + missingCount + " member(s) from your app that were deleted from the spreadsheet. Do you want to proceed with purging these deleted members?");
          if (!proceed) {
            if (progArea) progArea.style.display = "none";
            if (syncBtn) { syncBtn.disabled = false; syncBtn.style.opacity = "1"; }
            if (cancelBtn) { cancelBtn.disabled = false; cancelBtn.style.opacity = "1"; }
            showToast("Sync cancelled to prevent deletion.", "info");
            return;
          }
        }

        // Guard against obviously broken/empty sheet fetches, while allowing full reconciliation of stale remote caches
        if (isSilent && missingCount > 0 && ((dataRows.length < 5 && records.length > 50) || (missingCount > records.length * 0.6))) {
          console.warn("[syncFromGoogleSheetUrl] Silent sync skipped mass deletion safeguard for " + missingCount + " members.");
          deletedFromSheetIds = [];
          deletedFromSheetRecords = [];
          missingCount = 0;
        }

        // Filter out deleted members from memory, local cache, Cloud Firestore & Backend API
        if (deletedFromSheetIds.length > 0) {
          var deletedIdSet = new Set(deletedFromSheetIds);

          deletedFromSheetRecords.forEach(function(dRec) {
            if (typeof addPersistentDeletedId === "function") {
              var hasFullPair = Boolean(dRec.firstName && dRec.lastName);
              addPersistentDeletedId(dRec.id || dRec.recordId, dRec.email, dRec.clanMemberNumber, hasFullPair ? dRec.firstName : "", hasFullPair ? dRec.lastName : "");
            }
          });

          cleanRecords = cleanRecords.filter(function(rec) {
            if (!rec) return false;
            var rId = rec.id || rec.recordId;
            return !deletedIdSet.has(rId);
          });

          // Unlink relationship pointers to deleted members
          cleanRecords.forEach(function(item) {
            deletedFromSheetIds.forEach(function(did) {
              if (item.fatherId === did) item.fatherId = "";
              if (item.motherId === did) item.motherId = "";
              if (item.spouseId === did) item.spouseId = "";
              if (Array.isArray(item.siblingIds)) {
                item.siblingIds = item.siblingIds.filter(function(sid) { return sid !== did; });
              }
            });
          });

          // Authoritatively delete purged members from Cloud Firestore
          if (typeof window.cloudFirestoreBatchDeleteMembers === "function") {
            try {
              await window.cloudFirestoreBatchDeleteMembers(deletedFromSheetIds, cleanRecords);
            } catch (cfErr) {
              console.warn("[syncFromGoogleSheetUrl] Firestore batch delete notice:", cfErr);
            }
          }

          // Authoritatively delete purged members from Backend API (ALL hosts including GitHub Pages)
          if (typeof getBackendApiUrl === "function") {
            try {
              var delH = (typeof getAuthApiHeaders === "function")
                ? await getAuthApiHeaders(true)
                : { "Content-Type": "application/json" };
              var shDelCtrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
              var shDelTimer = shDelCtrl ? setTimeout(function() { try { shDelCtrl.abort(); } catch(_) {} }, 12000) : null;
              try {
                await fetch(getBackendApiUrl("/api/members/batch-delete"), {
                  method: "POST",
                  headers: delH,
                  body: JSON.stringify({ ids: deletedFromSheetIds, permanent: true }),
                  signal: shDelCtrl ? shDelCtrl.signal : undefined
                });
              } finally {
                if (shDelTimer) clearTimeout(shDelTimer);
              }
            } catch (bDelErr) {
              console.warn("[syncFromGoogleSheetUrl] Backend batch delete notice:", bDelErr);
            }
          }
        }

        // Authoritatively sync global records memory state and local cache with cleanRecords
        var dedupedSheetClean = deduplicateClanRecords(cleanRecords);
        if (dedupedSheetClean.length > 0) {
          if (typeof window.isExplicitViewerUser === "function" && window.isExplicitViewerUser() && typeof window.redactMemberContactsForViewer === "function") {
            dedupedSheetClean = dedupedSheetClean.map(function(m) { return window.redactMemberContactsForViewer(m); });
          }
          records = dedupedSheetClean;
          window.records = records;
        }
        window._lastLiveSheetAuthoritativeIds = matchedMemberKeys;
        window._lastLiveSheetBlankNameKeys = matchedBlankIdNameKeys;
        window._lastLiveSheetAuthoritativeCount = records.length;
        window._lastLiveSheetSyncAt = Date.now();
        if (newlyImportedOrUpdatedMembers.length > 0) {
          window._lastFirestoreReconciledSheetChecksum = "";
        }
        if (typeof window.computeClanRecordsFingerprint === "function") {
          window._lastLiveSheetRecordsFingerprint = window.computeClanRecordsFingerprint(records);
        }
        if (typeof saveRecords === "function") {
          saveRecords(false);
        } else {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
        }

        // Reconcile Cloud Firestore with authoritative Live Sheet (purges Sheet-deleted docs & mirrors Sheet edits for all remote browsers)
        if (typeof window.reconcileCloudFirestoreWithLiveSheet === "function" && !window._firestoreQuotaExhausted) {
          window.reconcileCloudFirestoreWithLiveSheet(records, matchedMemberKeys, matchedBlankIdNameKeys, sheetChecksumStr).catch(function() {});
        } else if (newlyImportedOrUpdatedMembers.length > 0 && typeof window.cloudFirestoreSaveMember === "function" && !window._firestoreQuotaExhausted) {
          var canMirrorToFirestore = window._firestoreCanWriteMembers === true ||
            (typeof currentUser !== "undefined" && currentUser && String(currentUser.email || "").toLowerCase().trim() === "deodatusmaliti2@gmail.com");
          if (canMirrorToFirestore && newlyImportedOrUpdatedMembers.length <= 25) {
            (async function(toMirror) {
              for (var mi = 0; mi < toMirror.length; mi++) {
                if (window._firestoreQuotaExhausted) break;
                try { await window.cloudFirestoreSaveMember(toMirror[mi]); } catch(e) {}
              }
            })(newlyImportedOrUpdatedMembers.slice());
          }
        }

        var displayedTotalEl = document.getElementById("totalMetric");
        var displayedTotalNum = displayedTotalEl ? parseInt(displayedTotalEl.textContent || "", 10) : -1;
        var currentUniqueLen = (typeof getUniqueRecords === "function") ? getUniqueRecords().length : records.length;
        var hasRealSheetMutations = (added > 0 || updated > 0 || (deletedFromSheetIds && deletedFromSheetIds.length > 0) || displayedTotalNum !== currentUniqueLen);
        if (hasRealSheetMutations) {
          window._lastMembersApiEtag = null;
          window._lastKnownPulseHash = "";
          if (typeof rebuildRecordIndexes === "function") {
            rebuildRecordIndexes();
          }
          if (typeof window.updateClanMemberDatalist === "function") {
            window.updateClanMemberDatalist();
          }
          if (window._clanSyncChannel) {
            try {
              window._clanSyncChannel.postMessage({
                type: "RECORDS_MUTATED",
                records: records,
                timestamp: new Date().toISOString()
              });
            } catch(bcErr) {}
          }

          if (typeof refreshActiveClanViews === "function") {
            refreshActiveClanViews(false, false);
          } else if (typeof showCatalogue === "function") {
            showCatalogue(currentFilter || "all");
          }
          if (typeof updateMetrics === "function") {
            updateMetrics();
          }
          if (typeof window.refreshOpenProfileModalFromRecords === "function") {
            window.refreshOpenProfileModalFromRecords();
          }

          if (typeof getBackendApiUrl === "function" && typeof canCurrentUserAddMembers === "function" && canCurrentUserAddMembers()) {
            (async function() {
              try {
                var syncHdrs = (typeof getAuthApiHeaders === "function") ? await getAuthApiHeaders(true) : { "Content-Type": "application/json" };
                await fetch(getBackendApiUrl("/api/sheets/sync"), {
                  method: "POST",
                  headers: syncHdrs,
                  body: JSON.stringify({ source: "client_sheet_sync" })
                }).catch(function() {});
              } catch(_beErr) {}
            })();
          }
        }

        var delMsg = missingCount > 0 ? (" and reconciled " + missingCount + " deletion(s)") : "";
        
        if (!isSilent) {
          if (progTitle) progTitle.textContent = "✅ Process Completed!";
          if (progDesc) progDesc.textContent = "Successfully synced! Added " + added + " new member(s), updated " + updated + " member(s)" + delMsg + ".";
          showToast("✅ Successfully synced with Google Sheet! Added " + added + ", updated " + updated + delMsg + ".", "success");

          setTimeout(function() {
            try { closeModal('googleSheetsImportModal'); } catch(mErr) {}
            if (progArea) progArea.style.display = "none";
            if (syncBtn) { syncBtn.disabled = false; syncBtn.style.opacity = "1"; }
            if (cancelBtn) { cancelBtn.disabled = false; cancelBtn.style.opacity = "1"; }
          }, 1500);
        } else if (added > 0 || updated > 0 || missingCount > 0) {
          var syncParts = [];
          if (added + updated > 0) syncParts.push((added + updated) + " updated");
          if (missingCount > 0) syncParts.push(missingCount + " removed");
          showToast("📥 Auto-synced from Google Sheet (" + syncParts.join(", ") + ").", "success");
        }
      } catch (err) {
        if (!isSilent) {
          if (progArea) {
            progArea.style.display = "block";
            progArea.style.background = "#fef2f2";
            progArea.style.borderColor = "#fecaca";
            progArea.style.color = "#991b1b";
          }
          if (progTitle) progTitle.textContent = "❌ Process Failed";
          if (progDesc) progDesc.textContent = "Import error: " + err.message;
          if (syncBtn) { syncBtn.disabled = false; syncBtn.style.opacity = "1"; }
          if (cancelBtn) { cancelBtn.disabled = false; cancelBtn.style.opacity = "1"; }
          showToast("Google Sheet Sync Error: " + err.message, true);
        }
      } finally {
        window._isSyncingFromSheet = false;
      }
    };
