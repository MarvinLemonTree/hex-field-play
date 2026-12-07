(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.HexEngine = api;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const SWAP = -1;
  const WIN_SCORE = 1_000_000;
  const DEFAULT_EXPLORATION = Math.SQRT2;
  const D3_PRIOR_STRENGTH = 2.0;
  const CLASSIC_NODE_CAP = 120_000;
  const TT_MAX_SIZE = 30_000;
  const MAX_UCT_NODES = 80_000;
  const EMPTY_INT16 = new Int16Array(0);
  const F4_ID = 'f4-proof-d3';

  const DIRS = [
    [-1, 0], [-1, 1],
    [0, -1], [0, 1],
    [1, -1], [1, 0]
  ];

  const BRIDGE_OFFSETS = [
    [-2, 1, -1, 0, -1, 1],
    [-1, 2, -1, 1, 0, 1],
    [1, 1, 0, 1, 1, 0],
    [2, -1, 1, 0, 1, -1],
    [1, -2, 1, -1, 0, -1],
    [-1, -1, 0, -1, -1, 0]
  ];

  const tableCache = new Map();

  function nowMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function hashString(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h || 1;
  }

  function makeRng(seedInput) {
    let s = (typeof seedInput === 'string' ? hashString(seedInput) : (seedInput >>> 0)) || 0x9e3779b9;
    return function nextFloat() {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function opponent(color) {
    return color === BLACK ? WHITE : BLACK;
  }

  function getTables(n) {
    let cached = tableCache.get(n);
    if (cached) return cached;
    const nn = n * n;
    const nbrs = new Array(nn);
    const edgeBridges = [];
    const mid = (n - 1) / 2;
    const centerBias = new Float64Array(nn);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const idx = r * n + c;
        const list = [];
        for (let k = 0; k < 6; k++) {
          const nr = r + DIRS[k][0];
          const nc = c + DIRS[k][1];
          if (nr >= 0 && nr < n && nc >= 0 && nc < n) {
            list.push(nr * n + nc);
          }
        }
        nbrs[idx] = Int16Array.from(list);
        const dr = Math.abs(r - mid);
        const dc = Math.abs(c - mid);
        centerBias[idx] = Math.max(0, 1 - (dr + dc) / Math.max(1, n));

        for (let b = 0; b < 6; b++) {
          const bo = BRIDGE_OFFSETS[b];
          const br = r + bo[0], bc = c + bo[1];
          if (br < 0 || br >= n || bc < 0 || bc >= n) continue;
          const bIdx = br * n + bc;
          if (idx >= bIdx) continue;
          const c1 = (r + bo[2]) * n + (c + bo[3]);
          const c2 = (r + bo[4]) * n + (c + bo[5]);
          edgeBridges.push([idx, bIdx, c1, c2]);
        }
      }
    }

    // Center-first default move order for search pruning
    const centerOrder = Array.from({ length: nn }, (_, i) => i).sort((a, b) => centerBias[b] - centerBias[a] || a - b);

    // Deterministic Zobrist keys (hi 21 bits, lo 32 bits -> exact 53-bit integer)
    const zRng = makeRng(`zobrist:${n}`);
    const zobrist = new Uint32Array(nn * 3 * 2);
    for (let i = 0; i < zobrist.length; i++) {
      zobrist[i] = Math.floor(zRng() * 4294967296) >>> 0;
    }

    // Reusable scratch buffers (safe within single-threaded worker/sync call)
    cached = {
      n,
      nn,
      nbrs,
      edgeBridges,
      centerBias,
      centerOrder: Int16Array.from(centerOrder),
      zobrist,
      // UF scratch for rollout/connectivity checks (max 169 + 2 = 171)
      ufParent: new Int16Array(nn + 2),
      ufRank: new Uint8Array(nn + 2),
      // Deque + dist scratch for 0-1 BFS (no allocation in hot loops)
      bfsDist: new Int16Array(nn),
      bfsSeen: new Int32Array(nn),
      bfsStamp: 0,
      bfsDeque: new Int16Array(nn * 4 + 16),
      dfsStack: new Int16Array(nn),
      simBoard: new Uint8Array(nn),
      simEmpty: new Int16Array(nn)
    };
    tableCache.set(n, cached);
    return cached;
  }

  function hasWon(board, n, color) {
    const T = getTables(n);
    const { nn, nbrs, bfsSeen, dfsStack } = T;
    const stamp = ++T.bfsStamp;
    let sp = 0;
    if (color === BLACK) {
      for (let c = 0; c < n; c++) {
        if (board[c] === BLACK) {
          bfsSeen[c] = stamp;
          dfsStack[sp++] = c;
        }
      }
      const targetRowStart = (n - 1) * n;
      while (sp > 0) {
        const cur = dfsStack[--sp];
        if (cur >= targetRowStart) return true;
        const nb = nbrs[cur];
        for (let k = 0; k < nb.length; k++) {
          const nxt = nb[k];
          if (bfsSeen[nxt] !== stamp && board[nxt] === BLACK) {
            bfsSeen[nxt] = stamp;
            dfsStack[sp++] = nxt;
          }
        }
      }
      return false;
    } else {
      for (let r = 0; r < n; r++) {
        const idx = r * n;
        if (board[idx] === WHITE) {
          bfsSeen[idx] = stamp;
          dfsStack[sp++] = idx;
        }
      }
      while (sp > 0) {
        const cur = dfsStack[--sp];
        if (cur % n === n - 1) return true;
        const nb = nbrs[cur];
        for (let k = 0; k < nb.length; k++) {
          const nxt = nb[k];
          if (bfsSeen[nxt] !== stamp && board[nxt] === WHITE) {
            bfsSeen[nxt] = stamp;
            dfsStack[sp++] = nxt;
          }
        }
      }
      return false;
    }
  }

  function findWinPath(board, n, color) {
    const T = getTables(n);
    const { nn, nbrs } = T;
    const parent = new Int16Array(nn);
    parent.fill(-2);
    const queue = new Int16Array(nn);
    let qh = 0, qt = 0;
    if (color === BLACK) {
      for (let c = 0; c < n; c++) {
        if (board[c] === BLACK) {
          parent[c] = -1;
          queue[qt++] = c;
        }
      }
      const targetStart = (n - 1) * n;
      while (qh < qt) {
        const cur = queue[qh++];
        if (cur >= targetStart) {
          const out = [];
          for (let x = cur; x !== -1; x = parent[x]) out.push(x);
          out.reverse();
          return out;
        }
        const nb = nbrs[cur];
        for (let k = 0; k < nb.length; k++) {
          const nxt = nb[k];
          if (parent[nxt] === -2 && board[nxt] === BLACK) {
            parent[nxt] = cur;
            queue[qt++] = nxt;
          }
        }
      }
    } else {
      for (let r = 0; r < n; r++) {
        const idx = r * n;
        if (board[idx] === WHITE) {
          parent[idx] = -1;
          queue[qt++] = idx;
        }
      }
      while (qh < qt) {
        const cur = queue[qh++];
        if (cur % n === n - 1) {
          const out = [];
          for (let x = cur; x !== -1; x = parent[x]) out.push(x);
          out.reverse();
          return out;
        }
        const nb = nbrs[cur];
        for (let k = 0; k < nb.length; k++) {
          const nxt = nb[k];
          if (parent[nxt] === -2 && board[nxt] === WHITE) {
            parent[nxt] = cur;
            queue[qt++] = nxt;
          }
        }
      }
    }
    return null;
  }

  // Fast 0-1 BFS returning minimum empty cells required for `color` to connect (or Infinity if blocked)
  function connectionDistance(board, n, color) {
    const T = getTables(n);
    const { nn, nbrs, bfsDist, bfsDeque } = T;
    const INF = 10000;
    bfsDist.fill(INF);
    let head = nn * 2;
    let tail = nn * 2;

    if (color === BLACK) {
      for (let c = 0; c < n; c++) {
        const cell = board[c];
        if (cell === BLACK) {
          bfsDist[c] = 0;
          bfsDeque[--head] = c;
        } else if (cell === EMPTY) {
          bfsDist[c] = 1;
          bfsDeque[tail++] = c;
        }
      }
      const targetStart = (n - 1) * n;
      while (head < tail) {
        const u = bfsDeque[head++];
        const d = bfsDist[u];
        if (u >= targetStart) return d;
        const nb = nbrs[u];
        for (let k = 0; k < nb.length; k++) {
          const v = nb[k];
          const vc = board[v];
          if (vc !== BLACK && vc !== EMPTY) continue;
          const nd = d + (vc === EMPTY ? 1 : 0);
          if (nd < bfsDist[v]) {
            bfsDist[v] = nd;
            if (vc === BLACK) bfsDeque[--head] = v;
            else bfsDeque[tail++] = v;
          }
        }
      }
      return INF;
    } else {
      for (let r = 0; r < n; r++) {
        const idx = r * n;
        const cell = board[idx];
        if (cell === WHITE) {
          bfsDist[idx] = 0;
          bfsDeque[--head] = idx;
        } else if (cell === EMPTY) {
          bfsDist[idx] = 1;
          bfsDeque[tail++] = idx;
        }
      }
      while (head < tail) {
        const u = bfsDeque[head++];
        const d = bfsDist[u];
        if (u % n === n - 1) return d;
        const nb = nbrs[u];
        for (let k = 0; k < nb.length; k++) {
          const v = nb[k];
          const vc = board[v];
          if (vc !== WHITE && vc !== EMPTY) continue;
          const nd = d + (vc === EMPTY ? 1 : 0);
          if (nd < bfsDist[v]) {
            bfsDist[v] = nd;
            if (vc === WHITE) bfsDeque[--head] = v;
            else bfsDeque[tail++] = v;
          }
        }
      }
      return INF;
    }
  }

  function evaluate(board, n, perspective) {
    const opp = opponent(perspective);
    const myD = connectionDistance(board, n, perspective);
    if (myD === 0) return WIN_SCORE;
    const oppD = connectionDistance(board, n, opp);
    if (oppD === 0) return -WIN_SCORE;
    if (myD >= 10000 && oppD >= 10000) return 0;
    if (myD >= 10000) return -WIN_SCORE + 100;
    if (oppD >= 10000) return WIN_SCORE - 100;
    // Also add tiny positional centrality tiebreaker so symmetric trees pick solid center moves
    const T = getTables(n);
    let pos = 0;
    for (let i = 0; i < T.nn; i++) {
      if (board[i] === perspective) pos += T.centerBias[i];
      else if (board[i] === opp) pos -= T.centerBias[i];
    }
    return (oppD - myD) * 100 + pos;
  }

  function actionObj(action, n) {
    if (action === SWAP) return { type: 'SWAP', row: null, col: null };
    return { type: 'PLACE', row: Math.floor(action / n), col: action % n };
  }

  function ufFind(parent, x) {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }

  function ufUnion(parent, rank, a, b) {
    let ra = ufFind(parent, a);
    let rb = ufFind(parent, b);
    if (ra === rb) return;
    if (rank[ra] < rank[rb]) {
      const t = ra; ra = rb; rb = t;
    }
    parent[rb] = ra;
    if (rank[ra] === rank[rb]) rank[ra]++;
  }

  // Determine if BLACK won on a completely filled board (no empty cells => exactly one winner)
  function blackWonFilledBoard(simBoard, T) {
    const { n, nn, nbrs, ufParent, ufRank } = T;
    const TOP = nn;
    const BOT = nn + 1;
    for (let i = 0; i < nn + 2; i++) {
      ufParent[i] = i;
      ufRank[i] = 0;
    }
    for (let c = 0; c < n; c++) {
      if (simBoard[c] === BLACK) ufUnion(ufParent, ufRank, c, TOP);
      const botIdx = (n - 1) * n + c;
      if (simBoard[botIdx] === BLACK) ufUnion(ufParent, ufRank, botIdx, BOT);
    }
    for (let i = 0; i < nn; i++) {
      if (simBoard[i] !== BLACK) continue;
      const nb = nbrs[i];
      for (let k = 0; k < nb.length; k++) {
        const j = nb[k];
        if (j > i && simBoard[j] === BLACK) {
          ufUnion(ufParent, ufRank, i, j);
        }
      }
    }
    return ufFind(ufParent, TOP) === ufFind(ufParent, BOT);
  }

  function isSwapAvailable(state) {
    if (state.over || state.pie_rule === false) return false;
    if (typeof state.swap_available === 'boolean') return state.swap_available;
    const hist = state.history || [];
    if (hist.some(h => h.type === 'swap')) return false;
    let stones = 0;
    for (let i = 0; i < state.board.length; i++) if (state.board[i] !== EMPTY) stones++;
    return stones === 1;
  }

  function resolveAiColor(state) {
    if (state.to_move === BLACK || state.to_move === WHITE) return state.to_move;
    if (state.turn && state.colors && (state.colors[state.turn] === BLACK || state.colors[state.turn] === WHITE)) {
      return state.colors[state.turn];
    }
    // Derive from stone count if needed
    let b = 0, w = 0;
    for (let i = 0; i < state.board.length; i++) {
      if (state.board[i] === BLACK) b++;
      else if (state.board[i] === WHITE) w++;
    }
    return b <= w ? BLACK : WHITE;
  }

  function getLegalActions(board, n, swapAllowed) {
    const out = [];
    if (swapAllowed) out.push(SWAP);
    for (let i = 0; i < n * n; i++) {
      if (board[i] === EMPTY) out.push(i);
    }
    return out;
  }

  // ==================== UCT (MCTS + UCB1 + optional D3 prior) ====================
  function runUctSearch(board, n, toPlace, swapAllowed, budgetS, seedKey, options = {}) {
    const startMs = nowMs();
    const budgetMs = Math.max(0.5, (Number(budgetS) || 0.1) * 1000);
    const deadlineMs = startMs + budgetMs;
    const T = getTables(n);
    const rng = makeRng(seedKey);
    const priorScores = options.priorScores || null;
    const priorStrength = options.priorStrength || D3_PRIOR_STRENGTH;
    const restrictedActions = options.restrictedActions || null;

    if (hasWon(board, n, BLACK) || hasWon(board, n, WHITE)) {
      return {
        action: { type: 'PLACE', row: null, col: null },
        elapsed_s: (nowMs() - startMs) / 1000,
        simulations: 0,
        stop_reason: 'GAME_OVER',
        score: 0,
        root_stats: []
      };
    }

    const rootLegal = restrictedActions ? restrictedActions.slice() : getLegalActions(board, n, swapAllowed);
    if (rootLegal.length === 0) {
      return {
        action: { type: 'PLACE', row: null, col: null },
        elapsed_s: (nowMs() - startMs) / 1000,
        simulations: 0,
        stop_reason: 'GAME_OVER',
        score: 0,
        root_stats: []
      };
    }

    // Order untried root actions: highest prior first (or shuffled for random exploration on tiny budget)
    const rootUntried = rootLegal.slice();
    for (let i = rootUntried.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = rootUntried[i]; rootUntried[i] = rootUntried[j]; rootUntried[j] = tmp;
    }
    if (priorScores) {
      rootUntried.sort((a, b) => (priorScores.get(b) || 0) - (priorScores.get(a) || 0));
      // Keep highest-prior at end for .pop() O(1) expansion
      rootUntried.reverse();
    }

    const baseEmpty = [];
    for (let i = 0; i < T.nn; i++) if (board[i] === EMPTY) baseEmpty.push(i);

    const rootNode = {
      action: null,
      parent: null,
      toPlace,
      winColorForMover: null,
      untried: Int16Array.from(rootUntried),
      untriedLen: rootUntried.length,
      children: [],
      expanded: true,
      visits: 0,
      wins: 0,
      prior: 0
    };

    const simBoard = T.simBoard;
    const simEmpty = T.simEmpty;
    let simulations = 0;
    let nodeCount = 1;
    const minSims = 1;

    while (simulations < minSims || nowMs() < deadlineMs) {
      // 1. Initialize working board from root
      for (let i = 0; i < T.nn; i++) simBoard[i] = board[i];
      let node = rootNode;

      // 2. Selection: descend fully-expanded interior nodes (or capped nodes) via UCB1
      while (
        node.children !== null &&
        node.children.length > 0 &&
        (node.untriedLen === 0 || nodeCount >= MAX_UCT_NODES)
      ) {
        if (nodeCount >= MAX_UCT_NODES && node.untriedLen > 0) {
          node.untried = EMPTY_INT16;
          node.untriedLen = 0;
        }
        const logN = Math.log(node.visits || 1);
        let bestChild = null;
        let bestUcb = -1e18;
        const ch = node.children;
        const chLen = ch.length;
        const isRootWithPrior = node === rootNode && priorScores !== null;
        for (let k = 0; k < chLen; k++) {
          const c = ch[k];
          const q = c.wins / c.visits;
          const u = DEFAULT_EXPLORATION * Math.sqrt(logN / c.visits);
          const p = isRootWithPrior ? (c.prior * priorStrength) / (1 + c.visits) : 0;
          const score = q + u + p;
          if (score > bestUcb) {
            bestUcb = score;
            bestChild = c;
          }
        }
        node = bestChild;
        if (node.action !== SWAP) {
          simBoard[node.action] = node.winColorForMover;
        }
      }

      // 3. Lazy Materialization & Expansion (avoid eager leaf arrays; hard-cap nodes for Web Worker memory safety)
      if (!node.expanded && nodeCount < MAX_UCT_NODES) {
        let ecLeaf = 0;
        for (let i = 0; i < T.nn; i++) {
          if (simBoard[i] === EMPTY) simEmpty[ecLeaf++] = i;
        }
        node.expanded = true;
        if (ecLeaf > 0) {
          const arr = new Int16Array(ecLeaf);
          for (let i = 0; i < ecLeaf; i++) arr[i] = simEmpty[i];
          for (let i = ecLeaf - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
          }
          node.untried = arr;
          node.untriedLen = ecLeaf;
          node.children = [];
        } else {
          node.untried = EMPTY_INT16;
          node.untriedLen = 0;
          node.children = null;
        }
      }

      if (node.untriedLen > 0 && nodeCount < MAX_UCT_NODES) {
        const act = node.untried[--node.untriedLen];
        if (node.untriedLen === 0) node.untried = EMPTY_INT16;
        let nextToPlace;
        let winColorForMover;
        if (act === SWAP) {
          // Mover claims existing single BLACK stone; opponent (WHITE) plays next
          winColorForMover = BLACK;
          nextToPlace = WHITE;
        } else {
          winColorForMover = node.toPlace;
          simBoard[act] = node.toPlace;
          nextToPlace = opponent(node.toPlace);
        }

        const child = {
          action: act,
          parent: node,
          toPlace: nextToPlace,
          winColorForMover,
          untried: null,
          untriedLen: 0,
          children: null,
          expanded: false,
          visits: 0,
          wins: 0,
          prior: (node === rootNode && priorScores) ? (priorScores.get(act) || 0) : 0
        };
        node.children.push(child);
        nodeCount++;
        node = child;
      }

      // 4. Fast Random Rollout using Fisher-Yates on simEmpty
      let ec = 0;
      for (let i = 0; i < T.nn; i++) {
        if (simBoard[i] === EMPTY) simEmpty[ec++] = i;
      }
      for (let i = ec - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = simEmpty[i]; simEmpty[i] = simEmpty[j]; simEmpty[j] = tmp;
      }
      let turnCol = node.toPlace;
      for (let i = 0; i < ec; i++) {
        simBoard[simEmpty[i]] = turnCol;
        turnCol = turnCol === BLACK ? WHITE : BLACK;
      }
      const winner = blackWonFilledBoard(simBoard, T) ? BLACK : WHITE;

      // 5. Backpropagation
      for (let cur = node; cur !== null; cur = cur.parent) {
        cur.visits++;
        if (cur.winColorForMover === winner) cur.wins++;
      }
      simulations++;
    }

    const children = rootNode.children.slice().sort((a, b) => {
      if (b.visits !== a.visits) return b.visits - a.visits;
      if (b.wins !== a.wins) return b.wins - a.wins;
      return a.action - b.action;
    });

    const bestChild = children[0];
    const bestAct = bestChild ? bestChild.action : rootLegal[0];
    const bestWinRate = bestChild && bestChild.visits > 0 ? bestChild.wins / bestChild.visits : 0;

    const rootStats = children.map(c => ({
      action: actionObj(c.action, n),
      visits: c.visits,
      wins: c.wins,
      win_rate: c.visits > 0 ? Number((c.wins / c.visits).toFixed(4)) : 0
    }));

    return {
      action: actionObj(bestAct, n),
      elapsed_s: Number(((nowMs() - startMs) / 1000).toFixed(4)),
      simulations,
      stop_reason: simulations > 0 ? 'TIME_BUDGET' : 'NO_SIMULATION',
      score: Number(bestWinRate.toFixed(4)),
      root_stats: rootStats
    };
  }

  // ==================== CLASSIC SEARCH (Minimax / Alpha-Beta / Opt) ====================
  const ABORT_SIGNAL = { abort: true };

  function computeZobrist(board, T) {
    let h1 = 0 >>> 0, h2 = 0 >>> 0;
    const z = T.zobrist;
    for (let i = 0; i < T.nn; i++) {
      const c = board[i];
      if (c !== EMPTY) {
        const off = (i * 3 + c) * 2;
        h1 = (h1 ^ z[off]) >>> 0;
        h2 = (h2 ^ z[off + 1]) >>> 0;
      }
    }
    return ((h1 & 0x1fffff) * 4294967296) + (h2 >>> 0);
  }

  function orderedMoves(board, T, swapAllowed, ttBest, killer1, killer2) {
    const out = [];
    if (ttBest !== undefined && ttBest !== null) {
      if (ttBest === SWAP ? swapAllowed : board[ttBest] === EMPTY) out.push(ttBest);
    }
    if (killer1 !== undefined && killer1 !== null && killer1 !== ttBest && killer1 !== SWAP && board[killer1] === EMPTY) {
      out.push(killer1);
    }
    if (killer2 !== undefined && killer2 !== null && killer2 !== ttBest && killer2 !== killer1 && killer2 !== SWAP && board[killer2] === EMPTY) {
      out.push(killer2);
    }
    if (swapAllowed && ttBest !== SWAP) out.push(SWAP);
    const co = T.centerOrder;
    for (let i = 0; i < co.length; i++) {
      const idx = co[i];
      if (board[idx] === EMPTY && idx !== ttBest && idx !== killer1 && idx !== killer2) {
        out.push(idx);
      }
    }
    return out;
  }

  function runClassicSearch(mode, board, n, aiColor, swapAllowed, budgetS) {
    const startMs = nowMs();
    const budgetMs = Math.max(5, (Number(budgetS) || 0.5) * 1000);
    const deadlineMs = startMs + budgetMs;
    const T = getTables(n);
    const maxDepth = mode === 'minimax-basic' ? 2 : mode === 'alphabeta-basic' ? 3 : 7;
    const usePruning = mode !== 'minimax-basic';
    const useOptimization = mode === 'alphabeta-optimized';

    const legal = getLegalActions(board, n, swapAllowed);
    if (legal.length === 0) {
      return {
        action: { type: 'PLACE', row: null, col: null },
        elapsed_s: 0,
        nodes: 0,
        completed_depth: 0,
        stop_reason: 'GAME_OVER',
        score: 0
      };
    }

    const work = Uint8Array.from(board);
    const tt = useOptimization ? new Map() : null;
    const killers = useOptimization ? Array.from({ length: 16 }, () => [null, null]) : null;
    let totalNodes = 0;
    let bestMove = legal[Math.floor(legal.length / 2)];
    let bestScore = 0;
    let completedDepth = 0;
    let stopReason = 'COMPLETED_MAX_DEPTH';
    let allowAbort = false;

    let zKey = useOptimization ? computeZobrist(work, T) : 0;
    function toggleZobrist(idx, col) {
      // Exact 53-bit XOR via 21+32 split since JS bitwise ^ is 32-bit
      const off = (idx * 3 + col) * 2;
      const hi = Math.floor(zKey / 4294967296) ^ (T.zobrist[off] & 0x1fffff);
      const lo = (zKey >>> 0) ^ T.zobrist[off + 1];
      zKey = ((hi & 0x1fffff) * 4294967296) + (lo >>> 0);
    }

    function checkStop() {
      if (allowAbort && ((totalNodes & 63) === 0)) {
        if (totalNodes >= CLASSIC_NODE_CAP) {
          stopReason = 'NODE_CAP';
          throw ABORT_SIGNAL;
        }
        if (nowMs() >= deadlineMs) {
          stopReason = 'TIME_BUDGET';
          throw ABORT_SIGNAL;
        }
      }
    }

    function searchNode(depth, alpha, beta, maximizing, toPlace, evalPersp, ply) {
      totalNodes++;
      checkStop();

      if (hasWon(work, n, evalPersp)) return WIN_SCORE + depth;
      if (hasWon(work, n, opponent(evalPersp))) return -WIN_SCORE - depth;
      if (depth === 0) return evaluate(work, n, evalPersp);

      let ttBest = null;
      const hashKey = useOptimization ? (zKey + (maximizing ? 0.5 : 0)) : 0;
      if (tt) {
        const entry = tt.get(hashKey);
        if (entry) {
          ttBest = entry.best;
          if (entry.depth >= depth) {
            if (entry.flag === 0) return entry.score;
            if (entry.flag === 1 && entry.score > alpha) alpha = entry.score;
            else if (entry.flag === 2 && entry.score < beta) beta = entry.score;
            if (alpha >= beta) return entry.score;
          }
        }
      }

      let moves;
      if (useOptimization) {
        moves = orderedMoves(work, T, false, ttBest, killers[ply]?.[0], killers[ply]?.[1]);
      } else {
        moves = [];
        const co = T.centerOrder;
        for (let i = 0; i < co.length; i++) if (work[co[i]] === EMPTY) moves.push(co[i]);
      }

      if (moves.length === 0) return evaluate(work, n, evalPersp);

      const origAlpha = alpha;
      let localBest = moves[0];
      let bestVal = maximizing ? -Infinity : Infinity;
      const nextToPlace = opponent(toPlace);

      for (let i = 0; i < moves.length; i++) {
        const mv = moves[i];
        work[mv] = toPlace;
        if (useOptimization) toggleZobrist(mv, toPlace);
        const val = searchNode(depth - 1, alpha, beta, !maximizing, nextToPlace, evalPersp, ply + 1);
        if (useOptimization) toggleZobrist(mv, toPlace);
        work[mv] = EMPTY;

        if (maximizing) {
          if (val > bestVal) {
            bestVal = val;
            localBest = mv;
          }
          if (usePruning) {
            if (val > alpha) alpha = val;
            if (alpha >= beta) {
              if (killers && killers[ply] && mv !== killers[ply][0]) {
                killers[ply][1] = killers[ply][0];
                killers[ply][0] = mv;
              }
              break;
            }
          }
        } else {
          if (val < bestVal) {
            bestVal = val;
            localBest = mv;
          }
          if (usePruning) {
            if (val < beta) beta = val;
            if (alpha >= beta) {
              if (killers && killers[ply] && mv !== killers[ply][0]) {
                killers[ply][1] = killers[ply][0];
                killers[ply][0] = mv;
              }
              break;
            }
          }
        }
      }

      if (tt) {
        if (tt.size >= TT_MAX_SIZE) tt.clear();
        const flag = bestVal <= origAlpha ? 2 : bestVal >= beta ? 1 : 0;
        tt.set(hashKey, { depth, score: bestVal, flag, best: localBest });
      }
      return bestVal;
    }

    try {
      for (let d = 1; d <= maxDepth; d++) {
        // Depth 1 must complete so fallback move is always meaningfully chosen
        allowAbort = d > 1;
        const rootMoves = useOptimization
          ? orderedMoves(work, T, swapAllowed, bestMove, killers[0][0], killers[0][1])
          : getLegalActions(work, n, swapAllowed);

        let iterBest = rootMoves[0];
        let iterBestVal = -Infinity;
        let alpha = -Infinity;
        const beta = Infinity;

        for (let i = 0; i < rootMoves.length; i++) {
          const mv = rootMoves[i];
          let val;
          if (mv === SWAP) {
            // After SWAP, mover becomes BLACK; opponent (WHITE) minimizes BLACK score
            val = searchNode(d - 1, alpha, beta, false, WHITE, BLACK, 1);
          } else {
            work[mv] = aiColor;
            if (useOptimization) toggleZobrist(mv, aiColor);
            val = searchNode(d - 1, alpha, beta, false, opponent(aiColor), aiColor, 1);
            if (useOptimization) toggleZobrist(mv, aiColor);
            work[mv] = EMPTY;
          }
          if (val > iterBestVal) {
            iterBestVal = val;
            iterBest = mv;
          }
          if (usePruning && val > alpha) alpha = val;
        }

        bestMove = iterBest;
        bestScore = iterBestVal;
        completedDepth = d;

        if (Math.abs(bestScore) >= WIN_SCORE - 50) {
          stopReason = 'EXACT_TERMINAL';
          break;
        }
        if (nowMs() >= deadlineMs) {
          stopReason = 'TIME_BUDGET';
          break;
        }
      }
    } catch (sig) {
      if (sig !== ABORT_SIGNAL) throw sig;
    }

    return {
      action: actionObj(bestMove, n),
      elapsed_s: Number(((nowMs() - startMs) / 1000).toFixed(4)),
      nodes: totalNodes,
      completed_depth: completedDepth,
      stop_reason: stopReason,
      score: Number(bestScore.toFixed(2))
    };
  }

  // ==================== CONNECTION ANALYSIS (Bridges + Shortest Chain) ====================
  function analyzeBridges(board, n, color) {
    const T = getTables(n);
    const bridges = [];
    for (let k = 0; k < T.edgeBridges.length; k++) {
      const [a, b, c1, c2] = T.edgeBridges[k];
      if (board[a] !== color || board[b] !== color) continue;
      const v1 = board[c1];
      const v2 = board[c2];
      let condition;
      let repair_cell = null;
      if (v1 === color || v2 === color) {
        condition = 'LOCALLY_CONNECTED';
      } else if (v1 === EMPTY && v2 === EMPTY) {
        condition = 'TWO_EMPTY_CARRIERS';
      } else if (v1 === EMPTY) {
        condition = 'ONE_CARRIER_ATTACKED';
        repair_cell = c1;
      } else if (v2 === EMPTY) {
        condition = 'ONE_CARRIER_ATTACKED';
        repair_cell = c2;
      } else {
        condition = 'BOTH_CARRIERS_BLOCKED';
      }
      bridges.push({
        endpoints: [a, b],
        carriers: [c1, c2],
        condition,
        repair_cell
      });
    }
    return bridges;
  }

  function analyzeConnection(board, n, color) {
    const T = getTables(n);
    const { nn, nbrs } = T;
    const INF = 10000;
    const dist = new Int16Array(nn);
    const parent = new Int16Array(nn);
    dist.fill(INF);
    parent.fill(-2);
    const deque = new Int16Array(nn * 4 + 16);
    let head = nn * 2;
    let tail = nn * 2;

    if (color === BLACK) {
      for (let c = 0; c < n; c++) {
        if (board[c] === BLACK) {
          dist[c] = 0; parent[c] = -1; deque[--head] = c;
        } else if (board[c] === EMPTY) {
          dist[c] = 1; parent[c] = -1; deque[tail++] = c;
        }
      }
    } else {
      for (let r = 0; r < n; r++) {
        const idx = r * n;
        if (board[idx] === WHITE) {
          dist[idx] = 0; parent[idx] = -1; deque[--head] = idx;
        } else if (board[idx] === EMPTY) {
          dist[idx] = 1; parent[idx] = -1; deque[tail++] = idx;
        }
      }
    }

    let bestGoal = -1;
    let bestCost = INF;

    while (head < tail) {
      const u = deque[head++];
      const d = dist[u];
      const isGoal = color === BLACK ? (u >= (n - 1) * n) : (u % n === n - 1);
      if (isGoal) {
        bestGoal = u;
        bestCost = d;
        break;
      }
      const nb = nbrs[u];
      for (let k = 0; k < nb.length; k++) {
        const v = nb[k];
        const vc = board[v];
        if (vc !== color && vc !== EMPTY) continue;
        const nd = d + (vc === EMPTY ? 1 : 0);
        if (nd < dist[v]) {
          dist[v] = nd;
          parent[v] = u;
          if (vc === color) deque[--head] = v;
          else deque[tail++] = v;
        }
      }
    }

    const path = [];
    const emptyCells = [];
    if (bestGoal !== -1) {
      for (let cur = bestGoal; cur !== -1; cur = parent[cur]) {
        path.push(cur);
        if (board[cur] === EMPTY) emptyCells.push(cur);
      }
      path.reverse();
      emptyCells.reverse();
    }

    return {
      color,
      reachable: bestGoal !== -1,
      cost: bestGoal !== -1 ? bestCost : null,
      path,
      empty_cells: emptyCells,
      operation_id: 'connection-path-empty-choice-v1',
      evidence_kind: 'HEURISTIC_NOT_A_PROOF'
    };
  }

  function analyzeState(state) {
    const n = state.n;
    const board = state.board;
    return {
      n,
      black: {
        bridges: analyzeBridges(board, n, BLACK),
        connection: analyzeConnection(board, n, BLACK)
      },
      white: {
        bridges: analyzeBridges(board, n, WHITE),
        connection: analyzeConnection(board, n, WHITE)
      },
      operation_id: 'connection-analysis-v1',
      evidence_kind: 'HEURISTIC_NOT_A_PROOF'
    };
  }

  // ==================== F4 PROOF + D3 GUIDANCE (11x11 ONLY) ====================
  function immediateWinningCells(work, n, color) {
    const wins = [];
    const nn = n * n;
    for (let i = 0; i < nn; i++) {
      if (work[i] !== EMPTY) continue;
      work[i] = color;
      const won = hasWon(work, n, color);
      work[i] = EMPTY;
      if (won) wins.push(i);
    }
    return wins;
  }

  function runF4ProofD3(board, n, aiColor, swapAllowed, budgetS, seedKey) {
    if (n !== 11) {
      throw new Error('f4-proof-d3 仅支持 11×11 棋盘');
    }
    const startMs = nowMs();
    const totalBudgetS = Math.max(0.05, Number(budgetS) || 1.0);
    const totalBudgetMs = totalBudgetS * 1000;
    const T = getTables(n);

    if (hasWon(board, n, BLACK) || hasWon(board, n, WHITE)) {
      return {
        action: { type: 'PLACE', row: null, col: null },
        elapsed_s: 0,
        simulations: 0,
        stop_reason: 'GAME_OVER',
        score: 0,
        statistics: {
          root_stats: [],
          tactics: { status: 'GAME_OVER', all_actions_classified: true },
          guidance: { status: 'UNAVAILABLE' },
          selection: { reason: 'NO_CERTIFIED_RESTRICTION' }
        }
      };
    }

    // Opening swap phase: delegate directly to UCT across SWAP + placements
    if (swapAllowed) {
      const uctRes = runUctSearch(board, n, aiColor, true, totalBudgetS, seedKey);
      return {
        action: uctRes.action,
        elapsed_s: Number(((nowMs() - startMs) / 1000).toFixed(4)),
        simulations: uctRes.simulations,
        stop_reason: uctRes.stop_reason,
        score: uctRes.score,
        statistics: {
          root_stats: uctRes.root_stats,
          tactics: { status: 'OPENING_SWAP_UNANALYZED', all_actions_classified: false },
          guidance: { status: 'UNAVAILABLE' },
          selection: { reason: 'OPENING_SWAP_UNANALYZED' }
        }
      };
    }

    const work = Uint8Array.from(board);
    const opp = opponent(aiColor);
    const legal = getLegalActions(work, n, false);

    // Phase 1: Immediate 1-ply win proof
    const myWins = immediateWinningCells(work, n, aiColor);
    if (myWins.length > 0) {
      const winAct = myWins[0];
      return {
        action: actionObj(winAct, n),
        elapsed_s: Number(((nowMs() - startMs) / 1000).toFixed(4)),
        simulations: 0,
        stop_reason: 'PROVEN_WIN',
        score: 1.0,
        statistics: {
          root_stats: [{ action: actionObj(winAct, n), visits: 1, wins: 1, win_rate: 1.0 }],
          tactics: {
            status: 'COMPLETED',
            all_actions_classified: true,
            proven_win_count: myWins.length,
            proven_loss_count: 0,
            safe_action_count: myWins.length
          },
          guidance: { status: 'SKIPPED_PROVEN_WIN' },
          selection: { reason: 'PROVEN_IMMEDIATE_WIN' }
        }
      };
    }

    // Phase 2: Fork win proof (2-ply) + Short loss filtering (respect 20% or max 80ms tactical cap)
    const tacticDeadline = startMs + Math.min(80, totalBudgetMs * 0.25);
    let forkWin = null;
    const safeActions = [];
    const provenLosses = [];
    let allClassified = true;

    for (let i = 0; i < legal.length; i++) {
      const a = legal[i];
      if (nowMs() >= tacticDeadline && i > 0) {
        allClassified = false;
        // Retain remaining unverified candidates so we never prune without proof
        for (let k = i; k < legal.length; k++) safeActions.push(legal[k]);
        break;
      }

      work[a] = aiColor;
      const oppWinsAfter = immediateWinningCells(work, n, opp);
      if (oppWinsAfter.length > 0) {
        provenLosses.push(a);
        work[a] = EMPTY;
        continue;
      }

      // Check if AI creates >= 2 immediate winning cells (unstoppable fork!)
      const myNextWins = immediateWinningCells(work, n, aiColor);
      if (myNextWins.length >= 2) {
        forkWin = a;
        work[a] = EMPTY;
        break;
      }

      safeActions.push(a);
      work[a] = EMPTY;
    }

    if (forkWin !== null) {
      return {
        action: actionObj(forkWin, n),
        elapsed_s: Number(((nowMs() - startMs) / 1000).toFixed(4)),
        simulations: 0,
        stop_reason: 'PROVEN_WIN',
        score: 1.0,
        statistics: {
          root_stats: [{ action: actionObj(forkWin, n), visits: 1, wins: 1, win_rate: 1.0 }],
          tactics: {
            status: 'COMPLETED',
            all_actions_classified: true,
            proven_win_count: 1,
            proven_loss_count: provenLosses.length,
            safe_action_count: 1
          },
          guidance: { status: 'SKIPPED_PROVEN_WIN' },
          selection: { reason: 'PROVEN_FORK_WIN' }
        }
      };
    }

    let selectionReason;
    let candidatesForSearch;
    if (safeActions.length === 0) {
      selectionReason = 'ALL_ACTIONS_PROVEN_SHORT_LOSS';
      candidatesForSearch = legal;
    } else if (safeActions.length < legal.length) {
      selectionReason = 'PROVEN_LOSS_FILTER';
      candidatesForSearch = safeActions;
    } else {
      selectionReason = 'NO_CERTIFIED_RESTRICTION';
      candidatesForSearch = legal;
    }

    // Phase 3: Compute D3 Root Guidance scores (connection overlap + bridge repairs)
    const myConn = analyzeConnection(work, n, aiColor);
    const oppConn = analyzeConnection(work, n, opp);
    const myBridges = analyzeBridges(work, n, aiColor);
    const oppBridges = analyzeBridges(work, n, opp);

    const priorScores = new Map();
    const mySet = new Set(myConn.empty_cells);
    const oppSet = new Set(oppConn.empty_cells);
    const repairBoost = new Map();

    for (const b of myBridges) {
      if (b.condition === 'ONE_CARRIER_ATTACKED' && Number.isInteger(b.repair_cell)) {
        repairBoost.set(b.repair_cell, (repairBoost.get(b.repair_cell) || 0) + 1.0);
      }
    }
    for (const b of oppBridges) {
      if (b.condition === 'ONE_CARRIER_ATTACKED' && Number.isInteger(b.repair_cell)) {
        repairBoost.set(b.repair_cell, (repairBoost.get(b.repair_cell) || 0) + 0.75);
      }
    }

    for (let i = 0; i < candidatesForSearch.length; i++) {
      const c = candidatesForSearch[i];
      let s = T.centerBias[c] * 0.25;
      if (mySet.has(c)) s += 0.45;
      if (oppSet.has(c)) s += 0.45;
      if (mySet.has(c) && oppSet.has(c)) s += 0.35; // key dual-overlap cell
      s += (repairBoost.get(c) || 0) * 0.6;
      priorScores.set(c, Math.min(1.0, s));
    }

    // Phase 4: Guided UCT across surviving candidates for remaining time budget
    const elapsedAlreadyS = (nowMs() - startMs) / 1000;
    const remBudgetS = Math.max(0.02, totalBudgetS - elapsedAlreadyS);
    const uctRes = runUctSearch(work, n, aiColor, false, remBudgetS, seedKey, {
      restrictedActions: candidatesForSearch,
      priorScores,
      priorStrength: D3_PRIOR_STRENGTH
    });

    const topGuided = candidatesForSearch
      .slice()
      .sort((a, b) => (priorScores.get(b) || 0) - (priorScores.get(a) || 0))
      .slice(0, 5)
      .map(c => ({ row: Math.floor(c / n), col: c % n, score: Number((priorScores.get(c) || 0).toFixed(3)) }));

    return {
      action: uctRes.action,
      elapsed_s: Number(((nowMs() - startMs) / 1000).toFixed(4)),
      simulations: uctRes.simulations,
      stop_reason: uctRes.stop_reason,
      score: uctRes.score,
      statistics: {
        root_stats: uctRes.root_stats,
        tactics: {
          status: 'COMPLETED',
          all_actions_classified: allClassified,
          proven_win_count: 0,
          proven_loss_count: provenLosses.length,
          safe_action_count: safeActions.length
        },
        guidance: {
          status: 'COMPLETED',
          top_guided: topGuided
        },
        selection: {
          reason: selectionReason,
          restricted_count: candidatesForSearch.length
        }
      }
    };
  }

  // ==================== UNIFIED ENTRY POINT ====================
  function search(state, config = {}) {
    const n = state.n;
    const board = state.board;
    const candidateId = config.candidate_id || 'uct';
    const budgetS = Number(config.budget_s != null ? config.budget_s : (candidateId === F4_ID ? 1.0 : 0.1));
    const seed = config.seed != null ? config.seed : 0;
    const histLen = Array.isArray(state.history) ? state.history.length : 0;
    const seedKey = `${seed}:${histLen}`;
    const aiColor = resolveAiColor(state);
    const swapAllowed = isSwapAvailable(state);

    if (candidateId === F4_ID) {
      const f4 = runF4ProofD3(board, n, aiColor, swapAllowed, budgetS, seedKey);
      return {
        action: f4.action,
        candidate_id: F4_ID,
        elapsed_s: f4.elapsed_s,
        budget_s: budgetS,
        nodes: null,
        completed_depth: null,
        stop_reason: f4.stop_reason,
        score: f4.score,
        score_type: f4.stop_reason === 'PROVEN_WIN' ? 'proof' : 'win_rate',
        simulations: f4.simulations,
        statistics: f4.statistics
      };
    }

    if (candidateId === 'minimax-basic' || candidateId === 'alphabeta-basic' || candidateId === 'alphabeta-optimized') {
      const cl = runClassicSearch(candidateId, board, n, aiColor, swapAllowed, budgetS);
      return {
        action: cl.action,
        candidate_id: candidateId,
        elapsed_s: cl.elapsed_s,
        budget_s: budgetS,
        nodes: cl.nodes,
        completed_depth: cl.completed_depth,
        stop_reason: cl.stop_reason,
        score: cl.score,
        score_type: 'heuristic',
        simulations: null,
        statistics: { root_stats: [] }
      };
    }

    // Default: uct
    const uct = runUctSearch(board, n, aiColor, swapAllowed, budgetS, seedKey);
    return {
      action: uct.action,
      candidate_id: 'uct',
      elapsed_s: uct.elapsed_s,
      budget_s: budgetS,
      nodes: null,
      completed_depth: null,
      stop_reason: uct.stop_reason,
      score: uct.score,
      score_type: 'win_rate',
      simulations: uct.simulations,
      statistics: {
        root_stats: uct.root_stats
      }
    };
  }

  return {
    EMPTY,
    BLACK,
    WHITE,
    SWAP,
    WIN_SCORE,
    F4_ID,
    hasWon,
    findWinPath,
    connectionDistance,
    evaluate,
    analyzeBridges,
    analyzeConnection,
    analyzeState,
    search
  };
}));
