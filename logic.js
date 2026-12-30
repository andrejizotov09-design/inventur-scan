// Pure logic of the inventory scanner (browser + node tests). No store data in here.
// Export format = the usual MDE scanner file: "<code>;<Menge>" per line, CRLF, decimal point, no header.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.InvLogic = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const RAW_HEADER = 'id;ts;device;zone;code;kind;qty;unit;source;void_of';

  function checkDigit(body) {
    // GS1 check digit for the data digits (rightmost data digit weighs 3).
    let s = 0;
    for (let i = 0; i < body.length; i++) s += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
    return String((10 - (s % 10)) % 10);
  }

  function eanValid(code) {
    if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false;
    return checkDigit(code.slice(0, -1)) === code.slice(-1);
  }

  // The MDE scanner writes an EAN-8 abcdefgh as ab00000cdefg + new check digit (four known pairs in the tests).
  // The camera reads the real EAN-8, so exports use the MDE form.
  function ean8ToMde(code) {
    if (!/^\d{8}$/.test(code) || !eanValid(code)) return null;
    const body = code.slice(0, 2) + '00000' + code.slice(2, 7);
    return body + checkDigit(body);
  }

  function exportCode(entry) {
    return entry.kind === 'ean' ? (ean8ToMde(entry.code) || entry.code) : entry.code;
  }

  // In-store codes: 28…/29… weighed goods, 25… own piece goods.
  function defaultUnit(code, kind) {
    if (kind === 'art') return /^M\d/.test(code) ? 'kg' : 'pcs';
    return /^2[89]\d{11}$/.test(code) ? 'kg' : 'pcs';
  }

  // A 2x EAN whose last five data digits are not zero may be a scale label with price or weight inside.
  function maybeScaleLabel(code) {
    return /^2\d{12}$/.test(code) && code.slice(7, 12) !== '00000';
  }

  function normCode(raw, kind) {
    const c = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
    if (kind === 'ean') return eanValid(c) ? { ok: true, code: c } : { ok: false, error: 'Неверный штрихкод (контрольная цифра или длина)' };
    return /^[A-Z0-9]{1,14}$/.test(c) ? { ok: true, code: c } : { ok: false, error: 'Номер артикула: только буквы и цифры' };
  }

  // A camera read -> { code, kind } or null (misread). A 12-digit UPC-A becomes its 13-digit EAN form.
  function normScan(raw) {
    const c = String(raw || '').trim();
    if (/^\d{12}$/.test(c) && eanValid('0' + c)) return { code: '0' + c, kind: 'ean' };
    if (/^\d+$/.test(c)) return eanValid(c) ? { code: c, kind: 'ean' } : null;
    const a = normCode(c, 'art');
    return a.ok ? { code: a.code, kind: 'art' } : null;
  }

  // Quantity as typed (comma or point) -> normalized string: pieces "5", kg "1.544".
  function parseQty(raw, unit) {
    const s = String(raw || '').trim().replace(',', '.');
    if (unit === 'pcs') {
      if (!/^\d{1,5}$/.test(s)) return { ok: false, error: 'Штуки: целое число' };
      return { ok: true, qty: String(Number(s)), warn: Number(s) > 50 ? `Точно ${Number(s)} шт.?` : null, zero: Number(s) === 0 };
    }
    if (!/^\d{1,4}(\.\d{1,3})?$/.test(s)) return { ok: false, error: 'Кг: число, до 3 знаков после запятой' };
    const v = Number(s);
    return { ok: true, qty: v.toFixed(3), warn: v > 30 ? `Точно ${v.toFixed(3).replace('.', ',')} кг?` : null, zero: v === 0 };
  }

  // Active entries: counts not voided by a later void record.
  function activeEntries(log) {
    const voided = new Set(log.filter((e) => e.source === 'void').map((e) => e.void_of));
    return log.filter((e) => (e.source === 'cam' || e.source === 'hand') && !voided.has(e.id));
  }

  // Thousandths as integers so sums stay exact.
  const milli = (q) => Math.round(Number(q) * 1000);
  const fromMilli = (m, unit) => (unit === 'kg' ? (m / 1000).toFixed(3) : String(m / 1000));

  function zoneTotal(log, zone, code) {
    const rows = activeEntries(log).filter((e) => e.zone === zone && e.code === code);
    if (!rows.length) return null;
    return { qty: fromMilli(rows.reduce((t, e) => t + milli(e.qty), 0), rows[0].unit), unit: rows[0].unit, ids: rows.map((e) => e.id) };
  }

  function csvField(v) {
    const s = String(v == null ? '' : v);
    if (/[;\r\n"]/.test(s)) throw new Error('bad character in field: ' + s);
    return s;
  }

  // Full journal of this phone (or one zone): header, every record, footer "#END;<records>;<sum of qty>".
  function rawCsv(log) {
    const cols = RAW_HEADER.split(';');
    const lines = [RAW_HEADER].concat(log.map((e) => cols.map((c) => csvField(e[c])).join(';')));
    const sum = log.reduce((t, e) => t + (e.qty ? milli(e.qty) : 0), 0);
    lines.push(`#END;${log.length};${(sum / 1000).toFixed(3)}`);
    return lines.join('\r\n') + '\r\n';
  }

  // MDE-style file: one line per code (active entries summed), EAN codes in MDE form, CRLF.
  // Article numbers go to a separate file (they are loaded as a list of their own).
  function mdeFiles(log) {
    const ean = new Map(), art = new Map();
    for (const e of activeEntries(log)) {
      const m = e.kind === 'ean' ? ean : art;
      const k = exportCode(e);
      const prev = m.get(k) || { milli: 0, unit: e.unit };
      prev.milli += milli(e.qty);
      m.set(k, prev);
    }
    const text = (m) => [...m].map(([k, v]) => `${k};${fromMilli(v.milli, v.unit)}`).join('\r\n') + (m.size ? '\r\n' : '');
    return { ean: text(ean), art: text(art), eanLines: ean.size, artLines: art.size };
  }

  function pad(n) { return String(n).padStart(2, '0'); }
  function localTs(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function normZone(raw) {
    const z = String(raw || '').trim().toUpperCase().replace(/\s+/g, '-');
    return /^[A-Z0-9_-]{1,12}$/.test(z) ? z : null;
  }

  return { RAW_HEADER, checkDigit, eanValid, ean8ToMde, exportCode, defaultUnit, maybeScaleLabel, normCode, normScan, parseQty,
    activeEntries, zoneTotal, rawCsv, mdeFiles, localTs, normZone };
});
