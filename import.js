'use strict';
/* 은행 앱 캡처에서 지출을 한꺼번에 가져오기.
   글자 인식(Tesseract.js, ocr 폴더)은 기기 안에서만 돌고 사진은 어디로도 보내지 않는다. */

const SOURCES = {
  kb: { title: '국민은행 내역', method: '국민(카카오페이)' },
  sh: { title: '신한은행 내역', method: '체크(신한)' },
};

/* ---------- 인식 결과 해석 (화면과 무관한 순수 함수) ---------- */

/** 한글은 글자마다 따로 인식되므로, 사진의 실제 빈틈(gaps)이 있는 곳만 띄어 쓴다 */
function joinWords(words, gaps = []) {
  const mid = (w) => (w.x0 + w.x1) / 2;
  return words.reduce((s, w, i) => s + (i && gaps.some(([a, b]) => mid(words[i - 1]) < a && b < mid(w)) ? ' ' : '') + w.text, '');
}

function cleanName(s) {
  return s.replace(/^8[(<]\s*(?=바로|카드)/, 'BC').replace(/^씨유\s*\([^)]{0,4}\)/, '씨유(CU)')
    .replace(/^[_\-.·ㆍ|\s]+|[_\-.·ㆍ|\s]+$/g, '').slice(0, 50);
}

/** 줄 오른쪽 끝의 금액을 떼어 낸다 → {sign, value, exact, left} 또는 null */
function takeAmount(row, width) {
  for (let i = row.words.length - 1; i >= 0 && i >= row.words.length - 3; i--) {
    const w = row.words[i];
    const m = w.text.match(/^([+\-–—−]?)(\d[\d,.?]*)\D{0,2}$/);
    if (!m || w.x1 < width * 0.75) continue;
    const digits = m[2].replace(/\D/g, '');
    return {
      sign: m[1] === '+' ? 1 : m[1] ? -1 : 0, value: Number(digits),
      exact: /^\d{1,3}([,.]\d{3})*$/.test(m[2]), left: row.words.slice(0, i),
    };
  }
  return null;
}

/** 연도가 없는 월·일 → 오늘 이전의 가장 가까운 날짜 */
function guessDate(m, d, now) {
  const p = (n) => String(n).padStart(2, '0');
  let y = Number(now.slice(0, 4));
  if (`${y}-${p(m)}-${p(d)}` > now) y--;
  const t = new Date(y, m - 1, d);
  return t.getMonth() === m - 1 && t.getDate() === d ? `${y}-${p(m)}-${p(d)}` : null;
}

/** rows: [{y, gaps:[[시작,끝]], words:[{text,x0,x1}]}] → 거래 목록 (입금 포함, 사진 순서대로) */
function parseRows(rows, width, now) {
  const items = [];
  let cur = null, day = null;
  for (const row of [...rows].sort((a, b) => a.y - b.y)) {
    const flat = row.words.map((w) => w.text).join('').replace(/\s/g, '');
    let m;
    // 국민: "11.25 20:24:53 | 자동출금" 다음 줄들에 이름, 금액, 잔액
    if ((m = flat.match(/^(?:20\d\d\.)?(\d{1,2})\.(\d{2})\.?(\d{2}:\d{2}:\d{2})/))) {
      cur = { src: 'kb', date: guessDate(+m[1], +m[2], now), time: m[3], name: '', value: 0, sign: 0, bal: null };
      items.push(cur);
      continue;
    }
    // 신한: "12월 26일" 아래에 "이름 금액" / "시각 · 종류 잔액"
    if ((m = flat.match(/^(\d{1,2})월(\d{1,2})[일익]?$/))) { day = guessDate(+m[1], +m[2], now); cur = null; continue; }

    const amt = takeAmount(row, width);
    if (cur && cur.src === 'kb') {
      if (!amt) { if (!cur.name) cur.name = cleanName(joinWords(row.words, row.gaps)); }
      else if (!cur.value) { cur.value = amt.value; cur.sign = amt.sign; }
      else if (cur.bal === null) { cur.bal = amt.exact ? amt.value : null; cur = null; }
      continue;
    }
    const time = (flat.match(/^(\d{2}:\d{2}:\d{2})/) || [])[1];
    if (cur && (time || (amt && !amt.sign))) { // 둘째 줄
      cur.time = time || null;
      cur.bal = amt && amt.exact ? amt.value : null;
      cur.done = true;
      cur = null;
    } else if (amt && !time && amt.left.length) {
      cur = { src: 'sh', date: day, time: null, name: cleanName(joinWords(amt.left, row.gaps)), value: amt.value, sign: amt.sign, bal: null };
      items.push(cur);
    }
  }
  const good = items.filter((it) => it.value > 0 && (it.src === 'kb' || it.done));
  // 잔액 차이로 검산: 바로 아래(이전) 거래와 비교
  good.forEach((it, i) => {
    const prev = good[i + 1];
    if (prev && it.bal !== null && prev.bal !== null) {
      const diff = it.bal - prev.bal;
      if (!it.sign) it.sign = Math.sign(diff);
      if (Math.abs(diff) !== it.value) it.check = true;
    }
  });
  return good.map(({ src, date, time, name, value, bal, sign, check }) => ({ src, date, time, name, value, bal, income: sign > 0, check: !!check }));
}

/** 여러 장에 겹쳐 찍힌 같은 거래는 하나로 */
function mergeItems(lists) {
  const out = [];
  for (const list of lists) {
    const seen = [...out]; // 같은 사진 안에서는 합치지 않는다
    for (const it of list) {
      const same = seen.find((o) => o.src === it.src && o.value === it.value && (!o.date || !it.date || o.date === it.date)
        && (o.time && it.time ? o.time === it.time : o.bal !== null && it.bal !== null ? o.bal === it.bal : o.name === it.name));
      if (same) { same.date = same.date || it.date; same.time = same.time || it.time; } else out.push(it);
    }
  }
  return out;
}

/** 이미 입력된 기록과 같은 거래에 dup 표시. 기록 하나는 거래 하나와만 짝지음 */
function markDuplicates(items, recs) {
  const pool = [...recs];
  const pair = (it, ok) => {
    const i = it.dup || !it.date ? -1 : pool.findIndex((r) => r.date === it.date && r.value === it.value && ok(r, it));
    if (i >= 0) it.dup = pool.splice(i, 1)[0].name;
  };
  for (const it of items) it.dup = null;
  for (const it of items) pair(it, (r) => r.time && r.time === it.time); // 전에 사진으로 넣은 것
  for (const it of items) pair(it, (r) => !r.time || !it.time); // 직접 입력한 것: 날짜와 금액으로 비교
}

/* ---------- 글자 인식 ---------- */
let ocrLib;
function loadOcr() {
  ocrLib = ocrLib || new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'ocr/tesseract.min.js';
    s.onload = ok;
    s.onerror = () => { ocrLib = null; s.remove(); no(new Error('ocr')); };
    document.head.append(s);
  });
  return ocrLib;
}

/** 인식이 잘 되도록 크기를 맞추고, 흑백·밝은 배경으로 바꾼다 */
async function prepareImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const k = Math.min(1400 / w, Math.sqrt(12e6 / (w * h)));
    const c = document.createElement('canvas');
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const px = ctx.getImageData(0, 0, c.width, c.height), d = px.data, hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) { d[i] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000; hist[d[i]]++; }
    let mid = 0, n = 0;
    while ((n += hist[mid]) < d.length / 8) mid++;
    const lo = hist.findIndex((x) => x > 0), hi = 255 - [...hist].reverse().findIndex((x) => x > 0), dark = mid < 128;
    for (let i = 0; i < d.length; i += 4) {
      const v = (d[i] - lo) * 255 / Math.max(1, hi - lo);
      d[i] = d[i + 1] = d[i + 2] = dark ? 255 - v : v;
    }
    ctx.putImageData(px, 0, 0);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

/** 한 줄에서 글자가 없는 세로 빈틈을 찾는다. 줄 높이의 1/4 이상이면 띄어쓰기 */
function findGaps(ctx, box) {
  const w = box.x1 - box.x0, h = box.y1 - box.y0, gaps = [];
  if (w < 1 || h < 1) return gaps;
  const d = ctx.getImageData(box.x0, box.y0, w, h).data;
  let last = null;
  for (let x = 0; x < w; x++) {
    let ink = false;
    for (let y = 0; y < h && !ink; y++) ink = d[(y * w + x) * 4] < 150;
    if (!ink) continue;
    if (last !== null && x - last - 1 >= h / 4) gaps.push([last + box.x0, x + box.x0]);
    last = x;
  }
  return gaps;
}

/** 사진별 거래 목록의 배열을 돌려준다 */
async function readImages(files, onProgress) {
  await loadOcr();
  const base = new URL('ocr/', location.href).href;
  let at = 0;
  const worker = await Tesseract.createWorker(['kor', 'eng'], 1, {
    workerPath: base + 'worker.min.js', corePath: base, langPath: base,
    workerBlobURL: false, cacheMethod: 'none', gzip: true,
    logger: (m) => { if (m.status === 'recognizing text') onProgress(at, m.progress); },
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '6' });
    const all = [];
    for (; at < files.length; at++) {
      onProgress(at, 0);
      const canvas = await prepareImage(files[at]);
      const { data: res } = await worker.recognize(canvas, {}, { blocks: true, text: false });
      const ctx = canvas.getContext('2d');
      const rows = (res.blocks || []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines).map((l) => ({
        y: l.bbox.y0, gaps: findGaps(ctx, l.bbox),
        words: l.words.map((w) => ({ text: w.text, x0: w.bbox.x0, x1: w.bbox.x1 })),
      }));
      all.push(parseRows(rows, canvas.width, today()));
      canvas.width = canvas.height = 0; // 아이폰 메모리 반환
    }
    return all;
  } finally { worker.terminate(); }
}

/* ---------- 화면 ---------- */
let imp = null; // {run, busy, items, income}
const srcMethod = (src) => (data.importMethod && data.importMethod[src]) || SOURCES[src].method;
const isOn = (it) => (it.on === undefined ? !it.dup : it.on);

function importView() {
  if (!imp || imp.busy) {
    return `<section class="card wait"><h2>사진을 읽고 있어요</h2><p class="hint" id="imp-msg">준비하는 중… 처음에는 조금 더 걸려요</p>
      <progress id="imp-bar" max="1" value="0" aria-label="진행"></progress>
      <p class="hint">사진은 이 기기 안에서만 처리돼요.</p></section>
      <button type="button" class="more" data-act="imp-cancel">취소</button>`;
  }
  markDuplicates(imp.items, data.records.expense);
  const on = imp.items.filter(isOn), dups = imp.items.filter((it) => it.dup).length;
  const groups = Object.keys(SOURCES).filter((s) => imp.items.some((it) => it.src === s)).map((s) => {
    const method = srcMethod(s), opts = [...new Set([...data.options.expense, SOURCES[s].method, method])];
    return `<section class="card"><h2>${SOURCES[s].title}</h2>
      <label class="field pick">지출방법<select data-src="${s}">${opts.map((o) =>
        `<option ${o === method ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
      <ul class="rows">${imp.items.map((it, i) => (it.src === s ? importRow(it, i) : '')).join('')}</ul></section>`;
  }).join('');
  return `<div class="sums"><div><small>사진에서 찾은 지출</small><b>${imp.items.length}건</b></div>
      <div><small>추가할 금액</small><b>${won(sum(on))}</b></div></div>
    <p class="hint note">${[dups && `이미 입력한 것으로 보이는 ${dups}건은 빼 두었어요.`, imp.income && `입금 ${imp.income}건은 제외했어요.`,
      '이름이나 금액이 다르면 눌러서 고쳐 주세요.'].filter(Boolean).join(' ')}</p>
    ${groups}
    <button type="button" class="primary gap" data-act="imp-add" ${on.length ? '' : 'disabled'}>${on.length}건 추가</button>
    <button type="button" class="more" data-act="imp-cancel">취소</button>`;
}

function importRow(it, i) {
  const note = !it.date ? '<em>날짜를 넣어 주세요</em>' : dayLabel(it.date)
    + (it.dup ? ` · 이미 있음 (${esc(it.dup)})` : it.check ? ' · <em>금액 확인</em>' : '');
  return `<li class="${isOn(it) ? '' : 'off'}"><input type="checkbox" data-pick="${i}" ${isOn(it) ? 'checked' : ''} aria-label="${esc(it.name)} 추가">
    <button type="button" class="edit" data-act="imp-edit" data-i="${i}" aria-expanded="${!!it.open}">
      <span class="name">${esc(it.name) || '이름 없음'}<small>${note}</small></span><span class="val">${won(it.value)}</span></button>
    ${it.open ? `<div class="fields">
      <label class="field"><input data-i="${i}" data-f="name" maxlength="50" autocomplete="off" aria-label="항목" value="${esc(it.name)}"></label>
      <label class="field"><input data-i="${i}" data-f="value" class="num" inputmode="numeric" autocomplete="off" aria-label="금액" value="${it.value.toLocaleString('ko-KR')}"><span>원</span></label>
      <label class="field"><input data-i="${i}" data-f="date" type="date" max="${today()}" aria-label="날짜" value="${it.date || ''}"></label></div>` : ''}</li>`;
}

async function startImport(files) {
  if (!files.length) return;
  const run = {};
  imp = { run, busy: true };
  ui.expense.view = 'import';
  render(true);
  let items;
  try {
    items = await readImages(files, (at, p) => {
      if (!imp || imp.run !== run || !$('#imp-bar')) return;
      $('#imp-msg').textContent = files.length > 1 ? `${files.length}장 중 ${at + 1}번째` : '글자를 읽는 중';
      $('#imp-bar').value = (at + p) / files.length;
    });
  } catch (e) { items = null; }
  if (!imp || imp.run !== run) return; // 그사이 취소함
  const merged = mergeItems(items || []);
  const spend = merged.filter((it) => !it.income);
  if (!spend.length) {
    closeImport();
    toast(items ? '사진에서 지출 내역을 찾지 못했어요' : '사진을 읽지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요');
    return;
  }
  imp = { run, busy: false, items: spend, income: merged.length - spend.length };
  render(kind === 'expense');
}

function closeImport() {
  imp = null;
  ui.expense.view = 'log';
  render(true);
}

function addImported() {
  const on = imp.items.filter(isOn);
  const bad = on.find((it) => !it.date || !it.name.trim() || !it.value || it.value > KINDS.expense.max);
  if (bad) {
    bad.open = true;
    render();
    toast(!bad.date ? '날짜를 넣어 주세요' : !bad.name.trim() ? '항목 이름을 넣어 주세요' : '금액을 확인해 주세요');
    return;
  }
  const before = JSON.stringify(data);
  const recs = on.map((it) => {
    const r = { id: newId(), date: it.date, name: it.name.trim(), value: it.value, method: srcMethod(it.src) };
    if (it.time) r.time = it.time; // 다음에 같은 사진을 넣어도 겹치지 않게
    return r;
  });
  for (const r of recs) if (!data.options.expense.includes(r.method)) data.options.expense.push(r.method);
  data.records.expense.push(...recs.reverse()); // 최근 거래가 목록 위로 오게
  if (!save()) { data = JSON.parse(before); return; }
  closeImport();
  const ids = new Set(recs.map((r) => r.id));
  toast(`${recs.length}건 추가했어요`, () => { data.records.expense = data.records.expense.filter((r) => !ids.has(r.id)); });
}

/** 가져오기 화면의 입력 처리. 처리했으면 true */
function importChange(el) {
  if (el.id === 'photos') { const files = [...el.files]; el.value = ''; startImport(files); return true; }
  if (el.dataset.src) { data.importMethod = { ...data.importMethod, [el.dataset.src]: el.value }; save(); return true; }
  if (el.dataset.pick) { imp.items[el.dataset.pick].on = el.checked; render(); return true; }
  if (!el.dataset.f) return false;
  const it = imp.items[el.dataset.i];
  if (el.dataset.f === 'name') it.name = el.value.trim();
  if (el.dataset.f === 'value') { it.value = Number(el.value.replace(/\D/g, '').slice(0, 10)); it.check = false; }
  if (el.dataset.f === 'date') it.date = isDate(el.value) && el.value <= today() ? el.value : null;
  // 다음 칸을 누르는 도중에 화면을 갈아 끼우지 않도록 한 박자 뒤에
  setTimeout(() => {
    const f = document.activeElement && document.activeElement.dataset;
    const next = f && f.f ? `[data-i="${f.i}"][data-f="${f.f}"]` : null;
    if (!imp || imp.busy || ui.expense.view !== 'import' || kind !== 'expense') return;
    render();
    if (next && $(next)) $(next).focus({ preventScroll: true });
  }, 0);
  return true;
}
