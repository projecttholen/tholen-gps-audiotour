/**REVIEW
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
// Vaste koppeling naar de bestaande statistiekenspreadsheet.
const THOLEN_SPREADSHEET_ID = '1KZJLzRV3JUlcsewBbY5MbNZKY4c3KlmlUzKn3XiFh9M';
const REVIEW_HEADERS = ['Tijdstip', 'Taalcode', 'Oorspronkelijke review', 'Nederlandse vertaling', 'Publicatiestatus', 'Sterren', 'Bezoekerscode'];
const LOG_HEADERS = ['Tijdstip', 'Type', 'Taalcode', 'Taal', 'Beoordeling (1–5)', 'Opmerking (optioneel)', 'Bezoekerscode', 'Aantal deelnemers'];
const RESULT_PREFIX = 'THOLEN_RESULT_';
const MAX_REVIEW_LENGTH = 500;
const REVIEW_NOTIFICATION_EMAIL = 'ltichem@zeelandnet.nl';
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
  const ss = SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID);
  if (!ss) throw new Error('Dit script is niet aan de spreadsheet gekoppeld. Open Apps Script vanuit de spreadsheet.');
  ensureSheetWithHeaders_(ss, REVIEW_SHEET_NAME, REVIEW_HEADERS);
  ensureSheetWithHeaders_(ss, LOG_SHEET_NAME, LOG_HEADERS);
  ensureSheetWithHeaders_(ss, SUMMARY_SHEET_NAME, ['Onderdeel', 'Waarde']);

  // Voeg Sterren veilig toe aan een bestaand tabblad Reviews als die kolom ontbreekt.
  // Bestaande rijen en beoordelingen blijven ongewijzigd.
  ensureHeaderColumn_(ss.getSheetByName(REVIEW_SHEET_NAME), 'Sterren');
  ensureHeaderColumn_(ss.getSheetByName(REVIEW_SHEET_NAME), 'Bezoekerscode');
  ensureHeaderColumn_(ss.getSheetByName(LOG_SHEET_NAME), 'Bezoekerscode');
  ensureHeaderColumn_(ss.getSheetByName(LOG_SHEET_NAME), 'Aantal deelnemers');
  PropertiesService.getScriptProperties().setProperty('THOLEN_EXCEL_TOKEN', '9cA_fbMMykJJeaGQkLeC9CnEyMuq2q8mS9VTt3_QfP1NHnix');

  // Controleer alleen de koppen; bestaande gegevens worden niet gewist.
  validateHeaders_(ss.getSheetByName(REVIEW_SHEET_NAME), REVIEW_HEADERS, ['Tijdstip','Taalcode','Oorspronkelijke review','Nederlandse vertaling','Publicatiestatus']);
  validateHeaders_(ss.getSheetByName(LOG_SHEET_NAME), LOG_HEADERS, ['Tijdstip','Type','Taalcode','Taal','Beoordeling (1–5)','Opmerking (optioneel)']);
  refreshApprovedReviewsCache();
  verversGoogleOverzicht();
  // Bestaande automatische trigger blijft ongemoeid.
  Logger.log('Setup klaar. Spreadsheet: ' + ss.getName());
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  const action = String(p.action || '');
  const callback = String(p.callback || '');
  const iframe = String(p.transport || '') === 'iframe';
  const token = String(p.token || '');

  try {
    if (action === 'excelReviews') return excelExportReviews_(p);
    if (action === 'excelLog') return excelExportLog_(p);
    if (action === 'excelSetStatus') return excelSetReviewStatus_(p);

    if (action === 'ping') {
      const result = {ok:true, message:'Tholen reviewserver is actief.'};
      return iframe ? iframeResponse_(token, {phase:'ping', result}) : jsonpOrText_(callback, result);
    }
    if (action === 'reviews') {
      const result = {ok:true, reviews:getApprovedReviews_()};
      return iframe ? iframeResponse_(token, {phase:'reviews', result}) : jsonpOrText_(callback, result);
    }
    if (action === 'stats') {
      const result = getPublicRatingStats_();
      return iframe
        ? iframeResponse_(token, {phase:'stats', result})
        : jsonpOrText_(callback, result);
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

/** Ontvangt website-events via de iframe-POST die index.html verstuurt. */
function doPost(e) {
  const p = (e && e.parameter) || {};
  const token = String(p.token || '');
  let payload = {};
  try {
    const raw = p.payload || (e && e.postData && e.postData.contents) || '{}';
    payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!payload || typeof payload !== 'object') throw new Error('Ongeldige gegevens.');
    const result = submitEvent_(payload);
    return iframeResponse_(token, {phase:'submit', requestId:String(payload.requestId || ''), result});
  } catch (err) {
    return iframeResponse_(token, {phase:'submit', requestId:String(payload.requestId || ''), result:{ok:false, error:errorMessage_(err)}});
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

  const ss = SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID);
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

    if (type === 'visit' || type === 'wandeling') {
      const visitorId = safeVisitorId_(p.visitorId);
      if (!visitorId) throw new Error('De anonieme bezoekerscode ontbreekt bij de wandelstart.');
      const walkKey = 'THOLEN_LAST_WALK_' + visitorId;
      const now = Date.now();
      const lastCounted = Number(props.getProperty(walkKey) || 0);
      if (lastCounted && (now - lastCounted) < 10800000) {
        result = {ok:true, saved:false, duplicate:true, requestId, message:'Deze wandelaar is binnen 3 uur al geteld.'};
      } else {
        const sheet = ensureSheetWithHeaders_(ss, LOG_SHEET_NAME, LOG_HEADERS);
        assertRequiredHeaders_(sheet, LOG_HEADERS);
        const headers = headerMap_(sheet);
        const row = new Array(Math.max(sheet.getLastColumn(), LOG_HEADERS.length)).fill('');
        row[headers['Tijdstip']] = new Date(now);
        row[headers['Type']] = 'Wandeling';
        row[headers['Taalcode']] = lang;
        row[headers['Taal']] = LANGUAGES[lang];
        row[headers['Beoordeling (1–5)']] = '';
        row[headers['Opmerking (optioneel)']] = '';
        if (headers['Bezoekerscode'] !== undefined) row[headers['Bezoekerscode']] = visitorId;
        sheet.appendRow(row);
        props.setProperty(walkKey, String(now));
        result = {ok:true, saved:true, duplicate:false, requestId};
      }
    } else if (type === 'participants') {
  result = submitParticipants_(p, ss, props, lang, requestId);
} else if (type === 'review') {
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
      row[headers['Sterren']] = p.rating !== undefined && p.rating !== null && p.rating !== '' ? Number(p.rating) : '';
      row[headers['Bezoekerscode']] = safeVisitorId_(p.visitorId);
      sheet.appendRow(row);
      notifyNewFeedbackByEmail_({
        kind: 'Nieuwe review',
        language: LANGUAGES[lang],
        rating: row[headers['Sterren']] || '',
        text: text,
        status: 'In afwachting van goedkeuring'
      });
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
      row[headers['Bezoekerscode']] = safeVisitorId_(p.visitorId);
      sheet.appendRow(row);
      notifyNewFeedbackByEmail_({
        kind: 'Nieuwe beoordeling',
        language: LANGUAGES[lang],
        rating: rating,
        text: String(p.comment || '').slice(0, 500),
        status: 'Opgeslagen'
      });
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
      if (headers['Bezoekerscode'] !== undefined) row[headers['Bezoekerscode']] = safeVisitorId_(p.visitorId);
      sheet.appendRow(row);
      result = {ok:true, queued:true, saved:true, requestId};
    } else if (type === 'participants' || type === 'deelnemers') {
  result = submitParticipants_(p, ss, props, lang, requestId);
} else {
  throw new Error('Onbekend gebeurtenistype.');
}
    props.setProperty(RESULT_PREFIX + requestId, JSON.stringify(result));
    return result;
  } finally {
    lock.releaseLock();
  }
}


/**
 * Mail de beheerder direct na een nieuwe beoordeling of review.
 * Mailfouten blokkeren nooit het opslaan van de inzending.
 */
function notifyNewFeedbackByEmail_(item) {
  try {
    const subject = '[Tholen audiowandeling] ' + item.kind;
    const body = [
      'Er is een nieuwe inzending geplaatst bij de Historische Audiowandeling Tholen.',
      '',
      'Type: ' + item.kind,
      'Taal: ' + item.language,
      'Sterren: ' + (item.rating || 'Niet opgegeven'),
      'Status: ' + item.status,
      '',
      'Tekst/opmerking:',
      item.text || '(Geen tekst toegevoegd)',
      '',
      'Je kunt de review beoordelen in het tabblad Reviews van de statistiekenspreadsheet.'
    ].join('\\n');
    MailApp.sendEmail(REVIEW_NOTIFICATION_EMAIL, subject, body);
  } catch (mailError) {
    console.error('E-mailmelding niet verzonden: ' + errorMessage_(mailError));
  }
}

function getSubmissionStatus_(requestId) {
  if (!requestId || !/^[A-Za-z0-9_-]{1,120}$/.test(requestId)) return {ok:false, error:'Ongeldig aanvraagnummer.'};
  const raw = PropertiesService.getScriptProperties().getProperty(RESULT_PREFIX + requestId);
  if (!raw) return {pending:false, ok:false, error:'Geen inzending met dit aanvraagnummer gevonden.'};
  try { return JSON.parse(raw); } catch (err) { return {ok:false, error:'De opslagstatus kon niet worden gelezen.'}; }
}


/** Vertaal automatisch naar het Nederlands.
 * De brontaal wordt herkend aan de tekst, niet uitsluitend aan de opgeslagen taalcode.
 * De kolom 'Oorspronkelijke review' wordt nooit aangepast.
 */
function translateReviewToDutch_(text, lang) {
  const original = String(text || '').trim();
  if (!original) return '';
  try {
    return LanguageApp.translate(original, '', 'nl');
  } catch (err) {
    console.error('Vertalen naar Nederlands mislukt: ' + errorMessage_(err));
    return '';
  }
}

/**
 * Vul lege vertalingen aan en herstel vertalingen die nog gelijk zijn aan de bron.
 * Dit werkt ook als een Engelstalige review per ongeluk taalcode 'nl' heeft.
 * Bestaande vertalingen die afwijken van de oorspronkelijke tekst blijven behouden.
 */
function translateMissingReviewTranslations() {
  const ss = SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID);
  const sheet = ss.getSheetByName(REVIEW_SHEET_NAME);

  if (!sheet || sheet.getLastRow() < 2) return;

  const headers = headerMap_(sheet);
  const values = sheet.getRange(
    2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()
  ).getValues();

  let translated = 0;
  let failed = 0;

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const original = String(row[headers['Oorspronkelijke review']] || '').trim();
    const existing = String(row[headers['Nederlandse vertaling']] || '').trim();

    if (!original || (existing && existing !== original)) continue;

    try {
      const result = LanguageApp.translate(original, '', 'nl');
      if (result) {
        sheet.getRange(i + 2, headers['Nederlandse vertaling'] + 1)
          .setValue(result);
        translated++;
      } else {
        failed++;
      }
    } catch (err) {
      failed++;
      console.error(err);
    }

    Utilities.sleep(150);
  }

  Logger.log('Vertalingen toegevoegd: ' + translated + '; mislukt: ' + failed);
}
// Cache wordt in kleine delen opgeslagen om de limiet per Script Properties-waarde
// niet te overschrijden.
const APPROVED_CACHE_PREFIX = 'THOLEN_APPROVED_REVIEWS_CACHE_PART_';
const APPROVED_CACHE_COUNT_KEY = 'THOLEN_APPROVED_REVIEWS_CACHE_PART_COUNT';
const APPROVED_CACHE_PART_SIZE = 7000;

/**
 * Bouw de openbare lijst opnieuw op uit uitsluitend goedgekeurde reviews.
 * De website ontvangt altijd de oorspronkelijke reviewtekst, niet de vertaling.
 */
function refreshApprovedReviewsCache() {
  const ss = SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID);
  if (!ss) throw new Error('De gekoppelde spreadsheet is niet beschikbaar.');
  const sheet = ss.getSheetByName(REVIEW_SHEET_NAME);
  const props = PropertiesService.getScriptProperties();

  if (!sheet || sheet.getLastRow() < 2) {
    props.setProperty(APPROVED_CACHE_PREFIX + '0', '[]');
    props.setProperty(APPROVED_CACHE_COUNT_KEY, '1');
    props.deleteProperty('THOLEN_APPROVED_REVIEWS_CACHE');
    Logger.log('Cache ververst: 0 goedgekeurde reviews.');
    return;
  }

  const headers = headerMap_(sheet);
 const required = [
  'Taalcode',
  'Oorspronkelijke review',
  'Nederlandse vertaling',
  'Publicatiestatus'
];

const missing = required.filter(h => headers[h] === undefined);
if (missing.length) {
  throw new Error('Kolom(men) ontbreken: ' + missing.join(', '));
}

const rows = sheet.getRange(
  2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()
).getDisplayValues();

const reviews = [];

rows.forEach(row => {
  const status = String(row[headers['Publicatiestatus']] || '')
    .trim().toLowerCase();

  if (status !== 'goedgekeurd') return;

  const original = String(row[headers['Oorspronkelijke review']] || '').trim();
  if (!original) return;

  const lang = String(row[headers['Taalcode']] || '').trim().toLowerCase() || 'und';

  const translation = String(row[headers['Nederlandse vertaling']] || '').trim() || original;

reviews.push({
  lang: lang,
  text: original,
  translation: translation,
  rating: Number(row[headers['Sterren']]) || 0,
  date: String(row[headers['Tijdstip']] || '').trim()
});  
});

  const json = JSON.stringify(reviews);
  const parts = [];
  for (let i = 0; i < json.length; i += APPROVED_CACHE_PART_SIZE) {
    parts.push(json.substring(i, i + APPROVED_CACHE_PART_SIZE));
  }
  if (parts.length === 0) parts.push('[]');
  if (parts.length > 60) {
    throw new Error('De reviewcache is te groot om veilig in Script Properties op te slaan.');
  }

  // Schrijf eerst alle nieuwe delen en pas daarna de teller aan.
  parts.forEach((part, index) => props.setProperty(APPROVED_CACHE_PREFIX + index, part));
  props.setProperty(APPROVED_CACHE_COUNT_KEY, String(parts.length));
  props.deleteProperty('THOLEN_APPROVED_REVIEWS_CACHE');

  // Verwijder eventuele oude extra delen die na een eerdere grotere cache overbleven.
  const allProps = props.getProperties();
  Object.keys(allProps).forEach(key => {
    if (!key.startsWith(APPROVED_CACHE_PREFIX)) return;
    const suffix = key.substring(APPROVED_CACHE_PREFIX.length);
    if (/^\d+$/.test(suffix) && Number(suffix) >= parts.length) props.deleteProperty(key);
  });

  Logger.log('Cache ververst: ' + reviews.length + ' goedgekeurde originele reviews.');
}

/** Lees de laatst opgebouwde cache. */
function getApprovedReviews_() {
  const props = PropertiesService.getScriptProperties();
  const countValue = props.getProperty(APPROVED_CACHE_COUNT_KEY);

  // Ondersteun ook een eventueel aanwezige cache uit de oudere codeversie.
  if (countValue === null) {
    const legacy = props.getProperty('THOLEN_APPROVED_REVIEWS_CACHE');
    if (legacy !== null) {
      const legacyReviews = JSON.parse(legacy);
      if (!Array.isArray(legacyReviews)) throw new Error('De reviewcache heeft een ongeldig formaat.');
      return legacyReviews;
    }
    throw new Error('De reviewcache ontbreekt. Voer refreshApprovedReviewsCache uit.');
  }

  const count = Number(countValue);
  if (!Number.isInteger(count) || count < 1 || count > 60) {
    throw new Error('De reviewcache heeft een ongeldige opbouw. Voer refreshApprovedReviewsCache opnieuw uit.');
  }

  let json = '';
  for (let i = 0; i < count; i++) {
    const part = props.getProperty(APPROVED_CACHE_PREFIX + i);
    if (part === null) throw new Error('Een deel van de reviewcache ontbreekt. Voer refreshApprovedReviewsCache opnieuw uit.');
    json += part;
  }

  const reviews = JSON.parse(json);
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

/**
 * Zorgt dat een bestaande spreadsheet een vereiste kolomkop heeft.
 * Ontbreekt de kop, dan wordt deze helemaal rechts toegevoegd.
 * Bestaande kolommen en gegevens worden niet verplaatst of overschreven.
 */
function ensureHeaderColumn_(sheet, headerName) {
  if (!sheet) throw new Error('Het tabblad voor kolom ' + headerName + ' ontbreekt.');
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastCol)
    .getDisplayValues()[0]
    .map(value => String(value).trim());

  if (headers.indexOf(headerName) !== -1) return;

  const newCol = sheet.getLastColumn() + 1;
  sheet.getRange(1, newCol).setValue(headerName).setFontWeight('bold');
  sheet.autoResizeColumn(newCol);
  Logger.log('Kolom toegevoegd aan ' + sheet.getName() + ': ' + headerName);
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
function safeVisitorId_(value) {
  const id = String(value || '').trim();
  return /^[A-Za-z0-9_-]{1,120}$/.test(id) ? id : '';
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
    '<script>window.top.postMessage(' + message + ', "*");</script></body></html>';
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
function handleReviewStatusEdit(e) {
  if (!e || !e.range) return;

  const sheet = e.range.getSheet();
  if (sheet.getName() !== REVIEW_SHEET_NAME) return;
  if (e.range.getRow() < 2) return;

  const headers = headerMap_(sheet);
  const statusCol = headers['Publicatiestatus'] + 1;

  if (e.range.getColumn() !== statusCol) return;

  refreshApprovedReviewsCache();
}

function installReviewAutoRefresh() {
  const triggers = ScriptApp.getProjectTriggers();

  triggers.forEach(trigger => {
    if (trigger.getHandlerFunction() === 'handleReviewStatusEdit') {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  ScriptApp.newTrigger('handleReviewStatusEdit')
    .forSpreadsheet(SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID))
    .onEdit()
    .create();

  Logger.log('Automatische reviewpublicatie is ingeschakeld.');
}

/** Publieke totaalscore: per anonieme bezoeker maximaal één stem.
 * Een goedgekeurde review met sterren vervangt diens losse beoordeling.
 * Oude regels zonder bezoekerscode blijven ieder afzonderlijk meetellen.
 */
function getPublicRatingStats_() {
  const ss = SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID);
  if (!ss) throw new Error('De gekoppelde spreadsheet is niet beschikbaar.');
  let sum = 0;
  let count = 0;
  const log = ss.getSheetByName(LOG_SHEET_NAME);
  if (log && log.getLastRow() >= 2) {
    const h = headerMap_(log);
    if (h['Type'] === undefined || h['Beoordeling (1–5)'] === undefined) throw new Error('Kolommen voor beoordelingen ontbreken in Inzendingen.');
    const rows = log.getRange(2, 1, log.getLastRow()-1, log.getLastColumn()).getDisplayValues();
    rows.forEach(row => {
      if (String(row[h['Type']] || '').trim() !== 'Beoordeling') return;
      const rating = Number(row[h['Beoordeling (1–5)']]);
      if (Number.isInteger(rating) && rating >= 1 && rating <= 5) { sum += rating; count++; }
    });
  }
  const reviews = ss.getSheetByName(REVIEW_SHEET_NAME);
  if (reviews && reviews.getLastRow() >= 2) {
    const h = headerMap_(reviews);
    if (h['Sterren'] === undefined) throw new Error('Kolom Sterren ontbreekt in Reviews.');
    const rows = reviews.getRange(2, 1, reviews.getLastRow()-1, reviews.getLastColumn()).getDisplayValues();
    rows.forEach(row => {
      const rating = Number(row[h['Sterren']]);
      if (Number.isInteger(rating) && rating >= 1 && rating <= 5) { sum += rating; count++; }
    });
  }
  return {ok:true, count:count, average:count ? Math.round((sum/count)*10)/10 : 0};
}

function verversGoogleOverzicht() {
  const ss = SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID);
  const log = ss.getSheetByName(LOG_SHEET_NAME);
  const reviews = ss.getSheetByName(REVIEW_SHEET_NAME);
  const overzicht = ss.getSheetByName(SUMMARY_SHEET_NAME);
  if (!overzicht || !log || !reviews) throw new Error('Tabblad Overzicht, Inzendingen of Reviews ontbreekt.');
  const lh = headerMap_(log);
  const rh = headerMap_(reviews);
  const taalTelling = {};
  Object.keys(LANGUAGES).forEach(code => taalTelling[code] = 0);
  let count = 0, sum = 0, walkCount = 0, participantTotal = 0;
  const sterren = [0,0,0,0,0];
  if (log.getLastRow() >= 2) {
    const rows = log.getRange(2,1,log.getLastRow()-1,log.getLastColumn()).getDisplayValues();
    rows.forEach(row => {
      const type = String(row[lh['Type']] || '').trim();
      const code = String(row[lh['Taalcode']] || '').trim().toLowerCase();
      if (type === 'Taalkeuze' && Object.prototype.hasOwnProperty.call(taalTelling, code)) taalTelling[code]++;
      if (type === 'Wandeling') walkCount++;
      if (type === 'Deelnemers' && lh['Aantal deelnemers'] !== undefined) {
        const stored = String(row[lh['Aantal deelnemers']] || '').trim();
        // Oude registraties met '5+' blijven meetellen als minimaal vijf.
        const participants = stored === '5+' ? 5 : Number(stored);
        if (Number.isSafeInteger(participants) && participants >= 1) participantTotal += participants;
      }
      if (type === 'Beoordeling') {
        const rating = Number(row[lh['Beoordeling (1–5)']]);
        if (Number.isInteger(rating) && rating >= 1 && rating <= 5) { count++; sum += rating; sterren[rating-1]++; }
      }
    });
  }
  if (reviews.getLastRow() >= 2) {
    const rows = reviews.getRange(2,1,reviews.getLastRow()-1,reviews.getLastColumn()).getDisplayValues();
    rows.forEach(row => {
      const rating = Number(row[rh['Sterren']]);
      if (Number.isInteger(rating) && rating >= 1 && rating <= 5) { count++; sum += rating; sterren[rating-1]++; }
    });
  }
  overzicht.getRange('A2:B29').setValues(Object.keys(LANGUAGES).map(code => [LANGUAGES[code], taalTelling[code]]));
  overzicht.getRange('E2:E8').setValues([[count],[count ? Math.round(sum/count*10)/10 : 0],[sterren[0]],[sterren[1]],[sterren[2]],[sterren[3]],[sterren[4]]]);
  overzicht.getRange('E9:E10').setValues([[walkCount],[participantTotal]]);
  overzicht.getRange('D10').setValue('Totaal aantal deelnemers');

  // Toon hetzelfde deelnemerstotaal ook op het zichtbare hoofdtabblad Dashboard.
  // Rij 12 volgt direct onder de bestaande regel Taalkeuzes in A11:B11.
  let dashboard = ss.getSheetByName('Dashboard');
  if (!dashboard) {
    dashboard = ss.getSheets().find(sheet =>
      String(sheet.getRange('A1').getDisplayValue()).toUpperCase().includes('DASHBOARD')
    ) || null;
  }
  if (dashboard) {
    dashboard.getRange('A11:B11').copyTo(dashboard.getRange('A12:B12'), {formatOnly:true});
    dashboard.getRange('A12').setValue('Totaal aantal deelnemers');
    dashboard.getRange('B12').setValue(participantTotal);
  }

  SpreadsheetApp.flush();
  Logger.log('Google-overzicht en Dashboard bijgewerkt.');
}


function excelCheckToken_(p) {
  const expected = PropertiesService.getScriptProperties().getProperty('THOLEN_EXCEL_TOKEN');
  if (!expected || String(p.token || '') !== expected) throw new Error('Geen toegang: Excel-sleutel ontbreekt of is onjuist.');
}

function excelCsv_(rows) {
  const csv = rows.map(row => row.map(value => {
    let s = value instanceof Date ? Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss') : String(value == null ? '' : value);
    return '"' + s.replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"';
  }).join(',')).join('\r\n');
  return ContentService.createTextOutput(csv).setMimeType(ContentService.MimeType.CSV);
}

function excelExportReviews_(p) {
  try {
    excelCheckToken_(p);
    const sh = SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID).getSheetByName(REVIEW_SHEET_NAME);
    if (!sh) throw new Error('Tabblad Reviews ontbreekt.');
    const h = headerMap_(sh);
    const required = ['Tijdstip','Taalcode','Oorspronkelijke review','Nederlandse vertaling','Publicatiestatus','Sterren'];
    const missing = required.filter(k => h[k] === undefined);
    if (missing.length) throw new Error('Kolommen ontbreken: ' + missing.join(', '));
    const out = [['ServerRij','Tijdstip','Taalcode','Oorspronkelijke review','Nederlandse vertaling','Publicatiestatus','Sterren']];
    if (sh.getLastRow() >= 2) {
      const vals = sh.getRange(2, 1, sh.getLastRow()-1, sh.getLastColumn()).getValues();
      vals.forEach((r, i) => {
        const original = r[h['Oorspronkelijke review']];
        if (String(original || '').trim() === '') return;
        out.push([i+2, r[h['Tijdstip']], r[h['Taalcode']], original,
          r[h['Nederlandse vertaling']], r[h['Publicatiestatus']], r[h['Sterren']]]);
      });
    }
    return excelCsv_(out);
  } catch (err) { return ContentService.createTextOutput('ERROR,' + String(err.message || err)); }
}

function excelExportLog_(p) {
  try {
    excelCheckToken_(p);
    const sh = SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID).getSheetByName(LOG_SHEET_NAME);
    if (!sh) throw new Error('Tabblad Inzendingen ontbreekt.');
    const h = headerMap_(sh);
    const required = ['Tijdstip','Type','Taalcode','Taal','Beoordeling (1–5)','Opmerking (optioneel)','Aantal deelnemers'];
    const missing = required.filter(k => h[k] === undefined);
    if (missing.length) throw new Error('Kolommen ontbreken: ' + missing.join(', '));
    const out = [['ServerRij'].concat(required)];
    if (sh.getLastRow() >= 2) {
      const vals = sh.getRange(2, 1, sh.getLastRow()-1, sh.getLastColumn()).getValues();
      vals.forEach((r, i) => {
        if (!r.some(v => String(v == null ? '' : v).trim() !== '')) return;
        out.push([i+2].concat(required.map(k => r[h[k]])));
      });
    }
    return excelCsv_(out);
  } catch (err) { return ContentService.createTextOutput('ERROR,' + String(err.message || err)); }
}

function excelSetReviewStatus_(p) {
  try {
    excelCheckToken_(p);
    const row = Number(p.row);
    const status = String(p.status || '').trim();
    if (!Number.isInteger(row) || row < 2) throw new Error('Ongeldig serverrijnummer.');
    if (!['In afwachting','Goedgekeurd','Afgekeurd'].includes(status)) throw new Error('Ongeldige publicatiestatus.');
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      const sh = SpreadsheetApp.openById(THOLEN_SPREADSHEET_ID).getSheetByName(REVIEW_SHEET_NAME);
      if (!sh || row > sh.getLastRow()) throw new Error('Reviewrij bestaat niet meer.');
      const h = headerMap_(sh);
      if (h['Publicatiestatus'] === undefined || h['Oorspronkelijke review'] === undefined) throw new Error('Vereiste kolommen ontbreken.');
      if (!String(sh.getRange(row, h['Oorspronkelijke review']+1).getValue() || '').trim()) throw new Error('Deze rij bevat geen reviewtekst.');
      sh.getRange(row, h['Publicatiestatus']+1).setValue(status);
      refreshApprovedReviewsCache();
    } finally { lock.releaseLock(); }
    return ContentService.createTextOutput('OK');
  } catch (err) { return ContentService.createTextOutput('ERROR: ' + String(err.message || err)); }
}

function submitParticipants_(p, ss, props, lang, requestId) {

  const visitorId = safeVisitorId_(p.visitorId);

  if (!visitorId) {
    throw new Error('Bezoekerscode ontbreekt.');
  }

  const countText = String(p.participants == null ? '' : p.participants).trim();
  const count = Number(countText);

  if (!/^\d+$/.test(countText) || !Number.isSafeInteger(count) || count < 1) {
    throw new Error('Vul een geheel aantal deelnemers van minimaal 1 in.');
  }

  const now = Date.now();
  const threeHours = 3 * 60 * 60 * 1000;

  const visitKey = 'THOLEN_PARTICIPANTS_' + visitorId;

  const lastRegistration = Number(
    props.getProperty(visitKey) || 0
  );

  if (lastRegistration && now - lastRegistration < threeHours) {
    return {
      ok: true,
      saved: false,
      duplicate: true,
      requestId: requestId
    };
  }

  const sheet = ensureSheetWithHeaders_(
    ss,
    LOG_SHEET_NAME,
    LOG_HEADERS
  );

  assertRequiredHeaders_(sheet, LOG_HEADERS);

  const headers = headerMap_(sheet);

  const row = new Array(
    Math.max(sheet.getLastColumn(), LOG_HEADERS.length)
  ).fill('');

  row[headers['Tijdstip']] = new Date(now);
  row[headers['Type']] = 'Deelnemers';
  row[headers['Taalcode']] = lang;
  row[headers['Taal']] = LANGUAGES[lang];
  row[headers['Beoordeling (1–5)']] = '';
  row[headers['Opmerking (optioneel)']] = '';
  row[headers['Bezoekerscode']] = visitorId;
  row[headers['Aantal deelnemers']] = count;

  sheet.appendRow(row);

  props.setProperty(visitKey, String(now));

  // Werk het Google-overzicht direct bij; een fout daarin mag de opgeslagen inzending niet ongedaan maken.
  try {
    verversGoogleOverzicht();
  } catch (summaryError) {
    console.error('Google-overzicht kon niet worden ververst: ' + errorMessage_(summaryError));
  }

  return {
    ok: true,
    saved: true,
    duplicate: false,
    requestId: requestId,
    participants: count
  };
}