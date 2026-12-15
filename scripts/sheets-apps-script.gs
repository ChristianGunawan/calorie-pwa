/**
 * Google Apps Script Web App bridge for CalTrack Telegram Bot.
 * Paste into Extensions -> Apps Script on your Spreadsheet, set Script Property
 * `WEBHOOK_SECRET`, and Deploy -> Web App (Execute as: Me, Access: Anyone).
 */
function doPost(e) {
  var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  var expected = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET') || '';
  if (!expected || String(body.secret || '') !== expected) {
    return jsonOut({ ok: false, error: 'Unauthorized' });
  }

  var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  var headers = ensureHeaders(sheet);

  if (body.action === 'today') {
    var target = String(body.date || '');
    var vals = sheet.getDataRange().getValues();
    var idx = mapColumns(headers);
    var count = 0, kcal = 0, p = 0, f = 0, c = 0;
    for (var i = 1; i < vals.length; i++) {
      var row = vals[i];
      var d = row[idx.date] instanceof Date
        ? Utilities.formatDate(row[idx.date], Session.getScriptTimeZone(), 'yyyy-MM-dd')
        : String(row[idx.date] || '').slice(0, 10);
      if (d !== target) continue;
      count++;
      kcal += Number(row[idx.kcal]) || 0;
      p += Number(row[idx.proteinG]) || 0;
      f += Number(row[idx.fatG]) || 0;
      c += Number(row[idx.carbsG]) || 0;
    }
    return jsonOut({ ok: true, count: count, kcal: Math.round(kcal), proteinG: r1(p), fatG: r1(f), carbsG: r1(c) });
  }

  var rows = Array.isArray(body.rows) ? body.rows : [];
  var cols = mapColumns(headers);
  var width = headers.length;
  rows.forEach(function (r) {
    var out = new Array(width).fill('');
    out[cols.date] = r.date || '';
    if (cols.time >= 0) out[cols.time] = r.time || '';
    out[cols.meal] = r.meal || '';
    out[cols.kcal] = Number(r.kcal) || 0;
    if (cols.proteinG >= 0) out[cols.proteinG] = Number(r.proteinG) || 0;
    if (cols.fatG >= 0) out[cols.fatG] = Number(r.fatG) || 0;
    if (cols.carbsG >= 0) out[cols.carbsG] = Number(r.carbsG) || 0;
    if (cols.source >= 0) out[cols.source] = r.source || '';
    sheet.appendRow(out);
  });
  return jsonOut({ ok: true, appended: rows.length });
}

function ensureHeaders(sheet) {
  if (sheet.getLastRow() === 0) {
    var def = ['Date', 'Time', 'Meal', 'kcal', 'Protein (g)', 'Fat (g)', 'Carbs (g)', 'Source'];
    sheet.appendRow(def);
    return def;
  }
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
}

function mapColumns(headers) {
  var find = function (re, fallback) {
    for (var i = 0; i < headers.length; i++) {
      if (re.test(headers[i].toLowerCase())) return i;
    }
    return fallback;
  };
  return {
    date: find(/date|day/, 0),
    time: find(/time/, -1),
    meal: find(/meal|food|item|name|desc/, 1),
    kcal: find(/kcal|cal/, 2),
    proteinG: find(/protein/, -1),
    fatG: find(/fat/, -1),
    carbsG: find(/carb/, -1),
    source: find(/source|tier/, -1),
  };
}

function r1(n) { return Math.round(n * 10) / 10; }
function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
