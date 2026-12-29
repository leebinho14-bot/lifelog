'use strict';

/* ---------- 저장소: 모든 기록은 이 기기의 localStorage에만 저장 ---------- */
const KEY = 'lifelog.v1';
const VERSION = 22; // 설정 화면에 표시
const PAGE = 20; // 첫 화면에 보여줄 최근 기록 개수

const DEFAULTS = {
  options: { expense: ['신한체크', 'BC카드', '현금'], workout: ['헬스', '러닝', '수영'] },
  records: { expense: [], workout: [] }, // {id, date, name, value, method?, time?}
  last: { expense: '신한체크', workout: '헬스' },
};

const isDate = (s) => /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s);

/** 저장본·백업 파일의 형식을 확인한다. 형식이 다르면 예외. */
function parseData(text) {
  const d = JSON.parse(text);
  const out = { options: {}, records: {}, last: {} };
  for (const k of ['expense', 'workout']) {
    const opts = d.options[k], recs = d.records[k];
    if (!Array.isArray(opts) || !opts.every((o) => typeof o === 'string')) throw new Error('options');
    if (!Array.isArray(recs) || !recs.every((r) => r && typeof r.id === 'string' && isDate(r.date)
      && typeof r.name === 'string' && Number.isSafeInteger(r.value) && r.value > 0)) throw new Error('records');
    out.options[k] = opts;
    out.records[k] = recs;
    out.last[k] = d.last && opts.includes(d.last[k]) ? d.last[k] : opts[0] || null;
  }
  // importMethod: 은행별로 마지막에 고른 지출방법, nameFix: 잘못 읽힌 이름 → 고친 이름
  for (const k of ['importMethod', 'nameFix']) {
    if (d[k]) out[k] = Object.fromEntries(Object.entries(d[k]).filter(([, v]) => typeof v === 'string'));
  }
  return out;
}

let data;
try {
  const raw = localStorage.getItem(KEY);
  data = raw ? parseData(raw) : structuredClone(DEFAULTS);
} catch (e) {
  // 읽지 못한 원본은 덮어쓰지 않도록 따로 보관
  try { localStorage.setItem(KEY + '.broken', localStorage.getItem(KEY) || ''); } catch (_) {}
  data = structuredClone(DEFAULTS);
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
    return true;
  } catch (e) {
    toast('저장하지 못했어요. 저장 공간을 확인해 주세요');
    return false;
  }
}

/* 기록 화면에서 접어 둔 날짜 ('expense 2026-01-05' 꼴). 기록이 아니라 화면 상태라 백업에는 넣지 않는다 */
const FOLD_KEY = 'lifelog.folded';
let folded = new Set();
try { folded = new Set(JSON.parse(localStorage.getItem(FOLD_KEY)) || []); } catch (_) {}
function setFold(k, dates, on) {
  for (const d of [].concat(dates)) if (on) folded.add(`${k} ${d}`); else folded.delete(`${k} ${d}`);
  try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded])); } catch (_) {}
}

const allShut = () => data.records[kind].every((r) => folded.has(`${kind} ${r.date}`));
/** 하나라도 펴져 있으면 '전체 접기', 모두 접혀 있으면 '전체 펴기' 모양 */
function syncFoldAll() {
  const b = $('.foldall');
  if (b) b.setAttribute('aria-label', allShut() ? '전체 펴기' : '전체 접기');
}

/* ---------- 도우미 ---------- */
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const thisMonth = () => today().slice(0, 7);
const sum = (rs) => rs.reduce((t, r) => t + r.value, 0);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function shiftMonth(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  return ymd(new Date(y, m - 1 + n, 1)).slice(0, 7);
}
function dayLabel(s) {
  const [y, m, d] = s.split('-').map(Number);
  const wd = '일월화수목금토'[new Date(y, m - 1, d).getDay()];
  const year = y === new Date().getFullYear() ? '' : `${y}년 `;
  return `${s === today() ? '오늘 · ' : ''}${year}${m}월 ${d}일 (${wd})`;
}
const monthLabel = (ym) => `${+ym.slice(0, 4)}년 ${+ym.slice(5)}월`;

const won = (n) => n.toLocaleString('ko-KR') + '원';
function wonShort(n) { // 달력 칸에 들어가는 짧은 금액
  if (n < 100000) return n.toLocaleString('ko-KR');
  const man = n / 10000;
  return (man < 100 ? Math.floor(man * 10) / 10 : Math.floor(man).toLocaleString('ko-KR')) + '만';
}
function mins(n) {
  const h = Math.floor(n / 60), m = n % 60;
  return [h && `${h}시간`, (m || !h) && `${m}분`].filter(Boolean).join(' ');
}
const minsShort = (n) => (n < 60 ? `${n}분` : `${Math.floor(n / 60)}:${pad(n % 60)}`);

/* ---------- 탭별 차이 ---------- */
const KINDS = {
  expense: {
    label: '가계부', unit: '건', title: '지출 입력', add: '지출 추가', option: '지출방법', optionHint: '예: 신한체크, 현금',
    fmt: won, short: wonShort, group: (r) => r.method, byTitle: '지출방법별',
    empty: '아직 지출 기록이 없어요.<br>위에서 첫 지출을 입력해 보세요.', max: 9999999999,
  },
  workout: {
    label: '운동기록', unit: '회', title: '운동 입력', add: '운동 추가', option: '운동항목', optionHint: '예: 헬스, 러닝',
    fmt: mins, short: minsShort, group: (r) => r.name, byTitle: '운동항목별',
    empty: '아직 운동 기록이 없어요.<br>위에서 첫 운동을 입력해 보세요.', max: 1440,
  },
};

const newUi = () => ({ view: 'log', limit: PAGE, date: null, month: thisMonth(), share: thisMonth(), day: today(), text: '', num: '' });
const ui = { expense: newUi(), workout: newUi() };
let kind = 'expense';

/* 최신 날짜 먼저, 같은 날이면 나중에 입력한 것 먼저 */
const sorted = (k) => data.records[k].map((r, i) => [r, i])
  .sort((a, b) => (a[0].date < b[0].date ? 1 : a[0].date > b[0].date ? -1 : b[1] - a[1])).map((x) => x[0]);

/* ---------- 화면 ---------- */
function rowsHtml(recs) {
  const K = KINDS[kind];
  return `<ul class="rows">${recs.map((r) => `<li>
    <div class="name">${esc(r.name)}${r.method ? `<small>${esc(r.method)}</small>` : ''}</div>
    <span class="val">${K.fmt(r.value)}</span>
    <button type="button" class="del" data-act="del" data-id="${esc(r.id)}" aria-label="${esc(r.name)} ${K.fmt(r.value)} 삭제">×</button>
  </li>`).join('')}</ul>`;
}

function logView() {
  const K = KINDS[kind], u = ui[kind], all = sorted(kind), opts = data.options[kind], t = today();
  const isExp = kind === 'expense';
  const chips = opts.length
    ? `<div class="chips" role="group" aria-label="${K.option}">${opts.map((o, i) =>
        `<button type="button" data-act="pick" data-i="${i}" aria-pressed="${o === data.last[kind]}">${esc(o)}</button>`).join('')}</div>`
    : `<button type="button" class="more" data-act="view" data-view="settings">설정에서 ${K.option} 등록하기</button>`;
  const num = `<label class="field"><input class="num" name="num" inputmode="numeric" autocomplete="off"
    placeholder="${isExp ? '금액' : '운동시간'}" aria-label="${isExp ? '금액' : '운동시간(분)'}" value="${esc(u.num)}"><span>${isExp ? '원' : '분'}</span></label>`;
  const fields = isExp
    ? `${chips}<div class="fields"><label class="field"><input name="text" autocomplete="off" maxlength="50" enterkeyhint="next"
        placeholder="항목" aria-label="항목" value="${esc(u.text)}"></label>${num}</div>`
    : `${chips}<div class="fields">${num}</div><div class="presets">${[30, 45, 60, 90].map((m) =>
        `<button type="button" data-act="preset" data-m="${m}">${m}분</button>`).join('')}</div>`;

  const shown = all.slice(0, u.limit);
  let list = '';
  for (const date of [...new Set(shown.map((r) => r.date))]) {
    const recs = all.filter((r) => r.date === date), shut = folded.has(`${kind} ${date}`);
    list += `<section class="day"><h3><button type="button" class="dayhead" data-act="fold" data-day="${date}" aria-expanded="${!shut}"><span>${dayLabel(date)}<small>${recs.length}${K.unit}</small></span><span>${K.fmt(sum(recs))}</span></button></h3>
      <div class="fold"><div>${rowsHtml(shown.filter((r) => r.date === date))}</div></div></section>`;
  }
  const date = u.date || t;
  const monthRecs = all.filter((r) => r.date.startsWith(thisMonth()));
  return `<form class="card" id="entry" novalidate>
      <div class="formhead"><h2>${K.title}</h2>
        <label class="date ${date === t ? '' : 'past'}">${date === t ? '오늘' : dayLabel(date)}<input type="date" value="${date}" max="${t}" aria-label="날짜 바꾸기"></label></div>
      ${fields}<button class="primary">${K.add}</button>
    </form>
    <div class="sums"><div><small>오늘</small><b>${K.fmt(sum(all.filter((r) => r.date === t)))}</b></div>
      <div><small>이번 달</small><b id="month-sum">${K.fmt(sum(monthRecs))}</b></div>
      ${new Set(all.map((r) => r.date)).size > 1 ? `<button type="button" class="foldall" data-act="foldall" aria-label="${allShut() ? '전체 펴기' : '전체 접기'}"><svg viewBox="0 0 24 24"><path d="M7 9l5-5 5 5"/><path d="M7 15l5 5 5-5"/></svg></button>` : ''}</div>
    ${list || `<p class="empty">${K.empty}</p>`}
    ${all.length > u.limit ? '<button type="button" class="more" data-act="more">더 보기</button>' : ''}`;
}

function calendarView() {
  const K = KINDS[kind], u = ui[kind], all = sorted(kind);
  const recs = all.filter((r) => r.date.startsWith(u.month));
  const [y, m] = u.month.split('-').map(Number);
  const perDay = {};
  for (const r of recs) perDay[r.date] = (perDay[r.date] || 0) + r.value;
  const activeDays = Object.keys(perDay).length;

  let cells = [...'일월화수목금토'].map((w, i) => `<span class="wd ${i ? '' : 'sun'}">${w}</span>`).join('')
    + '<span></span>'.repeat(new Date(y, m - 1, 1).getDay());
  for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
    const s = `${u.month}-${pad(d)}`, v = perDay[s];
    cells += `<button type="button" data-act="day" data-day="${s}" class="${v ? 'has' : ''} ${s === today() ? 'today' : ''}"
      aria-pressed="${s === u.day}" aria-label="${m}월 ${d}일${v ? ' ' + K.fmt(v) : ''}"><span class="n">${d}</span>${v ? `<span class="v">${K.short(v)}</span>` : ''}</button>`;
  }

  const groups = {};
  for (const r of recs) { const g = K.group(r); groups[g] = groups[g] || { v: 0, n: 0 }; groups[g].v += r.value; groups[g].n++; }
  const by = Object.entries(groups).sort((a, b) => b[1].v - a[1].v).map(([g, x]) =>
    `<div class="stat"><span>${esc(g)}</span><b>${K.fmt(x.v)}<small>${x.n}${kind === 'expense' ? '건' : '회'}</small></b></div>`).join('');

  // 보고 있는 달을 포함해 최근 6개월
  const end = u.month > shiftMonth(thisMonth(), -6) && u.month <= thisMonth() ? thisMonth() : u.month;
  const months = Array.from({ length: 6 }, (_, i) => shiftMonth(end, -i)).map((ym) =>
    `<button type="button" class="stat ${ym === u.month ? 'on' : ''}" data-act="month" data-month="${ym}"><span>${monthLabel(ym)}</span><b>${
      K.fmt(sum(all.filter((r) => r.date.startsWith(ym))))}</b></button>`).join('');

  const dayRecs = u.day ? recs.filter((r) => r.date === u.day) : [];
  const day = !u.day ? '' : `<h3 class="dayhead"><span>${dayLabel(u.day)}</span><span>${K.fmt(sum(dayRecs))}</span></h3>`
    + (dayRecs.length ? rowsHtml(dayRecs) : '')
    + (u.day <= today() ? `<button type="button" class="more" data-act="addday">이 날짜에 추가</button>` : '');

  return `<section class="card cal">
      <div class="month"><button type="button" data-act="month" data-month="${shiftMonth(u.month, -1)}" aria-label="이전 달">‹</button>
        <h2>${monthLabel(u.month)}</h2>
        <button type="button" data-act="month" data-month="${shiftMonth(u.month, 1)}" aria-label="다음 달">›</button></div>
      <div class="total"><b>${K.fmt(sum(recs))}</b><small>${kind === 'expense' ? `${recs.length}건` : `${activeDays}일 운동`}</small></div>
      <div class="grid">${cells}</div>
    </section>${day}
    ${by ? `<section class="card"><h2>${K.byTitle}</h2>${by}</section>` : ''}
    <section class="card"><h2>월별 합계</h2>${months}</section>`;
}

/** 한 달 이력을 메신저로 보낼 글로 만든다 (날짜 빠른 순) */
function monthText(k, ym) {
  const K = KINDS[k], recs = sorted(k).filter((r) => r.date.startsWith(ym)).reverse();
  const groups = {};
  for (const r of recs) groups[K.group(r)] = (groups[K.group(r)] || 0) + r.value;
  const lines = [`[${K.label}] ${monthLabel(ym)}`, `합계 ${K.fmt(sum(recs))} (${recs.length}${K.unit})`, '', `■ ${K.byTitle}`];
  for (const [g, v] of Object.entries(groups).sort((a, b) => b[1] - a[1])) lines.push(`${g} ${K.fmt(v)}`);
  lines.push('', '■ 날짜별');
  for (const date of new Set(recs.map((r) => r.date))) {
    const day = recs.filter((r) => r.date === date), [y, m, d] = date.split('-').map(Number);
    lines.push(`${m}/${d}(${'일월화수목금토'[new Date(y, m - 1, d).getDay()]}) ${K.fmt(sum(day))}`);
    for (const r of day) lines.push(`- ${r.name} ${K.fmt(r.value)}${r.method ? ` · ${r.method}` : ''}`);
  }
  return lines.join('\n');
}

function settingsView() {
  const K = KINDS[kind], sm = ui[kind].share;
  const sr = data.records[kind].filter((r) => r.date.startsWith(sm));
  return `<section class="card"><h2>${K.option}</h2>
      <form class="addline" id="option"><label class="field"><input name="opt" maxlength="20" autocomplete="off"
        placeholder="${K.optionHint}" aria-label="새 ${K.option}"></label><button>등록</button></form>
      <ul class="rows">${data.options[kind].map((o, i) => `<li><div class="name">${esc(o)}</div>
        <button type="button" class="del" data-act="delopt" data-i="${i}" aria-label="${esc(o)} 삭제">×</button></li>`).join('')}</ul>
      <p class="hint">삭제해도 이미 입력한 기록은 그대로 남아요.</p></section>
    ${kind === 'expense' ? `<section class="card"><h2>은행 캡처</h2>
      <p class="hint">은행 앱 내역을 캡처한 사진에서 지출을 찾아 넣어요.</p>
      <button type="button" class="photo" data-act="photos">은행 캡처로 한꺼번에 입력</button>
      <input type="file" id="photos" accept="image/*" multiple hidden></section>` : ''}
    <section class="card"><h2>월별 이력 공유</h2>
      <p class="hint">고른 달의 ${K.label} 합계와 내역을 카카오톡이나 메시지로 보내요.</p>
      <div class="month"><button type="button" data-act="share-month" data-month="${shiftMonth(sm, -1)}" aria-label="이전 달">‹</button>
        <h3>${monthLabel(sm)}<small>${sr.length ? `${K.fmt(sum(sr))} · ${sr.length}${K.unit}` : '기록 없음'}</small></h3>
        <button type="button" data-act="share-month" data-month="${shiftMonth(sm, 1)}" aria-label="다음 달" ${sm >= thisMonth() ? 'disabled' : ''}>›</button></div>
      <button type="button" class="primary" data-act="share" ${sr.length ? '' : 'disabled'}>공유하기</button></section>
    <section class="card"><h2>백업</h2>
      <p class="hint">기록은 이 기기에만 저장돼요. 가계부와 운동기록을 파일 하나로 보관하고 다시 불러올 수 있어요.</p>
      <div class="two"><button type="button" data-act="export">백업 저장</button><button type="button" data-act="import">백업 불러오기</button></div>
      <input type="file" id="file" accept=".json,application/json" hidden></section>
    <p class="empty hint">버전 ${VERSION}</p>`;
}

const VIEWS = { log: ['기록', logView], calendar: ['달력', calendarView], settings: ['설정', settingsView] };

function render(toTop) {
  document.body.dataset.kind = kind;
  for (const b of document.querySelectorAll('.tabs button')) {
    if (b.dataset.kind === kind) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  const v = ui[kind].view;
  if (v === 'import') { $('#app').innerHTML = importView(); if (toTop) scrollTo(0, 0); return; }
  $('#app').innerHTML = `<div class="seg">${Object.entries(VIEWS).map(([k, [name]]) =>
    `<button type="button" data-act="view" data-view="${k}" aria-pressed="${k === v}">${name}</button>`).join('')}</div>` + VIEWS[v][1]();
  if (toTop) scrollTo(0, 0);
}

/* ---------- 알림 ---------- */
let toastTimer, undoFn;
function toast(msg, undo) {
  const el = $('#toast');
  $('span', el).textContent = msg;
  $('button', el).hidden = !undo;
  undoFn = undo;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; undoFn = null; }, undo ? 6000 : 2500);
}
$('#toast button').onclick = () => {
  const fn = undoFn;
  $('#toast').hidden = true;
  undoFn = null;
  if (fn) { fn(); save(); render(); }
};

/** 배열에서 하나 지우고 되돌리기를 제공 */
function removeWithUndo(arr, i, msg) {
  if (i < 0) return;
  const [gone] = arr.splice(i, 1);
  save(); render();
  toast(msg, () => arr.splice(Math.min(i, arr.length), 0, gone));
}

/** 삭제 확인창. '삭제'를 눌렀을 때만 onYes 실행 */
function askDelete(text, onYes) {
  const dlg = $('#ask');
  $('#ask-text').textContent = text;
  // close 이벤트는 늦게 올 수 있어, 버튼을 누른 순간 바로 처리
  $('.danger', dlg).onclick = () => { dlg.close(); onYes(); };
  dlg.showModal();
}
$('#ask .cancel').onclick = () => $('#ask').close();
$('#ask').addEventListener('click', (e) => { if (e.target.id === 'ask') { // 창 바깥을 누르면 취소
  const r = e.target.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.target.close();
} });

/* ---------- 동작 ---------- */
const ACTIONS = {
  view: (b) => { ui[kind].view = b.dataset.view; render(true); },
  pick: (b) => { data.last[kind] = data.options[kind][b.dataset.i]; save(); render(); },
  preset: (b) => { ui[kind].num = b.dataset.m; $('[name=num]').value = b.dataset.m; },
  more: () => { ui[kind].limit += PAGE; render(); },
  fold: (b) => { // 다시 그리지 않고 그 날짜만 움직인다
    const shut = b.getAttribute('aria-expanded') === 'true';
    setFold(kind, b.dataset.day, shut);
    b.setAttribute('aria-expanded', !shut);
    syncFoldAll();
  },
  foldall: () => { // '더 보기'로 나올 날짜까지 모두
    const shut = !allShut();
    setFold(kind, data.records[kind].map((r) => r.date), shut);
    for (const h of document.querySelectorAll('button.dayhead')) h.setAttribute('aria-expanded', !shut);
    syncFoldAll();
  },
  day: (b) => { ui[kind].day = b.dataset.day; render(); },
  month: (b) => {
    ui[kind].month = b.dataset.month;
    ui[kind].day = b.dataset.month === thisMonth() ? today() : null;
    render();
  },
  addday: () => { const u = ui[kind]; u.date = u.day === today() ? null : u.day; u.view = 'log'; render(true); },
  del: (b) => {
    const recs = data.records[kind], rec = recs.find((r) => r.id === b.dataset.id);
    if (rec) askDelete(`${rec.name} · ${KINDS[kind].fmt(rec.value)}`, () => removeWithUndo(recs, recs.indexOf(rec), '삭제했어요'));
  },
  delopt: (b) => {
    const opts = data.options[kind], name = opts[b.dataset.i];
    askDelete(`${KINDS[kind].option} · ${name}`, () => {
      removeWithUndo(opts, opts.indexOf(name), `${name} 삭제했어요`);
      if (data.last[kind] === name) { data.last[kind] = opts[0] || null; save(); }
    });
  },
  'share-month': (b) => { ui[kind].share = b.dataset.month; render(); },
  share: shareMonth,
  export: exportData,
  photos: () => $('#photos').click(),
  'imp-cancel': closeImport,
  'imp-add': addImported,
  'imp-edit': (b) => { const it = imp.items[b.dataset.i]; it.open = !it.open; render(); },
  import: () => $('#file').click(),
};

document.addEventListener('click', (e) => {
  const tab = e.target.closest('.tabs button');
  if (tab) { kind = tab.dataset.kind; render(true); return; }
  const b = e.target.closest('[data-act]');
  if (b) { ACTIONS[b.dataset.act](b); return; }
  if (e.target.type === 'date' && e.target.showPicker) { try { e.target.showPicker(); } catch (_) {} }
});

document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.name === 'text') ui[kind].text = el.value;
  if (el.name === 'num') {
    const n = el.value.replace(/\D/g, '').slice(0, 10);
    ui[kind].num = el.value = n ? Number(n).toLocaleString('ko-KR') : '';
  }
});

document.addEventListener('change', (e) => {
  if (importChange(e.target)) return;
  if (e.target.type === 'date') {
    const v = e.target.value;
    ui[kind].date = isDate(v) && v < today() ? v : null;
    render();
  }
  if (e.target.id === 'file') importData(e.target);
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.id === 'entry') addRecord();
  if (e.target.id === 'option') addOption(e.target.opt);
});

function addRecord() {
  const K = KINDS[kind], u = ui[kind], isExp = kind === 'expense', opt = data.last[kind];
  const text = u.text.trim(), value = Number(u.num.replace(/\D/g, ''));
  if (isExp && !text) { toast('항목을 입력해 주세요'); $('[name=text]').focus(); return; }
  if (!opt) { toast(`설정에서 ${K.option}을 등록해 주세요`); return; }
  if (!value) { toast(isExp ? '금액을 입력해 주세요' : '운동시간을 입력해 주세요'); $('[name=num]').focus(); return; }
  if (value > K.max) { toast(isExp ? '금액이 너무 커요' : '하루 24시간(1,440분)까지 입력할 수 있어요'); $('[name=num]').focus(); return; }
  const rec = { id: newId(), date: u.date || today(), name: isExp ? text : opt, value };
  if (isExp) rec.method = opt;
  data.records[kind].push(rec);
  if (!save()) { data.records[kind].pop(); return; } // 입력 내용은 화면에 남겨 둠
  setFold(kind, rec.date, false); // 방금 넣은 기록이 보이게
  Object.assign(u, { text: '', num: '', date: null });
  document.activeElement.blur(); // 키보드 닫기
  render();
  toast(`${rec.name} ${K.fmt(value)} 추가했어요`);
  if (isExp) receipt([rec], rec.name, rec.method); else stamp(rec.name, K.fmt(value));
}

/** 지출을 추가했을 때: 영수증이 집게에 물려 내려오고, 윗부분이 딱 뜯겨
    '이번 달' 금액으로 들어가며 숫자가 올라간다. 화면을 누르면 바로 닫힌다 */
let closeReceipt = null;
/** 폭 240px 종이의 톱니 가장자리: 톱니 n개, 높이 a와 b를 오간다. 종이를 한 번에 오려내야 이음매에 선이 생기지 않는다 */
const teeth = (n, a, b) => Array.from({ length: n * 2 + 1 }, (_, i) => `${(120 * i) / n}px ${i % 2 ? b : a}`);
async function receipt(recs, title, note) {
  if (closeReceipt) closeReceipt();
  // 지난달 지출만 넣었으면 그 달의 합계를 보여 준다
  const ym = recs.map((r) => r.date).sort().pop().slice(0, 7), inMonth = (r) => r.date.startsWith(ym);
  const total = sum(data.records.expense.filter(inMonth));
  const box = document.createElement('div');
  box.id = 'receipt';
  box.setAttribute('aria-hidden', 'true');
  box.innerHTML = `<div class="dim"></div><div class="set">
    <div class="stub"><div class="pp"></div><i class="clip"></i></div>
    <div class="bill"><div class="pp"><h4>영수증</h4><p class="ln big"><span class="nm">${esc(title)}</span><b>${won(sum(recs))}</b></p><small>${esc(note)}</small><hr>
      <p class="ln tot"><span>${ym === thisMonth() ? '이번 달' : `${+ym.slice(5)}월`} 합계</span><b>${won(total)}</b></p></div></div></div>`;
  $('#toast').before(box);
  const count = ym === thisMonth() ? countUp(sum(recs.filter(inMonth)), total) : () => {};
  const close = closeReceipt = () => { box.remove(); closeReceipt = null; count(); };
  const wait = async (ms) => { await new Promise((r) => setTimeout(r, ms)); return box.isConnected; };
  const move = (el, frames, duration, opts) => el.animate(frames, { duration, fill: 'both', easing: 'cubic-bezier(.3,.7,.3,1)', ...opts });
  const dim = $('.dim', box), set = $('.set', box), stub = $('.stub', box), bill = $('.bill', box), paper = $('.pp', bill);
  $('.pp', stub).style.clipPath = `polygon(0 0, 240px 0, ${teeth(24, 'calc(100% - 5px)', '100%').reverse()})`;
  paper.style.clipPath = `polygon(${teeth(24, '0px', '5px')}, ${teeth(16, 'calc(100% - 8px)', '100%').reverse()})`; // 위쪽은 조각의 톱니와 꼭 맞는다
  set.style.top = `${Math.max(24, (innerHeight - set.offsetHeight) * 0.4)}px`;
  move(dim, [{ opacity: 0 }, { opacity: 1 }], 200);

  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { // 폰에서 '동작 줄이기'를 켰으면 흐려지기만 한다
    stub.style.visibility = 'hidden';
    move(box, [{ opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.85 }, { opacity: 0 }], 2400);
    if (await wait(2400)) close();
    return;
  }
  // 1. 집게에 물려 내려와 살짝 흔들린다
  move(set, [{ transform: 'translateY(-100vh)', easing: 'cubic-bezier(.3,.6,.4,1)' }, { transform: 'translateY(6px)', offset: 0.45 }, { transform: 'none', offset: 0.55, easing: 'ease-out' },
    { transform: 'rotate(2.5deg)', offset: 0.74, easing: 'ease-in-out' }, { transform: 'none' }], 650);
  if (!await wait(680)) return;
  // 2. 살짝 당겼다가 오른쪽부터 탁 뜯는다. 집게에 남은 조각은 반동으로 튀었다가 위로 빠진다
  move(paper, [{ transform: 'none' }, { transform: 'translateY(4px)', offset: 0.3, easing: 'cubic-bezier(.7,0,.9,.6)' }, { transform: 'translateY(5px) rotate(8deg)', offset: 0.55, easing: 'ease-out' }, { transform: 'translate(4px,34px) rotate(3deg)' }], 400, { easing: 'linear' });
  move(stub, [{ transform: 'none' }, { transform: 'translateY(4px)', offset: 0.18 }, { transform: 'translateY(3px) rotate(1.5deg)', offset: 0.3 }, { transform: 'translateY(-14px) rotate(-5deg)', offset: 0.42, easing: 'ease-in-out' },
    { transform: 'translateY(-6px) rotate(2.5deg)', offset: 0.66, easing: 'ease-in' }, { transform: 'translateY(-100vh) rotate(0deg)' }], 750, { easing: 'linear' });
  if (!await wait(430)) return;
  // 3. 뜯긴 영수증을 가운데에서 보여 준다
  move(bill, [{ transform: 'none' }, { transform: 'translateY(-36px) rotate(-4deg) scale(1.04)' }], 320);
  if (!await wait(950)) return;
  // 4. '이번 달' 금액으로 들어간다
  const goal = ym === thisMonth() && $('#month-sum'), g = goal && goal.getBoundingClientRect();
  move(dim, [{ opacity: 1 }, { opacity: 0 }], 380);
  if (g && g.top > 0 && g.bottom < innerHeight) {
    const x = g.left + g.width / 2 - innerWidth / 2, y = g.top + g.height / 2 - (set.offsetTop + bill.offsetTop + bill.offsetHeight / 2);
    move(bill, [{ opacity: 1, transform: 'translateY(-36px) rotate(-4deg) scale(1.04)' }, { opacity: 1, offset: 0.7 }, { opacity: 0, transform: `translate(${x}px,${y}px) scale(.16)` }], 440, { easing: 'cubic-bezier(.5,0,.6,1)' });
  } else move(bill, [{ opacity: 1, transform: 'translateY(-36px) rotate(-4deg) scale(1.04)' }, { opacity: 0, transform: 'translateY(-62px) rotate(-4deg)' }], 400);
  if (await wait(420)) close();
}
document.addEventListener('pointerdown', () => { if (closeReceipt) closeReceipt(); }, true);

/** '이번 달' 금액을 더하기 전으로 돌려 놓고, 숫자를 올리는 함수를 돌려준다 */
function countUp(added, total) {
  const el = $('#month-sum');
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {};
  el.textContent = won(total - added);
  return () => {
    if (!el.isConnected) return; // 그사이 화면이 바뀜
    el.innerHTML = `<span>${won(total - added)}</span><i>+${won(added)}</i>`;
    el.classList.add('counting');
    if (el.lastChild.getBoundingClientRect().right > innerWidth - 8) el.lastChild.remove(); // 큰 금액이라 자리가 없으면 생략
    const start = performance.now();
    const tick = (now) => {
      if (!el.isConnected) return;
      const p = Math.min(1, Math.max(0, (now - start) / 1000));
      el.firstChild.textContent = won(Math.round(total - added * (1 - p) ** 3));
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    setTimeout(() => { el.textContent = won(total); el.classList.remove('counting'); }, 2000);
  };
}

/** 운동을 추가했을 때 화면 가운데에 도장을 찍었다가 지운다 */
function stamp(name, time) {
  const old = $('#stamp');
  if (old) old.remove();
  const size = Math.min(21, 118 / name.length); // 긴 이름도 원 안에 들어오게
  // 테두리 군데군데 잉크가 덜 묻은 자국 (글자는 가리지 않게)
  const specks = [[36, 34, 3.5], [30, 43, 2], [9, 112, 2.5], [48, 176, 3], [57, 181, 1.8], [120, 11, 2.4], [168, 38, 2], [190, 90, 3], [187, 122, 1.8], [150, 177, 3.2], [100, 182, 1.8], [60, 28, 1.6]]
    .map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}"/>`).join('');
  document.body.insertAdjacentHTML('beforeend', `<div id="stamp" aria-hidden="true"><svg viewBox="0 0 200 200">
    <mask id="ink"><rect width="200" height="200" fill="#fff"/>${specks}</mask>
    <circle class="paper" cx="100" cy="100" r="95"/>
    <g mask="url(#ink)"><circle class="ring" cx="100" cy="100" r="92" stroke-width="6"/><circle class="ring" cx="100" cy="100" r="82" stroke-width="2"/></g>
      <text x="100" y="62" font-size="${size}">${esc(name)}</text>
      <path class="ring" d="M34 76h132M34 126h132" stroke-width="2"/>
      <text x="100" y="114" font-size="35">운동 완료</text>
      <text x="100" y="153" font-size="21">${esc(time)}</text></svg></div>`);
  const el = $('#stamp');
  el.onanimationend = () => el.remove();
}

function addOption(input) {
  const name = input.value.trim(), opts = data.options[kind];
  if (!name) { input.focus(); return; }
  if (opts.includes(name)) { toast('이미 등록되어 있어요'); return; }
  opts.push(name);
  if (!data.last[kind]) data.last[kind] = name;
  save(); render();
}

async function shareMonth() {
  const text = monthText(kind, ui[kind].share);
  if (navigator.share) {
    try { await navigator.share({ text }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  // 공유 창을 쓸 수 없는 기기에서는 복사
  try { await navigator.clipboard.writeText(text); toast('복사했어요. 메신저에 붙여넣어 주세요'); }
  catch (e) { toast('공유하지 못했어요. 다시 시도해 주세요'); }
}

async function exportData() {
  const file = new File([JSON.stringify(data, null, 2)], `lifelog-${today()}.json`, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function importData(input) {
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  let next;
  try { next = parseData(await file.text()); } catch (e) { toast('이 앱의 백업 파일이 아니에요'); return; }
  const n = next.records.expense.length, w = next.records.workout.length;
  if (!confirm(`지금 기록을 모두 지우고 백업으로 바꿀까요?\n백업 내용: 지출 ${n}건, 운동 ${w}건`)) return;
  const prev = data;
  data = next;
  if (!save()) { data = prev; return; }
  render();
  toast('백업을 불러왔어요');
}

/* 자정을 넘겨 다시 열었을 때 '오늘'을 새로 계산 */
let shownDay = today();
document.addEventListener('visibilitychange', () => {
  if (document.hidden || shownDay === today()) return;
  const old = shownDay;
  shownDay = today();
  for (const u of Object.values(ui)) if (u.day === old) { u.day = shownDay; u.month = thisMonth(); }
  render();
});

/* 아이폰: 입력칸을 누를 때 생기는 자동 확대만 막음 (손가락 확대는 그대로 가능) */
if (/iPhone|iPad|iPod/.test(navigator.userAgent)) $('meta[name=viewport]').content += ', maximum-scale=1';

/* 그래도 옆으로 밀리면 바로 제자리로 */
const recenter = () => { if (scrollX && (!window.visualViewport || visualViewport.scale <= 1)) scrollTo(0, scrollY); };
addEventListener('scroll', recenter, { passive: true });

render();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
