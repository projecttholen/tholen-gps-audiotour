/**
 * THOLEN GPS-AUDIOTOUR — REVIEW- EN STATISTIEKENSERVER
 * API-compatibel met index(10).html:
 * - GET action=reviews via iframe
 * - GET action=submit/status via JSONP
 * - POST transport=iframe met payload=<JSON>
 *
 * BELANGRIJK:
 * 1. Koppel dit Apps Script aan de spreadsheet "Tholen wandeling – statistieken".
 * 2. Voer setup() één keer handmatig uit en geef de gevraagde rechten.
 * 3. Maak daarna een nieuwe webapp-deployment en zet de exacte /exec-URL in de website.
 */

const REVIEW_SHEET_NAME = 'Reviews';
const LOG_SHEET_NAME = 'Inzendingen';
const SUMMARY_SHEET_NAME = 'Overzicht';
const REVIEW_HEADERS = ['Tijdstip', 'Taalcode', 'Oorspronkelijke review', 'Nederlandse vertaling', 'Publicatiestatus'];
const LOG_HEADERS = ['Tijdstip', 'Type', 'Taalcode', 'Taal', 'Beoordeling (1–5)', 'Opmerking (optioneel)'];
const RESULT_PREFIX = 'THOLEN_RESULT_';
const MAX_REVIEW_LENGTH = 500;

const LANGUAGES = {
  nl:'Nederlands', en:'English', de:'Deutsch', fr:'Français', fi:'Suomi',
  sv:'Svenska', no:'Norsk', da:'Dansk', is:'Íslenska', es:'Español',
  it:'Italiano', pt:'Português', pl:'Polski', cs:'Čeština', hu:'Magyar',
  ro:'Română', gr:'Ελληνικά', tr:'Türkçe', ar:'العربية المغربية',
  bg:'Български', hr:'Hrvatski', et:'Eesti', ga:'Gaeilge', lv:'Latviešu',
  lt:'Lietuvių', mt:'Malti', sk:'Slovenčina', sl:'Slovenščina'
};

/** Eenmalig uitvoeren vanuit het gekoppelde spreadsheet-project. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Dit script is niet aan de spreadsheet gekoppeld. Open Apps Script vanuit de spreadsheet.');
  ensureSheetWithHeaders_(ss, REVIEW_SHEET_NAME, REVIEW_HEADERS);
  ensureSheetWithHeaders_(ss, LOG_SHEET_NAME, LOG_HEADERS);
  ensureSheetWithHeaders_(ss, SUMMARY_SHEET_NAME, ['Onderdeel', 'Waarde']);
  // Controleer alleen de koppen; bestaande gegevens worden niet gewist.
  validateHeaders_(ss.getSheetByName(REVIEW_SHEET_NAME), REVIEW_HEADERS, ['Tijdstip','Taalcode','Oorspronkelijke review','Nederlandse vertaling','Publicatiestatus']);
  validateHeaders_(ss.getSheetByName(LOG_SHEET_NAME), LOG_HEADERS, ['Tijdstip','Type','Taalcode','Taal','Beoordeling (1–5)','Opmerking (optioneel)']);
  Logger.log('Setup klaar. Spreadsheet: ' + ss.getName());
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  const action = String(p.action || '');
  const callback = String(p.callback || '');
  const iframe = String(p.transport || '') === 'iframe';
  const token = String(p.token || '');

  try {
    if (action === 'ping') {
      const result = {ok:true, message:'Tholen reviewserver is actief.'};
      return iframe ? iframeResponse_(token, {phase:'ping', result}) : jsonpOrText_(callback, result);
    }
    if (action === 'reviews') {
      const result = {ok:true, reviews:getApprovedReviews_()};
      return iframe ? iframeResponse_(token, {phase:'reviews', result}) : jsonpOrText_(callback, result);
    }
    if (action === 'submit') {
      const result = submitEvent_(p);
      return iframe
        ? iframeResponse_(token, {phase:'submit', requestId:String(p.requestId || ''), result})
        : jsonpOrText_(callback, result);
    }
    if (action === 'status') {
      const statusId = String(p.statusId || '');
      const result = getSubmissionStatus_(statusId);
      return iframe
        ? iframeResponse_(token, {phase:'status', statusId, result})
        : jsonpOrText_(callback, result);
    }
    const result = {ok:false, error:'Onbekende aanvraag.'};
    return iframe ? iframeResponse_(token, {phase:'error', result}) : jsonpOrText_(callback, result);
  } catch (err) {
    const failure = {ok:false, error:errorMessage_(err)};
    if (iframe) {
      return iframeResponse_(token, {
        phase: action === 'reviews' ? 'reviews' : action,
        result: action === 'reviews' ? {ok:false, reviews:[], error:failure.error} : failure
      });
    }
    return jsonpOrText_(callback, failure);
  }
}

function doPost(e) {
  const p = (e && e.parameter) || {};
  const iframe = String(p.transport || '') === 'iframe';
  const token = String(p.token || '');
  try {
    let data = p;
    if (p.payload) data = JSON.parse(String(p.payload));
    else if (e && e.postData && e.postData.contents) data = JSON.parse(e.postData.contents);
    const result = submitEvent_(data);
    return iframe
      ? iframeResponse_(token, {phase:'submit', requestId:String(data.requestId || ''), result})
      : jsonOutput_(result);
  } catch (err) {
    const failure = {ok:false, error:errorMessage_(err)};
    return iframe ? iframeResponse_(token, {phase:'submit', result:failure}) : jsonOutput_(failure);
  }
}

function submitEvent_(p) {
  p = p || {};
  const requestId = String(p.requestId || ('req_' + Date.now() + '_' + Math.random().toString(36).slice(2,8)));
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(requestId)) throw new Error('Ongeldig aanvraagnummer.');

  const props = PropertiesService.getScriptProperties();
  const prior = props.getProperty(RESULT_PREFIX + requestId);
  if (prior) {
    try { return JSON.parse(prior); } catch (ignored) {}
  }

  const type = String(p.event || p.type || p.action || '').trim().toLowerCase();
  const lang = String(p.lang || p.language || 'nl').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(LANGUAGES, lang)) throw new Error('Ongeldige taalcode.');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('De gekoppelde spreadsheet is niet beschikbaar. Controleer of dit script aan de spreadsheet is gekoppeld.');

  let result;
  // Lock voorkomt dat dubbele gelijktijdige verzoeken dezelfde aanvraag dubbel opslaan.
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const repeated = props.getProperty(RESULT_PREFIX + requestId);
    if (repeated) {
      try { return JSON.parse(repeated); } catch (ignored) {}
    }

    if (type === 'review') {
      const text = String(p.reviewText || p.comment || p.text || '').trim().slice(0, MAX_REVIEW_LENGTH);
      if (!text) throw new Error('De reviewtekst ontbreekt.');
      const sheet = ensureSheetWithHeaders_(ss, REVIEW_SHEET_NAME, REVIEW_HEADERS);
      assertRequiredHeaders_(sheet, ['Tijdstip','Taalcode','Oorspronkelijke review','Nederlandse vertaling','Publicatiestatus']);
      const headers = headerMap_(sheet);
      const row = new Array(Math.max(sheet.getLastColumn(), REVIEW_HEADERS.length)).fill('');
      row[headers['Tijdstip']] = new Date();
      row[headers['Taalcode']] = lang;
      row[headers['Oorspronkelijke review']] = safeCell_(text);
      row[headers['Nederlandse vertaling']] = translateReviewToDutch_(text, lang);
      row[headers['Publicatiestatus']] = 'In afwachting';
      sheet.appendRow(row);
      result = {ok:true, queued:true, saved:true, requestId, message:'Review opgeslagen en wacht op goedkeuring.'};
    } else if (['feedback','beoordeling','rating'].includes(type)) {
      const rating = Number(p.rating !== undefined ? p.rating : (p.stars !== undefined ? p.stars : p.score));
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error('Beoordeling moet 1 t/m 5 sterren zijn.');
      const sheet = ensureSheetWithHeaders_(ss, LOG_SHEET_NAME, LOG_HEADERS);
      assertRequiredHeaders_(sheet, LOG_HEADERS);
      const headers = headerMap_(sheet);
      const row = new Array(Math.max(sheet.getLastColumn(), LOG_HEADERS.length)).fill('');
      row[headers['Tijdstip']] = new Date();
      row[headers['Type']] = 'Beoordeling';
      row[headers['Taalcode']] = lang;
      row[headers['Taal']] = LANGUAGES[lang];
      row[headers['Beoordeling (1–5)']] = rating;
      row[headers['Opmerking (optioneel)']] = safeCell_(String(p.comment || '').slice(0,500));
      sheet.appendRow(row);
      result = {ok:true, queued:true, saved:true, requestId};
    } else if (['language','taalkeuze','language_choice'].includes(type)) {
      const sheet = ensureSheetWithHeaders_(ss, LOG_SHEET_NAME, LOG_HEADERS);
      assertRequiredHeaders_(sheet, LOG_HEADERS);
      const headers = headerMap_(sheet);
      const row = new Array(Math.max(sheet.getLastColumn(), LOG_HEADERS.length)).fill('');
      row[headers['Tijdstip']] = new Date();
      row[headers['Type']] = 'Taalkeuze';
      row[headers['Taalcode']] = lang;
      row[headers['Taal']] = LANGUAGES[lang];
      row[headers['Beoordeling (1–5)']] = '';
      row[headers['Opmerking (optioneel)']] = '';
      sheet.appendRow(row);
      result = {ok:true, queued:true, saved:true, requestId};
    } else if (['participants','deelnemers'].includes(type)) {
      const count = Number(p.participants !== undefined ? p.participants : p.count);
      if (!Number.isSafeInteger(count) || count < 1 || count > 1000) {
        throw new Error('Aantal deelnemers moet een geheel getal tussen 1 en 1000 zijn.');
      }
      const sheet = ensureSheetWithHeaders_(ss, LOG_SHEET_NAME, LOG_HEADERS);
      assertRequiredHeaders_(sheet, LOG_HEADERS);
      // Voeg alleen de nieuwe kolom toe; bestaande koppen en gegevens blijven staan.
      const participantColumn = 7;
      const participantHeader = String(sheet.getRange(1, participantColumn).getValue() || '').trim();
      if (!participantHeader) {
        sheet.getRange(1, participantColumn).setValue('Aantal deelnemers').setFontWeight('bold');
      } else if (participantHeader !== 'Aantal deelnemers') {
        throw new Error('Kolom G is al in gebruik. De deelnemerskolom is niet overschreven.');
      }
      const headers = headerMap_(sheet);
      const row = new Array(Math.max(sheet.getLastColumn(), participantColumn)).fill('');
      row[headers['Tijdstip']] = new Date();
      row[headers['Type']] = 'Deelnemers';
      row[headers['Taalcode']] = lang;
      row[headers['Taal']] = LANGUAGES[lang];
      row[participantColumn - 1] = count;
      sheet.appendRow(row);
      result = {ok:true, queued:true, saved:true, requestId};
    } else if (['visit','bezoek'].includes(type)) {
      const sheet = ensureSheetWithHeaders_(ss, LOG_SHEET_NAME, LOG_HEADERS);
      assertRequiredHeaders_(sheet, LOG_HEADERS);
      const headers = headerMap_(sheet);
      const row = new Array(Math.max(sheet.getLastColumn(), LOG_HEADERS.length)).fill('');
      row[headers['Tijdstip']] = new Date();
      row[headers['Type']] = 'Bezoek';
      row[headers['Taalcode']] = lang;
      row[headers['Taal']] = LANGUAGES[lang];
      sheet.appendRow(row);
      result = {ok:true, queued:true, saved:true, requestId};
    } else {
      throw new Error('Onbekend gebeurtenistype.');
    }
    props.setProperty(RESULT_PREFIX + requestId, JSON.stringify(result));
    return result;
  } finally {
    lock.releaseLock();
  }
}

function getSubmissionStatus_(requestId) {
  if (!requestId || !/^[A-Za-z0-9_-]{1,120}$/.test(requestId)) return {ok:false, error:'Ongeldig aanvraagnummer.'};
  const raw = PropertiesService.getScriptProperties().getProperty(RESULT_PREFIX + requestId);
  if (!raw) return {pending:false, ok:false, error:'Geen inzending met dit aanvraagnummer gevonden.'};
  try { return JSON.parse(raw); } catch (err) { return {ok:false, error:'De opslagstatus kon niet worden gelezen.'}; }
}


/** Vertaal naar het Nederlands met automatische brontaalherkenning.
 * De oorspronkelijke reviewtekst wordt hiermee nooit gewijzigd.
 */
function translateReviewToDutch_(text, lang) {
  const original = String(text || '').trim();
  if (!original) return '';
  try {
    // Automatische detectie herstelt ook oude rijen met een onjuiste taalcode.
    return LanguageApp.translate(original, '', 'nl');
  } catch (err) {
    console.error('Vertalen naar Nederlands mislukt: ' + errorMessage_(err));
    return '';
  }
}

/** Vul lege vertalingen aan en herstel vertalingen die nog gelijk zijn aan de bron.
 * De originele review en publicatiestatus blijven intact.
 */
function translateMissingReviewTranslations() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('De gekoppelde spreadsheet is niet beschikbaar.');
  const sheet = ss.getSheetByName(REVIEW_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) {
    Logger.log('Geen reviews om te vertalen.');
    return;
  }
  const headers = headerMap_(sheet);
  const required = ['Oorspronkelijke review', 'Nederlandse vertaling'];
  const missing = required.filter(h => headers[h] === undefined);
  if (missing.length) throw new Error('Kolom(men) ontbreken: ' + missing.join(', '));

  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
  let translated = 0;
  let unchanged = 0;
  let failed = 0;
  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const original = String(row[headers['Oorspronkelijke review']] || '').trim();
    const existing = String(row[headers['Nederlandse vertaling']] || '').trim();
    if (!original || (existing && existing !== original)) continue;

    const result = translateReviewToDutch_(original, '');
    if (!result) {
      failed++;
    } else if (result !== existing) {
      sheet.getRange(i + 2, headers['Nederlandse vertaling'] + 1).setValue(result);
      translated++;
    } else {
      unchanged++;
    }
    Utilities.sleep(150);
  }
  Logger.log('Vertalingen toegevoegd/bijgewerkt: ' + translated + '; al correct: ' + unchanged + '; mislukt: ' + failed);
}

/**
 * Ververs de openbare cache. De website toont bewust ALTIJD de oorspronkelijke
 * reviewtekst; de Nederlandse vertaling blijft uitsluitend in de spreadsheet.
 * Alleen rijen met publicatiestatus Goedgekeurd worden gepubliceerd.
 */
function refreshApprovedReviewsCache() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('De gekoppelde spreadsheet is niet beschikbaar.');
  const sheet = ss.getSheetByName(REVIEW_SHEET_NAME);
  const cacheKey = 'THOLEN_APPROVED_REVIEWS_CACHE';
  const props = PropertiesService.getScriptProperties();
  if (!sheet || sheet.getLastRow() < 2) {
    props.setProperty(cacheKey, '[]');
    Logger.log('Cache ververst: 0 goedgekeurde reviews.');
    return;
  }

  const headers = headerMap_(sheet);
  const required = ['Taalcode', 'Oorspronkelijke review', 'Publicatiestatus'];
  const missing = required.filter(h => headers[h] === undefined);
  if (missing.length) throw new Error('Kolom(men) ontbreken: ' + missing.join(', '));

  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getDisplayValues();
  const reviews = [];
  rows.forEach(row => {
    const status = String(row[headers['Publicatiestatus']] || '').trim().toLowerCase();
    if (status !== 'goedgekeurd') return;
    const original = String(row[headers['Oorspronkelijke review']] || '').trim();
    if (!original) return;
    const lang = String(row[headers['Taalcode']] || '').trim().toLowerCase() || 'und';
    reviews.push({lang: lang, text: original});
  });

  props.setProperty(cacheKey, JSON.stringify(reviews));
  Logger.log('Cache ververst: ' + reviews.length + ' goedgekeurde originele reviews.');
}

function getApprovedReviews_() {
  const cached = PropertiesService.getScriptProperties().getProperty('THOLEN_APPROVED_REVIEWS_CACHE');
  if (cached === null) {
    // Een ontbrekende cache wordt niet stilzwijgend als lege lijst gepresenteerd.
    throw new Error('De reviewcache ontbreekt. Voer refreshApprovedReviewsCache uit.');
  }
  const reviews = JSON.parse(cached);
  if (!Array.isArray(reviews)) throw new Error('De reviewcache heeft een ongeldig formaat.');
  return reviews;
}


function ensureSheetWithHeaders_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.autoResizeColumns(1, headers.length);
  }
  return sheet;
}

function validateHeaders_(sheet, expected, required) {
  assertRequiredHeaders_(sheet, required || expected);
}
function assertRequiredHeaders_(sheet, required) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(v => String(v).trim());
  const missing = required.filter(h => headers.indexOf(h) < 0);
  if (missing.length) {
    throw new Error('Tabblad "' + sheet.getName() + '" mist kolomkop(pen): ' + missing.join(', ') +
      '. Hernoem de koppen in rij 1 exact; bestaande gegevens zijn niet gewijzigd.');
  }
}
function headerMap_(sheet) {
  const headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getDisplayValues()[0].map(v => String(v).trim());
  const out = {};
  headers.forEach((h, i) => { if (h) out[h] = i; });
  return out;
}
function safeCell_(value) {
  const s = String(value == null ? '' : value);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
function errorMessage_(err) {
  return String(err && err.message ? err.message : err || 'Onbekende fout');
}

/** Veilig HTML-scriptbericht; JSON.stringify voorkomt dat data als code wordt geïnterpreteerd. */
function iframeResponse_(token, payload) {
  const message = JSON.stringify({channel:'THOLEN_STATS', token:String(token || '').slice(0,120), payload})
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body>' +
    '<script>window.parent.postMessage(' + message + ', "*");</script></body></html>';
  return HtmlService.createHtmlOutput(html).setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
function jsonpOrText_(callback, data) {
  if (!callback) return jsonOutput_(data);
  if (!/^tholenCallback_[A-Za-z0-9_]+$/.test(callback)) return ContentService.createTextOutput('Ongeldige callback.');
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return ContentService.createTextOutput(callback + '(' + json + ');').setMimeType(ContentService.MimeType.JAVASCRIPT);
}
function jsonOutput_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}