/**
 * Haven Stays → Google Sheets bridge — one copy of this script per branch.
 *
 * Setup (repeat for each branch, ~2 minutes):
 *   1. Create a Google Sheet named e.g. "Haven Stays — <branch name>".
 *   2. In that sheet: Extensions → Apps Script → replace Code.gs with this file.
 *   3. Set BRANCH_TOKEN below to the token shown in the app under
 *      Branch settings → Google Sheets, then save.
 *   4. Deploy → New deployment → type "Web app" → Execute as: Me,
 *      "Who has access": Anyone → Deploy → allow the permissions it asks.
 *   5. Copy the web app URL (…/exec) and the spreadsheet's link into
 *      Branch settings → Google Sheets, and switch sync on.
 *
 * From then on the system POSTs a full snapshot of the branch's register
 * here; every tab is rewritten with the latest data — bookings, guests,
 * clients and all money records.
 */
var BRANCH_TOKEN = "PASTE-THE-BRANCH-TOKEN-HERE";

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    if (body.token !== BRANCH_TOKEN) {
      return out({ ok: false, error: "Rejected — the sync token doesn't match this sheet." });
    }
    var ss = body.spreadsheet_id
      ? SpreadsheetApp.openById(body.spreadsheet_id)
      : SpreadsheetApp.getActiveSpreadsheet();
    var sheets = body.sheets || {};
    Object.keys(sheets).forEach(function (name) {
      writeTab(ss, name, sheets[name].headers || [], sheets[name].rows || []);
    });
    stamp(ss, body);
    return out({ ok: true, synced_at: body.synced_at || new Date().toISOString() });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

/** Rewrites one tab wholesale — headers first, then the snapshot rows. */
function writeTab(ss, name, headers, rows) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clearContents();
  var data = [headers].concat(rows);
  var cols = Math.max(headers.length, 1);
  sheet.getRange(1, 1, data.length, cols).setValues(data);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, cols).setFontWeight("bold");
}

/** A small tab recording which branch this is and when it last refreshed. */
function stamp(ss, body) {
  var sheet = ss.getSheetByName("Sync status") || ss.insertSheet("Sync status");
  sheet.clearContents();
  sheet.getRange(1, 1, 3, 2).setValues([
    ["Branch", (body.branch && body.branch.name) || ""],
    ["Last sync", body.synced_at || ""],
    ["Source", "Haven Stays — this tab is written automatically; don't edit it."],
  ]);
}

function out(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}
