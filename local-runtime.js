(function (root, factory) {
  const Engine = typeof module === 'object' && module.exports
    ? require('./engine/hex-engine.js')
    : root.HexEngine;
  const Rules = typeof module === 'object' && module.exports
    ? require('./hex-rules.js')
    : root.HexRules;
  const api = factory(Engine, Rules);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.HexLocalAPI = api;
}(typeof self !== 'undefined' ? self : this, function (Engine, Rules) {
  'use strict';

  const EMPTY = 0;
  const BLACK = 1;
  const WHITE = 2;
  const F4_ID = 'f4-proof-d3';
  const SUPPORTED_SIZES = [7, 9, 11, 13];
  const LEVEL_BUDGETS = { L1: 0.001, L2: 0.01, L3: 0.1, L4: 0.3, L5: 12.0 };
  const CLOCK_LIMITS = {
    L1: { move_s: 30, match_s: 600 },
    L2: { move_s: 45, match_s: 720 },
    L3: { move_s: 60, match_s: 900 },
    L4: { move_s: 90, match_s: 1080 },
    L5: { move_s: 120, match_s: 1200 }
  };

  const CATALOG = {
    product: {
      release_id: 'internal-elo-20261125-v1',
      status: 'SELECTED_11X11_WITH_DISCLOSED_CONDITIONS',
      primary_size: 11,
      supported_sizes: [7, 9, 11, 13],
      levels: [
        { id: 'L1', name: '入门', candidate_id: 'uct', budget_s: 0.001 },
        { id: 'L2', name: '基础', candidate_id: 'uct', budget_s: 0.01 },
        { id: 'L3', name: '进阶', candidate_id: 'uct', budget_s: 0.1 },
        { id: 'L4', name: '困难', candidate_id: 'uct', budget_s: 0.3 },
        { id: 'L5', name: '挑战', candidate_id: 'uct', budget_s: 12.0 }
      ],
      experimental_profiles: []
    },
    candidates: ['minimax-basic', 'alphabeta-basic', 'alphabeta-optimized', 'uct', F4_ID],
    candidate_details: {
      'minimax-basic': { name: 'Minimax', supported_sizes: [7, 9, 11, 13], metric: 'nodes' },
      'alphabeta-basic': { name: 'Alpha-Beta', supported_sizes: [7, 9, 11, 13], metric: 'nodes' },
      'alphabeta-optimized': { name: 'Alpha-Beta 优化', supported_sizes: [7, 9, 11, 13], metric: 'nodes' },
      uct: { name: 'UCT', supported_sizes: [7, 9, 11, 13], metric: 'simulations' },
      [F4_ID]: {
        name: 'F4 · 威胁证明 + D3',
        supported_sizes: [11],
        metric: 'simulations',
        default_budget_s: 1.0,
        budgets_s: [0.3, 1.0],
        engine_version: 'f4-root-proof-1-js'
      }
    },
    clock_limits: CLOCK_LIMITS
  };

  function makeError(message, status = 400, code = 'BAD_REQUEST') {
    const err = new Error(message);
    err.status = status;
    err.code = code;
    return err;
  }

  function nowMs() {
    return Date.now();
  }

  function oppPlayer(p) {
    return p === 'P1' ? 'P2' : 'P1';
  }

  function oppColor(c) {
    return c === BLACK ? WHITE : BLACK;
  }

  function cloneColors(c) {
    return { P1: c.P1, P2: c.P2 };
  }

  function createGameState({ game_id, n = 11, p1_color = BLACK, pie_rule = true }) {
    if (!SUPPORTED_SIZES.includes(n)) throw makeError(`不支持的棋盘尺寸: ${n}`, 422);
    if (p1_color !== BLACK && p1_color !== WHITE) throw makeError('p1_color 必须为 1 或 2', 422);
    const initial_colors = { P1: p1_color, P2: oppColor(p1_color) };
    return {
      game_id,
      version: 0,
      n,
      board: new Array(n * n).fill(EMPTY),
      colors: cloneColors(initial_colors),
      initial_colors,
      turn: p1_color === BLACK ? 'P1' : 'P2',
      pie_rule: Boolean(pie_rule),
      swap_available: false,
      moves: [],
      history: [],
      over: false,
      winner: null,
      winner_player: null,
      winPath: null
    };
  }

  function snapshotGame(g) {
    return {
      game_id: g.game_id,
      version: g.version,
      n: g.n,
      board: g.board.slice(),
      colors: cloneColors(g.colors),
      initial_colors: cloneColors(g.initial_colors),
      turn: g.turn,
      pie_rule: g.pie_rule,
      swap_available: g.swap_available,
      moves: g.moves.map(m => ({ ...m })),
      history: g.history.map(h => ({ ...h })),
      over: g.over,
      winner: g.winner,
      winner_player: g.winner_player,
      winPath: g.winPath ? g.winPath.slice() : null
    };
  }

  function applyActionToGame(g, action) {
    if (g.over) throw makeError('对局已结束，无法继续落子', 409, 'RULE_ERROR');
    if (!action || typeof action !== 'object') throw makeError('缺少落子动作', 422);

    const type = String(action.type || '').toUpperCase();
    if (type === 'SWAP') {
      if (!g.swap_available) throw makeError('当前不允许交换棋色', 409, 'RULE_ERROR');
      const oldP1 = g.colors.P1;
      g.colors = { P1: g.colors.P2, P2: oldP1 };
      g.history.push({ type: 'swap', player: g.turn });
      g.turn = oppPlayer(g.turn);
      g.swap_available = false;
      g.version += 1;
      return;
    }

    if (type === 'PLACE') {
      const r = action.row;
      const c = action.col;
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= g.n || c < 0 || c >= g.n) {
        throw makeError(`落子坐标越界: (${r}, ${c})`, 409, 'RULE_ERROR');
      }
      const idx = r * g.n + c;
      if (g.board[idx] !== EMPTY) {
        throw makeError(`位置 ${Rules ? Rules.labelOf(g.n, idx) : idx} 已有棋子`, 409, 'RULE_ERROR');
      }
      const color = g.colors[g.turn];
      g.board[idx] = color;
      const moveRec = { idx, player: g.turn, color };
      g.moves.push(moveRec);
      g.history.push({ type: 'move', idx, player: g.turn, color });

      const won = Engine.hasWon(g.board, g.n, color);
      if (won) {
        g.over = true;
        g.winner = color;
        g.winner_player = g.colors.P1 === color ? 'P1' : 'P2';
        g.winPath = Engine.findWinPath(g.board, g.n, color);
        g.swap_available = false;
      } else {
        g.turn = oppPlayer(g.turn);
        g.swap_available = g.pie_rule && g.history.length === 1;
      }
      g.version += 1;
      return;
    }

    throw makeError(`未知动作类型: ${action.type}`, 422);
  }

  function rebuildGameFromHistory(baseGame, targetHistory) {
    const g = createGameState({
      game_id: baseGame.game_id,
      n: baseGame.n,
      p1_color: baseGame.initial_colors.P1,
      pie_rule: baseGame.pie_rule
    });
    for (const h of targetHistory) {
      if (h.type === 'swap') {
        applyActionToGame(g, { type: 'SWAP' });
      } else {
        const row = Math.floor(h.idx / g.n);
        const col = h.idx % g.n;
        applyActionToGame(g, { type: 'PLACE', row, col });
      }
    }
    return g;
  }

  function resolveEngineSpec(spec = {}, defaultLevel = 'L3') {
    const candidate_id = spec.candidate_id || 'uct';
    if (!CATALOG.candidates.includes(candidate_id)) {
      throw makeError(`未知模型: ${candidate_id}`, 422);
    }
    const level = spec.level || defaultLevel;
    let budget_s;
    if (candidate_id === F4_ID) {
      budget_s = Number(spec.budget_s != null ? spec.budget_s : 1.0);
    } else if (spec.budget_s != null) {
      budget_s = Number(spec.budget_s);
    } else {
      budget_s = LEVEL_BUDGETS[level] ?? 0.1;
    }
    return { candidate_id, level, budget_s };
  }

  function validateSettings(body = {}) {
    const size = Number(body.size != null ? body.size : 11);
    if (!SUPPORTED_SIZES.includes(size)) throw makeError(`不支持的棋盘尺寸: ${size}`, 422);

    const p1_color = Number(body.p1_color != null ? body.p1_color : BLACK);
    if (p1_color !== BLACK && p1_color !== WHITE) throw makeError('p1_color 必须为 1 或 2', 422);

    const mode = body.mode || 'h2m';
    if (!['h2m', 'm2m', 'pvp'].includes(mode)) throw makeError(`不支持的对局模式: ${mode}`, 422);

    const time_control = body.time_control || 'untimed';
    if (!['untimed', 'timed'].includes(time_control)) throw makeError(`不支持的计时方式: ${time_control}`, 422);

    const difficulty = Number(body.difficulty != null ? body.difficulty : 3);
    if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 5) {
      throw makeError('难度必须在 1 到 5 之间', 422);
    }

    const seed = Number(body.seed != null ? body.seed : 0);
    const defLvl = 'L' + difficulty;
    const p1 = resolveEngineSpec(body.p1 || {}, defLvl);
    const p2 = resolveEngineSpec(body.p2 || {}, defLvl);

    const activeAi = mode === 'm2m' ? [p1, p2] : mode === 'h2m' ? [p2] : [];
    for (const sp of activeAi) {
      if (sp.candidate_id === F4_ID && size !== 11) {
        throw makeError('F4 · 威胁证明 + D3 仅支持 11×11 棋盘', 409, 'RULE_ERROR');
      }
    }

    return { size, p1_color, mode, time_control, difficulty, seed, p1, p2 };
  }

  class HexSession {
    constructor(game_id, settings) {
      this.settings = settings;
      this.game = createGameState({ game_id, n: settings.size, p1_color: settings.p1_color, pie_rule: true });
      this.status = 'ACTIVE';
      this.reason = null;
      this.revision = 0;
      this.pending_job = null;
      this.last_step = null;
      this.undoStack = []; // history snapshots aligned with turns for undo
      this.createdAtMs = nowMs();

      const lvl = settings.p2?.candidate_id === F4_ID ? 'L3' : (settings.p2?.level || ('L' + settings.difficulty));
      const limits = CLOCK_LIMITS[lvl] || CLOCK_LIMITS.L3;
      this.timed = settings.time_control === 'timed';
      this.humanMoveLimitS = this.timed ? limits.move_s : null;
      this.matchLimitS = this.timed ? limits.match_s : null;
      this.turnStartedAtMs = this.timed ? nowMs() : null;
      this.turnAccumMs = 0;
      this.matchAccumMs = 0;
      this.activeSegmentStartMs = this.timed ? nowMs() : null;
      this.spentByHistoryKey = new Map();
    }

    isHumanTurn() {
      if (this.settings.mode === 'pvp') return true;
      if (this.settings.mode === 'h2m') return this.game.turn === 'P1';
      return false;
    }

    syncClock() {
      if (!this.timed || this.status !== 'ACTIVE' || this.game.over) return;
      const t = nowMs();
      if (this.activeSegmentStartMs != null) {
        const delta = Math.max(0, t - this.activeSegmentStartMs);
        this.matchAccumMs += delta;
        if (this.isHumanTurn()) {
          this.turnAccumMs += delta;
        }
        this.activeSegmentStartMs = t;
      }

      if (this.matchLimitS != null && this.matchAccumMs / 1000 >= this.matchLimitS) {
        this.status = 'ABORTED';
        this.reason = 'MATCH_TIME_LIMIT';
        this.activeSegmentStartMs = null;
        this.revision += 1;
        return;
      }

      if (this.isHumanTurn() && this.humanMoveLimitS != null && this.turnAccumMs / 1000 >= this.humanMoveLimitS) {
        this.status = 'FINISHED';
        this.reason = 'HUMAN_MOVE_TIMEOUT';
        this.game.over = true;
        this.game.winner_player = oppPlayer(this.game.turn);
        this.game.winner = this.game.colors[this.game.winner_player];
        this.activeSegmentStartMs = null;
        this.revision += 1;
      }
    }

    toPayload() {
      this.syncClock();
      const gameSnap = snapshotGame(this.game);
      const roles = {
        P1: this.settings.mode === 'm2m' ? 'AI' : 'HUMAN',
        P2: this.settings.mode === 'pvp' ? 'HUMAN' : 'AI'
      };
      const matchElapsedS = this.timed ? Number((this.matchAccumMs / 1000).toFixed(2)) : null;
      const matchRemainingS = this.timed && this.matchLimitS != null
        ? Number(Math.max(0, this.matchLimitS - matchElapsedS).toFixed(2))
        : null;
      const humanElapsedS = this.timed && this.isHumanTurn()
        ? Number((this.turnAccumMs / 1000).toFixed(2))
        : null;
      const humanRemainingS = this.timed && this.isHumanTurn() && this.humanMoveLimitS != null
        ? Number(Math.max(0, this.humanMoveLimitS - humanElapsedS).toFixed(2))
        : null;

      return {
        session: {
          game: gameSnap,
          config: {
            difficulty: this.settings.difficulty,
            roles,
            human_move_limit_s: this.humanMoveLimitS,
            ai_move_limit_s: null,
            match_limit_s: this.matchLimitS
          },
          status: this.status,
          reason: this.reason,
          winner_player: this.game.winner_player,
          session_revision: this.revision,
          turn_ready: this.status === 'ACTIVE' && !this.game.over,
          human_move_elapsed_s: humanElapsedS,
          human_move_remaining_s: humanRemainingS,
          match_elapsed_s: matchElapsedS,
          match_remaining_s: matchRemainingS
        },
        settings: structuredClone(this.settings),
        pending_job: this.pending_job ? { ...this.pending_job } : null,
        last_step: this.last_step ? structuredClone(this.last_step) : null
      };
    }

    checkConcurrency(body) {
      if (!body || body.version === undefined && body.revision === undefined) return;
      if (body.version !== undefined && Number(body.version) !== this.game.version) {
        throw makeError('对局状态已更新，请刷新后重试', 409, 'VERSION_CONFLICT');
      }
      if (body.revision !== undefined && Number(body.revision) !== this.revision) {
        throw makeError('会话状态已变化，请刷新后重试', 409, 'REVISION_CONFLICT');
      }
    }

    cancelPending(reasonText = '任务已取消') {
      if (this.pending_job && ['QUEUED', 'RUNNING'].includes(this.pending_job.status)) {
        this.pending_job.status = 'CANCELLED';
        this.pending_job.error = { code: 'CANCELLED', message: reasonText };
        if (typeof this.pending_job._cancelFn === 'function') {
          this.pending_job._cancelFn();
        }
      }
    }

    pause() {
      this.syncClock();
      if (this.status === 'ACTIVE' && !this.game.over) {
        this.cancelPending('对局已暂停');
        this.status = 'PAUSED';
        this.activeSegmentStartMs = null;
        this.revision += 1;
      }
    }

    resume() {
      if (this.status === 'PAUSED' && !this.game.over) {
        this.status = 'ACTIVE';
        if (this.timed) this.activeSegmentStartMs = nowMs();
        this.revision += 1;
      }
    }

    reset() {
      this.cancelPending('对局已重置');
      this.game = createGameState({
        game_id: this.game.game_id,
        n: this.settings.size,
        p1_color: this.settings.p1_color,
        pie_rule: true
      });
      this.status = 'ACTIVE';
      this.reason = null;
      this.last_step = null;
      this.turnAccumMs = 0;
      this.matchAccumMs = 0;
      this.activeSegmentStartMs = this.timed ? nowMs() : null;
      this.revision += 1;
    }

    undo() {
      this.syncClock();
      if (this.status === 'ABORTED' || (this.status === 'FINISHED' && this.reason !== 'CONNECTED')) {
        throw makeError('超时或中止的对局不可悔棋', 409, 'RULE_ERROR');
      }
      if (this.game.history.length === 0) {
        throw makeError('当前无可悔棋步数', 409, 'RULE_ERROR');
      }
      this.cancelPending('悔棋取消当前思考');

      const oldVer = this.game.version;
      let popCount = 1;
      if (this.settings.mode === 'h2m' && this.game.history.length >= 2) {
        // Step back to human's previous decision if AI responded after human
        const lastActor = this.game.history[this.game.history.length - 1].player;
        if (lastActor === 'P2') popCount = 2;
      }
      const nextHistory = this.game.history.slice(0, Math.max(0, this.game.history.length - popCount));
      const rebuilt = rebuildGameFromHistory(this.game, nextHistory);
      rebuilt.version = oldVer + 1;
      this.game = rebuilt;
      this.status = 'ACTIVE';
      this.reason = null;
      this.last_step = null;
      this.turnAccumMs = 0;
      if (this.timed) this.activeSegmentStartMs = nowMs();
      this.revision += 1;
    }

    applyHumanMove(action) {
      this.syncClock();
      if (this.status !== 'ACTIVE' || this.game.over) {
        throw makeError('当前对局未处于可落子状态', 409, 'RULE_ERROR');
      }
      if (!this.isHumanTurn()) {
        throw makeError('当前不是人类玩家的回合', 409, 'RULE_ERROR');
      }
      this.cancelPending('人类落子覆盖旧任务');
      applyActionToGame(this.game, action);
      this.turnAccumMs = 0;
      if (this.game.over) {
        this.status = 'FINISHED';
        this.reason = 'CONNECTED';
        this.activeSegmentStartMs = null;
      }
      this.revision += 1;
    }

    applyAiStep(resultObj, expectedVersion, expectedRevision, playerAtStart, histLenAtStart, perspColorAtStart, agentCfg) {
      if (this.status !== 'ACTIVE' || this.game.over) {
        throw makeError('对局状态已变化，忽略过期 AI 结果', 409, 'STALE_JOB');
      }
      if (this.game.version !== expectedVersion || this.revision !== expectedRevision) {
        throw makeError('对局版本已推进，忽略过期 AI 结果', 409, 'STALE_JOB');
      }
      applyActionToGame(this.game, resultObj.action);
      this.turnAccumMs = 0;
      if (this.game.over) {
        this.status = 'FINISHED';
        this.reason = 'CONNECTED';
        this.activeSegmentStartMs = null;
      }
      this.revision += 1;
      const step = {
        player: playerAtStart,
        root_version: expectedVersion,
        version: this.game.version,
        history_length: this.game.history.length,
        perspective: playerAtStart,
        perspective_color: perspColorAtStart,
        config: agentCfg,
        result: resultObj,
        timing: { elapsed_s: resultObj.elapsed_s }
      };
      this.last_step = step;
      return step;
    }

    toRecordEnvelope() {
      return {
        record: {
          format_version: 2,
          game_id: this.game.game_id,
          n: this.game.n,
          pie_rule: this.game.pie_rule,
          initial_colors: cloneColors(this.game.initial_colors),
          colors: cloneColors(this.game.colors),
          history: this.game.history.map(h => ({ ...h })),
          created_at_ms: this.createdAtMs
        }
      };
    }
  }

  // ==================== WORKER ORCHESTRATOR & MEMORY STORE ====================
  const games = new Map();
  const jobs = new Map();
  let gameCounter = 0;
  let jobCounter = 0;
  let sharedWorker = null;
  let workerMsgSeq = 0;

  function workerUrl() {
    if (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) {
      return new URL('engine/ai-worker.js', document.currentScript.src).toString();
    }
    return 'engine/ai-worker.js';
  }

  const WORKER_SCRIPT_PATH = workerUrl();

  function getOrCreateWorker() {
    if (typeof Worker !== 'function') return null;
    if (!sharedWorker) {
      sharedWorker = new Worker(WORKER_SCRIPT_PATH);
    }
    return sharedWorker;
  }

  function resetWorker() {
    if (sharedWorker) {
      try { sharedWorker.terminate(); } catch {}
      sharedWorker = null;
    }
  }

  function runSearchAsync(stateSnap, config, jobId) {
    const job = jobs.get(jobId);
    if (!job) return;

    const w = getOrCreateWorker();
    if (!w) {
      // Synchronous fallback in Node / Worker-unavailable WebViews via microtask/macrotask
      let cancelled = false;
      job._cancelFn = () => { cancelled = true; };
      setTimeout(() => {
        if (cancelled || job.status === 'CANCELLED') return;
        job.status = 'RUNNING';
        try {
          const result = Engine.search(stateSnap, config);
          if (cancelled || job.status === 'CANCELLED') return;
          finalizeJobSuccess(jobId, result);
        } catch (err) {
          finalizeJobError(jobId, err);
        }
      }, 0);
      return;
    }

    const msgId = ++workerMsgSeq;
    let settled = false;
    job.status = 'RUNNING';

    const onMessage = event => {
      const d = event.data || {};
      if (d.id !== msgId || settled) return;
      settled = true;
      w.removeEventListener('message', onMessage);
      w.removeEventListener('error', onError);
      if (job.status === 'CANCELLED') return;
      if (d.ok) finalizeJobSuccess(jobId, d.result);
      else finalizeJobError(jobId, makeError(d.error?.message || 'AI 搜索失败', 500, d.error?.code || 'WORKER_ERROR'));
    };

    const onError = ev => {
      if (settled) return;
      settled = true;
      w.removeEventListener('message', onMessage);
      w.removeEventListener('error', onError);
      resetWorker();
      if (job.status !== 'CANCELLED') {
        finalizeJobError(jobId, makeError(ev?.message || 'Web Worker 执行异常', 500, 'WORKER_CRASH'));
      }
    };

    job._cancelFn = () => {
      if (settled) return;
      settled = true;
      w.removeEventListener('message', onMessage);
      w.removeEventListener('error', onError);
      resetWorker();
    };

    w.addEventListener('message', onMessage);
    w.addEventListener('error', onError);
    w.postMessage({ id: msgId, type: 'search', state: stateSnap, config });
  }

  function finalizeJobSuccess(jobId, resultObj) {
    const job = jobs.get(jobId);
    if (!job || job.status === 'CANCELLED') return;
    const sess = games.get(job.game_id);
    if (!sess) {
      job.status = 'CANCELLED';
      return;
    }
    try {
      const step = sess.applyAiStep(
        resultObj,
        job.version,
        job.revision,
        job._player,
        job._historyLen,
        job._perspColor,
        job._config
      );
      job.result = step;
      job.status = 'APPLIED';
    } catch (err) {
      job.status = 'CANCELLED';
      job.error = { code: err.code || 'STALE_JOB', message: err.message };
    }
  }

  function finalizeJobError(jobId, err) {
    const job = jobs.get(jobId);
    if (!job || job.status === 'CANCELLED') return;
    job.status = 'FAILED';
    job.error = { code: err.code || 'ENGINE_ERROR', message: err.message || String(err) };
  }

  function publicJobView(job) {
    return {
      job_id: job.job_id,
      game_id: job.game_id,
      version: job.version,
      revision: job.revision,
      status: job.status,
      result: job.result ? structuredClone(job.result) : null,
      error: job.error ? { ...job.error } : null
    };
  }

  // ==================== REPLAY PARSER / VALIDATOR (v1 + v2) ====================
  function validateAndBuildReplay(rawInput) {
    let raw = rawInput;
    while (raw && typeof raw === 'object' && raw.record && !Array.isArray(raw.history)) {
      raw = raw.record;
    }
    if (!raw || typeof raw !== 'object') {
      throw makeError('棋谱 JSON 格式无效', 422);
    }

    const n = Number(raw.n);
    if (!SUPPORTED_SIZES.includes(n)) {
      throw makeError(`棋谱棋盘尺寸不受支持: ${raw.n}`, 422);
    }
    if (!Array.isArray(raw.history)) {
      throw makeError('棋谱缺少 history 动作序列', 422);
    }

    const initColors = raw.initial_colors || raw.colors || { P1: BLACK, P2: WHITE };
    const p1c = Number(initColors.P1);
    if (p1c !== BLACK && p1c !== WHITE) {
      throw makeError('棋谱 initial_colors 无效', 422);
    }

    const pieRule = raw.pie_rule !== false;
    const gid = raw.game_id || 'replay';
    const cur = createGameState({ game_id: gid, n, p1_color: p1c, pie_rule: pieRule });
    const states = [snapshotGame(cur)];
    const normHistory = [];

    for (let i = 0; i < raw.history.length; i++) {
      const step = raw.history[i];
      if (!step || typeof step !== 'object') {
        throw makeError(`第 ${i + 1} 手动作对象无效`, 422);
      }
      if (step.player && step.player !== cur.turn) {
        throw makeError(`第 ${i + 1} 手执棋方不一致`, 422);
      }
      const stType = String(step.type || '').toLowerCase();
      if (stType === 'swap') {
        try {
          applyActionToGame(cur, { type: 'SWAP' });
        } catch (err) {
          throw makeError(`第 ${i + 1} 手换色不合法: ${err.message}`, 422);
        }
        normHistory.push({ type: 'swap', player: cur.history[cur.history.length - 1].player });
      } else if (stType === 'move' || stType === 'place') {
        let idx = step.idx;
        if (!Number.isInteger(idx) && Number.isInteger(step.row) && Number.isInteger(step.col)) {
          idx = step.row * n + step.col;
        }
        if (!Number.isInteger(idx) || idx < 0 || idx >= n * n) {
          throw makeError(`第 ${i + 1} 手坐标索引越界`, 422);
        }
        const row = Math.floor(idx / n);
        const col = idx % n;
        try {
          applyActionToGame(cur, { type: 'PLACE', row, col });
        } catch (err) {
          throw makeError(`第 ${i + 1} 手落子不合法: ${err.message}`, 422);
        }
        const h = cur.history[cur.history.length - 1];
        normHistory.push({ type: 'move', idx: h.idx, player: h.player, color: h.color });
      } else {
        throw makeError(`第 ${i + 1} 手动作类型无效: ${step.type}`, 422);
      }
      states.push(snapshotGame(cur));
    }

    const normalizedRecord = {
      format_version: Number(raw.format_version || 2),
      game_id: gid,
      n,
      pie_rule: pieRule,
      initial_colors: cloneColors(states[0].initial_colors),
      colors: cloneColors(cur.colors),
      history: normHistory
    };

    return { record: normalizedRecord, states };
  }

  // ==================== ROUTER (Replaces HTTP fetch) ====================
  async function request(path, body) {
    const [rawPath, queryStr] = String(path).split('?');
    const method = body === undefined ? 'GET' : 'POST';

    if (method === 'GET' && rawPath === '/api/config') {
      return structuredClone(CATALOG);
    }

    if (method === 'POST' && rawPath === '/api/games') {
      const settings = validateSettings(body || {});
      const gid = `local-${++gameCounter}`;
      const sess = new HexSession(gid, settings);
      games.set(gid, sess);
      return sess.toPayload();
    }

    if (method === 'POST' && rawPath === '/api/replays') {
      return validateAndBuildReplay(body || {});
    }

    if (method === 'POST' && rawPath === '/api/replays/analysis') {
      const built = validateAndBuildReplay(body || {});
      const ply = Number(body?.ply != null ? body.ply : built.states.length - 1);
      if (!Number.isInteger(ply) || ply < 0 || ply >= built.states.length) {
        throw makeError(`ply 越界: ${ply}`, 400);
      }
      return Engine.analyzeState(built.states[ply]);
    }

    let m = rawPath.match(/^\/api\/jobs\/([^/]+)$/);
    if (m && method === 'GET') {
      const job = jobs.get(m[1]);
      if (!job) throw makeError('任务不存在', 404);
      return publicJobView(job);
    }

    m = rawPath.match(/^\/api\/games\/([^/]+)(?:\/([^/]+))?$/);
    if (m) {
      const gid = m[1];
      const sub = m[2] || '';
      const sess = games.get(gid);
      if (!sess) throw makeError('对局不存在或已关闭', 404);

      if (method === 'GET' && !sub) {
        return sess.toPayload();
      }
      if (method === 'GET' && sub === 'record') {
        return sess.toRecordEnvelope();
      }
      if (method === 'GET' && sub === 'analysis') {
        let plyParam = null;
        if (queryStr) {
          const sp = new URLSearchParams(queryStr);
          if (sp.has('ply')) plyParam = Number(sp.get('ply'));
        }
        if (plyParam !== null) {
          if (!Number.isInteger(plyParam) || plyParam < 0 || plyParam > sess.game.history.length) {
            throw makeError(`ply 越界: ${plyParam}`, 400);
          }
          const stateAtPly = rebuildGameFromHistory(sess.game, sess.game.history.slice(0, plyParam));
          return Engine.analyzeState(stateAtPly);
        }
        return Engine.analyzeState(sess.game);
      }

      if (method === 'POST' && sub === 'move') {
        sess.checkConcurrency(body);
        const action = body?.action || body;
        sess.applyHumanMove(action);
        return sess.toPayload();
      }

      if (method === 'POST' && sub === 'ai') {
        sess.checkConcurrency(body);
        sess.syncClock();
        if (sess.status !== 'ACTIVE' || sess.game.over) {
          throw makeError('当前对局未处于 AI 可思考状态', 409, 'RULE_ERROR');
        }
        if (sess.isHumanTurn()) {
          throw makeError('当前轮到人类玩家，无需触发 AI', 409, 'RULE_ERROR');
        }
        sess.cancelPending('新 AI 请求替换旧任务');

        const turnPlayer = sess.game.turn;
        const spec = turnPlayer === 'P1' ? sess.settings.p1 : sess.settings.p2;
        if (spec.candidate_id === F4_ID && sess.game.n !== 11) {
          throw makeError('F4 · 威胁证明 + D3 仅支持 11×11 棋盘', 409, 'RULE_ERROR');
        }

        const jid = `job-${++jobCounter}`;
        const job = {
          job_id: jid,
          game_id: gid,
          version: sess.game.version,
          revision: sess.revision,
          status: 'QUEUED',
          result: null,
          error: null,
          _player: turnPlayer,
          _historyLen: sess.game.history.length,
          _perspColor: sess.game.colors[turnPlayer],
          _config: {
            candidate_id: spec.candidate_id,
            level: spec.level,
            budget_s: spec.budget_s,
            seed: sess.settings.seed
          },
          _cancelFn: null
        };
        jobs.set(jid, job);
        if (jobs.size > 60) {
          for (const [oldId, oldJob] of jobs) {
            if (!['QUEUED', 'RUNNING'].includes(oldJob.status)) {
              jobs.delete(oldId);
              if (jobs.size <= 40) break;
            }
          }
        }
        sess.pending_job = { job_id: jid, status: 'QUEUED' };

        const stateSnap = snapshotGame(sess.game);
        runSearchAsync(stateSnap, job._config, jid);
        return publicJobView(job);
      }

      if (method === 'POST' && ['pause', 'resume', 'undo', 'reset', 'close'].includes(sub)) {
        sess.checkConcurrency(body);
        if (sub === 'pause') sess.pause();
        else if (sub === 'resume') sess.resume();
        else if (sub === 'undo') sess.undo();
        else if (sub === 'reset') sess.reset();
        else if (sub === 'close') {
          sess.cancelPending('对局已关闭');
          games.delete(gid);
          return { closed: true, game_id: gid };
        }
        return sess.toPayload();
      }
    }

    throw makeError(`未知本地 API 路径: ${method} ${path}`, 404);
  }

  return {
    request,
    resetAll: () => {
      resetWorker();
      games.clear();
      jobs.clear();
      gameCounter = 0;
      jobCounter = 0;
    },
    _catalog: CATALOG
  };
}));
