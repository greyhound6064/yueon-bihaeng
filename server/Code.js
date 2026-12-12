// 유언비행 API v2
// GET  ?a=load  → { top:[{n,h,w}], wills:[[n,h,x,w],...], deaths:{구간:수}, flights }
// GET  ?a=start → { k: 출발 토큰 }
// POST {op:'death', k, n, h, x} → { ok, top, nth, flights }   죽는 순간 기록
// POST {op:'will',  k, w}       → { ok, top }                  그 죽음에 유언을 덧붙임

var BUCKET_M = 500;      // 유언을 묶는 고도 구간(m)
var PER_BUCKET = 30;     // 구간당 보관하는 최신 유언 수
var DEATH_M = 50;        // 사망 통계 구간(m)
var TOP_N = 5;
var MAX_H = 300000;
var WORLD_W = 360;
var TOKEN_SEC = 3 * 3600;

function props_() { return PropertiesService.getScriptProperties(); }
function cache_() { return CacheService.getScriptCache(); }

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function secret_() {
  var p = props_();
  var s = p.getProperty('secret');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('secret', s); }
  return s;
}

function sign_(ts) {
  var raw = Utilities.computeHmacSha256Signature(String(ts), secret_());
  return Utilities.base64EncodeWebSafe(raw).slice(0, 22);
}

// 게임과 같은 속도 곡선: 경과 시간 동안 오를 수 있는 최대 고도(m)
function speed_(m) { return 250 + 300 * (1 - Math.exp(-m / 2500)); }
function reachable_(sec, h) {
  var y = 0, dt = 0.05;
  for (var t = 0; t < sec; t += dt) {
    y += speed_(y / 20) * dt;
    if (y / 20 >= h) return true;
  }
  return false;
}

function clean_(s, max) {
  return String(s == null ? '' : s)
    .replace(new RegExp('[\\x00-\\x1f\\x7f\\u200b-\\u200f\\u2028-\\u202f\\ufeff]', 'g'), ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

function json_(p, key, def) {
  try { var v = p.getProperty(key); return v ? JSON.parse(v) : def; } catch (e) { return def; }
}

function load_() {
  var all = props_().getProperties();
  var wills = [];
  for (var k in all) {
    if (k.indexOf('w2_') === 0) {
      try { wills = wills.concat(JSON.parse(all[k])); } catch (e) {}
    }
  }
  var top = [], deaths = {};
  try { top = JSON.parse(all.top2 || '[]'); } catch (e) {}
  try { deaths = JSON.parse(all.d2 || '{}'); } catch (e) {}
  return { top: top, wills: wills, deaths: deaths, flights: Number(all.f2 || 0) };
}

function doGet(e) {
  var a = e && e.parameter && e.parameter.a;
  if (a === 'start') {
    var ts = Date.now();
    return out_({ k: ts + '.' + sign_(ts) });
  }
  return out_(load_());
}

function checkToken_(k) {
  var parts = String(k || '').split('.');
  var ts = Number(parts[0]);
  if (!ts || parts[1] !== sign_(ts)) return -1;
  var sec = (Date.now() - ts) / 1000;
  return sec > TOKEN_SEC ? -1 : sec;
}

function doPost(e) {
  var d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, why: 'json' }); }
  var sec = checkToken_(d.k);
  if (sec < 0) return out_({ ok: false, why: 'token' });
  if (d.op === 'will') return will_(d);
  return death_(d, sec);
}

function death_(d, sec) {
  var n = clean_(d.n, 12) || '익명';
  var h = Math.floor(Number(d.h));
  var x = Math.round(Number(d.x));
  if (!(h >= 0 && h <= MAX_H) || !(x >= 0 && x <= WORLD_W)) return out_({ ok: false, why: 'range' });
  if (!reachable_(sec + 3, h - 5)) return out_({ ok: false, why: 'time' });

  var c = cache_(), ck = 'u' + d.k;
  if (c.get(ck)) return out_({ ok: false, why: 'used' });

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (c.get(ck)) return out_({ ok: false, why: 'used' });
    c.put(ck, JSON.stringify({ n: n, h: h, x: x, w: 0 }), 21600);
    var p = props_();

    var deaths = json_(p, 'd2', {});
    var b = String(Math.min(Math.floor(h / DEATH_M), 600));
    deaths[b] = (deaths[b] || 0) + 1;
    var flights = Number(p.getProperty('f2') || 0) + 1;

    var top = json_(p, 'top2', []);
    var mine = -1;
    for (var i = 0; i < top.length; i++) if (top[i].n === n) mine = i;
    var changed = false;
    if (mine >= 0) {
      if (h > top[mine].h) { top[mine] = { n: n, h: h, w: '' }; changed = true; }
    } else if (h > 0) {
      top.push({ n: n, h: h, w: '' }); changed = true;
    }
    var upd = { d2: JSON.stringify(deaths), f2: String(flights) };
    if (changed) {
      top.sort(function (a, b) { return b.h - a.h; });
      top = top.slice(0, TOP_N);
      upd.top2 = JSON.stringify(top);
    }
    p.setProperties(upd);
    return out_({ ok: true, top: top, nth: deaths[b], flights: flights });
  } finally {
    lock.releaseLock();
  }
}

function will_(d) {
  var w = clean_(d.w, 30);
  if (!w) return out_({ ok: false, why: 'empty' });
  var c = cache_(), ck = 'u' + d.k;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var rec = null;
    try { rec = JSON.parse(c.get(ck) || 'null'); } catch (err) {}
    if (!rec || rec.w) return out_({ ok: false, why: 'used' });
    rec.w = 1;
    c.put(ck, JSON.stringify(rec), 21600);

    var p = props_();
    var key = 'w2_' + Math.floor(rec.h / BUCKET_M);
    var arr = json_(p, key, []);
    arr.push([rec.n, rec.h, rec.x, w]);
    if (arr.length > PER_BUCKET) arr = arr.slice(-PER_BUCKET);
    var upd = {};
    upd[key] = JSON.stringify(arr);

    var top = json_(p, 'top2', []);
    for (var i = 0; i < top.length; i++) {
      if (top[i].n === rec.n && top[i].h === rec.h && !top[i].w) { top[i].w = w; upd.top2 = JSON.stringify(top); }
    }
    p.setProperties(upd);
    return out_({ ok: true, top: top });
  } finally {
    lock.releaseLock();
  }
}
