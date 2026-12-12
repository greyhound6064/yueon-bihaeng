// 유언비행 API — 유언과 랭킹을 스크립트 속성(PropertiesService)에 저장한다.
// GET  ?a=load  → { top:[{n,h,w}], wills:[[n,h,x,w],...] }
// GET  ?a=start → { k: 출발 토큰 }
// POST {k,n,h,x,w} → { ok, top }

var BUCKET_M = 500;      // 유언을 묶는 고도 구간(m)
var PER_BUCKET = 30;     // 구간당 보관하는 최신 유언 수
var TOP_N = 5;
var MAX_H = 100000;
var WORLD_W = 360;

function props_() { return PropertiesService.getScriptProperties(); }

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
function maxHeight_(sec) {
  var y = 0, dt = 0.05;
  for (var t = 0; t < sec; t += dt) {
    var m = y / 20;
    y += (240 + 280 * (1 - Math.exp(-m / 3000))) * dt;
  }
  return y / 20;
}

function clean_(s, max) {
  return String(s == null ? '' : s)
    .replace(new RegExp('[\\x00-\\x1f\\x7f\\u200b-\\u200f\\u2028-\\u202f\\ufeff]', 'g'), ' ')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

function load_() {
  var all = props_().getProperties();
  var wills = [];
  for (var k in all) {
    if (k.charAt(0) === 'w') {
      try { wills = wills.concat(JSON.parse(all[k])); } catch (e) {}
    }
  }
  var top = [];
  try { top = JSON.parse(all.top || '[]'); } catch (e) {}
  return { top: top, wills: wills };
}

function doGet(e) {
  var a = e && e.parameter && e.parameter.a;
  if (a === 'start') {
    var ts = Date.now();
    return out_({ k: ts + '.' + sign_(ts) });
  }
  return out_(load_());
}

function doPost(e) {
  var d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { return out_({ ok: false, why: 'json' }); }

  var parts = String(d.k || '').split('.');
  var ts = Number(parts[0]);
  if (!ts || parts[1] !== sign_(ts)) return out_({ ok: false, why: 'token' });
  var elapsed = (Date.now() - ts) / 1000;

  var n = clean_(d.n, 12) || '익명';
  var w = clean_(d.w, 30);
  var h = Math.floor(Number(d.h));
  var x = Math.round(Number(d.x));
  if (!(h >= 0 && h <= MAX_H) || !(x >= 0 && x <= WORLD_W)) return out_({ ok: false, why: 'range' });
  if (elapsed > 3600 || h > maxHeight_(elapsed + 3) + 5) return out_({ ok: false, why: 'time' });

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var p = props_();

    // 같은 토큰으로는 한 번만 기록
    var used = [];
    try { used = JSON.parse(p.getProperty('used') || '[]'); } catch (err) {}
    if (used.indexOf(d.k) >= 0) return out_({ ok: false, why: 'used' });
    used.push(d.k);
    if (used.length > 200) used = used.slice(-200);
    p.setProperty('used', JSON.stringify(used));

    if (w) {
      var key = 'w' + Math.floor(h / BUCKET_M);
      var arr = [];
      try { arr = JSON.parse(p.getProperty(key) || '[]'); } catch (err) {}
      arr.push([n, h, x, w]);
      if (arr.length > PER_BUCKET) arr = arr.slice(-PER_BUCKET);
      p.setProperty(key, JSON.stringify(arr));
    }

    var top = [];
    try { top = JSON.parse(p.getProperty('top') || '[]'); } catch (err) {}
    var mine = -1;
    for (var i = 0; i < top.length; i++) if (top[i].n === n) mine = i;
    var changed = false;
    if (mine >= 0) {
      if (h > top[mine].h) { top[mine] = { n: n, h: h, w: w }; changed = true; }
    } else if (h > 0) {
      top.push({ n: n, h: h, w: w }); changed = true;
    }
    if (changed) {
      top.sort(function (a, b) { return b.h - a.h; });
      top = top.slice(0, TOP_N);
      p.setProperty('top', JSON.stringify(top));
    }
    return out_({ ok: true, top: top });
  } finally {
    lock.releaseLock();
  }
}
