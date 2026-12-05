// كاميرا المحل - إسلام جرافيك
// بيستقبل الملفات من التطبيق ويرفعها على الدرايف في فولدر باسم تاريخ اليوم، وبيعرض المعرض والكتالوج
// وبيخدّم صفحة الكتالوج العامة للعملاء (الصور اللي معلّم عليها «للعرض» بس)
// النسخة دي هي المرجع؛ الكود الشغال فعلاً في مشروع Apps Script "كاميرا إسلام جرافيك"

const FOLDERS = {
  raw: '1CynyU-urVUQ1UWJbP84k-oXv2VLuv28f',      // ١ خام (ارمي هنا)
  designs: '1Gv-xmxsXkVhLjsve3Ep6XPYRgqvdr1sc',  // ٤ تصميمات (للموك أب)
  catalog: '1USQhqI13CZxHpSojEzgad_87ycaAwk7G'   // ٥ الكتالوج (للعملاء)
};
// المفتاح السري مش محطوط هنا عشان الريبو عام؛ في المشروع الشغال مكتوب مكان السطر ده
const APP_KEY = PropertiesService.getScriptProperties().getProperty('APP_KEY');
const FIELDS = 'files(id,name,mimeType,thumbnailLink,createdTime,webViewLink,description)';
const STATS_NAME = 'طلبات الكتالوج.json';
const WHO = ['مدرسين', 'دكاترة', 'مدارس', 'شركات', 'مطاعم', 'أفراد'];

function doGet() {
  return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">افتح تطبيق كاميرا المحل من الموبايل.</p>');
}

function auth_() { return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }; }
function drive_(path) {
  const r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/' + path, { headers: auth_(), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('drive ' + r.getResponseCode());
  return JSON.parse(r.getContentText());
}
function q_(s) { return encodeURIComponent(s); }
function today_() { return Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd'); }
function str_(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n); }
function okId_(id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{15,80}$/.test(id); }

function childFolder_(parentId, name) {
  const root = DriveApp.getFolderById(parentId);
  const it = root.getFoldersByName(name);
  return it.hasNext() ? it.next() : root.createFolder(name);
}

// بيانات المنتج متخزنة في وصف الملف على الدرايف (JSON)
function meta_(f) {
  try { const m = JSON.parse(f.description || '{}'); return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {}; }
  catch (e) { return {}; }
}
function cleanMeta_(m) {
  m = m || {};
  const out = {};
  if (str_(m.t, 80)) out.t = str_(m.t, 80);       // الاسم
  if (str_(m.s, 80)) out.s = str_(m.s, 80);       // المقاسات
  if (str_(m.m, 40)) out.m = str_(m.m, 40);       // أقل كمية
  if (str_(m.p, 40)) out.p = str_(m.p, 40);       // السعر يبدأ من
  const who = (Array.isArray(m.who) ? m.who : []).filter(function (w) { return WHO.indexOf(w) >= 0; });
  if (who.length) out.who = who;
  if (m.pub) out.pub = 1;                          // تنفع للعرض في رابط العميل
  return out;
}

function startUpload(fileName, mimeType, size, dest, cat, meta) {
  const folder = dest === 'catalog'
    ? childFolder_(FOLDERS.catalog, str_(cat, 60) || 'أخرى')
    : childFolder_(FOLDERS[dest] || FOLDERS.raw, today_());
  const body = { name: fileName, parents: [folder.getId()] };
  if (dest === 'catalog' && meta) body.description = JSON.stringify(cleanMeta_(meta));
  const res = UrlFetchApp.fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable', {
      method: 'post',
      contentType: 'application/json; charset=UTF-8',
      headers: Object.assign(auth_(), {
        'X-Upload-Content-Type': mimeType || 'application/octet-stream',
        'X-Upload-Content-Length': String(size)
      }),
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    });
  if (res.getResponseCode() !== 200) throw new Error('init ' + res.getResponseCode() + ' ' + res.getContentText());
  const h = res.getAllHeaders();
  return h['Location'] || h['location'];
}

function upUrl_(url) { if (String(url).indexOf('https://www.googleapis.com/upload/drive/') !== 0) throw new Error('bad url'); return url; }
function sendChunk(url, b64, start, total) {
  upUrl_(url);
  const bytes = Utilities.base64Decode(b64);
  const end = start + bytes.length - 1;
  const res = UrlFetchApp.fetch(url, {
    method: 'put',
    contentType: 'application/octet-stream',
    payload: bytes,
    headers: { 'Content-Range': 'bytes ' + start + '-' + end + '/' + total },
    muteHttpExceptions: true
  });
  const c = res.getResponseCode();
  if (c === 308) return { done: false };
  if (c === 200 || c === 201) {
    const id = JSON.parse(res.getContentText()).id;
    let size = null;
    try { size = Number(drive_('files/' + id + '?fields=size').size); } catch (e) {}
    return { done: true, id: id, size: size };   // الحجم بيرجع عشان التطبيق يتأكد إن الملف وصل كامل
  }
  throw new Error('chunk ' + c + ' ' + res.getContentText());
}

// الرفع وقف في النص: نسأل درايف وصل لحد فين عشان نكمّل من نفس المكان
function uploadStatus(url, total) {
  upUrl_(url);
  const res = UrlFetchApp.fetch(url, { method: 'put', headers: { 'Content-Range': 'bytes */' + total }, muteHttpExceptions: true });
  const c = res.getResponseCode();
  if (c === 200 || c === 201) return { done: true, id: JSON.parse(res.getContentText()).id };
  if (c === 308) {
    const h = res.getAllHeaders(); const r = h['Range'] || h['range'];
    const m = r && String(r).match(/-(\d+)$/);
    return { done: false, next: m ? Number(m[1]) + 1 : 0 };
  }
  return { done: false, gone: true };
}

// صور مصغّرة صغيرة (حوالي 400 بكسل) عشان المعرض يفتح بسرعة
function withThumbs_(files, size) {
  const reqs = files.map(f => f.thumbnailLink ? {
    url: f.thumbnailLink.replace(/=s\d+$/, '=s' + size), headers: auth_(), muteHttpExceptions: true
  } : null);
  const idx = reqs.map((r, i) => r ? i : -1).filter(i => i >= 0);
  const res = UrlFetchApp.fetchAll(idx.map(i => reqs[i]));
  const out = files.map(f => ({ id: f.id, name: f.name, mime: f.mimeType, time: f.createdTime, url: f.webViewLink, thumb: null, meta: meta_(f) }));
  idx.forEach((i, k) => { if (res[k].getResponseCode() === 200) out[i].thumb = Utilities.base64Encode(res[k].getContent()); });
  return out;
}

function filesIn_(folderId, limit) {
  return drive_('files?q=' + q_("'" + folderId + "' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'") +
    '&orderBy=createdTime desc&pageSize=' + limit + '&fields=' + q_(FIELDS)).files || [];
}
function foldersIn_(folderId) {
  return drive_('files?q=' + q_("'" + folderId + "' in parents and trashed=false and mimeType='application/vnd.google-apps.folder'") +
    '&orderBy=name desc&pageSize=100&fields=' + q_('files(id,name)')).files || [];
}

// المعرض: آخر الحاجات اللي اترفعت (فولدرات الأيام + اللي اترمى في الفولدر الرئيسي على طول)
function listRecent_(dest, limit) {
  const rootId = FOLDERS[dest] || FOLDERS.raw;
  let files = filesIn_(rootId, limit);
  for (const day of foldersIn_(rootId).filter(f => /^\d{4}-\d{2}-\d{2}$/.test(f.name)).slice(0, 10)) {
    if (files.length >= limit * 2) break;
    files = files.concat(filesIn_(day.id, limit));
  }
  files.sort((a, b) => a.createdTime < b.createdTime ? 1 : -1);
  return withThumbs_(files.slice(0, limit), 400);
}

// الكتالوج: كل فولدر جوه «٥ الكتالوج» = قسم
function catFolders_() { return foldersIn_(FOLDERS.catalog).sort((a, b) => a.name < b.name ? -1 : 1); }
function listCatalog_() {
  return catFolders_().map(c => ({ name: c.name, items: withThumbs_(filesIn_(c.id, 60), 400) }));
}

// صورة كبيرة للعرض أو للمشاركة مع العميل
function bigImage_(id) {
  const f = drive_('files/' + id + '?fields=' + q_('name,mimeType,thumbnailLink'));
  if (!f.thumbnailLink) {
    const blob = DriveApp.getFileById(id).getBlob();
    if (f.mimeType.indexOf('image/') === 0 && blob.getBytes().length < 6 * 1024 * 1024) return { name: f.name, mime: f.mimeType, b64: Utilities.base64Encode(blob.getBytes()) };
    throw new Error('no preview');
  }
  const r = UrlFetchApp.fetch(f.thumbnailLink.replace(/=s\d+$/, '=s1600'), { headers: auth_() });
  return { name: f.name.replace(/\.[^.]+$/, '') + '.jpg', mime: 'image/jpeg', b64: Utilities.base64Encode(r.getContent()) };
}

// الملف ده جوه قسم من أقسام الكتالوج؟ (بيرجّع اسم القسم)
function inCatalog_(id) {
  if (!okId_(id)) return null;
  const f = drive_('files/' + id + '?fields=' + q_('id,name,mimeType,parents,description'));
  if (!f.parents || !f.parents.length) return null;
  const p = drive_('files/' + f.parents[0] + '?fields=' + q_('name,parents'));
  if (!p.parents || p.parents[0] !== FOLDERS.catalog) return null;
  return { file: f, cat: p.name };
}

function toCatalog_(id, cat) {
  const folder = childFolder_(FOLDERS.catalog, str_(cat, 60) || 'أخرى');
  const f = DriveApp.getFileById(id);
  const copy = f.makeCopy(f.getName(), folder);
  copy.setDescription('{}');   // النسخة بتدخل الكتالوج مخفية عن رابط العميل لحد ما يتعلّم عليها «للعرض»
  touch_();
  return { ok: true, id: copy.getId() };
}

function setMeta_(id, meta) {
  const c = inCatalog_(id);
  if (!c) throw new Error('مش في الكتالوج');
  const clean = cleanMeta_(meta);
  if (clean.pub && c.file.mimeType.indexOf('image/') !== 0) delete clean.pub;
  const r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + id, {
    method: 'patch', contentType: 'application/json; charset=UTF-8', headers: auth_(),
    payload: JSON.stringify({ description: JSON.stringify(clean) }), muteHttpExceptions: true
  });
  if (r.getResponseCode() !== 200) throw new Error('meta ' + r.getResponseCode());
  touch_();
  return { ok: true, meta: clean };
}

// شيل من الكتالوج: بيروح سلة المهملات في الدرايف (بيترجّع لحد 30 يوم). الأصل في فولدر الخام مش بيتأثر
function rmCatalog_(id) {
  if (!inCatalog_(id)) throw new Error('مش في الكتالوج');
  DriveApp.getFileById(id).setTrashed(true);
  touch_();
  return { ok: true };
}

// ===== الكتالوج العام (من غير مفتاح): المعلّم عليه «للعرض» بس =====
function pubIndex_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('pubidx');
  if (hit) return JSON.parse(hit);
  const cats = catFolders_().map(function (c) {
    const items = filesIn_(c.id, 100).filter(function (f) { return f.mimeType.indexOf('image/') === 0 && meta_(f).pub; })
      .map(function (f) { const m = cleanMeta_(meta_(f)); delete m.pub; return { id: f.id, meta: m }; });
    return { name: c.name, items: items };
  }).filter(function (c) { return c.items.length; });
  const s = JSON.stringify(cats);
  if (s.length < 95000) cache.put('pubidx', s, 600);
  return cats;
}
function pubIds_() {
  const ids = {};
  pubIndex_().forEach(function (c) { c.items.forEach(function (i) { ids[i.id] = { t: i.meta.t || '', c: c.name }; }); });
  return ids;
}
function touch_() {
  CacheService.getScriptCache().remove('pubidx');
  try { summary_(); } catch (e) {}
}
function pubThumbs_(ids) {
  const allowed = pubIds_();
  ids = (Array.isArray(ids) ? ids : []).filter(function (id) { return allowed[id]; }).slice(0, 16);
  const cache = CacheService.getScriptCache();
  const out = cache.getAll(ids.map(function (id) { return 't_' + id; }));
  const res = {};
  const miss = [];
  ids.forEach(function (id) { if (out['t_' + id]) res[id] = out['t_' + id]; else miss.push(id); });
  if (miss.length) {
    const metas = UrlFetchApp.fetchAll(miss.map(function (id) {
      return { url: 'https://www.googleapis.com/drive/v3/files/' + id + '?fields=thumbnailLink', headers: auth_(), muteHttpExceptions: true };
    }));
    const want = [];
    metas.forEach(function (r, i) {
      if (r.getResponseCode() !== 200) return;
      const l = JSON.parse(r.getContentText()).thumbnailLink;
      if (l) want.push({ id: miss[i], url: l.replace(/=s\d+$/, '=s480') });
    });
    const imgs = UrlFetchApp.fetchAll(want.map(function (w) { return { url: w.url, headers: auth_(), muteHttpExceptions: true }; }));
    const put = {};
    imgs.forEach(function (r, i) {
      if (r.getResponseCode() !== 200) return;
      const b = Utilities.base64Encode(r.getContent());
      res[want[i].id] = b;
      if (b.length < 95000) put['t_' + want[i].id] = b;
    });
    try { cache.putAll(put, 21600); } catch (e) {}
  }
  return res;
}
function pubImage_(id) {
  if (!pubIds_()[id]) throw new Error('not found');
  return bigImage_(id);
}

// ملف الإحصائيات في فولدر الكتالوج: طلبات «عاوز زي ده» + ملخص الكتالوج (بيقراه داشبورد السوشيال)
function statsFile_() {
  const root = DriveApp.getFolderById(FOLDERS.catalog);
  const it = root.getFilesByName(STATS_NAME);
  return it.hasNext() ? it.next() : root.createFile(STATS_NAME, '{}', 'application/json');
}
function readStats_(f) {
  try { const j = JSON.parse(f.getBlob().getDataAsString('UTF-8')); return (j && typeof j === 'object') ? j : {}; } catch (e) { return {}; }
}
function withStats_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(8000);
  try {
    const f = statsFile_(); const s = readStats_(f);
    s.months = s.months || {}; s.recent = s.recent || [];
    fn(s);
    s.updated = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd HH:mm');
    f.setContent(JSON.stringify(s));
    return s;
  } finally { lock.releaseLock(); }
}
function summary_() {
  const cats = catFolders_().map(function (c) {
    const files = filesIn_(c.id, 100);
    const pub = files.filter(function (f) { return meta_(f).pub; });
    return { name: c.name, total: files.length, pub: pub.length, titles: pub.map(function (f) { return meta_(f).t || ''; }).filter(String).slice(0, 8) };
  });
  withStats_(function (s) { s.catalog = cats; });
}
function lead_(id) {
  const item = pubIds_()[id];
  if (!item) throw new Error('not found');
  const cache = CacheService.getScriptCache();
  const k = 'lead_rate_' + Math.floor(Date.now() / 60000);
  const n = Number(cache.get(k) || 0);
  if (n >= 20) return { ok: true };            // حماية من الضغط المتكرر
  cache.put(k, String(n + 1), 120);
  withStats_(function (s) {
    const ym = today_().slice(0, 7);
    const m = s.months[ym] = s.months[ym] || {};
    const e = m[id] = m[id] || { n: 0 };
    e.n++; e.t = item.t; e.c = item.c;
    s.recent.unshift({ d: Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd HH:mm'), id: id, t: item.t, c: item.c });
    s.recent = s.recent.slice(0, 60);
    const keep = Object.keys(s.months).sort().slice(-12); const mm = {};
    keep.forEach(function (x) { mm[x] = s.months[x]; }); s.months = mm;
  });
  return { ok: true };
}

// امسح ضغطات منتج معيّن من الإحصائيات (للتجارب أو لو منتج اتشال)
function unlead_(id) {
  withStats_(function (s) {
    Object.keys(s.months).forEach(function (ym) { delete s.months[ym][id]; });
    s.recent = s.recent.filter(function (r) { return r.id !== id; });
  });
  return { ok: true };
}

function doPost(e) {
  let out;
  try {
    const d = JSON.parse(e.postData.contents);
    // عمليات الكتالوج العام: من غير مفتاح، وبترجّع المعلّم عليه «للعرض» بس
    if (d.op === 'pub') out = { cats: pubIndex_() };
    else if (d.op === 'pubthumbs') out = { thumbs: pubThumbs_(d.ids) };
    else if (d.op === 'pubimg') out = pubImage_(String(d.id || ''));
    else if (d.op === 'lead') out = lead_(String(d.id || ''));
    else {
      if (!APP_KEY || d.k !== APP_KEY) throw new Error('unauthorized');
      if (d.op === 'start') out = { url: startUpload(d.name, d.mime, d.size, d.dest, d.cat, d.meta) };
      else if (d.op === 'chunk') { out = sendChunk(d.url, d.b64, d.start, d.total); if (out.done && d.dest === 'catalog') touch_(); }
      else if (d.op === 'status') out = uploadStatus(d.url, d.total);
      else if (d.op === 'list') out = { items: listRecent_(d.dest, Math.min(d.limit || 30, 60)) };
      else if (d.op === 'catalog') out = { cats: listCatalog_() };
      else if (d.op === 'image') out = bigImage_(d.id);
      else if (d.op === 'tocat') out = toCatalog_(d.id, d.cat);
      else if (d.op === 'meta') out = setMeta_(d.id, d.meta);
      else if (d.op === 'rmcat') out = rmCatalog_(d.id);
      else if (d.op === 'stats') out = { stats: readStats_(statsFile_()) };
      else if (d.op === 'unlead') out = unlead_(String(d.id || ''));
      else if (d.op === 'ping') out = { ok: true, v: 2 };
      else throw new Error('bad op');
    }
  } catch (err) { out = { error: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}
