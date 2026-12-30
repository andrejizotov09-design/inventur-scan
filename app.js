// Inventory scanner PWA. Every record is written to IndexedDB before the screen says "saved";
// the journal is append-only (voids are records too). Data never leaves the phone except by "Выгрузить файлы".
'use strict';
const VERSION = '2026-12-30.4';
const L = window.InvLogic;
const $ = (id) => document.getElementById(id);

// ---------- storage ----------
let db, device, seq = 0, lastExport = 0, zone = null, log = [];

function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('inventur', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('log', { keyPath: 'id' }); r.result.createObjectStore('meta', { keyPath: 'k' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const seqOf = (id) => Number(String(id).split('-').pop());

async function loadAll() {
  db = await openDb();
  const tx = db.transaction(['log', 'meta'], 'readonly');
  const [rows, meta] = await Promise.all([reqP(tx.objectStore('log').getAll()), reqP(tx.objectStore('meta').getAll())]);
  const m = Object.fromEntries(meta.map((x) => [x.k, x.v]));
  log = rows.sort((a, b) => seqOf(a.id) - seqOf(b.id));
  seq = Math.max(m.seq || 0, ...log.map((e) => seqOf(e.id)), 0);
  lastExport = m.lastExport || 0;
  device = m.device;
  if (!device) {
    const b = crypto.getRandomValues(new Uint8Array(2));
    device = 'T-' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('').toUpperCase();
    await putMeta({ device });
  }
}

function putMeta(obj) {
  return new Promise((res, rej) => {
    const tx = db.transaction('meta', 'readwrite');
    for (const [k, v] of Object.entries(obj)) tx.objectStore('meta').put({ k, v });
    tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  });
}

// Writes several records in ONE transaction (void + new count of a recount/fix land together or not at all).
function addRecords(parts) {
  const ts = L.localTs(new Date());
  const recs = parts.map((p, i) => ({ id: `${device}-${seq + i + 1}`, ts, device, zone, code: '', kind: '', qty: '', unit: '', source: '', void_of: '', ...p }));
  return new Promise((res, rej) => {
    const tx = db.transaction(['log', 'meta'], 'readwrite');
    for (const r of recs) tx.objectStore('log').add(r);
    tx.objectStore('meta').put({ k: 'seq', v: seq + recs.length });
    tx.oncomplete = () => { seq += recs.length; log.push(...recs); res(recs); };
    tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('aborted'));
  });
}

// ---------- small UI helpers ----------
let toastTimer;
function toast(text, bad) {
  const t = $('toast'); t.textContent = text; t.className = bad ? 'bad' : '';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 1800);
}
function beep(ok = true) {
  try { navigator.vibrate && navigator.vibrate(ok ? 60 : [80, 60, 80]); } catch (e) { /* no vibration */ }
  try {
    const ac = beep.ac || (beep.ac = new (window.AudioContext || window.webkitAudioContext)());
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = ok ? 1400 : 300; g.gain.value = 0.15; o.connect(g); g.connect(ac.destination);
    o.start(); o.stop(ac.currentTime + 0.09);
  } catch (e) { /* no audio */ }
}
function ask(text, buttons, withInput) {
  return new Promise((res) => {
    $('askText').textContent = text;
    const inp = $('askInput'); inp.value = ''; inp.classList.toggle('hidden', !withInput);
    const box = $('askBtns'); box.innerHTML = '';
    for (const [label, val, cls] of buttons) {
      const b = document.createElement('button'); b.textContent = label; b.className = 'wide ' + (cls || '');
      b.onclick = () => { $('askSheet').classList.add('hidden'); res(withInput ? { val, input: inp.value } : val); };
      box.appendChild(b);
    }
    $('askSheet').classList.remove('hidden');
    if (withInput) inp.focus();
  });
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const codeHtml = (c) => (c.length > 4 ? esc(c.slice(0, -4)) + '<b>' + esc(c.slice(-4)) + '</b>' : '<b>' + esc(c) + '</b>');
const unitTxt = (u) => (u === 'kg' ? 'кг' : 'шт');
const qtyTxt = (q, u) => (u === 'kg' ? String(q).replace('.', ',') : q);
const unexported = () => log.filter((e) => seqOf(e.id) > lastExport).length;

// ---------- screens ----------
function zonesInfo() {
  const z = new Map();
  for (const e of log) {
    if (!e.zone) continue;
    const i = z.get(e.zone) || { n: 0, end: null };
    if (e.source === 'zone_end') i.end = e.ts; else if (e.source === 'cam' || e.source === 'hand') i.n++;
    z.set(e.zone, i);
  }
  const active = new Set(L.activeEntries(log).map((e) => e.id));
  for (const [name, i] of z) i.active = log.filter((e) => e.zone === name && active.has(e.id)).length;
  return z;
}

function renderZoneScreen() {
  $('devId').textContent = device; $('devId2').textContent = device; $('ver').textContent = VERSION;
  $('allCount').textContent = L.activeEntries(log).length; $('unexp0').textContent = unexported();
  const z = zonesInfo();
  $('zoneList').innerHTML = [...z.keys()].map((k) => `<option value="${esc(k)}">`).join('');
  $('zoneRows').innerHTML = [...z].map(([k, i]) => `<li><div class="main"><b>${esc(k)}</b> · ${i.active} записей</div>
    <span class="small">${i.end ? 'готова ' + esc(i.end.slice(11, 16)) : 'открыта'}</span></li>`).join('') || '<li class="small">пока нет</li>';
}

function renderScan() {
  $('zoneName').textContent = zone;
  const inZone = log.filter((e) => e.zone === zone && (e.source === 'cam' || e.source === 'hand'));
  const voided = new Set(log.filter((e) => e.source === 'void').map((e) => e.void_of));
  $('zoneCount').textContent = inZone.filter((e) => !voided.has(e.id)).length;
  $('unexp').textContent = unexported();
  $('rows').innerHTML = inZone.slice(-40).reverse().map((e) => {
    const v = voided.has(e.id);
    return `<li class="${v ? 'void' : ''}" data-id="${esc(e.id)}"><div class="main"><div class="code" style="font-size:16px">${codeHtml(e.code)}</div>
      <div class="small">${esc(qtyTxt(e.qty, e.unit))} ${unitTxt(e.unit)} · ${esc(e.ts.slice(11, 16))} · ${e.source === 'cam' ? 'камера' : 'вручную'}${v ? ' · отменено' : ''}</div></div>
      ${v ? '' : '<button data-act="fix">Исправить</button><button data-act="void" class="bad">Отменить</button>'}</li>`;
  }).join('') || '<li class="small">в этой зоне ещё нет записей</li>';
}

async function enterZone(name) {
  const z = zonesInfo().get(name);
  if (z && z.end) {
    const r = await ask(`Зона ${name} уже отмечена готовой в ${z.end.slice(11, 16)}. Продолжить в ней?`, [['Да, продолжить', true, 'pri'], ['Нет', false]]);
    if (!r) return;
  }
  zone = name; await putMeta({ zone });
  $('zoneScreen').classList.add('hidden'); $('scanScreen').classList.remove('hidden');
  renderScan(); startCamera();
}

function leaveZone() {
  stopCamera(); zone = null; putMeta({ zone: null });
  $('scanScreen').classList.add('hidden'); $('zoneScreen').classList.remove('hidden'); renderZoneScreen();
}

// ---------- camera ----------
let stream = null, detector = null, scanning = false, paused = false, lastCode = null, lastSeen = 0, wakeLock = null;
// UPC-A / UPC-E are left out on purpose: a 0-prefixed EAN-13 must come back as 13 digits like on the MDE.
const FORMATS = ['ean_13', 'ean_8', 'code_128'];
const ZXING_SRC = 'vendor/zxing-library-0.23.0/zxing.min.js';

function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('не загрузилась ' + src)); document.head.appendChild(s); });
}

// Built-in BarcodeDetector (Chrome on Android) when it reads EAN-13; otherwise the bundled ZXing (Safari on iPhone).
async function makeDetector() {
  if ('BarcodeDetector' in window) {
    try {
      const supported = await BarcodeDetector.getSupportedFormats();
      if (supported.includes('ean_13')) {
        const d = new BarcodeDetector({ formats: FORMATS.filter((f) => supported.includes(f)) });
        return { name: 'встроенный', detect: async (v) => (await d.detect(v)).map((f) => String(f.rawValue || '')) };
      }
    } catch (e) { /* fall through to ZXing */ }
  }
  if (!window.ZXing) await loadScript(ZXING_SRC);
  const Z = window.ZXing;
  const reader = new Z.MultiFormatReader();
  reader.setHints(new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.CODE_128]],
    [Z.DecodeHintType.TRY_HARDER, true]]));
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return {
    name: 'ZXing',
    detect: async (v) => {
      const scale = Math.min(1, 960 / (v.videoWidth || 960));
      canvas.width = Math.round((v.videoWidth || 640) * scale); canvas.height = Math.round((v.videoHeight || 480) * scale);
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      try {
        const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(canvas)));
        return [reader.decodeWithState(bmp).getText()];
      } catch (e) { return []; } // NotFound / Checksum / Format: nothing readable in this frame
    },
  };
}

async function startCamera() {
  const msg = $('camMsg');
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) {
    msg.textContent = 'Камера в этом браузере недоступна (нужна ссылка https). Вводите вручную.'; msg.classList.remove('hidden');
    return;
  }
  try {
    if (!detector) detector = await makeDetector();
    $('decoderName').textContent = detector.name;
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    const v = $('video'); v.srcObject = stream; await v.play();
    msg.classList.add('hidden');
    const track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    $('torchBtn').classList.toggle('hidden', !caps.torch);
    scanning = true; loop();
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* not available */ }
  } catch (e) {
    msg.textContent = 'Камера не включилась: ' + (e.message || e) + '. Разрешите камеру для этой страницы или вводите вручную.'; msg.classList.remove('hidden');
  }
}

function stopCamera() {
  scanning = false;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

async function loop() {
  if (!scanning) return;
  const v = $('video');
  if (v.readyState >= 2) {
    try {
      for (const raw of await detector.detect(v)) onDetected(raw);
    } catch (e) { /* frame not ready */ }
  }
  setTimeout(loop, 120);
}

// Double-read guard: while a sheet is open nothing is taken; after it closes the same code is taken again
// only when it has been out of the picture for 1.2 s (held on continuously it never counts twice).
const ABSENT_MS = 1200;
function onDetected(raw) {
  const s = L.normScan(raw);
  if (!s) return; // misread (bad check digit) or junk
  const now = Date.now();
  if (s.code === lastCode) {
    const blocked = paused || now - lastSeen < ABSENT_MS;
    lastSeen = now;
    if (blocked) return;
  }
  if (paused) return;
  paused = true; lastCode = s.code; lastSeen = now;
  beep(true);
  openQty({ code: s.code, kind: s.kind, source: 'cam' });
}

function scanDone() { lastSeen = Date.now(); paused = false; }

// ---------- quantity sheet ----------
let cur = null; // { code, kind, source, unit, fixId, prev }

function openQty({ code, kind, source, fixId, qty, unit }) {
  const prev = L.zoneTotal(log.filter((e) => !fixId || e.id !== fixId), zone, code);
  const fixed = prev ? prev.unit : (unit || L.defaultUnit(code, kind));
  cur = { code, kind, source, fixId, prev, unit: fixed };
  $('qtySrc').textContent = (fixId ? 'Исправление · ' : '') + (source === 'cam' ? 'камера' : 'вручную') + (kind === 'art' ? ' · номер артикула' : '');
  $('qtyCode').innerHTML = codeHtml(code);
  const info = [];
  if (prev && !fixId) info.push(`В этой зоне уже: ${qtyTxt(prev.qty, prev.unit)} ${unitTxt(prev.unit)}`);
  const other = [...new Set(L.activeEntries(log).filter((e) => e.code === code && e.zone !== zone).map((e) => e.zone))];
  if (other.length) info.push('Есть и в зонах: ' + other.join(', '));
  if (kind === 'ean' && L.maybeScaleLabel(code)) info.push('Похоже на наклейку весов: введите фактическое количество/вес товара.');
  $('qtyInfo').textContent = info.join(' · '); $('qtyInfo').classList.toggle('hidden', !info.length);
  $('saveOne').classList.toggle('hidden', !!(prev && !fixId)); $('saveTwo').classList.toggle('hidden', !(prev && !fixId));
  setUnit(fixed, !!prev);
  $('qtyErr').textContent = '';
  $('qtyInput').value = qty ? qtyTxt(qty, fixed) : '';
  $('qtySheet').classList.remove('hidden');
  setTimeout(() => $('qtyInput').focus(), 50);
}

function setUnit(u, locked) {
  cur.unit = u;
  $('uPcs').classList.toggle('on', u === 'pcs'); $('uKg').classList.toggle('on', u === 'kg');
  $('uPcs').disabled = locked && u !== 'pcs'; $('uKg').disabled = locked && u !== 'kg';
  $('qtyInput').placeholder = u === 'kg' ? 'вес, кг (например 1,544)' : 'количество, шт';
}

function closeQty() { $('qtySheet').classList.add('hidden'); cur = null; if (zone) scanDone(); }

async function saveQty(mode) { // mode: 'new' | 'add' | 'replace'
  const p = L.parseQty($('qtyInput').value, cur.unit);
  if (!p.ok) { $('qtyErr').textContent = p.error; beep(false); return; }
  if (p.zero && (await ask('0 = товара нет на месте. Записать 0?', [['Да, записать 0', true, 'pri'], ['Нет', false]])) !== true) return;
  if (p.warn && (await ask(p.warn, [['Да, верно', true, 'pri'], ['Нет, исправить', false]])) !== true) return;
  const entry = { code: cur.code, kind: cur.kind, qty: p.qty, unit: cur.unit, source: cur.source };
  const parts = [];
  const voidOf = (id) => ({ code: cur.code, kind: cur.kind, source: 'void', void_of: id });
  if (cur.fixId) parts.push(voidOf(cur.fixId));
  if (mode === 'replace') for (const id of cur.prev.ids) parts.push(voidOf(id));
  parts.push(entry);
  try {
    await addRecords(parts);
  } catch (e) {
    $('qtyErr').textContent = 'НЕ сохранено: ' + (e.message || e); beep(false); return;
  }
  toast(`Сохранено: …${cur.code.slice(-4)} ${qtyTxt(p.qty, cur.unit)} ${unitTxt(cur.unit)}`);
  closeQty(); renderScan();
}

// ---------- manual entry ----------
let manKind = 'ean';
function setManKind(k) {
  manKind = k;
  $('kEan').classList.toggle('on', k === 'ean'); $('kArt').classList.toggle('on', k === 'art');
  $('manInput').inputMode = k === 'ean' ? 'numeric' : 'text';
  $('manInput').placeholder = k === 'ean' ? '13 или 8 цифр' : 'номер артикула или PLU, например M123';
  $('manErr').textContent = '';
}

// ---------- export ----------
// Seconds in the name: two exports within one minute must not get the same file name.
function stamp() { const t = L.localTs(new Date()); return { day: t.slice(0, 10), hm: t.slice(11, 19).replace(/:/g, '') }; }

async function exportAll() {
  if (!log.length) { toast('Нечего выгружать', true); return; }
  const { day, hm } = stamp();
  const base = `inv_${day}_${device}_${hm}`;
  const m = L.mdeFiles(log);
  const files = [new File([L.rawCsv(log)], `${base}_raw.csv`, { type: 'text/csv' })];
  if (m.eanLines) files.push(new File([m.ean], `${base}_mde.txt`, { type: 'text/plain' }));
  if (m.artLines) files.push(new File([m.art], `${base}_art.txt`, { type: 'text/plain' }));
  const upTo = seq;
  try {
    if (navigator.canShare && navigator.canShare({ files })) {
      await navigator.share({ files, title: base });
    } else {
      for (const f of files) {
        const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      }
    }
  } catch (e) {
    toast('Выгрузка отменена: ' + (e.message || e), true); return;
  }
  lastExport = upTo; await putMeta({ lastExport });
  toast(`Выгружено: ${files.length} файл(а), ${log.length} строк журнала`);
  if (zone) renderScan(); else renderZoneScreen();
}

// ---------- wiring ----------
function wire() {
  $('zoneGo').onclick = () => {
    const z = L.normZone($('zoneInput').value);
    if (!z) { $('zoneErr').textContent = 'Зона: буквы, цифры, «-», до 12 знаков'; return; }
    $('zoneErr').textContent = ''; enterZone(z);
  };
  $('zoneInput').onkeydown = (e) => { if (e.key === 'Enter') $('zoneGo').click(); };
  $('backBtn').onclick = leaveZone;
  $('closeZone').onclick = async () => {
    if ((await ask(`Зона ${zone} посчитана полностью? Время окончания запишется (нужно для вычета продаж).`, [['Да, зона готова', true, 'pri'], ['Нет', false]])) !== true) return;
    await addRecords([{ source: 'zone_end' }]);
    toast(`Зона ${zone} готова`); leaveZone();
    if ((await ask('Выгрузить файлы сейчас?', [['Выгрузить', true, 'pri'], ['Позже', false]])) === true) exportAll();
  };
  $('exportAll').onclick = exportAll; $('exportAll0').onclick = exportAll;
  $('torchBtn').onclick = async () => {
    const t = stream && stream.getVideoTracks()[0]; if (!t) return;
    const on = !$('torchBtn').classList.contains('on');
    try { await t.applyConstraints({ advanced: [{ torch: on }] }); $('torchBtn').classList.toggle('on', on); } catch (e) { toast('Фонарик недоступен', true); }
  };
  $('uPcs').onclick = () => setUnit('pcs', false); $('uKg').onclick = () => setUnit('kg', false);
  $('qtySave').onclick = () => saveQty('new'); $('qtyAdd').onclick = () => saveQty('add'); $('qtyReplace').onclick = () => saveQty('replace');
  $('qtyInput').onkeydown = (e) => { if (e.key === 'Enter') (cur.prev && !cur.fixId ? $('qtyAdd') : $('qtySave')).click(); };
  $('qtyCancel').onclick = closeQty;
  $('manualBtn').onclick = () => { paused = true; setManKind('ean'); $('manInput').value = ''; $('manSheet').classList.remove('hidden'); setTimeout(() => $('manInput').focus(), 50); };
  $('kEan').onclick = () => setManKind('ean'); $('kArt').onclick = () => setManKind('art');
  $('manCancel').onclick = () => { $('manSheet').classList.add('hidden'); scanDone(); };
  $('manOk').onclick = () => {
    const r = L.normCode($('manInput').value, manKind);
    if (!r.ok) { $('manErr').textContent = r.error; beep(false); return; }
    $('manSheet').classList.add('hidden'); openQty({ code: r.code, kind: manKind, source: 'hand' });
  };
  $('manInput').onkeydown = (e) => { if (e.key === 'Enter') $('manOk').click(); };
  $('rows').onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const id = b.closest('li').dataset.id; const rec = log.find((x) => x.id === id); if (!rec) return;
    if (b.dataset.act === 'void') {
      if ((await ask(`Отменить запись …${rec.code.slice(-4)} ${qtyTxt(rec.qty, rec.unit)} ${unitTxt(rec.unit)}?`, [['Да, отменить', true, 'bad'], ['Нет', false]])) !== true) return;
      await addRecords([{ code: rec.code, kind: rec.kind, source: 'void', void_of: rec.id }]);
      toast('Запись отменена'); renderScan();
    } else {
      paused = true; openQty({ code: rec.code, kind: rec.kind, source: rec.source, fixId: rec.id, qty: rec.qty, unit: rec.unit });
    }
  };
  $('wipe').onclick = async () => {
    if (unexported()) { await ask(`Сначала выгрузите файлы: не выгружено ${unexported()} записей.`, [['Понятно', true]]); return; }
    const r = await ask('Удалить все записи с телефона? Напишите УДАЛИТЬ.', [['Удалить', true, 'bad'], ['Отмена', false]], true);
    if (!r.val || r.input.trim().toUpperCase() !== 'УДАЛИТЬ') return;
    await new Promise((res) => { const tx = db.transaction('log', 'readwrite'); tx.objectStore('log').clear(); tx.oncomplete = res; });
    log = []; lastExport = seq; await putMeta({ lastExport }); renderZoneScreen(); toast('Данные удалены');
  };
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible' && scanning && !wakeLock) { try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* ignore */ } }
  });
}

async function main() {
  wire();
  try { await loadAll(); } catch (e) { document.body.innerHTML = '<main><h1>Хранилище недоступно</h1><p>' + esc(e.message || e) + '</p></main>'; return; }
  let persisted = false;
  try { persisted = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; } catch (e) { /* ignore */ }
  if (!persisted) { $('storeWarn').textContent = 'Браузер не обещал хранить данные постоянно: выгружайте файлы после каждой зоны.'; $('storeWarn').classList.remove('hidden'); }
  renderZoneScreen();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
main();
