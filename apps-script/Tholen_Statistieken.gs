/**
 * Tholen GPS-audiowandeling: anonieme taalkeuzes en algemene beoordeling.
 * Dit script hoort rechtstreeks bij de spreadsheet "Tholen wandeling – statistieken".
 * @OnlyCurrentDoc
 */
const LOG_SHEET_NAME = 'Inzendingen';
const SUMMARY_SHEET_NAME = 'Overzicht';
const DIAGNOSTICS_SHEET_NAME = '_Diagnostiek';
const QUEUE_PREFIX = 'tholen_feedback_queue_';
const RESULT_PREFIX = 'tholen_feedback_result_';
const MAX_PENDING = 100;
const RESULT_TTL_MS = 24 * 60 * 60 * 1000;

const LANGUAGES = {
  nl:'Nederlands', en:'English', de:'Deutsch', fr:'Français', fi:'Suomi',
  sv:'Svenska', no:'Norsk', da:'Dansk', is:'Íslenska', es:'Español',
  it:'Italiano', pt:'Português', pl:'Polski', cs:'Čeština', hu:'Magyar',
  ro:'Română', gr:'Ελληνικά', tr:'Türkçe', ar:'العربية المغربية', bg:'Български',
  hr:'Hrvatski', et:'Eesti', ga:'Gaeilge', lv:'Latviešu', lt:'Lietuvių',
  mt:'Malti', sk:'Slovenčina', sl:'Slovenščina'
};

/** Eenmalig handmatig uitvoeren vanuit Apps Script dat aan de statistiekensheet is gekoppeld. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Dit project moet aan de spreadsheet Tholen wandeling – statistieken gekoppeld zijn. Open Apps Script vanuit die spreadsheet.');
  const log = ensureLogSheet_(ss);
  ensureDiagnosticsSheet_(ss);
  updateSummary_(ss, log);
  const exists = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'processPendingSubmissions');
  if (!exists) {
    ScriptApp.newTrigger('processPendingSubmissions').timeBased().everyMinutes(1).create();
  }
}

/**
 * Publiek endpoint. Dit deel benadert de spreadsheet NIET: het zet alleen een
 * gevalideerde inzending in Script Properties. De tijdtrigger schrijft naar
 * de gebonden spreadsheet met de beperkte spreadsheets.currentonly-scope.
 */
function doGet(e) {
  const p = e && e.parameter ? e.parameter : {};
   if (p.action === 'reviews') {
    const callback = String(p.callback || '');
    if (!/^tholenCallback_[A-Za-z0-9_]+$/.test(callback)) {
      return ContentService.createTextOutput('Ongeldige callback.');
    }
  const result = getApprovedReviews_();

const reviews = Array.isArray(result)
  ? result
  : result && Array.isArray(result.reviews)
    ? result.reviews
    : result && result.reviews &&
      Array.isArray(result.reviews.reviews)
      ? result.reviews.reviews
      : null;

if (!result || (!Array.isArray(result) && result.ok !== true) ||
    !Array.isArray(reviews)) {
  return jsonp_(callback, {
    ok: false,
    reviews: []
  });
}

return jsonp_(callback, {
  ok: true,
  reviews: reviews
});
  } // v9 mobile-safe transport: return HTML (not ContentService JSONP) to an iframe.
  // This avoids the intermittent ContentService -> script.googleusercontent.com 404 issue.
  if (String(p.transport || '') === 'iframe') {
    const token = String(p.token || '');
    if (p.action === 'status') {
      return iframeTransportResponse_(token, {
        phase: 'status',
        statusId: String(p.statusId || ''),
        result: getSubmissionStatus_(String(p.statusId || ''))
      });
    }
    if (p.action === 'ping') {
      return iframeTransportResponse_(token, {phase:'ping', result:{ok:true}});
    }
    return iframeTransportResponse_(token, {phase:'error', result:{ok:false,error:'Onbekende aanvraag.'}});
  }

  const callback = String(p.callback || '');
  if (!/^tholenCallback_[A-Za-z0-9_]+$/.test(callback)) {
    return ContentService.createTextOutput('Tholen statistieken-koppeling is actief.');
  }
  // Compatibility for older v7/v8 pages.
  if (p.action === 'submit') return jsonp_(callback, enqueueSubmission_(p));
  if (p.action === 'status') return jsonp_(callback, getSubmissionStatus_(String(p.statusId || '')));
  return jsonp_(callback, {ok:false, error:'Onbekende aanvraag.'});
}

// Compatibiliteit met oudere testpagina's; ook dit schrijft alleen naar de wachtrij.
function doPost(e) {
  const params = e && e.parameter ? e.parameter : {};
  const iframeTransport = String(params.transport || '') === 'iframe';
  const token = String(params.token || '');
  let data;
  try {
    if (iframeTransport) {
      // Native HTML form POST: no cross-origin fetch/CORS and no JSON response redirect.
      const rawPayload = String(params.payload || '');
      if (!rawPayload) throw new Error('Lege inzending.');
      data = JSON.parse(rawPayload);
    } else {
      const raw = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
      if (!raw) throw new Error('POST bevat geen inhoud.');
      data = JSON.parse(raw);
    }
  } catch (err) {
    const failure = {ok:false, error:String(err && err.message ? err.message : err)};
    if (iframeTransport) return iframeTransportResponse_(token, {phase:'submit', result:failure});
    return output_(failure);
  }

  const p = {
    requestId: String(data.requestId || params.requestId || ('legacy' + Date.now().toString(36) + Math.random().toString(36).slice(2,8))),
    event: String(data.event || data.type || ''),
    lang: String(data.lang || data.language || 'nl'),
    rating: data.rating === undefined ? '' : String(data.rating),
    participants: data.participants === undefined ? '' : String(data.participants),
    comment: String(data.comment || '').slice(0, 500),
    commentB64: String(data.commentB64 || '').slice(0, 1000),
    reviewText: String(data.reviewText || '').slice(0, 3000)
  };
  const result = enqueueSubmission_(p);
  if (iframeTransport) {
    return iframeTransportResponse_(token, {phase:'submit', requestId:p.requestId, result:result});
  }
  return output_(result);
}  

/** Return a minimal message page for the hidden iframe. This avoids ContentService's
 * redirect to a temporary script.googleusercontent.com URL. */
function iframeTransportResponse_(token, payload) {
  const t = String(token || '').slice(0, 120);
  const message = JSON.stringify({channel:'THOLEN_STATS', token:t, payload:payload})
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const html = '<!doctype html><html><head><meta charset="utf-8"></head><body>' +
    '<script>window.parent.postMessage(' + message + ', "*");</script>' +
    '</body></html>';
  return HtmlService.createHtmlOutput(html)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function enqueueSubmission_(p) {
  const requestId = String(p.requestId || '').slice(0, 100);
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(requestId)) return {ok:false, error:'Ongeldig aanvraagnummer.'};
  const type = String(p.event || p.type || p.action || '').trim().toLowerCase();
  const lang = String(p.lang || p.language || 'nl').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(LANGUAGES, lang)) return {ok:false, error:'Ongeldige taalcode.'};
   
if (!['language','taalkeuze','language_choice','participants','deelnemers','feedback','beoordeling','rating','review'].includes(type)) return {ok:false, error:'Onbekend gebeurtenistype.'};
  let rating = '';
  let participants = '';
  if (['participants','deelnemers'].includes(type)) {
    participants = Number(p.participants !== undefined ? p.participants : p.count);
    if (!Number.isSafeInteger(participants) || participants < 1 || participants > 1000) return {ok:false, error:'Aantal deelnemers moet een geheel getal tussen 1 en 1000 zijn.'};
  }
  if (['feedback','beoordeling','rating'].includes(type)) {
    rating = Number(p.rating !== undefined ? p.rating : (p.stars !== undefined ? p.stars : p.score));
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return {ok:false, error:'Beoordeling moet 1 t/m 5 sterren zijn.'};
  }
 const comment = String(p.comment || p.reviewText || p.review || p.text || '').slice(0, 500);
const commentB64 = String(p.commentB64 || '').slice(0, 1000);

if (type === 'review' && !comment.trim() && !commentB64) {
  return {ok:false, error:'De reviewtekst ontbreekt.'};
}
  const props = PropertiesService.getScriptProperties();
  const qKey = QUEUE_PREFIX + requestId;
  const rKey = RESULT_PREFIX + requestId;
  const priorResult = props.getProperty(rKey);
  if (priorResult) {
    const stored = JSON.parse(priorResult);
    return stored && stored.result ? stored.result : stored;
  }
  if (props.getProperty(qKey)) return {ok:true, queued:true, requestId:requestId};

  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    const all = props.getProperties();
    const pendingCount = Object.keys(all).filter(k => k.indexOf(QUEUE_PREFIX) === 0).length;
    if (pendingCount >= MAX_PENDING) return {ok:false, error:'De wachtrij is tijdelijk vol. Probeer het later opnieuw.'};
    const item = {
      requestId: requestId,
      queuedAt: Date.now(),
     data: {
  event: type,
  lang: lang,
  rating: rating,
  participants: participants,
  comment: comment,
  commentB64: commentB64,
  reviewText: String(p.reviewText || '').slice(0, 3000)
} 
    };
    props.setProperty(qKey, JSON.stringify(item));
    return {ok:true, queued:true, requestId:requestId};
  } finally {
    lock.releaseLock();
  }
}

function getSubmissionStatus_(requestId) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(requestId)) return {ok:false, error:'Ongeldig aanvraagnummer.'};
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty(RESULT_PREFIX + requestId);
  if (raw) {
    try { return JSON.parse(raw).result; }
    catch (ignored) { return {ok:false, error:'De opslagstatus kon niet worden gelezen.'}; }
  }
  if (props.getProperty(QUEUE_PREFIX + requestId)) return {pending:true};
  return {pending:true};
}

/** Elke minuut verwerken we de wachtrij in de spreadsheet waaraan dit script gebonden is. */
function processPendingSubmissions() {
  const props = PropertiesService.getScriptProperties();
  pruneOldResults_(props);
  const all = props.getProperties();
  const queueKeys = Object.keys(all).filter(k => k.indexOf(QUEUE_PREFIX) === 0);
  if (!queueKeys.length) return;

  // Omdat dit een trigger van een container-gebonden script is, gebruiken we
  // uitsluitend het huidige/gehechte document. Er is bewust geen openById().
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    queueKeys.forEach(key => {
      const requestId = key.slice(QUEUE_PREFIX.length);
      storeResult_(props, requestId, {ok:false, error:'De tijdtrigger kan de gekoppelde statistiekensheet niet vinden. Het script moet vanuit die sheet zijn geopend.'});
    });
    return;
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  let log, diagnostics;
  try {
    log = ensureLogSheet_(ss);
    diagnostics = ensureDiagnosticsSheet_(ss);
    let added = false;
    queueKeys.forEach(key => {
      const raw = props.getProperty(key);
      if (!raw) return;
      let item;
      try {
        item = JSON.parse(raw);
        const data = item.data || {};
        const type = String(data.event || '').trim().toLowerCase();
        const lang = String(data.lang || 'nl').trim().toLowerCase();
        if (!Object.prototype.hasOwnProperty.call(LANGUAGES, lang)) throw new Error('Ongeldige taalcode.');
        const timestamp = new Date();
        let rating = '';
        if (type === 'language' || type === 'taalkeuze' || type === 'language_choice') {
          log.appendRow([timestamp, 'Taalkeuze', lang, LANGUAGES[lang], '', '', '']);
        } else if (type === 'participants' || type === 'deelnemers') {
          const count = Number(data.participants);
          if (!Number.isSafeInteger(count) || count < 1 || count > 1000) throw new Error('Aantal deelnemers moet een geheel getal tussen 1 en 1000 zijn.');
          log.appendRow([timestamp, 'Deelnemers', lang, LANGUAGES[lang], '', '', count]);
        } else if (type === 'feedback' || type === 'beoordeling' || type === 'rating') {
          rating = Number(data.rating);
          if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error('Beoordeling moet 1 t/m 5 sterren zijn.');
          let comment = String(data.comment || '');
          if (!comment && data.commentB64) {
            try { comment = Utilities.newBlob(Utilities.base64Decode(String(data.commentB64))).getDataAsString('UTF-8'); }
            catch (decodeErr) { throw new Error('De opmerking kon niet worden gelezen.'); }
          }
        
          log.appendRow([timestamp, 'Beoordeling', lang, LANGUAGES[lang], rating, safeCell_(comment.slice(0, 500)), '']);
        } else if (type === 'review') {
         let reviewText = String(data.reviewText || data.comment || '').trim();

if (!reviewText && data.commentB64) {
  try {
    reviewText = Utilities.newBlob(
      Utilities.base64Decode(String(data.commentB64))
    ).getDataAsString('UTF-8').trim();
  } catch (err) {
    throw new Error('De reviewtekst kon niet worden gelezen.');
  }
}
          if (!reviewText) throw new Error('De review is leeg.');
          saveReview_(ss, lang, reviewText);
        } else {
          throw new Error('Onbekend gebeurtenistype.');
        }

        added = true;
        try { diagnostic_(diagnostics, 'OPGESLAGEN', type, lang, rating, 'Inzending toegevoegd aan Inzendingen.'); } catch (diagErr) { console.error('Diagnostiek: ' + diagErr); }
        storeResult_(props, item.requestId, {ok:true, saved:true});
      } catch (err) {
        const message = String(err && err.message ? err.message : err || 'Opslaan mislukt.');
        try { diagnostic_(diagnostics, 'SCRIPT_FOUT', item && item.data ? item.data.event : '', item && item.data ? item.data.lang : '', item && item.data ? item.data.rating : '', message); } catch (diagErr) { console.error('Diagnostiek: ' + diagErr); }
        storeResult_(props, item && item.requestId ? item.requestId : key.slice(QUEUE_PREFIX.length), {ok:false, error:message});
      }
    });
    if (added) {
      try { updateSummary_(ss, log); }
      catch (summaryErr) {
        try { diagnostic_(diagnostics, 'WAARSCHUWING', '', '', '', 'Inzendingen opgeslagen; Overzicht kon niet worden bijgewerkt: ' + String(summaryErr).slice(0, 220)); } catch (ignored) {}
        console.error(summaryErr);
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function storeResult_(props, requestId, result) {
  const qKey = QUEUE_PREFIX + requestId;
  props.setProperty(RESULT_PREFIX + requestId, JSON.stringify({completedAt:Date.now(), result:result}));
  props.deleteProperty(qKey);
}

function pruneOldResults_(props) {
  const now = Date.now();
  const all = props.getProperties();
  Object.keys(all).forEach(key => {
    if (key.indexOf(RESULT_PREFIX) !== 0) return;
    try {
      const obj = JSON.parse(all[key]);
      if (!obj.completedAt || now - obj.completedAt > RESULT_TTL_MS) props.deleteProperty(key);
    } catch (ignored) { props.deleteProperty(key); }
  });
}

function ensureLogSheet_(ss) {
  let sheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(LOG_SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['Tijdstip', 'Type', 'Taalcode', 'Taal', 'Beoordeling (1–5)', 'Opmerking (optioneel)', 'Aantal deelnemers']);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 7).setFontWeight('bold');
    sheet.autoResizeColumns(1, 7);
  }
  if (sheet.getLastColumn() < 7) {
    sheet.getRange(1, 7).setValue('Aantal deelnemers').setFontWeight('bold');
    sheet.autoResizeColumn(7);
  }
  return sheet;
}

function ensureDiagnosticsSheet_(ss) {
  let sheet = ss.getSheetByName(DIAGNOSTICS_SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(DIAGNOSTICS_SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['Tijdstip', 'Resultaat', 'Event', 'Taalcode', 'Score ontvangen', 'Toelichting']);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 6).setFontWeight('bold');
    sheet.autoResizeColumns(1, 6);
  }
  return sheet;
}

function diagnostic_(sheet, result, type, lang, rating, message) {
  sheet.appendRow([new Date(), safeCell_(String(result || '')), safeCell_(String(type || '')), safeCell_(String(lang || '')), safeCell_(rating === undefined || rating === null ? '' : String(rating)), safeCell_(String(message || '').slice(0, 300))]);
}

function updateSummary_(ss, log) {
  let summary = ss.getSheetByName(SUMMARY_SHEET_NAME);
  if (!summary) summary = ss.insertSheet(SUMMARY_SHEET_NAME);
  const rows = log.getLastRow() > 1 ? log.getRange(2, 1, log.getLastRow() - 1, 7).getValues() : [];
  const counts = {};
  Object.keys(LANGUAGES).forEach(code => counts[code] = 0);
  const ratings = [];
  let participantResponses = 0;
  let totalParticipants = 0;
  rows.forEach(row => {
    if (row[1] === 'Taalkeuze' && counts[row[2]] !== undefined) counts[row[2]]++;
    if (row[1] === 'Beoordeling' && Number(row[4]) >= 1 && Number(row[4]) <= 5) ratings.push(Number(row[4]));
    if (row[1] === 'Deelnemers' && Number.isSafeInteger(Number(row[6])) && Number(row[6]) > 0) { participantResponses++; totalParticipants += Number(row[6]); }
  });
  summary.clearContents();
  summary.getRange(1, 1, 1, 2).setValues([['Taalkeuzes per taal', 'Aantal']]);
  summary.getRange(1, 1, 1, 2).setFontWeight('bold');
  const languageRows = Object.keys(LANGUAGES).map(code => [LANGUAGES[code], counts[code]]);
  summary.getRange(2, 1, languageRows.length, 2).setValues(languageRows);
  summary.getRange(1, 4, 1, 2).setValues([['Algemene beoordeling', 'Resultaat']]);
  summary.getRange(1, 4, 1, 2).setFontWeight('bold');
  const avg = ratings.length ? Math.round((ratings.reduce((a,b)=>a+b,0) / ratings.length) * 100) / 100 : '';
  const ratingRows = [
    ['Aantal beoordelingen', ratings.length], ['Gemiddelde (van 5)', avg],
    ['1 ster', ratings.filter(x=>x===1).length], ['2 sterren', ratings.filter(x=>x===2).length],
    ['3 sterren', ratings.filter(x=>x===3).length], ['4 sterren', ratings.filter(x=>x===4).length],
    ['5 sterren', ratings.filter(x=>x===5).length]
  ];
  summary.getRange(2, 4, ratingRows.length, 2).setValues(ratingRows);
  summary.getRange(1, 7, 1, 2).setValues([['Deelnemersstatistiek', 'Aantal']]);
  summary.getRange(1, 7, 1, 2).setFontWeight('bold');
  summary.getRange(2, 7, 2, 2).setValues([['Inzendingen', participantResponses], ['Totaal deelnemers', totalParticipants]]);
  summary.autoResizeColumns(1, 8);
}

function safeCell_(value) {
  const s = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function jsonp_(callback, obj) {
  return ContentService.createTextOutput(callback + '(' + JSON.stringify(obj) + ');').setMimeType(ContentService.MimeType.JAVASCRIPT);
}
function output_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function getApprovedReviews_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return {ok:false, reviews:[]};

  const sheet = ss.getSheetByName('Reviews');
  if (!sheet || sheet.getLastRow() < 2) {
    return {ok:true, reviews:[]};
  }

  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 5)
    .getDisplayValues();

  const reviews = rows
    .filter(row =>
      String(row[4] || '').trim().toLowerCase() === 'goedgekeurd'
    )
    .map(row => ({
      lang: String(row[1] || ''),
      text: String(row[2] || '')
    }))
    .filter(row => row.text.trim())
    .slice(-100)
    .reverse();

  return {ok:true, reviews:reviews};
}