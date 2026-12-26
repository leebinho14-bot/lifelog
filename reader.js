'use strict';
/* 화면 캡처에서 글자 줄을 찾아 읽는다. 인식 모델: PaddleOCR korean_PP-OCRv5_mobile_rec (ocr 폴더)
   이 파일의 함수는 화면(DOM)과 무관하다. */

const INK = 185; // 정규화한 그림(배경 255)에서 이보다 어두우면 글자

/** RGBA → 밝은 배경의 흑백(0~255) */
function toGray(rgba) {
  const n = rgba.length / 4, g = new Uint8Array(n), hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[g[i] = Math.round((rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000)]++;
  let bg = 0; // 가장 넓은 색 = 배경
  for (let v = 1; v < 256; v++) if (hist[v] > hist[bg]) bg = v;
  let lo = 0, hi = 255;
  while (!hist[lo]) lo++;
  while (!hist[hi]) hi--;
  const far = bg < 128 ? hi : lo, span = (far - bg) || 1;
  for (let i = 0; i < n; i++) g[i] = 255 - Math.max(0, Math.min(1, (g[i] - bg) / span)) * 255;
  return g;
}

/** 글자일 수 없는 긴 세로 획(스크롤 막대, ↑ 버튼 등)을 지운다. 남겨 두면 옆 줄의 금액과 한 덩어리로 묶인다 */
function eraseBars(g, w, h) {
  const min = Math.max(80, w * 0.09);
  for (let x = 0; x < w; x++) {
    let from = 0;
    for (let y = 0; y <= h; y++) {
      if (y < h && g[y * w + x] < 235) continue; // 흐린 막대도 포함
      if (y - from >= min) for (let k = from; k < y; k++) g[k * w + x] = 255;
      from = y + 1;
    }
  }
}

/** 여백을 따라 가로·세로로 번갈아 잘라 글자 줄 조각을 찾는다 → [{x0,y0,x1,y1}] */
function findSegments(g, w, h) {
  const out = [];
  const runs = (from, to, hasInk, gap) => {
    const rs = [];
    for (let i = from; i < to; i++) {
      if (!hasInk(i)) continue;
      const last = rs[rs.length - 1];
      if (last && i - last[1] < gap) last[1] = i + 1; else rs.push([i, i + 1]);
    }
    return rs;
  };
  const cut = (x0, y0, x1, y1, depth) => {
    const rows = runs(y0, y1, (y) => { for (let x = x0, o = y * w; x < x1; x++) if (g[o + x] < INK) return true; return false; }, 4);
    for (const [ry0, ry1] of rows) {
      const rh = ry1 - ry0;
      if (rh < 5 && depth === 0) continue; // 구분선
      const cols = runs(x0, x1, (x) => { for (let y = ry0; y < ry1; y++) if (g[y * w + x] < INK) return true; return false; }, Math.max(12, rh * 1.2));
      if ((cols.length === 1 && rows.length === 1 && depth > 0) || depth > 5) out.push({ x0: cols[0][0], y0: ry0, x1: cols[0][1], y1: ry1 });
      else for (const [cx0, cx1] of cols) cut(cx0, ry0, cx1, ry1, depth + 1);
    }
  };
  cut(0, 0, w, h, 0);
  return out.filter((s) => s.y1 - s.y0 >= 12 && s.y1 - s.y0 <= 110);
}

/** 조각을 모델 입력(높이 48)으로 */
function toInput(g, w, h, s) {
  const pad = Math.round((s.y1 - s.y0) * 0.22) + 1;
  const x0 = s.x0 - pad, y0 = s.y0 - pad, sw = s.x1 + pad - x0, sh = s.y1 + pad - y0, k = sh / 48;
  const W = Math.max(48, Math.ceil(sw / k / 8) * 8), t = new Float32Array(3 * 48 * W);
  const at = (x, y) => (x < s.x0 - pad || x >= s.x1 + pad || x < 0 || y < 0 || x >= w || y >= h ? 255 : g[y * w + x]);
  for (let y = 0; y < 48; y++) for (let x = 0; x < W; x++) {
    const fx = x0 + (x + 0.5) * k - 0.5, fy = y0 + (y + 0.5) * k - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy;
    const v = (at(ix, iy) * (1 - ax) + at(ix + 1, iy) * ax) * (1 - ay) + (at(ix, iy + 1) * (1 - ax) + at(ix + 1, iy + 1) * ax) * ay;
    t[y * W + x] = v / 127.5 - 1;
  }
  t.copyWithin(48 * W, 0, 48 * W); t.copyWithin(96 * W, 0, 48 * W);
  return { data: t, dims: [1, 3, 48, W], x0, k };
}

/** 줄 안에서 글자가 없는 세로 빈틈 → [{at: 가운데 x, size: 줄 높이 대비 폭}] */
function findGaps(g, w, s) {
  const gaps = [], h = s.y1 - s.y0;
  let last = s.x0;
  for (let x = s.x0; x < s.x1; x++) {
    let ink = false;
    for (let y = s.y0; y < s.y1 && !ink; y++) ink = g[y * w + x] < INK;
    if (!ink) continue;
    if (x - last - 1 >= h * 0.15) gaps.push({ at: (last + x) / 2, size: (x - last - 1) / h });
    last = x;
  }
  return gaps;
}

/** 모델 출력 [1,T,C] → 글자와 위치 */
function decode(out, dims, dict, inp) {
  const [, T, C] = dims, step = inp.dims[3] / T, chars = [];
  let prev = 0;
  for (let t = 0; t < T; t++) {
    let best = 0;
    for (let c = 1, o = t * C; c < C; c++) if (out[o + c] > out[o + best]) best = c;
    if (best && best !== prev) chars.push({ c: dict[best - 1] ?? ' ', x: inp.x0 + (t + 0.5) * step * inp.k });
    prev = best;
  }
  return chars;
}

/** 그림 한 장 → [{y, words:[{text, x0, x1}]}]. run(입력) → {data, dims} */
async function readLines(g, w, h, dict, run, onProgress = () => {}) {
  eraseBars(g, w, h);
  const segs = findSegments(g, w, h), rows = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i], inp = toInput(g, w, h, s), out = await run(inp);
    const all = decode(out.data, out.dims, dict, inp), chars = all.filter((c) => c.c.trim()), gaps = findGaps(g, w, s);
    // 띄어쓰기: 빈틈이 아주 넓거나, 모델도 띄어쓰기로 읽었고 실제 빈틈도 있을 때
    const spaced = (p, q) => {
      const gap = Math.max(0, ...gaps.filter((v) => p.x < v.at && v.at < q.x).map((v) => v.size));
      return gap >= 0.4 || (gap > 0 && all.some((c) => !c.c.trim() && p.x < c.x && c.x < q.x));
    };
    const text = chars.reduce((t, c, j) => t + (j && spaced(chars[j - 1], c) ? ' ' : '') + c.c, '');
    const mid = (s.y0 + s.y1) / 2, word = { text, x0: s.x0, x1: s.x1 };
    const row = rows.find((r) => Math.abs(r.y - mid) < Math.min(r.h, s.y1 - s.y0) * 0.5);
    if (text) { if (row) row.words.push(word); else rows.push({ y: mid, h: s.y1 - s.y0, words: [word] }); }
    onProgress((i + 1) / segs.length);
  }
  for (const r of rows) r.words.sort((a, b) => a.x0 - b.x0);
  return rows;
}
