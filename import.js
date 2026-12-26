'use strict';
/* 은행 앱 캡처에서 지출을 한꺼번에 가져오기.
   글자 인식(reader.js, ocr 폴더)은 기기 안에서만 돌고 사진은 어디로도 보내지 않는다. */

const SOURCES = {
  kb: { title: '국민은행 내역', method: '국민(카카오페이)' },
  sh: { title: '신한은행 내역', method: '체크(신한)' },
};

/* ---------- 인식 결과 해석 (화면과 무관한 순수 함수) ---------- */

const joinWords = (words) => words.map((w) => w.text).join(' ');
const cleanName = (s) => s.replace(/^[_\-.·ㆍ|\s]+|[_\-.·ㆍ|\s]+$/g, '').slice(0, 50);

/** 줄 오른쪽 끝의 금액을 떼어 낸다 → {sign, value, exact, left} 또는 null */
function takeAmount(row, width) {
  for (let i = row.words.length - 1; i >= 0 && i >= row.words.length - 3; i--) {
    const w = row.words[i];
    const m = w.text.replace(/\s/g, '').match(/^([+\-–—−]?)(\d[\d,.?]*)\D{0,2}$/);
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

/** rows: [{y, words:[{text,x0,x1}]}] → 거래 목록 (입금 포함, 사진 순서대로) */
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
      if (!amt) { if (!cur.name) cur.name = cleanName(joinWords(row.words)); }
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
      cur = { src: 'sh', date: day, time: null, name: cleanName(joinWords(amt.left)), value: amt.value, sign: amt.sign, bal: null };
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
let ocrReady;
/** 인식기와 모델을 한 번만 불러온다 (처음에는 내려받느라 시간이 걸림) */
function loadOcr() {
  ocrReady = ocrReady || (async () => {
    const base = new URL('ocr/', location.href).href;
    const get = async (f) => { const r = await fetch(base + f); if (!r.ok) throw new Error(f); return r; };
    await new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = base + 'ort.wasm.min.js';
      s.onload = ok;
      s.onerror = () => { s.remove(); no(new Error('ort')); };
      document.head.append(s);
    });
    ort.env.wasm.wasmPaths = base;
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = 'error';
    const [dict, model] = await Promise.all([get('dict.json').then((r) => r.json()),
      get('korean_PP-OCRv5_mobile_rec.onnx').then((r) => r.arrayBuffer())]);
    const net = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'], logSeverityLevel: 3 });
    const run = async (inp) => {
      const res = await net.run({ [net.inputNames[0]]: new ort.Tensor('float32', inp.data, inp.dims) });
      await new Promise((r) => setTimeout(r)); // 진행 막대가 움직이도록 화면에 양보
      return res[net.outputNames[0]];
    };
    return { dict, run };
  })();
  ocrReady.catch(() => { ocrReady = null; }); // 실패하면 다음에 다시 시도
  return ocrReady;
}

async function loadPixels(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 1600 / img.naturalWidth, Math.sqrt(12e6 / (img.naturalWidth * img.naturalHeight)));
    const c = document.createElement('canvas'), w = c.width = Math.round(img.naturalWidth * k), h = c.height = Math.round(img.naturalHeight * k);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    const g = toGray(ctx.getImageData(0, 0, w, h).data);
    c.width = c.height = 0; // 아이폰 메모리 반환
    return { g, w, h };
  } finally { URL.revokeObjectURL(url); }
}

/** 사진별 거래 목록의 배열을 돌려준다. alive()가 거짓이면 멈춘다 */
async function readImages(files, onProgress, alive = () => true) {
  const { dict, run } = await loadOcr(), all = [];
  for (let at = 0; at < files.length; at++) {
    onProgress(at, 0);
    const { g, w, h } = await loadPixels(files[at]);
    const rows = await readLines(g, w, h, dict, (inp) => { if (!alive()) throw new Error('cancel'); return run(inp); }, (p) => onProgress(at, p));
    all.push(parseRows(rows, w, today()));
  }
  return all;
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
      '틀린 곳은 눌러서 고쳐 주세요. 고친 이름은 다음에도 적용돼요.'].filter(Boolean).join(' ')}</p>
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
    }, () => imp && imp.run === run);
  } catch (e) { items = null; }
  if (!imp || imp.run !== run) return; // 그사이 취소함
  const merged = mergeItems(items || []);
  const spend = merged.filter((it) => !it.income), fix = data.nameFix || {};
  for (const it of spend) { // 전에 고친 적 있는 이름은 자동으로 고쳐 준다
    it.read = it.name;
    if (Object.hasOwn(fix, it.read)) it.name = fix[it.read];
  }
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
  data.nameFix = { ...data.nameFix };
  for (const it of on) { if (it.name.trim() !== it.read) data.nameFix[it.read] = it.name.trim(); else delete data.nameFix[it.read]; }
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
