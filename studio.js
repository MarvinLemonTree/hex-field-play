(() => {
  'use strict';
  const R = window.HexRules, $ = id => document.getElementById(id), qa = sel => document.querySelectorAll(sel);
  const NS = 'http://www.w3.org/2000/svg', reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let game = R.createGame(11, R.BLACK), mode = 'h2m', focusedCell = 0, paintedMove = '', paintedWin = '', demo = false;
  let activeFlight = null, decisionKey = '', toastTimer, adapters = { h2m: null, m2m: null }, boardCache = null, activePaintHover = null, lastAlgoId = '', lastAlgoKey = '', homeRect = null;
  let showHeat = false, showIntent = false, heatAvailable = false, heatCells = [], analysisData = null, hoverAllowed = true, hoveredCell = -1, activeClearHover = null;

  const colZh = c => c === R.BLACK ? '黑' : '白';
  const sa = (e, o) => { for (const [k, v] of Object.entries(o || {})) e.setAttribute(k, String(v)); return e; };
  const mk = (tag, attrs, txt) => { const e = sa(document.createElementNS(NS, tag), attrs); if (txt !== undefined) e.textContent = txt; return e; };
  const layer = (cls, ptr) => mk('g', { ...(cls ? { class: cls } : {}), ...(ptr ? {} : { 'pointer-events': 'none', 'aria-hidden': 'true' }) });
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); for (const k of kids) if (k != null) n.append(k); return n; };
  const setT = m => { for (const [id, v] of Object.entries(m)) $(id).textContent = v; };
  const setH = m => { for (const [id, v] of Object.entries(m)) $(id).hidden = v; };
  const dlJson = (data, name) => { const u = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' })); el('a', { href: u, download: name }).click(); setTimeout(() => URL.revokeObjectURL(u), 1000); };
  const toast = msg => { clearTimeout(toastTimer); $('toast').textContent = msg; $('toast').hidden = false; toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000); };
  const hexPts = (x, y, r, w = Math.sqrt(3) * r) => [[0, -r], [w / 2, -r / 2], [w / 2, r / 2], [0, r], [-w / 2, r / 2], [-w / 2, -r / 2]].map(([dx, dy]) => [x + dx, y + dy]);
  const ptsStr = pts => pts.map(([x, y]) => `${x},${y}`).join(' ');

  const applyStagger = nodes => Array.from(nodes || []).forEach((n, i) => { n.style.setProperty('--i', String(Math.min(i, 12))); n.classList.remove('stagger-item'); void n.offsetWidth; n.classList.add('stagger-item'); });
  let showDetailAnim = null;
  function showScreen(name, { history = true } = {}) {
    if (!['home', 'setup', 'color', 'game'].includes(name)) name = 'home';
    const prev = document.body.dataset.screen, chg = prev !== name;
    const srcRect = chg && prev === 'setup' && name === 'color' && !reduced.matches && !document.hidden ? document.querySelector('.algo-frame')?.getBoundingClientRect() : null;
    if (chg && name !== 'game') activeFlight?.finish();
    document.body.dataset.screen = name; qa('main > [data-screen]').forEach(s => { s.hidden = s.dataset.screen !== name; });
    if (history && chg) window.history.pushState({ hexScreen: name }, '', '#' + name);
    if (chg) {
      window.scrollTo({ top: 0, behavior: 'instant' }); $(name + '-title').focus({ preventScroll: true });
      if (name === 'color') {
        applyStagger(qa('#color-screen .proto > div'));
        if (srcRect?.width > 0) {
          const sc = $('opening-scene'), dr = sc.getBoundingClientRect();
          if (dr.width > 0) {
            showDetailAnim?.cancel();
            showDetailAnim = sc.animate([
              { transformOrigin: 'center', transform: `translate3d(${srcRect.left + srcRect.width / 2 - (dr.left + dr.width / 2)}px,${srcRect.top + srcRect.height / 2 - (dr.top + dr.height / 2)}px,0) scale(${(srcRect.width / dr.width).toFixed(3)},${(srcRect.height / dr.height).toFixed(3)})`, opacity: .45 },
              { transformOrigin: 'center', transform: 'none', opacity: 1 }
            ], { duration: 400, easing: 'cubic-bezier(.22, .85, .25, 1)' });
          }
        }
      } else if (name === 'game') applyStagger(qa('.dsteps li'));
    }
    return name;
  }
  window.history.replaceState({ hexScreen: 'home' }, '', '#home');
  window.addEventListener('popstate', e => { const n = e.state?.hexScreen || 'home'; window.HexE ? window.HexE.navigate(n) : showScreen(n === 'game' ? 'home' : n, { history: false }); });

  function boardMetrics(n) {
    const r = 24, w = Math.sqrt(3) * r, px = 67, py = 40;
    const center = i => ({ x: px + (i % n + Math.floor(i / n) * 0.5) * w, y: py + Math.floor(i / n) * r * 1.5 });
    const hexVerts = i => { const p = center(i); return hexPts(p.x, p.y, r, w); };
    return { radius: r, width: w, boardW: 1.5 * (n - 1) * w + 2 * px, boardH: 1.5 * (n - 1) * r + 2 * py + 18, center, hexVerts, points: i => ptsStr(hexVerts(i)) };
  }
  function appendCoords(svg, n, m) {
    const rows = [], cols = [];
    for (let i = 0; i < n; i++) {
      const rp = m.center(i * n), cp = m.center((n - 1) * n + i);
      rows.push(mk('text', { x: rp.x - m.width * 0.94, y: rp.y + 4, class: 'coord-label', 'text-anchor': 'end' }, i + 1));
      cols.push(mk('text', { x: cp.x, y: cp.y + m.radius + 25, class: 'coord-label', 'text-anchor': 'middle' }, String.fromCharCode(65 + i)));
    }
    svg.append(...rows, ...cols); return { rows, cols };
  }
  function appendSawtoothRails(parent, n, m) {
    const toD = pts => 'M' + pts.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join('L'), north = [], south = [], west = [], east = [];
    for (let i = 0; i < n; i++) {
      const vn = m.hexVerts(i), vs = m.hexVerts((n - 1) * n + i), vw = m.hexVerts(i * n), ve = m.hexVerts(i * n + n - 1);
      if (!i) { north.push(vn[5]); south.push(vs[4]); west.push(vw[5]); }
      north.push(vn[0], vn[1]); south.push(vs[3], vs[2]); west.push(vw[4]); if (i < n - 1) west.push(vw[3]); east.push(ve[1], ve[2]);
    }
    const g = mk('g', { 'aria-hidden': 'true' }), wd = toD(west), ed = toD(east);
    g.append(mk('path', { class: 'goal-edge white-edge-outer', d: `${wd}${ed}` }), mk('path', { class: 'goal-edge white-edge-inner', d: `${wd}${ed}` }), mk('path', { class: 'goal-edge', d: `${toD(north)}${toD(south)}` }));
    for (const [cx, cy] of [north[0], north.at(-1), south[0], south.at(-1)]) g.append(mk('circle', { cx, cy, r: 2.8, class: 'corner-dot' }));
    parent.append(g);
  }
  function smoothPath(pts) {
    const d = [`M${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)}`];
    let len = 12;
    for (let k = 0; k < pts.length - 1; k++) len += Math.hypot(pts[k + 1].x - pts[k].x, pts[k + 1].y - pts[k].y);
    for (let k = 1; k < pts.length - 1; k++) {
      const a = pts[k - 1], b = pts[k], c = pts[k + 1], d1 = Math.hypot(b.x - a.x, b.y - a.y) || 1, d2 = Math.hypot(c.x - b.x, c.y - b.y) || 1, rc = Math.min(11, d1 * 0.35, d2 * 0.35);
      d.push(`L${(b.x - ((b.x - a.x) / d1) * rc).toFixed(2)},${(b.y - ((b.y - a.y) / d1) * rc).toFixed(2)}Q${b.x.toFixed(2)},${b.y.toFixed(2)} ${(b.x + ((c.x - b.x) / d2) * rc).toFixed(2)},${(b.y + ((c.y - b.y) / d2) * rc).toFixed(2)}`);
    }
    d.push(`L${pts.at(-1).x.toFixed(2)},${pts.at(-1).y.toFixed(2)}`);
    return { d: d.join(' '), len: Math.ceil(len) };
  }
  function previewOpening(n = 11, color = R.BLACK) {
    const svg = $('opening-board');
    if (svg.dataset.size !== String(n)) {
      const m = boardMetrics(n); svg.replaceChildren(); svg.dataset.size = n; svg.setAttribute('viewBox', `0 0 ${m.boardW} ${m.boardH}`);
      appendSawtoothRails(svg, n, m);
      for (let i = 0; i < n * n; i++) svg.append(mk('polygon', { points: m.points(i), class: 'hex' }));
      appendCoords(svg, n, m);
    }
    const w = color === R.WHITE;
    $('opening-scene')?.setAttribute('data-opening', w ? 'white' : 'black'); $('opening-token').className = w ? 'white-stone' : 'black-stone';
    setT({ 'opening-side': w ? 'WHITE / 后手' : 'BLACK / 先手', 'opening-axis': w ? '目标轴向 · 左右连通 (W ↔ E)' : '目标轴向 · 上下连通 (N ↔ S)' });
  }
  function captureOpening() {
    if (reduced.matches || document.body.dataset.screen !== 'color' || document.hidden) return null;
    const svg = $('opening-board'), vp = $('opening-viewport').getBoundingClientRect(), tok = $('opening-token'), r = tok.getBoundingClientRect(), vb = svg.viewBox.baseVal;
    return { svg: svg.cloneNode(true), width: vb.width, height: vb.height, x: vp.x + vp.width / 2, y: vp.y + vp.height / 2, scale: Math.min(svg.clientWidth / vb.width, svg.clientHeight / vb.height) * 0.84, token: { x: r.x + r.width / 2, y: r.y + r.height / 2, scale: tok.offsetWidth / 84, white: tok.classList.contains('white-stone') } };
  }
  async function enterMatch(origin) {
    activeFlight?.finish();
    if (!origin || reduced.matches || document.hidden) { showScreen('game'); return; }
    const ov = el('div', { id: 'opening-flight' }); ov.setAttribute('aria-hidden', 'true');
    const copy = origin.svg; copy.removeAttribute('id'); sa(copy, { class: 'flight-board' }); copy.style.width = origin.width + 'px'; copy.style.height = origin.height + 'px';
    ov.append(copy, el('span', { className: 'flight-stone ' + (origin.token.white ? 'white-stone' : 'black-stone') }));
    document.body.append(ov); document.body.classList.add('is-opening-transition'); showScreen('game'); $('game-screen').dataset.entering = 'true';
    const box = $('board').getBoundingClientRect(), vb = $('board').viewBox.baseVal, av = $('player-p1').querySelector('.player-piece').getBoundingClientRect();
    const bTf = (x, y, s, rx, rz) => `translate3d(${x - origin.width / 2}px,${y - origin.height / 2}px,0) perspective(1100px) rotateX(${rx}deg) rotateZ(${rz}deg) scale(${s})`;
    const tTf = (x, y, s, rx) => `translate3d(${x - 42}px,${y - 42}px,0) rotateX(${rx}deg) scale(${s})`;
    const anims = []; let done = false;
    const finish = () => {
      if (done) return; done = true; anims.forEach(a => a.cancel()); ov.remove();
      document.body.classList.remove('is-opening-transition'); delete $('game-screen').dataset.entering;
      window.removeEventListener('resize', finish); document.removeEventListener('visibilitychange', hidden); reduced.removeEventListener('change', finish);
      if (activeFlight?.finish === finish) activeFlight = null;
    };
    const hidden = () => { if (document.hidden) finish(); };
    activeFlight = { finish }; window.addEventListener('resize', finish); document.addEventListener('visibilitychange', hidden); reduced.addEventListener('change', finish);
    try {
      anims.push(copy.animate([{ transform: bTf(origin.x, origin.y, origin.scale, 42, -18) }, { transform: bTf(box.x + box.width / 2, box.y + box.height / 2, Math.min(box.width / vb.width, box.height / vb.height), 0, 0) }], { duration: 1150, easing: 'cubic-bezier(.22,.8,.25,1)', fill: 'both' }));
      anims.push(ov.lastChild.animate([{ transform: tTf(origin.token.x, origin.token.y, origin.token.scale, 24) }, { transform: tTf(av.x + av.width / 2, av.y + av.height / 2, av.width / 84, 0) }], { duration: 980, delay: 90, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'both' }));
      await Promise.all(anims.map(a => a.finished.catch(() => {})));
    } finally { finish(); }
  }

  function newGame(n = game.state.n, color = game.state.initial_colors.P1) {
    game = R.createGame(n, color); demo = false; focusedCell = 0; paintedMove = ''; hoveredCell = -1; heatCells = []; heatAvailable = false; analysisData = null;
    render(); setDecision(); updateLayerBadge(); updateLayerTab();
  }
  function loadState(state) {
    const focused = document.activeElement?.dataset?.index; game = R.createGame(state.n, state.initial_colors.P1); game.state.pie_rule = state.pie_rule;
    for (const a of state.history) if (!(a.type === 'swap' ? game.doSwap() : game.play(a.idx))) throw new Error('后端棋谱与浏览器规则不一致');
    game.state.version = state.version; demo = false; hoveredCell = -1; render();
    if (focused !== undefined) $('board').querySelector(`[data-index="${focused}"]`)?.focus({ preventScroll: true });
  }
  function play(idx) {
    if (window.HexE) return false; if (demo) { toast('示例棋局仅供浏览。'); return false; } if (mode !== 'pvp' && game.state.turn !== 'P1') return false;
    const ok = game.play(idx); if (ok) { hoveredCell = -1; render(); } return ok;
  }
  function updateLayerBadge() {
    const badge = $('board-overlay-badge'); if (!badge) return;
    const parts = [...(showHeat && heatAvailable && heatCells.length ? [demo ? '示例热区 · 非实时搜索' : '热力图 · 搜索访问占比'] : []), ...(showIntent ? ['连接意图 · 局部启发式（非证明）'] : [])];
    badge.hidden = !parts.length; badge.textContent = parts.join(' ｜ ');
    if ($('heat-toggle')) { $('heat-toggle').disabled = !heatAvailable; $('heat-toggle').setAttribute('aria-pressed', String(showHeat && heatAvailable)); }
    $('intent-toggle')?.setAttribute('aria-pressed', String(showIntent));
  }
  function updateLayerTab(extra = {}) {
    if ($('layer-heat-summary')) {
      const hasH = heatAvailable && heatCells.length, top = hasH ? [...heatCells].sort((a, b) => b.visits - a.visits)[0] : null;
      const tot = hasH ? heatCells.reduce((a, c) => a + c.visits, 0) : 0, share = top && tot > 0 ? Math.round((top.visits / tot) * 100) : 0;
      setT({ 'layer-heat-summary': !hasH ? '暂无访问分布' : demo ? '示例分布（4 个样例点）' : `已探索 ${heatCells.length} 个落点 · 首选占 ${share}%`, 'layer-heat-detail': !hasH ? (extra.heatNote || '当前模型未产生根动作访问分布（如 B 包经典搜索或尚无机器人落子）。') : demo ? 'UI 示例热区数据，不对应真实搜索统计。' : `最多访问 ${top.label || '—'}（${top.visits} 次，模拟收益 ${(top.win_rate * 100).toFixed(1)}%）。` });
    }
    if ($('layer-intent-summary')) {
      const bb = analysisData?.black?.bridges || [], wb = analysisData?.white?.bridges || [], atk = [...bb, ...wb].filter(b => b.condition === 'ONE_CARRIER_ATTACKED' && Number.isInteger(b.repair_cell));
      setT(!showIntent || !analysisData ? {
        'layer-intent-summary': !showIntent ? '图层未开启' : demo ? '示例模式不调用实时分析' : '正在计算连通意图…',
        'layer-intent-detail': !showIntent ? '开启棋盘右上角「连接意图」后展示双方最短连通链、虚拟连接桥与受攻修复点。' : demo ? '进入真实对局后可实时计算黑/白双方局部连接桥。' : '只读调用 hex.connection_analysis。'
      } : { 'layer-intent-summary': analysisData.error ? '连通意图暂不可用' : `黑桥 ${bb.length} 座 · 白桥 ${wb.length} 座` + (atk.length ? ` · ${atk.length} 处受攻` : ''), 'layer-intent-detail': analysisData.error ? analysisData.error : `启发式最短链：黑 ${analysisData.black?.connection?.path?.length || '—'} 格 / 白 ${analysisData.white?.connection?.path?.length || '—'} 格` + (atk.length ? `；需关注修复点 ${atk.map(b => R.labelOf(analysisData.n, b.repair_cell)).join('、')}` : '；局部启发式仅供参考，非数学胜负证明。') });
    }
    if ($('layer-f4-card')) { $('layer-f4-card').hidden = !extra.f4Title; if (extra.f4Title) setT({ 'layer-f4-summary': extra.f4Title, 'layer-f4-detail': extra.f4Detail || '' }); }
  }

  function ensureBoard(n) {
    if (boardCache?.n === n) return boardCache;
    const m = boardMetrics(n), svg = $('board'), r = m.radius;
    sa(svg, { viewBox: `0 0 ${m.boardW} ${m.boardH}`, 'aria-label': `${n} 乘 ${n} 六角棋棋盘。方向键移动，回车落子。` });
    svg.replaceChildren();
    const defs = mk('defs');
    for (const [id, c1, c2, cls] of [['black-glaze', '#3e4042', '#0d0d0e', 'black'], ['white-glaze', '#fff', '#dcdcd8', 'white']]) {
      const gr = mk('radialGradient', { id, cx: '32%', cy: '26%', r: '74%' }), tpl = mk('g', { id: id[0] === 'b' ? 's1' : 's2' });
      gr.append(mk('stop', { offset: '0%', 'stop-color': c1 }), mk('stop', { offset: '100%', 'stop-color': c2 }));
      tpl.append(mk('ellipse', { cx: 0, cy: 2.2, rx: r * 0.75, ry: r * 0.71, class: 'stone-shadow' }), mk('circle', { cx: 0, cy: 0, r: r * 0.75, class: 'stone-disc stone-' + cls }), mk('ellipse', { cx: -r * 0.22, cy: -r * 0.24, rx: r * 0.22, ry: r * 0.11, transform: `rotate(-30 ${-r * 0.22} ${-r * 0.24})`, class: 'stone-specular' }));
      defs.append(gr, tpl);
    }
    svg.append(defs); appendSawtoothRails(svg, n, m);
    const cells = layer(), heatL = layer('heat-layer'), intentL = layer('intent-layer'), stonesL = layer(), winL = layer(), coordsL = layer(), hoverL = layer('hover-preview'), fades = layer('hover-fades');
    const ghostHex = mk('polygon', { class: 'ghost-hex', visibility: 'hidden' }), ghostStone = mk('circle', { r: r * 0.72, class: 'ghost-stone ghost-black', visibility: 'hidden' });
    hoverL.append(fades, ghostHex, ghostStone);
    const targets = layer('board-targets', 1), cursor = layer('cell-cursor'), rim = mk('polygon', { class: 'cursor-rim' }), line = mk('polygon', { class: 'cursor-line' });
    cursor.append(rim, line);
    const tiles = [], hits = [], labels = new Array(n * n).fill('');
    for (let idx = 0; idx < n * n; idx++) {
      const pts = m.points(idx), tile = mk('polygon', { points: pts, class: 'hex' }), hit = mk('polygon', { points: pts, class: 'hit', role: 'button', tabindex: idx === focusedCell ? '0' : '-1', 'aria-label': `${R.labelOf(n, idx)}，空格`, 'data-index': idx });
      tiles.push(tile); hits.push(hit); cells.append(tile); targets.append(hit);
    }
    svg.append(cells, heatL, intentL, stonesL, winL, coordsL, hoverL, targets, cursor);
    const { rows: rowC, cols: colC } = appendCoords(coordsL, n, m);
    let lastShown = -1, lastCol = R.BLACK;
    const canHover = () => !game.state.over && (window.HexE ? hoverAllowed : (!demo && (mode === 'pvp' || game.state.turn === 'P1')));
    const paintHover = (idx, noFade = false) => {
      const st = game.state;
      if (!noFade && lastShown >= 0 && lastShown !== idx && !reduced.matches && !st.board[lastShown] && fades.childElementCount < 3) {
        const fp = m.center(lastShown), fg = mk('g', { class: 'ghost-fade-out' });
        fg.append(mk('polygon', { points: m.points(lastShown), class: 'ghost-hex-fade' }), mk('circle', { cx: fp.x, cy: fp.y, r: r * 0.72, class: lastCol === R.WHITE ? 'ghost-white' : 'ghost-black' }));
        fg.addEventListener('animationend', () => fg.remove(), { once: true }); fades.append(fg); setTimeout(() => fg.remove(), 360);
      }
      if (idx < 0 || !canHover() || st.board[idx]) {
        sa(ghostHex, { visibility: 'hidden' }); sa(ghostStone, { visibility: 'hidden' }); lastShown = -1;
        rowC.forEach(x => x.classList.remove('active')); colC.forEach(x => x.classList.remove('active')); return;
      }
      const p = m.center(idx), rw = Math.floor(idx / n), cl = idx % n;
      sa(ghostHex, { points: m.points(idx), visibility: 'visible' });
      sa(ghostStone, { cx: p.x, cy: p.y, class: 'ghost-stone ' + (st.colors[st.turn] === R.WHITE ? 'ghost-white' : 'ghost-black'), visibility: 'visible' });
      lastShown = idx; lastCol = st.colors[st.turn];
      rowC.forEach((x, i) => x.classList.toggle('active', i === rw)); colC.forEach((x, i) => x.classList.toggle('active', i === cl));
    };
    activePaintHover = paintHover; activeClearHover = () => { if (hoveredCell >= 0) { hoveredCell = -1; paintHover(-1); } };
    targets.addEventListener('click', e => { const c = e.target.closest('[data-index]'); if (c) play(Number(c.dataset.index)); });
    targets.addEventListener('keydown', e => {
      const c = e.target.closest('[data-index]'); if (!c) return;
      const idx = Number(c.dataset.index), rw = Math.floor(idx / n), cl = idx % n;
      const mv = { ArrowRight: rw * n + Math.min(n - 1, cl + 1), ArrowLeft: rw * n + Math.max(0, cl - 1), ArrowDown: Math.min(n - 1, rw + 1) * n + cl, ArrowUp: Math.max(0, rw - 1) * n + cl };
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (play(idx)) hits[idx]?.focus(); return; }
      if (e.key in mv) { e.preventDefault(); hits[mv[e.key]]?.focus(); }
    });
    targets.addEventListener('pointerover', e => { const c = e.target.closest('[data-index]'); if (!c) return; const idx = Number(c.dataset.index); if (hoveredCell !== idx || (canHover() && !game.state.board[idx] && ghostStone.getAttribute('visibility') !== 'visible')) { hoveredCell = idx; paintHover(idx); } });
    targets.addEventListener('pointerleave', () => { hoveredCell = -1; paintHover(-1); });
    targets.addEventListener('focusin', e => {
      const c = e.target, pts = c.getAttribute('points'); targets.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
      c.setAttribute('tabindex', '0'); focusedCell = Number(c.dataset.index); sa(rim, { points: pts }); sa(line, { points: pts });
    });
    paintedMove = ''; paintedWin = '';
    return (boardCache = { n, m, svg, r, tiles, hits, labels, heatL, intentL, stonesL, winL, paintedHeat: '', paintedIntentOn: false, paintedIntentRef: null });
  }

  function renderBoard() {
    const s = game.state, n = s.n, b = ensureBoard(n), m = b.m, r = b.r, hasWin = s.winPath?.length >= 2, winSet = hasWin ? new Set(s.winPath) : null;
    const heatKey = showHeat && heatAvailable && heatCells.length ? `${s.history.length}|${heatCells.map(h => `${h.idx}:${h.visits}`).join(',')}` : 'off';
    if (heatKey !== b.paintedHeat) {
      b.paintedHeat = heatKey; b.heatL.replaceChildren();
      const heatMap = new Map(); let maxV = 0;
      if (heatKey !== 'off') for (const h of heatCells) if (Number.isInteger(h.idx) && h.idx >= 0 && h.idx < n * n && h.visits > 0) { heatMap.set(h.idx, h); maxV = Math.max(maxV, h.visits); }
      for (let idx = 0; idx < n * n; idx++) {
        const heat = heatMap.get(idx);
        b.tiles[idx].style.fill = heat && maxV > 0 && !s.board[idx] ? `rgba(217,35,26,${Math.min(0.28, 0.04 + 0.24 * Math.sqrt(heat.visits / maxV)).toFixed(3)})` : '';
      }
      if (maxV > 0) heatMap.forEach((h, idx) => {
        if (s.board[idx]) return;
        const p = m.center(idx), ratio = Math.sqrt(h.visits / maxV), hr = Math.max(3, r * 0.56 * ratio);
        b.heatL.append(mk('circle', { cx: p.x, cy: p.y, r: hr, class: 'heat-ring' }));
        if (ratio > 0.65) b.heatL.append(mk('circle', { cx: p.x, cy: p.y, r: hr * 0.68, class: 'heat-core' }));
      });
    }
    const intentRef = showIntent && analysisData?.n === n ? analysisData : null;
    if (showIntent !== b.paintedIntentOn || intentRef !== b.paintedIntentRef) {
      b.paintedIntentOn = showIntent; b.paintedIntentRef = intentRef; b.intentL.replaceChildren();
      if (intentRef) {
        for (const [path, cls] of [[intentRef.black?.connection?.path, 'intent-path-black'], [intentRef.white?.connection?.path, 'intent-path-white']]) {
          if (path?.length >= 2) b.intentL.append(mk('polyline', { points: path.map(i => { const p = m.center(i); return `${p.x},${p.y}`; }).join(' '), class: cls }));
        }
        for (const br of [...(intentRef.black?.bridges || []), ...(intentRef.white?.bridges || [])]) {
          if (br.condition !== 'TWO_EMPTY_CARRIERS' && br.condition !== 'ONE_CARRIER_ATTACKED') continue;
          const p1 = m.center(br.endpoints[0]), p2 = m.center(br.endpoints[1]), atk = br.condition === 'ONE_CARRIER_ATTACKED';
          b.intentL.append(mk('line', { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, class: 'bridge-link' + (atk ? ' attacked' : '') }));
          if (atk && Number.isInteger(br.repair_cell)) {
            const rp = m.center(br.repair_cell);
            b.intentL.append(mk('circle', { cx: rp.x, cy: rp.y, r: r * 0.46, class: 'bridge-repair' }), mk('path', { class: 'bridge-repair-cross', d: `M${rp.x - 4.5} ${rp.y}H${rp.x + 4.5}M${rp.x} ${rp.y - 4.5}V${rp.y + 4.5}` }));
          } else for (const cIdx of br.carriers || []) if (!s.board[cIdx]) { const cp = m.center(cIdx); b.intentL.append(mk('polygon', { points: `${cp.x},${cp.y - 4} ${cp.x + 4},${cp.y} ${cp.x},${cp.y + 4} ${cp.x - 4},${cp.y}`, class: 'bridge-carrier' })); }
        }
      }
    }
    const moveKey = `${n}:${s.history.length}:${s.moves.at(-1)?.idx}:${s.version}:${hasWin ? 1 : 0}`;
    if (moveKey !== paintedMove) {
      paintedMove = moveKey; b.svg.classList.toggle('has-winner', hasWin);
      const frag = document.createDocumentFragment(), lastIdx = s.moves.at(-1)?.idx;
      for (let idx = 0; idx < n * n; idx++) {
        const col = s.board[idx], lbl = `${R.labelOf(n, idx)}，${col ? colZh(col) + '棋' : '空格'}`;
        if (lbl !== b.labels[idx]) { b.labels[idx] = lbl; b.hits[idx].setAttribute('aria-label', lbl); }
        if (!col) continue;
        const p = m.center(idx), u = mk('use', { href: '#s' + col, x: p.x, y: p.y, class: 'stone-use' + (winSet?.has(idx) ? ' is-win-stone' : '') });
        if (idx === lastIdx) { const g = mk('g', { class: 'stone-arrive' }); g.append(u); frag.append(g); } else frag.append(u);
      }
      if (!hasWin && s.moves.length) { const p = m.center(lastIdx); frag.append(mk('circle', { cx: p.x, cy: p.y, r: r * 0.9, class: 'last-ring' })); }
      b.stonesL.replaceChildren(frag);
    }
    const winKey = hasWin ? `${n}:${s.version}:${s.winPath.join(',')}` : '';
    if (winKey !== paintedWin) {
      paintedWin = winKey; b.winL.replaceChildren();
      if (hasWin) {
        const pts = s.winPath.map(i => m.center(i)), { d, len } = smoothPath(pts), raw = Math.max(80, len - 12), gg = Math.ceil(raw + 100);
        const style = `--win-len:${len};--wf-gg:${gg};--wf-cg:${gg + 30};--wf-g1:${-Math.ceil(raw + 24)};--wf-c1:${-Math.ceil(raw + 39)};--wf-delay:.76s`;
        b.winL.append(mk('path', { d, class: 'win-line-halo is-drawing', style }), mk('path', { d, class: 'win-line is-drawing', style }), mk('path', { d, class: 'win-line-spec is-drawing', style }), mk('path', { d, class: 'win-line-flow-glow', style }), mk('path', { d, class: 'win-line-flow', style }));
        pts.forEach((pt, i) => b.winL.append(mk('circle', { cx: pt.x.toFixed(2), cy: pt.y.toFixed(2), r: (r * 0.86).toFixed(2), class: 'win-node is-drawing', style: `--i:${i}` })));
      }
    }
    if (hoveredCell >= 0) activePaintHover?.(hoveredCell, true);
  }
  $('board').addEventListener('pointerleave', () => activeClearHover?.());

  function renderPanel() {
    const s = game.state; $('config-label').textContent = `${s.n} × ${s.n}`; $('position-label').replaceChildren(el('i'), document.createTextNode(demo ? '示例局面' : s.over ? '已结束' : '对局中'));
    for (const p of ['P1', 'P2']) { const id = p.toLowerCase(), col = s.colors[p]; $(id + '-detail').textContent = `${colZh(col)}棋 · ${col === R.BLACK ? '连上下' : '连左右'}`; $('player-' + id).querySelector('.player-piece').className = 'player-piece ' + (col === R.BLACK ? 'black-piece' : 'white-piece'); $(id + '-turn').hidden = s.turn !== p || s.over || demo; }
    setH({ swap: !s.swap_available || demo || mode === 'm2m' }); $('undo').disabled = !s.history.length || demo; $('export-record').disabled = demo; $('swap').disabled = !s.swap_available;
    if (!window.HexE) { setH({ 'play-demo': true, 'e-step': true }); $('game-notice').textContent = demo ? '示例棋局 · 非实时决策' : s.over ? `${colZh(s.winner)}棋获胜` : `轮到${colZh(s.colors[s.turn])}棋落子`; }
    updateLayerBadge(); const strip = $('move-strip'), full = $('full-history'); strip.replaceChildren(); full.replaceChildren();
    if (!s.history.length) { strip.append(el('span', { className: 'note', textContent: '尚无落子' })); full.append(el('li', { textContent: '暂无行动' })); }
    s.history.slice(-6).forEach((h, i, all) => strip.append(el('div', { className: 'chip' + (i === all.length - 1 ? ' latest' : '') }, el('small', { textContent: s.history.length - all.length + i + 1 }), el('span', { className: 'mini-piece' + (h.color === R.WHITE ? ' white' : '') }), el('span', { textContent: h.type === 'swap' ? '交换' : R.labelOf(s.n, h.idx) }))));
    applyStagger(strip.querySelectorAll('.chip'));
    $('move-count').textContent = `${s.history.length} 手`; s.history.forEach(h => full.append(el('li', { textContent: h.type === 'swap' ? `${h.player} 交换棋色` : `${h.player} · ${colZh(h.color)} · ${R.labelOf(s.n, h.idx)}` })));
  }

  function setDecision({ phase = 'idle', engine = '等待机器人', count = null, metric = '模拟次数', action = '—', status = '尚未开始', note = '机器人落子后显示本手结果', key = '', searchLabel = null, searchDetail = null } = {}) {
    $('inside').dataset.phase = phase;
    setT({
      'data-source': engine, 'decision-status': status, 'metric-label': metric, 'metric-nodes': Number.isFinite(count) ? count.toLocaleString('en-US') : '—',
      'best-move': action, 'decision-note': note, 'step-search-title': searchLabel || (metric === '搜索节点' ? '评估搜索' : '模拟搜索'),
      'step-read-detail': phase === 'idle' ? '确认当前棋盘' : '已确认当前棋盘', 'step-search-detail': searchDetail || (phase === 'done' ? '本手搜索完成' : phase === 'search' ? '正在比较候选落点' : '比较可行落点'),
      'step-place-detail': phase === 'done' ? action === '交换棋色' ? '已交换双方执色' : `已落子 ${action}` : '等待落子'
    });
    const idx = phase === 'done' ? 3 : ['read', 'search', 'place'].indexOf(phase);
    qa('[data-decision-step]').forEach((st, i) => { st.classList.toggle('done', i < idx); st.classList.toggle('active', i === idx); i === idx ? st.setAttribute('aria-current', 'step') : st.removeAttribute('aria-current'); });
    if (phase === 'done' && key !== decisionKey && !reduced.matches) {
      $('metric-nodes').animate([{ opacity: .45, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'ease-out' });
      $('best-move').animate([{ opacity: .45 }, { opacity: 1 }], { duration: 280 });
    }
    decisionKey = key;
  }

  const render = () => { renderBoard(); renderPanel(); };
  function loadDemo() {
    newGame(11, 1); ['F6', 'F5', 'E6', 'G5', 'E7', 'G6', 'D7', 'H5', 'D8', 'H6', 'F7', 'G7'].forEach(l => game.play(R.labelToIndex(11, l)));
    demo = true; mode = 'h2m'; heatAvailable = true;
    heatCells = [['E5', 420, 0.786], ['D6', 290, 0.724], ['F8', 210, 0.681], ['G4', 150, 0.642]].map(([label, visits, win_rate]) => ({ idx: R.labelToIndex(11, label), visits, win_rate, label }));
    render(); setT({ 'p1-name': '黑方', 'p2-name': '白方', 'game-title': '看一局，认识 Hex。', 'match-kind': 'DEMO MATCH' });
    setDecision({ phase: 'done', engine: 'UI 示例', count: 12480, action: 'G7', status: '示例', note: '模拟次数为演示样例，非实时搜索', key: 'demo' });
    updateLayerBadge(); updateLayerTab(); showScreen('game');
  }

  const ALGOS = {
    uct: {
      num: '01', kicker: 'ALGORITHM 01 · UCT', badge: '主线引擎 · ELO 1000–3601', title: '蒙特卡洛树搜索与 UCB1',
      copy: '基于 6,200 局 B/C 对照实验确立 L1–L5 限时梯度；每次迭代执行选择、扩展、快速模拟与回传，以 UCB1 上界在利用与探索之间动态平衡。',
      detailNote: '建议说明：Hex 首局前 4 手可配合「连接意图」检查潜在双连接桥；L3（0.1 秒）及以上即可稳定识别大多数短线防守点。',
      code: `while time_left() > 0:\n  node = root\n  while node.fully_expanded() and not terminal(node):\n    node = max(node.children, key=lambda c: c.q / c.n + C * sqrt(log(node.n) / c.n))\n  if node.has_untried(): node = expand_random(node)\n  z = fast_random_playout(node.state)\n  while node: node.n += 1; node.q += z; node = node.parent\nreturn argmax(root.children, key=lambda c: c.n).action`,
      impl: [['源码模块', 'hex/mcts.py (UCTConfig)'], ['产品五档', '0.001 / 0.01 / 0.1 / 0.3 / 12s'], ['决策统计', '真实根访问占比 -> 热力图']],
      bench: [['联赛规模', 'B/C 11×11 对照共 6,200 局'], ['主线峰值', 'L5 (12s) Elo 3,601 · 3480–3706'], ['L4 vs 基线', 'L4 (0.3s) Elo 3,187 领跑经典算法']],
      curve: { label: 'UCT 实测强度 · ELO (BC 6,200局)', unit: 'ELO', points: [{ tag: 'L1', val: '1,000', num: 1000, note: 'L1 · 0.001s · 锚点基准 (1,400局)' }, { tag: 'L2', val: '1,894', num: 1894, note: 'L2 · 0.01s · 95% CI 1832–1937' }, { tag: 'L3', val: '2,869', num: 2869, note: 'L3 · 0.1s · 95% CI 2774–2949' }, { tag: 'L4', val: '3,187', num: 3187, note: 'L4 · 0.3s · 95% CI 3079–3273' }, { tag: 'L5', val: '3,601', num: 3601, note: 'L5 · 12.0s · 95% CI 3480–3706' }] },
      steps: [['01 选择与扩展', '沿高 UCB1 节点下行，抵达叶节点后扩展新分支。'], ['02 快速模拟评估', '由扩展局面模拟推演至终局，统计胜率收益 Q/N。'], ['03 反向回传收敛', '沿搜索路径向上更新访问次数与均值，收敛主变。']],
      facts: [['核心机制', '选择 · 扩展 · 模拟 · 回传'], ['探索公式', 'Q/N + c·√(ln Np / N)'], ['实时梯度', 'L1–L5 · Elo 1000–3601']],
      draw: (b = 'L3') => {
        const ai = Math.max(0, ['L1', 'L2', 'L3', 'L4', 'L5'].indexOf(b)), exW = [38, 62, 86, 108, 128][ai], exP = [104, 88, 72, 58, 44][ai];
        return `<g fill="none"><path d="M210 58 110 124M210 58l120 66M330 124l-20 82M330 124l38 82" stroke="#767676" stroke-width="1.6"/><path d="M110 124 72 206M110 124l32 82M248 206v52" stroke="#b8b8b3" stroke-width="1.5" stroke-dasharray="4 4"/><path d="M210 58v66l38 82" stroke="#0b0b0b" stroke-width="2.6"/><path d="M264 206C296 156 286 96 232 60" stroke="#d9231a" stroke-width="1.9" stroke-dasharray="4 3"/><path d="M239 56l-9 3 4 9" stroke="#d9231a" stroke-width="1.9"/><circle cx="210" cy="58" r="15" stroke="#0b0b0b38"/><line x1="406" y1="26" x2="406" y2="294" stroke="#d4d4d0"/></g><g font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#555"><text x="34" y="36">① SELECT</text><text x="150" y="36">② EXPAND</text><text x="275" y="36">③ ROLLOUT</text><text x="282" y="136" fill="#d9231a" paint-order="stroke" stroke="#fff" stroke-width="4">④ BACKPROP +1</text></g><g fill="#0b0b0b"><circle cx="210" cy="58" r="8.5"/><circle cx="210" cy="124" r="7.5"/></g><g fill="#fff" stroke="#0b0b0b" stroke-width="1.6"><circle cx="110" cy="124" r="7"/><circle cx="330" cy="124" r="7"/><circle cx="310" cy="206" r="5.5"/><circle cx="368" cy="206" r="5.5"/></g><g fill="#c8c8c4"><circle cx="72" cy="206" r="4.5"/><circle cx="142" cy="206" r="4.5"/></g><circle cx="248" cy="206" r="12" fill="#d9231a1a" stroke="#d9231a" stroke-width="1.8"/><circle cx="248" cy="206" r="5.5" fill="#d9231a"/><rect x="220" y="256" width="56" height="18" fill="#d9231a"/><text x="248" y="268.5" font-family="SFMono-Regular,Consolas,monospace" font-size="9" font-weight="700" fill="#fff" text-anchor="middle">SIMULATE</text><text x="34" y="294" font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" fill="#0b0b0b">UCB1 = Q/N + c·√(ln Np / N)</text><text x="426" y="36" font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" fill="#0b0b0b">UCB1 BALANCE · ${b}</text><rect x="430" y="62" width="212" height="196" fill="#fafaf8" stroke="#d4d4d0"/><text x="444" y="88" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#0b0b0b">EXPLOIT Q / N（胜率利用）</text><rect x="444" y="98" width="184" height="16" fill="#e6e6e2"/><rect x="444" y="98" width="${exW}" height="16" fill="#0b0b0b"/><text x="444" y="146" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#d9231a">EXPLORE c·√(ln Np / N)</text><rect x="444" y="156" width="184" height="16" fill="#e6e6e2"/><rect x="444" y="156" width="${exP}" height="16" fill="#d9231a"/><text x="444" y="206" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#555">访问 N ↑ ⇒ 探索项趋于 0</text><text x="444" y="226" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#0b0b0b">当前选择档位：${b}</text><text x="538" y="294" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#555" text-anchor="middle">SELECTION BY UPPER CONFIDENCE</text>`;
      }
    },
    'minimax-basic': {
      num: '02', kicker: 'BASELINE 02 · MINIMAX', badge: '传统基线 · 无剪枝', title: '极小极大博弈树穷举',
      copy: '固定深度下的完整交替推演：己方节点（MAX）择优取最大估值，对手节点（MIN）按最坏情形取最小估值，完整遍历全部叶节点后回传决策。',
      detailNote: '基线特征：不带 α-β 剪枝与置换表，适于作为课堂对照组观察指数分支增长，节点计数严格来自后端实测。',
      code: `def minimax(state, depth, maximizing):\n  if depth == 0 or state.over:\n    return heuristic_eval(state)\n  best = -INF if maximizing else +INF\n  for mv in state.legal_moves():\n    v = minimax(apply(state, mv), depth - 1, not maximizing)\n    best = max(best, v) if maximizing else min(best, v)\n  return best`,
      impl: [['源码模块', 'hex/minimax.py (SearchConfig)'], ['剪枝机制', '无 α-β 剪枝 · 全树遍历'], ['估值方式', '双距连通差值启发式']],
      bench: [['0.3s 基准', 'Elo 2,906 · 95% CI 2808–2993'], ['对比局数', 'B/C 11×11 联赛 1,000 局'], ['时间复杂度', 'O(b^d) · 随深度呈指数放大']],
      curve: { label: 'MINIMAX 分支规模 · O(b^d)', unit: 'NODES', points: [{ tag: 'd1', val: '121', num: 121, note: '深度 1 · 11×11 首层全部空位' }, { tag: 'd2', val: '1,450', num: 1450, note: '深度 2 · 无剪枝双向扩展' }, { tag: 'd3', val: '18,600', num: 18600, note: '深度 3 · 全树规模呈指数陡增' }, { tag: 'd4', val: '240,000', num: 240000, note: '深度 4 · 高开销穷举对比基线' }] },
      steps: [['01 MAX 择优推进', '假设己方总是选取后续连通净优势最大的分支。'], ['02 MIN 最坏应对', '假设对手总是选取令我方局面估值最低的应手。'], ['03 全树穷举回传', '完整遍历全部 b^d 叶节点，零剪枝但结果严格准确。']],
      facts: [['搜索范式', '深度优先极小极大'], ['剪枝策略', '无剪枝 · 全树展开'], ['局面估值', '双距启发式连通差值']],
      draw: () => `<g fill="none"><path d="M40 56H386M40 130H386M40 212H386" stroke="#ecece8" stroke-dasharray="3 3"/><path d="M214 56 95 130l-35 82M95 130l35 82M214 56l131 74-30 82M345 130l30 82M214 130l-29 82" stroke="#767676" stroke-width="1.6"/><path d="M214 56v74l41 82" stroke="#d9231a" stroke-width="2.6"/><line x1="406" y1="26" x2="406" y2="294" stroke="#d4d4d0"/><path d="M432 244H646M432 70V244" stroke="#0b0b0b" stroke-width="1.3"/><path d="M436 238Q540 226 638 78" stroke="#d9231a" stroke-width="2.5"/></g><g font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#767676"><text x="34" y="52">MAX ▲</text><text x="34" y="126">MIN ▼</text><text x="34" y="208">LEAF</text></g><rect x="205" y="47" width="18" height="18" fill="#0b0b0b"/><text x="232" y="60" font-family="SFMono-Regular,Consolas,monospace" font-size="10.5" font-weight="700" fill="#d9231a">MAX = +1</text><g fill="#fff" stroke="#0b0b0b" stroke-width="1.8"><circle cx="95" cy="130" r="8"/><circle cx="214" cy="130" r="8" stroke="#d9231a"/><circle cx="345" cy="130" r="8"/></g><g font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" fill="#555"><text x="80" y="122" text-anchor="end">-2</text><text x="229" y="122" fill="#d9231a">+1</text><text x="359" y="122">-3</text></g><g fill="#e6e6e2" stroke="#555" stroke-width="1.3"><circle cx="60" cy="212" r="6"/><circle cx="130" cy="212" r="6"/><circle cx="185" cy="212" r="6"/><circle cx="315" cy="212" r="6"/><circle cx="375" cy="212" r="6"/></g><circle cx="255" cy="212" r="10" fill="#d9231a1a" stroke="#d9231a" stroke-width="1.6"/><circle cx="255" cy="212" r="5" fill="#d9231a"/><g font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" text-anchor="middle" fill="#555"><text x="60" y="236">+4</text><text x="130" y="236">-2</text><text x="185" y="236">+7</text><text x="255" y="236" fill="#d9231a">+1</text><text x="315" y="236">+5</text><text x="375" y="236">-3</text></g><text x="214" y="294" font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" fill="#0b0b0b" text-anchor="middle">MAX( MIN(+4,-2), MIN(+7,+1), MIN(+5,-3) ) = +1</text><text x="426" y="36" font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" fill="#0b0b0b">COMPLEXITY · O(b^d)</text><rect x="444" y="76" width="128" height="44" fill="#f7f7f5" stroke="#d4d4d0"/><text x="454" y="95" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#0b0b0b">0% PRUNING</text><text x="454" y="111" font-family="SFMono-Regular,Consolas,monospace" font-size="9" fill="#555">完整遍历全部叶节点</text><text x="636" y="264" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#555" text-anchor="end">DEPTH d →</text><text x="538" y="294" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#d9231a" text-anchor="middle">EXHAUSTIVE BASELINE</text>`
    },
    'alphabeta-basic': {
      num: '03', kicker: 'BASELINE 03 · ALPHA-BETA', badge: '传统基线 · 等价剪枝', title: 'α-β 窗口安全剪枝',
      copy: '搜索过程动态维护下界 α（MAX 保底收益）与上界 β（MIN 最坏容忍）；只要某分支出现 β ≤ α，立即截断后续兄弟子树而结果与 Minimax 严格等价。',
      detailNote: '等价保证：任意 β ≤ α 剪去的分枝对最终回传值毫无影响，因此相同深度下返回着法与 Minimax 完全一致。',
      code: `def alphabeta(state, depth, alpha, beta, maximizing):\n  if depth == 0 or state.over: return heuristic_eval(state)\n  for mv in state.legal_moves():\n    v = alphabeta(apply(state, mv), depth - 1, alpha, beta, not maximizing)\n    if maximizing: alpha = max(alpha, v)\n    else:          beta  = min(beta,  v)\n    if beta <= alpha: break  # safe prune\n  return alpha if maximizing else beta`,
      impl: [['源码模块', 'hex/alphabeta.py (basic)'], ['核心窗口', '下界 alpha / 上界 beta'], ['排序方式', '固定合法着法扫描顺序']],
      bench: [['0.3s 基准', 'Elo 3,058 · 95% CI 2952–3151'], ['联赛位次', 'B/C 经典搜索组最高第 3 名'], ['理论收益', '理想排序下有效复杂度 O(b^{d/2})']],
      curve: { label: 'ALPHA-BETA 窗口缩减 · NODES', unit: 'NODES', points: [{ tag: 'd1', val: '121', num: 121, note: '深度 1 · 根节点等价全扫' }, { tag: 'd2', val: '620', num: 620, note: '深度 2 · 首次触发 β ≤ α 剪枝' }, { tag: 'd3', val: '4,100', num: 4100, note: '深度 3 · 相较穷举剪枝 ~78%' }, { tag: 'd4', val: '26,400', num: 26400, note: '深度 4 · 节点降幅 ~89%' }] },
      steps: [['01 维护 [α, β] 窗口', 'α 记录己方保底最低分，β 记录对手压低的上界。'], ['02 β ≤ α 触发截断', '一旦劣界突破当前窗口，立刻剪断后续冗余子树。'], ['03 数学严格等价', '被剪枝子树绝不影响最优决策，结果与 Minimax 一致。']],
      facts: [['剪枝判据', 'β ≤ α 立即截断'], ['结果等价', '与 Minimax 最优着法一致'], ['搜索特性', '固定窗口深搜剪枝']],
      draw: () => `<g fill="none"><path d="M205 58 86 130l-30 82M86 130l30 82" stroke="#0b0b0b" stroke-width="2.4"/><path d="M205 58l10 72-32 82M205 58l135 72-28 82" stroke="#555" stroke-width="1.6"/><path d="M215 130l34 82M340 130l34 82" stroke="#b8b8b3" stroke-width="1.6" stroke-dasharray="4 4"/><path d="M225 162l13-9M231 169l13-9M350 162l13-9M356 169l13-9" stroke="#d9231a" stroke-width="2.1"/><line x1="406" y1="26" x2="406" y2="294" stroke="#d4d4d0"/><line x1="432" y1="118" x2="646" y2="118" stroke="#0b0b0b" stroke-width="1.6"/><path d="M472 108v20M596 108v20" stroke="#0b0b0b" stroke-width="2"/><path d="M472 118h124" stroke="#d9231a" stroke-width="3" stroke-dasharray="4 3"/></g><rect x="196" y="49" width="18" height="18" fill="#0b0b0b"/><text x="222" y="62" font-family="SFMono-Regular,Consolas,monospace" font-size="10.5" font-weight="700" fill="#0b0b0b">α = 3</text><g fill="#fff" stroke="#0b0b0b" stroke-width="1.8"><circle cx="86" cy="130" r="8"/><circle cx="215" cy="130" r="8" stroke="#d9231a"/><circle cx="340" cy="130" r="8" stroke="#d9231a"/></g><g font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700"><text x="72" y="122" text-anchor="end" fill="#0b0b0b">min=3</text><text x="228" y="122" fill="#d9231a">β=1≤α</text><text x="352" y="122" fill="#d9231a">β=2≤α</text></g><g fill="#0b0b0b"><circle cx="56" cy="212" r="5.5"/><circle cx="116" cy="212" r="5.5"/></g><g fill="#4a5056"><circle cx="183" cy="212" r="5.5"/><circle cx="312" cy="212" r="5.5"/></g><g fill="#e2e2de" stroke="#999" stroke-dasharray="2 2"><circle cx="249" cy="212" r="5.5"/><circle cx="374" cy="212" r="5.5"/></g><g font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" text-anchor="middle"><text x="56" y="236" fill="#0b0b0b">+3</text><text x="116" y="236" fill="#555">+5</text><text x="183" y="236" fill="#d9231a">+1</text><text x="249" y="236" fill="#999">CUT</text><text x="312" y="236" fill="#d9231a">+2</text><text x="374" y="236" fill="#999">CUT</text><text x="205" y="294" fill="#0b0b0b">RESULT = +3 · 2 REDUNDANT SUBTREES CUT</text></g><text x="426" y="36" font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" fill="#0b0b0b">WINDOW COLLAPSE · β ≤ α</text><text x="472" y="96" font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" fill="#d9231a" text-anchor="middle">β = 1</text><text x="596" y="96" font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" fill="#0b0b0b" text-anchor="middle">α = 3</text><text x="534" y="142" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#d9231a" text-anchor="middle">EMPTY WINDOW ⇒ PRUNE</text><text x="432" y="192" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#555">MINIMAX</text><rect x="432" y="198" width="210" height="14" fill="#d4d4d0"/><text x="432" y="234" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#d9231a">ALPHA-BETA</text><rect x="432" y="240" width="92" height="14" fill="#d9231a"/><text x="538" y="294" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#555" text-anchor="middle">MATHEMATICALLY EQUIVALENT</text>`
    },
    'alphabeta-optimized': {
      num: '04', kicker: 'BASELINE 04 · ALPHA-BETA+', badge: '优化基线 · 排序 + TT', title: '着法排序与迭代加深剪枝',
      copy: '结合启发式着法排序、杀手着法与 Zobrist 置换表（TT），并通过迭代加深将上层最优主变优先置顶，大幅提前截断劣质兄弟分支。',
      detailNote: '工程要点：越先检查接近真实主变（PV）的子节点，窗口 α-β 收缩越早；迭代加深保证任意限时下都有可用最佳手。',
      code: `for depth in range(1, max_depth + 1):\n  entry = tt.lookup(zobrist_hash)\n  if entry and entry.depth >= depth and usable(entry, alpha, beta):\n    return entry.value\n  moves = order_moves(state, pv_move=entry.best, killers=killers[depth])\n  val = alphabeta_ordered(state, depth, alpha, beta, moves)\n  tt.store(zobrist_hash, depth, bound_flag(val), best_mv)`,
      impl: [['源码模块', 'hex/alphabeta.py + classic_search'], ['置换表', 'Zobrist 哈希 + _Entry 上下界'], ['着法排序', 'TT 主变 · 杀手着法 · 启发排序']],
      bench: [['0.3s 基准', 'Elo 2,890 · 95% CI 2792–2982'], ['对比局数', 'B/C 11×11 联赛 1,000 局'], ['迭代特征', '随时中断可用 · 超时不丢主变']],
      curve: { label: 'ALPHA-BETA+ 排序加速 · NODES', unit: 'NODES', points: [{ tag: 'd1', val: '95', num: 95, note: '深度 1 · 历史启发表排序' }, { tag: 'd2', val: '340', num: 340, note: '深度 2 · 主变 PV 优先收窄' }, { tag: 'd3', val: '1,680', num: 1680, note: '深度 3 · 置换表 TT 命中复用' }, { tag: 'd4', val: '7,900', num: 7900, note: '深度 4 · 有效深搜兼顾预算' }] },
      steps: [['01 强着法优先排序', '上层主变（PV）与杀手着法优先展开，尽快收窄边界。'], ['02 置换表 TT 缓存', '命中相同局面哈希直接复用已计算上下界，跳过重复搜。'], ['03 迭代加深控时', '按 d1→d2→d3→d4 逐层加深，兼顾时间预算与有效深度。']],
      facts: [['排序加速', '主变优先 · 置换表 TT'], ['控时机制', '迭代加深逐层收敛'], ['剪枝收益', '有效深度显著高于基础版']],
      draw: () => `<g fill="none"><path d="M195 58 88 130l-32 82" stroke="#d9231a" stroke-width="2.8"/><path d="M88 130l34 82M195 58v72M195 58l120 72" stroke="#767676" stroke-width="1.6"/><path d="M195 130l-22 82M195 130l24 82M315 130l38 82" stroke="#c8c8c4" stroke-width="1.5" stroke-dasharray="4 4"/><path d="M250 86l12-10M257 93l12-10M181 164l12 9M202 164l12 9M325 164l12 9" stroke="#d9231a" stroke-width="2"/><line x1="406" y1="26" x2="406" y2="294" stroke="#d4d4d0"/><path d="M446 116v28M540 168v22" stroke="#0b0b0b" stroke-width="1.6"/></g><circle cx="195" cy="58" r="8.5" fill="#0b0b0b"/><circle cx="88" cy="130" r="7.5" fill="#fff" stroke="#d9231a" stroke-width="2"/><circle cx="56" cy="212" r="10.5" fill="#d9231a1a" stroke="#d9231a" stroke-width="1.6"/><circle cx="56" cy="212" r="5" fill="#d9231a"/><text x="128" y="84" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#d9231a" text-anchor="end">#1 PV FIRST</text><circle cx="122" cy="212" r="5.5" fill="#4a5056"/><g fill="#d4d4d0"><circle cx="195" cy="130" r="6"/><circle cx="315" cy="130" r="6"/></g><rect x="86" y="250" width="96" height="22" fill="#0b0b0b"/><text x="134" y="264.5" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#fff" text-anchor="middle">TT HIT ✓ CACHE</text><text x="205" y="294" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#555" text-anchor="middle">ORDERING TRIGGERS EARLY CUTS</text><text x="426" y="36" font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700" fill="#0b0b0b">ZOBRIST TT PIPELINE</text><rect x="430" y="64" width="212" height="52" fill="#fafaf8" stroke="#d4d4d0"/><text x="444" y="86" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#0b0b0b">01 ZOBRIST HASH ⊕ STONE</text><text x="444" y="103" font-family="SFMono-Regular,Consolas,monospace" font-size="9" fill="#555">增量异或 O(1) 计算盘面哈希</text><rect x="430" y="144" width="212" height="50" fill="#0b0b0b"/><text x="444" y="165" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#fff">02 TT ENTRY HIT ✓</text><text x="444" y="182" font-family="SFMono-Regular,Consolas,monospace" font-size="9" fill="#d4d4d0">EXACT / LOWER / UPPER 复用</text><rect x="430" y="214" width="212" height="46" fill="#fafaf8" stroke="#d9231a"/><text x="444" y="234" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#d9231a">03 ID: d1 → d2 → d3 → d4</text><text x="444" y="250" font-family="SFMono-Regular,Consolas,monospace" font-size="9" fill="#555">上层 PV 置顶复用 · 安全停机</text><text x="538" y="294" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#555" text-anchor="middle">HASHED CACHE + MOVE ORDER</text>`
    },
    'f4-proof-d3': {
      num: '05', kicker: 'RESEARCH 05 · F4 + D3', badge: '自研研究 · 限 11×11', title: '短线威胁证明与根引导',
      copy: '仅支持 11×11 的自研混合引擎：首先执行短线证明识别必胜与双威胁叉点，过滤已证实的短线败着，再注入 D3 根结构提示驱动 UCT 分配剩余预算。',
      detailNote: '实验约束：冻结参数为 analysis_share=0.05、proof_fraction=0.80；命中 PROVEN_WIN 时直接落子而不依赖回退。',
      code: `proof = f4_tactics.classify(state, reply_limit=3, frac=0.80)\nif proof.proven_win: return proof.proven_win  # PROVEN_WIN\ncands = [m for m in legal if not m.proven_short_loss] or legal\nhint  = f4_guidance.d3_root_prior(state, share=0.05)\nreturn uct_search(state, allowed=cands, prior=hint, budget=budget_s)`,
      impl: [['源码模块', 'hex/f4_research + tactics + guidance'], ['冻结配比', 'analysis 5% · proof 80%'], ['搜索限制', 'reply_limit=3 · cand_limit=12']],
      bench: [['支持规格', '11×11 专属 · 0.3s / 1.0s'], ['筛选策略', '胜着优先 · 败着过滤'], ['根先验层', 'D3 单根提示（不改动 rollout）']],
      curve: { label: 'F4 + D3 预算收益 · SIMS', unit: 'SIMS', points: [{ tag: '0.1s', val: '380', num: 380, note: '0.1s · 短线证明 + 轻量模拟参考' }, { tag: '0.3s', val: '1,120', num: 1120, note: '0.3s · 快速实验档（战术+D3）' }, { tag: '0.6s', val: '2,280', num: 2280, note: '0.6s · 中程预算候选收敛参考' }, { tag: '1.0s', val: '3,840', num: 3840, note: '1.0s · 默认研究档 · 11×11 推荐' }] },
      steps: [['01 战术胜着与叉点', '先识别直接必胜与双威胁虚连桥，命中即直接输出胜着。'], ['02 短线败着安全过滤', '对存在必败短线的候选逐一证伪剔除，避免致命漏算。'], ['03 D3 先验联合搜索', '在安全候选集合上融入 D3 根先验，引导 UCT 集中预算。']],
      facts: [['战术证明', '必胜 · 双威胁 · 败着过滤'], ['根先验引导', 'D3 结构提示协同 UCT'], ['预算规格', '11×11 专属 · 0.3s / 1.0s']],
      draw: (b = '1') => {
        const s03 = Number(b) < 0.5;
        return `<g fill="none"><rect x="30" y="54" width="180" height="186" stroke="#d4d4d0" fill="#fafaf8"/><rect x="250" y="54" width="180" height="186" stroke="#d4d4d0" fill="#fafaf8"/><rect x="470" y="54" width="180" height="186" stroke="#d4d4d0" fill="#fafaf8"/><path d="M214 148h32M239 142l7 6-7 6M434 148h32M459 142l7 6-7 6" stroke="#0b0b0b" stroke-width="1.8"/><path d="M84 108 60 122v28l24 14 24-14v-28zM132 108l-24 14v28l24 14 24-14v-28z" stroke="#b8b8b3" stroke-width="1.4"/><path d="M84 136h48M132 136l40-26M132 136l40 26" stroke="#d9231a" stroke-width="1.8" stroke-dasharray="4 3"/><path d="M284 148l34-34h76M284 148h110M284 148l34 34h76" stroke="#555" stroke-width="1.5"/><path d="M352 174l12 12M364 174l-12 12" stroke="#d9231a" stroke-width="2.2"/><circle cx="560" cy="144" r="30" stroke="#d9231a" stroke-width="1.8" stroke-dasharray="4 3"/></g><g font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700"><text x="36" y="42" fill="#0b0b0b">01 THREAT PROOF</text><text x="256" y="42" fill="#0b0b0b">02 LOSS FILTER</text><text x="476" y="42" fill="#0b0b0b">03 D3 + UCT</text></g><circle cx="84" cy="136" r="8" fill="#0b0b0b"/><circle cx="132" cy="136" r="8" fill="#0b0b0b"/><rect x="64" y="196" width="112" height="22" fill="#d9231a"/><text x="120" y="210.5" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#fff" text-anchor="middle">✓ PROVEN WIN</text><circle cx="284" cy="148" r="7" fill="#0b0b0b"/><circle cx="318" cy="114" r="5" fill="#0b0b0b"/><circle cx="318" cy="148" r="5" fill="#0b0b0b"/><circle cx="318" cy="182" r="5" fill="#bdbdb7"/><text x="342" y="110" font-family="SFMono-Regular,Consolas,monospace" font-size="9" font-weight="700" fill="#0b0b0b">SAFE</text><text x="342" y="144" font-family="SFMono-Regular,Consolas,monospace" font-size="9" font-weight="700" fill="#0b0b0b">SAFE</text><text x="372" y="185" font-family="SFMono-Regular,Consolas,monospace" font-size="9" font-weight="700" fill="#d9231a">PRUNED</text><circle cx="560" cy="144" r="11" fill="#d9231a"/><text x="560" y="96" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#0b0b0b" text-anchor="middle">D3 ROOT GUIDANCE</text><text x="560" y="196" font-family="SFMono-Regular,Consolas,monospace" font-size="9.5" font-weight="700" fill="#555" text-anchor="middle">UCT BUDGET SEARCH</text><g font-family="SFMono-Regular,Consolas,monospace" font-size="10" font-weight="700"><rect x="492" y="262" width="60" height="24" fill="${s03 ? '#d9231a' : '#eeeeec'}" stroke="${s03 ? '#d9231a' : '#bdbdb7'}"/><text x="522" y="278" text-anchor="middle" fill="${s03 ? '#fff' : '#555'}">0.3 秒</text><rect x="568" y="262" width="60" height="24" fill="${!s03 ? '#d9231a' : '#eeeeec'}" stroke="${!s03 ? '#d9231a' : '#bdbdb7'}"/><text x="598" y="278" text-anchor="middle" fill="${!s03 ? '#fff' : '#555'}">1.0 秒</text><text x="34" y="278" fill="#555">SCOPE: 11×11 ONLY · ACTIVE BUDGET HIGHLIGHTED</text></g>`;
      }
    }
  };
  let curAlgo = ALGOS.uct, curBudget = 'L3', curveState = null;
  function setRollCounter(target, str, anim = true) {
    if (!target) return;
    const fmt = str.replace(/\d/g, '#');
    if (target.dataset.fmt !== fmt) {
      target.dataset.fmt = fmt;
      target.replaceChildren(...Array.from(str, ch => ch >= '0' && ch <= '9'
        ? el('span', { className: 'roll-col' }, el('span', { className: 'roll-strip' }, ...Array.from({ length: 10 }, (_, d) => el('i', { textContent: String(d) }))))
        : el('span', { className: 'roll-sep', textContent: ch })));
      if (anim && !reduced.matches) void target.offsetWidth;
    }
    let idx = 0;
    for (const ch of str) if (ch >= '0' && ch <= '9') {
      const strip = target.children[idx]?.firstElementChild;
      if (strip) strip.style.transform = `translateY(${-(Number(ch) * 1.15)}em)`;
      idx++;
    } else idx++;
  }
  function snapCurve(i, anim = true) {
    if (!curveState || !curveState.pts[i]) return;
    curveState.idx = i;
    const pt = curveState.pts[i], [cx, cy] = curveState.coords[i];
    setT({ 'curve-point': pt.note });
    setRollCounter($('curve-counter'), pt.val, anim);
    const pin = $('curve-pin');
    if (pin) {
      pin.querySelector('line')?.setAttribute('x1', cx); pin.querySelector('line')?.setAttribute('x2', cx);
      pin.querySelectorAll('circle').forEach(c => { c.setAttribute('cx', cx); c.setAttribute('cy', cy); });
    }
    $('curve-svg')?.querySelectorAll('.cv-dot').forEach((d, k) => {
      d.setAttribute('r', k === i ? '5.2' : '3.6');
      d.setAttribute('fill', k === i ? '#d9231a' : '#fff');
    });
  }
  function renderAlgoCurve(a, budget) {
    const c = a.curve, svg = $('curve-svg');
    if (!c || !svg) return;
    setT({ 'curve-label': c.label, 'curve-unit': c.unit });
    const pts = c.points, vals = pts.map(p => p.num), lo = Math.min(...vals) * 0.85, hi = Math.max(...vals) * 1.06, span = Math.max(1, hi - lo);
    const coords = pts.map((p, i) => [34 + (i / Math.max(1, pts.length - 1)) * 392, 62 - ((p.num - lo) / span) * 44]);
    const pathObj = smoothPath(coords.map(([x, y]) => ({ x, y }))), areaD = `${pathObj.d}L426,72L34,72Z`;
    const defIdx = a === ALGOS.uct ? Math.max(0, ['L1', 'L2', 'L3', 'L4', 'L5'].indexOf(budget)) : a === ALGOS['f4-proof-d3'] ? (Number(budget) < 0.5 ? 1 : 3) : pts.length - 1;
    const ticks = coords.map(([x], i) => `<line x1="${x.toFixed(1)}" y1="68" x2="${x.toFixed(1)}" y2="73" stroke="#999995"/><text x="${x.toFixed(1)}" y="83" font-family="SFMono-Regular,Consolas,monospace" font-size="9" font-weight="700" fill="#555" text-anchor="middle">${pts[i].tag}</text>`).join('');
    const dots = coords.map(([x, y]) => `<circle class="cv-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="#fff" stroke="#d9231a" stroke-width="1.6"/>`).join('');
    svg.innerHTML = `<defs><linearGradient id="cv-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#d9231a" stop-opacity=".22"/><stop offset="100%" stop-color="#d9231a" stop-opacity="0"/></linearGradient></defs><line x1="24" y1="68" x2="436" y2="68" stroke="#d4d4d0"/><path d="${areaD}" fill="url(#cv-fill)"/><path d="${pathObj.d}" fill="none" stroke="#d9231a" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>${ticks}${dots}<g id="curve-pin"><line x1="0" y1="10" x2="0" y2="68" stroke="#d9231a80" stroke-width="1.2" stroke-dasharray="2.5 2.5"/><circle r="9" fill="#d9231a1c" stroke="#d9231a" stroke-width="1.2"/><circle r="4.2" fill="#d9231a"/></g>`;
    curveState = { pts, coords, idx: defIdx };
    snapCurve(defIdx, false);
  }
  function setAlgorithmCard(id = 'uct', budget = 'L3', slotLabel = '') {
    const a = ALGOS[id] || ALGOS.uct, key = `${id}|${budget}|${slotLabel}`, fr = $('flank-art-right');
    if (!fr || key === lastAlgoKey) return; lastAlgoKey = key; curAlgo = a; curBudget = budget;
    const kicker = (slotLabel ? slotLabel + ' · ' : '') + a.kicker;
    setT({ 'algo-num': a.num, 'algo-kicker': kicker, 'algo-badge': a.badge, 'algo-title': a.title, 'algo-copy': a.copy });
    fr.innerHTML = `<g fill="none"><path d="M10 22V10h12M658 10h12v12M10 298v12h12M658 310h12v-12" stroke="#0b0b0b2e"/></g>${a.draw(budget)}`;
    $('algo-facts')?.replaceChildren(...a.facts.map(([t, v]) => el('div', {}, el('dt', { textContent: t }), el('dd', { textContent: v }))));
    renderAlgoCurve(a, budget);
    applyStagger($('algo-facts')?.children);
    if (lastAlgoId && lastAlgoId !== id && !reduced.matches) { const p = fr.closest('.algo-board'); p?.classList.remove('is-switching'); void p?.offsetWidth; p?.classList.add('is-switching'); }
    lastAlgoId = id;
  }

  function initTiltCards(root = document) {
    root?.querySelectorAll('.tilt-card').forEach(card => {
      if (card.dataset.tiltBound) return; card.dataset.tiltBound = '1';
      let rx = 0, ry = 0, vx = 0, vy = 0, tx = 0, ty = 0, raf = 0, lt = 0;
      const tick = now => {
        const dt = Math.min(0.032, (now - (lt || now)) / 1000 || 0.016); lt = now;
        vx = (vx + (tx - rx) * 260 * dt) * Math.exp(-20 * dt);
        vy = (vy + (ty - ry) * 260 * dt) * Math.exp(-20 * dt);
        rx += vx * dt; ry += vy * dt;
        if (!tx && !ty && Math.abs(rx) + Math.abs(ry) + Math.abs(vx) + Math.abs(vy) < 0.02) {
          card.style.transform = ''; raf = 0; return;
        }
        card.style.transform = `perspective(760px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
        raf = requestAnimationFrame(tick);
      };
      const kick = () => { if (!raf && !reduced.matches) { lt = performance.now(); raf = requestAnimationFrame(tick); } };
      card.addEventListener('pointermove', e => {
        if (reduced.matches || card.classList.contains('is-pressing')) return;
        const r = card.getBoundingClientRect(); if (!r.width || !r.height) return;
        const px = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), py = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
        card.style.setProperty('--gx', `${(px * 100).toFixed(1)}%`); card.style.setProperty('--gy', `${(py * 100).toFixed(1)}%`); card.style.setProperty('--go', '1');
        tx = (0.5 - py) * 7.5; ty = (px - 0.5) * 9; kick();
      });
      const reset = () => { tx = 0; ty = 0; card.style.setProperty('--go', '0'); kick(); };
      card.addEventListener('pointerleave', reset); card.addEventListener('pointercancel', reset); card.addEventListener('pointerup', reset);
    });
  }

  let detailOpen = false, detailBusy = false;
  function openAlgoDetail() {
    if (detailOpen || detailBusy) return;
    const ov = $('algo-detail'), sheet = ov?.querySelector('.detail-sheet'), src = document.querySelector('.algo-frame');
    if (!ov || !sheet || !src) return;
    detailOpen = true;
    setT({ 'detail-kicker': $('algo-kicker').textContent, 'detail-badge': $('algo-badge').textContent, 'detail-title': $('algo-title').textContent, 'detail-copy': $('algo-copy').textContent, 'detail-code': curAlgo.code || '', 'detail-note': curAlgo.detailNote || '' });
    const dSteps = $('detail-steps');
    dSteps?.replaceChildren(...curAlgo.steps.map(([t, d], i) => el('li', { className: 'tilt-card' }, el('span', { textContent: `STEP 0${i + 1}` }), el('strong', { textContent: t.replace(/^\d+\s+/, '') }), el('small', { textContent: d }))));
    $('detail-impl')?.replaceChildren(...(curAlgo.impl || []).map(([t, v]) => el('div', {}, el('dt', { textContent: t }), el('dd', { textContent: v }))));
    $('detail-bench')?.replaceChildren(...(curAlgo.bench || []).map(([t, v]) => el('div', {}, el('dt', { textContent: t }), el('dd', { textContent: v }))));
    const sr = src.getBoundingClientRect();
    ov.hidden = false; document.body.classList.add('is-detail-open');
    applyStagger(dSteps?.children); initTiltCards(dSteps);
    requestAnimationFrame(() => ov.classList.add('is-open'));
    if (!reduced.matches && sr.width > 0) {
      const dr = sheet.getBoundingClientRect();
      sheet.animate([
        { transform: `translate3d(${sr.left + sr.width / 2 - (dr.left + dr.width / 2)}px,${sr.top + sr.height / 2 - (dr.top + dr.height / 2)}px,0) scale(${(sr.width / dr.width).toFixed(3)},${(sr.height / dr.height).toFixed(3)})`, opacity: .55 },
        { transform: 'none', opacity: 1 }
      ], { duration: 400, easing: 'cubic-bezier(.2, .9, .22, 1)' });
    }
    $('detail-close')?.focus({ preventScroll: true });
  }
  function closeAlgoDetail() {
    if (!detailOpen || detailBusy) return;
    const ov = $('algo-detail'), sheet = ov?.querySelector('.detail-sheet'), src = document.querySelector('.algo-frame');
    detailOpen = false; ov.classList.remove('is-open'); document.body.classList.remove('is-detail-open');
    const done = () => { detailBusy = false; ov.hidden = true; src?.focus({ preventScroll: true }); };
    if (reduced.matches || !src || src.offsetWidth === 0) return done();
    detailBusy = true;
    const sr = src.getBoundingClientRect(), dr = sheet.getBoundingClientRect();
    const an = sheet.animate([
      { transform: 'none', opacity: 1 },
      { transform: `translate3d(${sr.left + sr.width / 2 - (dr.left + dr.width / 2)}px,${sr.top + sr.height / 2 - (dr.top + dr.height / 2)}px,0) scale(${(sr.width / dr.width).toFixed(3)},${(sr.height / dr.height).toFixed(3)})`, opacity: .2 }
    ], { duration: 290, easing: 'cubic-bezier(.32, .85, .3, 1)', fill: 'forwards' });
    an.finished.catch(() => {}).finally(() => { an.cancel(); done(); });
  }

  let morphAnim = null;
  function openMorphDialog(dlg, trigger) {
    if (!dlg || dlg.open) return;
    applyStagger(dlg.querySelectorAll('.rules dt, .rules dd'));
    if (reduced.matches || !trigger) { dlg.showModal(); return; }
    morphAnim?.cancel();
    const s = trigger.getBoundingClientRect();
    dlg.classList.remove('is-morphing'); dlg.showModal();
    const d = dlg.getBoundingClientRect();
    dlg.classList.add('is-morphing');
    const fin = () => { dlg.classList.remove('is-morphing'); morphAnim = null; };
    morphAnim = dlg.animate([
      { left: s.left + 'px', top: s.top + 'px', width: s.width + 'px', height: s.height + 'px', borderRadius: '999px', padding: '4px 12px', opacity: .88 },
      { left: d.left + 'px', top: d.top + 'px', width: d.width + 'px', height: d.height + 'px', borderRadius: '2px', padding: '26px', opacity: 1 }
    ], { duration: 430, easing: 'cubic-bezier(.2, .9, .22, 1)' });
    morphAnim.finished.catch(() => {}).finally(fin);
  }
  function closeMorphDialog(dlg, trigger) {
    if (!dlg?.open) return;
    if (reduced.matches || !trigger) { dlg.classList.remove('is-morphing'); dlg.close(); return; }
    morphAnim?.cancel();
    const s = trigger.getBoundingClientRect(), d = dlg.getBoundingClientRect();
    dlg.classList.add('is-morphing');
    morphAnim = dlg.animate([
      { left: d.left + 'px', top: d.top + 'px', width: d.width + 'px', height: d.height + 'px', borderRadius: '2px', padding: '26px', opacity: 1 },
      { left: s.left + 'px', top: s.top + 'px', width: s.width + 'px', height: s.height + 'px', borderRadius: '999px', padding: '4px 12px', opacity: .3 }
    ], { duration: 300, easing: 'cubic-bezier(.32, .85, .3, 1)', fill: 'forwards' });
    morphAnim.finished.catch(() => {}).finally(() => { morphAnim?.cancel(); morphAnim = null; dlg.classList.remove('is-morphing'); dlg.close(); });
  }

  function initBottomSheet(dlg) {
    if (!dlg) return;
    let y = 0, v = 0, raf = 0, lt = 0, dragging = false, sy = 0, soy = 0, ly = 0, pt = 0, vy = 0;
    const stopSpr = () => { cancelAnimationFrame(raf); raf = 0; };
    const springTo = (target, closeAfter = false) => {
      stopSpr();
      if (reduced.matches) { y = 0; dlg.style.transform = ''; if (closeAfter) dlg.close(); return; }
      lt = performance.now();
      const step = now => {
        const dt = Math.min(0.032, (now - lt) / 1000 || 0.016); lt = now;
        v = (v + (target - y) * 320 * dt) * Math.exp(-26 * dt);
        y += v * dt;
        dlg.style.transform = `translate3d(0,${y.toFixed(1)}px,0)`;
        if (Math.abs(target - y) < 0.8 && Math.abs(v) < 6) {
          y = target; dlg.style.transform = target ? `translate3d(0,${target}px,0)` : '';
          raf = 0; if (closeAfter) { y = 0; dlg.style.transform = ''; dlg.close(); } return;
        }
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };
    dlg.openSheet = () => {
      if (dlg.open) return;
      dlg.showModal();
      applyStagger(dlg.querySelectorAll('#full-history li'));
      if (reduced.matches) return;
      y = Math.min(dlg.offsetHeight || 420, 420); v = 0;
      dlg.style.transform = `translate3d(0,${y}px,0)`;
      springTo(0, false);
    };
    dlg.closeSheet = () => {
      if (!dlg.open) return;
      if (reduced.matches) { dlg.style.transform = ''; dlg.close(); return; }
      v = Math.max(v, 300); springTo(dlg.offsetHeight || 460, true);
    };
    dlg.addEventListener('pointerdown', e => {
      if (!e.target.closest('.sheet-bar, .dhd') || e.target.closest('button')) return;
      stopSpr(); dragging = true; sy = ly = e.clientY; soy = y; pt = performance.now(); vy = 0;
      dlg.setPointerCapture?.(e.pointerId);
    });
    dlg.addEventListener('pointermove', e => {
      if (!dragging) return;
      const now = performance.now(), raw = soy + (e.clientY - sy), dt = Math.max(8, now - pt);
      vy = vy * 0.55 + ((e.clientY - ly) / dt) * 0.45; ly = e.clientY; pt = now;
      y = raw < 0 ? -64 * (1 - Math.exp(raw / 140)) : raw;
      dlg.style.transform = `translate3d(0,${y.toFixed(1)}px,0)`;
    });
    const endDrag = () => {
      if (!dragging) return; dragging = false;
      const h = dlg.offsetHeight || 420, mid = Math.round(h * 0.42), proj = y + vy * 180;
      const target = vy > 0.65 || proj > h * 0.72 ? h : vy < -0.55 || proj < mid * 0.48 ? 0 : mid;
      v = vy * 620; springTo(target, target >= h);
    };
    dlg.addEventListener('pointerup', endDrag); dlg.addEventListener('pointercancel', endDrag);
  }

  function initDecor() {
    const hb = $('hero-board'), n = 7, r = 25, w = Math.sqrt(3) * r, hp = i => [95 + (i % n + Math.floor(i / n) * 0.5) * w, 65 + Math.floor(i / n) * r * 1.5];
    const spine = [3, 10, 16, 23, 30, 36, 43], { d: hPath } = smoothPath(spine.map(i => { const [x, y] = hp(i); return { x, y }; }));
    let hPolys = '', hUses = '';
    for (let i = 0; i < n * n; i++) hPolys += `<polygon points="${ptsStr(hexPts(...hp(i), r, w))}"/>`;
    for (const [i, wh] of [...spine, 18].map(i => [i, 0]).concat([9, 17, 19, 22, 24, 29, 31, 37].map(i => [i, 1]))) { const [x, y] = hp(i); hUses += `<use href="#hb${wh}" x="${x.toFixed(2)}" y="${y.toFixed(2)}"/>`; }
    const [kx, ky] = hp(23);
    hb.innerHTML = `<defs><radialGradient id="hb-bg" cx="35%" cy="30%" r="70%"><stop offset="0%" stop-color="#52555a"/><stop offset="52%" stop-color="#1b1c1f"/><stop offset="100%" stop-color="#070709"/></radialGradient><radialGradient id="hb-wg" cx="34%" cy="28%" r="72%"><stop offset="0%" stop-color="#fff"/><stop offset="65%" stop-color="#f2f2ee"/><stop offset="100%" stop-color="#c8c8c2"/></radialGradient><g id="hb0"><ellipse cy="3.5" rx="17.5" ry="16" fill="#0b0b0b28"/><circle r="17.2" fill="url(#hb-bg)" stroke="#0b0b0b" stroke-width=".6"/><ellipse cx="-4.5" cy="-5.5" rx="6.5" ry="2.8" fill="#fff" opacity=".22"/></g><g id="hb1"><ellipse cy="3.5" rx="17.5" ry="16" fill="#0b0b0b22"/><circle r="17.2" fill="url(#hb-wg)" stroke="#9a9a94" stroke-width=".85"/><ellipse cx="-4.5" cy="-5.5" rx="6.5" ry="2.8" fill="#fff" opacity=".75"/></g></defs><g transform="translate(7 22)" fill="#0b0b0b12" stroke="none">${hPolys}</g><g transform="translate(3 15)" fill="#0b0b0b18" stroke="none">${hPolys}</g><g transform="translate(0 11)" fill="#b8b8b3" stroke="#a6a6a0">${hPolys}</g><g transform="translate(0 5.5)" fill="#d6d6d1" stroke="#c4c4be">${hPolys}</g><g fill="#ecece8" stroke="#fff" stroke-width="1.25">${hPolys}</g>`;
    appendSawtoothRails(hb, n, { hexVerts: i => hexPts(...hp(i), r, w) });
    hb.insertAdjacentHTML('beforeend', `${hUses}<path d="${hPath}" fill="none" stroke="#d9231a2e" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><path d="${hPath}" fill="none" stroke="#d9231a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${kx.toFixed(2)}" cy="${ky.toFixed(2)}" r="21" fill="none" stroke="#d9231a" stroke-width="1.4" stroke-dasharray="3.5 2.5"/>`);
    setAlgorithmCard('uct', 'L3');
    applyStagger(qa('#swiss-index > div'));
    initTiltCards();
    initBottomSheet($('history-dialog'));
    const track = $('curve-track');
    if (track) {
      let drag = false;
      const scrub = e => {
        if (!curveState) return;
        const r = track.getBoundingClientRect(); if (!r.width) return;
        const mx = Math.max(0, Math.min(460, ((e.clientX - r.left) / r.width) * 460));
        let best = 0, dist = Infinity;
        curveState.coords.forEach(([x], i) => { const d = Math.abs(mx - x); if (d < dist) { dist = d; best = i; } });
        if (best !== curveState.idx) snapCurve(best, true);
      };
      track.addEventListener('pointerdown', e => { drag = true; track.setPointerCapture?.(e.pointerId); scrub(e); });
      track.addEventListener('pointermove', e => { if (drag || e.pointerType === 'mouse') scrub(e); });
      track.addEventListener('pointerup', () => { drag = false; }); track.addEventListener('pointercancel', () => { drag = false; });
    }
    const frame = document.querySelector('.algo-frame');
    frame?.addEventListener('click', openAlgoDetail);
    frame?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAlgoDetail(); } });
    $('detail-close')?.addEventListener('click', closeAlgoDetail);
    $('algo-detail')?.querySelector('.detail-backdrop')?.addEventListener('click', closeAlgoDetail);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && detailOpen) closeAlgoDetail(); });
  }

  document.addEventListener('pointerdown', e => { const b = e.target.closest('button:not(:disabled)'); if (b) { b.classList.remove('is-rebounding'); b.classList.add('is-pressing'); } });
  const releaseBtn = () => qa('button.is-pressing').forEach(b => { b.classList.remove('is-pressing'); if (!reduced.matches) { b.classList.add('is-rebounding'); b.addEventListener('animationend', () => b.classList.remove('is-rebounding'), { once: true }); } });
  document.addEventListener('pointerup', releaseBtn); document.addEventListener('pointercancel', releaseBtn);
  qa('[data-mind-tab]').forEach(t => t.addEventListener('click', () => { qa('[data-mind-tab]').forEach(x => x.setAttribute('aria-selected', String(x === t))); setH({ 'decision-flow-pane': t.dataset.mindTab !== 'flow', 'decision-layers-pane': t.dataset.mindTab !== 'layers' }); }));
  for (const id of ['heat-toggle', 'intent-toggle']) $(id)?.addEventListener('click', () => { if (id === 'heat-toggle') { if (!heatAvailable) return; showHeat = !showHeat; } else { showIntent = !showIntent; updateLayerTab(); } updateLayerBadge(); renderBoard(); window.dispatchEvent(new CustomEvent('hex:layers-change', { detail: { showHeat, showIntent } })); });
  qa('.dialog-close').forEach(b => b.addEventListener('click', () => { const d = b.closest('dialog'); d.id === 'rules-dialog' ? closeMorphDialog(d, $('rules-open')) : d.closeSheet ? d.closeSheet() : d.close(); }));
  $('rules-open')?.addEventListener('click', () => openMorphDialog($('rules-dialog'), $('rules-open')));
  $('history-open')?.addEventListener('click', () => $('history-dialog').openSheet ? $('history-dialog').openSheet() : $('history-dialog').showModal());
  qa('dialog').forEach(d => {
    d.addEventListener('click', e => { if (e.target === d) d.id === 'rules-dialog' ? closeMorphDialog(d, $('rules-open')) : d.closeSheet ? d.closeSheet() : d.close(); });
    d.addEventListener('cancel', () => { d.classList.remove('is-morphing'); d.style.transform = ''; });
  });
  $('export-record').addEventListener('click', () => { if (window.HexE || demo) return; const s = game.state; dlJson({ schema_version: 2, n: s.n, colors: { ...s.initial_colors }, pie_rule: s.pie_rule, moves: s.history.map(h => h.type === 'swap' ? { type: 'SWAP', player: h.player } : { type: 'PLACE', player: h.player, color: h.color, row: Math.floor(h.idx / s.n), col: h.idx % s.n }), result: { over: s.over, winner: s.winner, winner_player: s.winner_player } }, `hex-field-${s.n}x${s.n}.json`); });
  const goSetup = () => { showScreen('setup'); $('offline-settings').hidden = false; $('setup-confirm').disabled = true; };
  const clicks = {
    'start-button': goSetup, newGame: goSetup, 'settings-open': goSetup, 'home-link': () => showScreen('home'), 'setup-back': () => showScreen('home'),
    'demo-load': loadDemo, 'color-back': () => showScreen('setup'), undo: () => { if (game.undo()) { hoveredCell = -1; render(); } }, swap: () => { if (game.doSwap()) { hoveredCell = -1; render(); } },
    'pvp-mode': () => { mode = 'pvp'; previewOpening(Number($('size').value)); showScreen('color'); $('color-context').textContent = '选择玩家一的开局执色'; },
    'enter-game': () => { const o = captureOpening(), w = document.querySelector('[data-opening][aria-pressed=true]').dataset.opening === 'white'; newGame(Number($('size').value), w ? 2 : 1); setT({ 'p1-name': '玩家一', 'p2-name': '玩家二' }); enterMatch(o); }
  };
  document.addEventListener('click', e => { const b = !window.HexE && e.target.closest('button'); if (!b) return; if (b.dataset.opening) { qa('[data-opening]').forEach(c => c.setAttribute('aria-pressed', String(c === b))); previewOpening(Number($('size').value), b.dataset.opening === 'white' ? 2 : 1); } clicks[b.id]?.(); });
  window.HexUI = { $, qa, el, setT, setH, dlJson, toast };
  window.HexBoard = { get state() { return game.state; }, get game() { return game; }, play, newGame, loadState, undo: () => { const h = game.undo(); if (h) { hoveredCell = -1; render(); } return h; }, doSwap: () => { const ok = game.doSwap(); if (ok) { hoveredCell = -1; render(); } return ok; }, labelOf: idx => R.labelOf(game.state.n, idx) };
  window.HexStudio = {
    get mode() { return mode; }, get state() { const s = game.state; return { n: s.n, version: s.version, board: Array.from(s.board), colors: { ...s.colors }, initial_colors: { ...s.initial_colors }, pie_rule: s.pie_rule, swap_available: s.swap_available, turn: s.turn, history: s.history.map(h => ({ ...h })), over: s.over, winner: s.winner, winner_player: s.winner_player }; },
    get heatEnabled() { return showHeat; }, get intentEnabled() { return showIntent; }, loadDemo, setMode: m => { mode = m; }, setDecision, updateLayerTab, setAlgorithmCard,
    setHeatmap(c, a) { const nc = Array.isArray(c) ? c : [], na = Boolean(a) && nc.length > 0; if (na === heatAvailable && nc.length === heatCells.length && nc.every((x, i) => x.idx === heatCells[i]?.idx && x.visits === heatCells[i]?.visits)) return; heatCells = nc; heatAvailable = na; updateLayerBadge(); updateLayerTab(); renderBoard(); },
    setAnalysis(d) { const nd = d || null; if (nd === analysisData) return; analysisData = nd; updateLayerBadge(); updateLayerTab(); renderBoard(); },
    setHoverAllowed(a) { const next = Boolean(a); if (hoverAllowed !== next) { hoverAllowed = next; if (!next) activeClearHover?.(); else if (hoveredCell >= 0) activePaintHover?.(hoveredCell, true); } },
    showDecisionFrame(f) { setDecision({ phase: 'done', count: f.simulations, action: f.candidates?.[0]?.label || '—', engine: '引擎数据' }); },
    connect(h) { Object.assign(adapters, h); }, disconnect() { adapters = { h2m: null, m2m: null }; }
  };
  window.HexFlow = { show: showScreen, previewOpening, captureOpening, enterMatch, get screen() { return document.body.dataset.screen; } };
  let pf;
  const updHomeRect = () => { homeRect = $('home-screen').getBoundingClientRect(); };
  window.addEventListener('resize', () => { homeRect = null; });
  document.addEventListener('visibilitychange', () => document.body.classList.toggle('is-hidden', document.hidden));
  $('home-screen').addEventListener('pointerenter', updHomeRect);
  $('home-screen').addEventListener('pointermove', e => { if (reduced.matches || e.pointerType !== 'mouse') return; const r = homeRect || (updHomeRect(), homeRect); cancelAnimationFrame(pf); pf = requestAnimationFrame(() => { $('home-screen').style.setProperty('--look-x', ((e.clientX - r.x) / r.width * 3.2 - 1.6) + 'deg'); $('home-screen').style.setProperty('--look-y', ((e.clientY - r.y) / r.height * 3.2 - 1.6) + 'deg'); }); });
  $('home-screen').addEventListener('pointerleave', () => { cancelAnimationFrame(pf); $('home-screen').style.removeProperty('--look-x'); $('home-screen').style.removeProperty('--look-y'); });
  initDecor(); render();
})();
