/**
 * Google Apps Script Web App bridge for CalTrack Telegram Bot.
 * Matched to spreadsheet tabs: "Food Log" (A: Date, B: Meal, C: Food / Description,
 * D: Portion / Notes, E: Calories (kcal), F: Protein (g), G: Carbs (g), H: Fat (g), I: Source)
 * and "Daily Summary" (B6 target kcal).
 */
function doPost(e) {
  var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  var expected = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET') || '';
  if (!expected || String(body.secret || '') !== expected) {
    return jsonOut({ ok: false, error: 'Unauthorized' });
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('Food Log') || ss.getSheets()[0];
  var headers = ensureHeaders(sheet);
  var cols = mapColumns(headers);

  if (body.action === 'today') {
    var target = String(body.date || '');
    var vals = sheet.getDataRange().getValues();
    var tz = ss.getSpreadsheetTimeZone() || 'Asia/Tokyo';
    var count = 0, kcal = 0, p = 0, c = 0, f = 0;
    for (var i = 1; i < vals.length; i++) {
      var row = vals[i];
      var d = row[cols.date] instanceof Date
        ? Utilities.formatDate(row[cols.date], tz, 'yyyy-MM-dd')
        : String(row[cols.date] || '').slice(0, 10);
      if (d !== target) continue;
      count++;
      kcal += Number(row[cols.kcal]) || 0;
      p += cols.proteinG >= 0 ? Number(row[cols.proteinG]) || 0 : 0;
      c += cols.carbsG >= 0 ? Number(row[cols.carbsG]) || 0 : 0;
      f += cols.fatG >= 0 ? Number(row[cols.fatG]) || 0 : 0;
    }
    var summary = ss.getSheetByName('Daily Summary');
    var targetKcal = summary ? Number(summary.getRange('B6').getValue()) || 0 : 0;
    return jsonOut({
      ok: true,
      count: count,
      kcal: Math.round(kcal),
      proteinG: r1(p),
      carbsG: r1(c),
      fatG: r1(f),
      targetKcal: Math.round(targetKcal),
    });
  }

  var rows = Array.isArray(body.rows) ? body.rows : [];
  var width = headers.length;
  rows.forEach(function (r) {
    var out = new Array(width).fill('');
    out[cols.date] = r.date || '';
    if (cols.mealSlot >= 0) out[cols.mealSlot] = r.mealSlot || 'Snack';
    out[cols.food] = r.meal || '';
    if (cols.portion >= 0) out[cols.portion] = r.portion || r.time || '';
    out[cols.kcal] = Number(r.kcal) || 0;
    if (cols.proteinG >= 0) out[cols.proteinG] = Number(r.proteinG) || 0;
    if (cols.carbsG >= 0) out[cols.carbsG] = Number(r.carbsG) || 0;
    if (cols.fatG >= 0) out[cols.fatG] = Number(r.fatG) || 0;
    if (cols.source >= 0) out[cols.source] = r.source || '';
    sheet.appendRow(out);
  });
  return jsonOut({ ok: true, appended: rows.length });
}

function ensureHeaders(sheet) {
  if (sheet.getLastRow() === 0) {
    var def = ['Date', 'Meal', 'Food / Description', 'Portion / Notes', 'Calories (kcal)', 'Protein (g)', 'Carbs (g)', 'Fat (g)', 'Source'];
    sheet.appendRow(def);
    return def;
  }
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
}

function mapColumns(headers) {
  var find = function (re, fallback) {
    for (var i = 0; i < headers.length; i++) {
      if (re.test(headers[i].toLowerCase().trim())) return i;
    }
    return fallback;
  };
  var foodIdx = find(/food|description|item|desc/, -1);
  return {
    date: find(/date|day/, 0),
    mealSlot: foodIdx >= 0 ? find(/^meal$/, 1) : -1,
    food: foodIdx >= 0 ? foodIdx : find(/meal/, 2),
    portion: find(/portion|note|serving/, -1),
    kcal: find(/kcal|cal/, 4),
    proteinG: find(/protein/, -1),
    carbsG: find(/carb/, -1),
    fatG: find(/fat/, -1),
    source: find(/source|tier/, -1),
  };
}

function r1(n) { return Math.round(n * 10) / 10; }
function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
