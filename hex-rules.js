((root, factory) => {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HexRules = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';
  const EMPTY = 0, BLACK = 1, WHITE = 2, AXIS_V = 'v', AXIS_H = 'h', HEX_R = 44, HEX_W = Math.sqrt(3) * HEX_R;
  const SIZES = Object.freeze([7, 9, 11, 13]);
  const OFFSETS = Object.freeze([[-1, 0], [1, 0], [0, -1], [0, 1], [-1, 1], [1, -1]].map(Object.freeze));
  const nbrCache = {}, isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v < hi;
  const chkN = n => { if (!isInt(n, 1, 14)) throw new RangeError('bad size'); };
  const chkC = c => { if (c !== BLACK && c !== WHITE) throw new RangeError('bad color'); };
  const chkB = (b, n) => {
    chkN(n);
    if (!(Array.isArray(b) || ArrayBuffer.isView(b)) || b.length !== n * n) throw new RangeError('bad board');
    for (let k = 0; k < b.length; k++) if (!isInt(b[k], 0, 3)) throw new RangeError('bad cell');
  };
  const cellCenter = (i, j) => ({ x: j * HEX_W + i * HEX_W / 2, y: i * 1.5 * HEX_R });
  const indexOf = (n, r, c) => { chkN(n); if (!isInt(r, 0, n) || !isInt(c, 0, n)) throw new RangeError('out of bounds'); return r * n + c; };
  const coordsOf = (n, i) => { chkN(n); if (!isInt(i, 0, n * n)) throw new RangeError('out of bounds'); return { r: Math.floor(i / n), c: i % n }; };
  const labelOf = (n, i) => { const { r, c } = coordsOf(n, i); return String.fromCharCode(65 + c) + (r + 1); };
  const labelToIndex = (n, s) => {
    chkN(n);
    const m = typeof s === 'string' && /^([A-Za-z]+)(\d+)$/.exec(s.trim());
    if (!m) return -1;
    let c = 0;
    for (const ch of m[1].toUpperCase()) c = c * 26 + (ch.charCodeAt(0) - 64);
    const col = c - 1, row = parseInt(m[2], 10) - 1;
    return isInt(row, 0, n) && isInt(col, 0, n) ? row * n + col : -1;
  };
  const neighbors = n => {
    chkN(n);
    if (nbrCache[n]) return nbrCache[n];
    const arr = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const l = [];
      for (const [dr, dc] of OFFSETS) if (isInt(i + dr, 0, n) && isInt(j + dc, 0, n)) l.push((i + dr) * n + j + dc);
      arr.push(Object.freeze(l));
    }
    return (nbrCache[n] = Object.freeze(arr));
  };
  const isNeighbor = (a, b, n) => neighbors(n)[a].includes(b);
  function findPath(b, n, c, ax) {
    chkB(b, n); chkC(c);
    if (ax !== AXIS_V && ax !== AXIS_H) throw new RangeError('bad axis');
    const nbr = neighbors(n), v = ax === AXIS_V, sFn = v ? i => i < n : i => i % n === 0, gFn = v ? i => i >= (n - 1) * n : i => i % n === n - 1;
    const prev = new Int32Array(n * n).fill(-1), seen = new Uint8Array(n * n), q = [];
    for (let i = 0; i < n * n; i++) if (b[i] === c && sFn(i)) { seen[i] = 1; q.push(i); }
    for (let h = 0; h < q.length; h++) {
      const cur = q[h];
      if (gFn(cur)) { const p = []; for (let x = cur; x !== -1; x = prev[x]) p.push(x); return p.reverse(); }
      for (const nb of nbr[cur]) if (!seen[nb] && b[nb] === c) { seen[nb] = 1; prev[nb] = cur; q.push(nb); }
    }
    return null;
  }
  const findWinPath = (b, n, c) => findPath(b, n, c, c === BLACK ? AXIS_V : AXIS_H);
  const hasWon = (b, n, c) => findWinPath(b, n, c) !== null;
  function winnerUnionFind(b, n) {
    chkB(b, n);
    const p = Int32Array.from({ length: n * n }, (_, i) => i);
    const find = x => { while (p[x] !== x) x = p[x] = p[p[x]]; return x; };
    const link = (x, y) => { if (b[x] && b[x] === b[y]) { const rx = find(x), ry = find(y); if (rx !== ry) p[rx] = ry; } };
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      const a = r * n + c;
      if (c + 1 < n) link(a, a + 1);
      if (r + 1 < n) link(a, a + n);
      if (r + 1 < n && c > 0) link(a, a + n - 1);
    }
    const won = (c, sFn, gFn) => {
      const roots = new Set();
      for (let i = 0; i < n * n; i++) if (b[i] === c && sFn(i)) roots.add(find(i));
      for (let i = 0; i < n * n; i++) if (b[i] === c && gFn(i) && roots.has(find(i))) return true;
      return false;
    };
    const bw = won(BLACK, i => i < n, i => i >= (n - 1) * n), ww = won(WHITE, i => i % n === 0, i => i % n === n - 1);
    return bw && ww ? -1 : bw ? BLACK : ww ? WHITE : EMPTY;
  }
  function createGame(n = 11, p1Color = BLACK, pieRule = true) {
    if (typeof pieRule !== 'boolean') throw new RangeError('bad pieRule');
    const state = { pie_rule: pieRule }, other = p => p === 'P1' ? 'P2' : 'P1';
    const canSwap = () => state.pie_rule && !state.over && state.history.length === 1 && state.history[0].type === 'move' && state.colors[state.turn] === WHITE;
    const reset = (sz, nextP1 = state.initial_colors.P1) => {
      chkN(sz); chkC(nextP1);
      const nb = new Uint8Array(sz * sz), nc = Object.freeze({ P1: nextP1, P2: nextP1 === BLACK ? WHITE : BLACK });
      Object.assign(state, { n: sz, version: 0, initial_colors: nc, board: nb, turn: nextP1 === BLACK ? 'P1' : 'P2', colors: nc, moves: [], history: [], over: false, winner: EMPTY, winPath: null });
    };
    reset(n, p1Color);
    Object.defineProperties(state, { swap_available: { enumerable: true, get: canSwap }, winner_player: { enumerable: true, get: () => state.over ? (state.colors.P1 === state.winner ? 'P1' : 'P2') : null } });
    const setWin = c => { const w = findWinPath(state.board, state.n, c); if (w) { state.over = true; state.winner = c; state.winPath = w; } };
    const doSwap = () => {
      if (!canSwap()) return false;
      const p = state.turn; state.colors = Object.freeze({ P1: state.colors.P2, P2: state.colors.P1 });
      state.history.push({ type: 'swap', player: p }); state.turn = other(p); state.version++; return true;
    };
    const play = idx => {
      if (state.over || !isInt(idx, 0, state.n * state.n) || state.board[idx]) return false;
      const p = state.turn, c = state.colors[p]; state.board[idx] = c;
      state.moves.push({ idx, player: p, color: c }); state.history.push({ type: 'move', idx, player: p, color: c });
      state.version++; state.turn = other(p); setWin(c); return true;
    };
    const undo = () => {
      if (!state.history.length) return null;
      const h = state.history.pop(); state.version++; state.turn = h.player;
      if (h.type === 'swap') { state.colors = state.initial_colors; return h; }
      state.board[h.idx] = EMPTY; state.moves.pop(); state.over = false; state.winner = EMPTY; state.winPath = null;
      const last = state.moves[state.moves.length - 1]; if (last) setWin(last.color); return h;
    };
    return { state, play, doSwap, undo, reset, newGame: (sz = state.n, col) => reset(sz, col) };
  }
  return { EMPTY, BLACK, WHITE, SIZES, OFFSETS, HEX_R, HEX_W, AXIS_V, AXIS_H, cellCenter, indexOf, coordsOf, labelOf, labelToIndex, neighbors, isNeighbor, findPath, findWinPath, hasWon, winnerUnionFind, createGame };
});
