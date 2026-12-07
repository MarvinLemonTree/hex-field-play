(() => {
  'use strict';
  const R = window.HexRules, studio = window.HexStudio, board = window.HexBoard, flow = window.HexFlow;
  const { $, qa, el, setT, setH, dlJson, toast } = window.HexUI, F4 = 'f4-proof-d3';
  const namesMap = { uct: 'UCT', 'minimax-basic': 'Minimax', 'alphabeta-basic': 'Alpha-Beta', 'alphabeta-optimized': 'Alpha-Beta 优化', [F4]: 'F4 · 威胁证明 + D3' };
  const f4Reasons = { PROVEN_IMMEDIATE_WIN: '已证明直接获胜，优先落子', PROVEN_FORK_WIN: '已证明双威胁获胜，优先落子', PROVEN_LOSS_FILTER: '排除已证实的短线败着后选择', ALL_ACTIONS_PROVEN_SHORT_LOSS: '候选均有短线败证，按搜索结果选择', NO_CERTIFIED_RESTRICTION: '按合法候选的模拟结果落子', OPENING_SWAP_UNANALYZED: '开局换色按模拟结果选择' };
  const profiles = Object.fromEntries(['h2m', 'm2m', 'pvp'].map(m => [m, { size: 11, p1_color: R.BLACK, mode: m, time_control: 'untimed', difficulty: 3, seed: 0, p1: { level: 'L3' }, p2: { level: 'L3' } }]));
  let current = null, epoch = 0, busy = false, running = false, timer, hbBusy = false, creating = false, error = '', replay = null, rIdx = 0, demo = false, searchPhase = '', catalog = null, aSeq = 0;
  let settings = profiles.h2m, drafts = structuredClone(profiles), draft = drafts.h2m, delay = 1000, dDelay = 1000, setupPend = false, focusSide = 'p2', hbTicks = 0;

  const idToken = () => ({ version: current.session.game.version, revision: current.session.session_revision }), gUrl = () => '/api/games/' + current.session.game.game_id;
  const sleep = ms => new Promise(r => setTimeout(r, ms)), agentName = s => namesMap[s.candidate_id || 'uct'] || s.candidate_id;
  const actLbl = (a, n) => a?.type === 'SWAP' ? '交换棋色' : a?.type === 'PLACE' ? R.labelOf(n, a.row * n + a.col) : '—';
  const live = () => current && !busy && !replay && !demo && flow.screen === 'game' && current.session.status === 'ACTIVE' && !current.session.game.over;
  const setOpenUI = col => qa('button[data-opening]').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.opening === 'white' ? R.WHITE : R.BLACK) === col)));

  async function api(path, body) {
    return window.HexLocalAPI.request(path, body);
  }
  function announce(msg) { error = msg; toast(msg); const f = flow.screen === 'color' ? $('color-error') : flow.screen === 'setup' ? $('setup-error') : null; if (f) { f.textContent = msg; f.hidden = false; } patch(); }
  const f4Detail = r => { const { tactics: t, guidance: g } = r.statistics; return r.stop_reason === 'PROVEN_WIN' ? '短线获胜证明已核验' : t?.status === 'OPENING_SWAP_UNANALYZED' ? '开局换色交由模拟比较' : g?.status === 'COMPLETED' ? '已采用 D3 根局面提示' : t?.all_actions_classified ? '本手短线检查完成' : '已核验部分候选，未知候选保留'; };
  async function refreshAnalysis() {
    const seq = ++aSeq, e = epoch;
    if (!current || demo || !studio.intentEnabled) return studio.setAnalysis(null);
    try {
      const d = replay
        ? await api('/api/replays/analysis', { record: replay.record, ply: rIdx })
        : await api(gUrl() + '/analysis');
      if (seq === aSeq && e === epoch && studio.intentEnabled && !demo) studio.setAnalysis(d);
    } catch (error) {
      if (seq === aSeq && e === epoch) studio.setAnalysis({ error: error.message });
    }
  }
  const stop = () => { running = false; clearTimeout(timer); }, schedule = () => { clearTimeout(timer); if (running && !busy && current?.session.status === 'ACTIVE' && !current.session.game.over) timer = setTimeout(step, delay); };
  function applyFresh(e, v, full) { if (e === epoch && v.session.game.version >= current.session.game.version && v.session.session_revision >= current.session.session_revision) { const chg = v.session.status !== current.session.status; current = v; (full || chg) ? render() : patch(); } }
  function render() {
    if (!current || demo) return; if (!replay && current.session.status !== 'ACTIVE') stop();
    studio.setMode(settings.mode); board.loadState(replay ? replay.states[rIdx] : current.session.game);
    patch(); refreshAnalysis(); $('replay-controls').hidden = false;
    const cnt = replay ? replay.states.length - 1 : current.session.game.history.length, sel = $('e-replay-step');
    if (sel.options.length !== cnt + 1) sel.replaceChildren(...Array.from({ length: cnt + 1 }, (_, i) => new Option(i ? `第 ${i} 次行动` : '初始棋盘', i)));
    sel.value = replay ? rIdx : cnt; sel.disabled = demo;
  }

  function patch() {
    $('enter-game').disabled = creating || setupPend || !catalog; $('enter-game').firstChild.textContent = creating ? '正在进入…' : '进入对局 ';
    $('setup-confirm').disabled = setupPend || !catalog || !compat(); $('home-resume').hidden = !current;
    if (demo || !current) return;
    const s = current.session, st = replay ? replay.states[rIdx] : s.game, active = s.status === 'ACTIVE' && !st.over && !replay;
    const m2m = settings.mode === 'm2m', pvp = settings.mode === 'pvp', hum = pvp || (settings.mode === 'h2m' && st.turn === 'P1');
    const names = pvp ? { P1: '玩家一', P2: '玩家二' } : { P1: m2m ? agentName(settings.p1) : '你', P2: agentName(settings.p2) };
    const pl = id => replay ? id : names[id], side = st.colors[st.turn] === R.BLACK ? '黑' : '白';
    const clk = s.human_move_remaining_s == null ? '' : ` · 剩余 ${Math.ceil(s.human_move_remaining_s)} 秒`;
    const rsn = { CONNECTED: '已连通目标边', HUMAN_MOVE_TIMEOUT: '落子超时', MATCH_TIME_LIMIT: '达到整局限时' }[s.reason] || s.reason;

    studio.setHoverAllowed(active && hum && !busy); $('board').setAttribute('aria-busy', String(busy));
    setH({ 'p1-turn': !active || st.turn !== 'P1', 'p2-turn': !active || st.turn !== 'P2', swap: !active || !hum || !st.swap_available, 'play-demo': !replay && !m2m && s.status !== 'PAUSED' && (hum || busy), 'e-step': !m2m || !!replay });
    $('swap').disabled = busy || $('swap').hidden; $('undo').disabled = !st.history.length || !!replay || (s.status === 'FINISHED' && s.reason !== 'CONNECTED') || s.status === 'ABORTED';
    $('play-demo').disabled = replay ? rIdx >= replay.states.length - 1 && !running : (!active && s.status !== 'PAUSED') || (!m2m && busy);
    $('e-step').disabled = busy || running || !active;
    $('position-label').lastChild.textContent = replay ? '棋谱回放' : { FINISHED: '已结束', ABORTED: '已中止', PAUSED: '已暂停' }[s.status] || '对局中';
    $('play-icon').innerHTML = running || (m2m && busy) ? '<path d="M4 2h3v12H4Zm6 0h3v12h-3Z"/>' : '<path d="m5 2 9 6-9 6Z"/>';
    setT({
      'match-kind': replay ? 'MATCH REPLAY' : m2m ? 'MACHINE × MACHINE' : pvp ? 'HUMAN × HUMAN' : 'HUMAN × MACHINE',
      'game-title': replay ? '重走每一步。' : m2m ? '看两种思考，交锋。' : '', 'config-label': `${st.n} × ${st.n}` + (replay ? '' : ` · ${settings.time_control === 'timed' ? '限时' : '不限时'}`),
      'p1-name': pl('P1'), 'p2-name': pl('P2'),
      'play-label': replay ? (running ? '暂停回放' : '播放回放') : m2m ? (running || busy ? '暂停对战' : s.status === 'PAUSED' ? '继续对战' : '开始对战') : s.status === 'PAUSED' ? '继续对局' : '请求落子',
      'game-notice': error || (replay ? `第 ${rIdx} / ${replay.states.length - 1} 手` : s.status === 'FINISHED' ? `${pl(s.winner_player)}获胜 · ${rsn}` : s.status === 'ABORTED' ? `对局中止 · ${rsn}` : s.status === 'PAUSED' ? '对局已暂停' : busy ? `${side}棋行动中…` : m2m ? `第 ${st.history.length + 1} 手 · ${side}棋行棋` : `${st.history.at(-1)?.type === 'swap' ? '已交换棋色 · ' : ''}${hum && settings.mode === 'h2m' ? '请' : pl(st.turn)}执${side}棋落子${clk}`)
    });

    const stepRes = replay ? null : current.last_step;
    if (searchPhase && busy && !replay) {
      const sp = st.turn === 'P1' ? settings.p1 : settings.p2, id = sp.candidate_id || 'uct', sims = catalog.candidate_details[id].metric === 'simulations';
      studio.setDecision({ phase: searchPhase, engine: agentName(sp), metric: sims ? '模拟次数' : '搜索节点', searchLabel: id === F4 ? '威胁证明与模拟' : null, status: searchPhase === 'read' ? '准备搜索' : searchPhase === 'place' ? '确认落子' : '思考中', note: '本手搜索完成后更新次数' });
      studio.setHeatmap([], false);
    } else if (stepRes) {
      const r = stepRes.result, sims = r.simulations !== null, f4 = r.candidate_id === F4, fb = sims ? r.simulations === 0 && r.stop_reason !== 'PROVEN_WIN' : r.completed_depth === 0;
      studio.setDecision({ phase: 'done', engine: namesMap[r.candidate_id] || r.candidate_id, count: sims ? r.simulations : r.nodes, metric: sims ? '模拟次数' : '搜索节点', searchLabel: f4 ? '威胁证明与模拟' : null, searchDetail: f4 ? f4Detail(r) : null, action: actLbl(r.action, st.n), status: `第 ${stepRes.history_length} 手`, note: fb ? '本手采用合法回退动作' : f4 ? (f4Reasons[r.statistics.selection?.reason] || '本手证明与搜索已完成') : '本手搜索已完成', key: st.game_id + ':' + stepRes.version });
      const cells = (r.candidate_id === 'uct' || f4 ? r.statistics?.root_stats || [] : []).filter(s => s.action?.type !== 'SWAP' && Number.isInteger(s.action?.row) && Number.isInteger(s.action?.col)).map(s => { const idx = s.action.row * st.n + s.action.col; return { idx, visits: s.visits || 0, win_rate: s.win_rate ?? 0, label: R.labelOf(st.n, idx) }; });
      studio.setHeatmap(cells, cells.length > 0);
      if (f4) studio.updateLayerTab({ f4Title: f4Detail(r), f4Detail: `${f4Reasons[r.statistics.selection?.reason] || 'F4 威胁筛选完成'}（停止原因 ${r.stop_reason}）。` });
    } else { studio.setDecision({ note: replay ? '回放仅展示棋谱' : pvp ? '双人对局，无机器人决策' : '机器人落子后显示本手结果' }); studio.setHeatmap([], false); }
  }

  const refresh = async () => { if (current && !demo) { const e = epoch; applyFresh(e, await api(gUrl()), true); } };
  async function verCtrl(val, op) {
    const p = '/api/games/' + val.session.game.game_id;
    for (let i = 0; i < 2; i++) try { return await api(p + '/' + op, { version: val.session.game.version, revision: val.session.session_revision }); } catch (exc) { if (exc.status !== 409 || i === 1) throw exc; val = await api(p); }
  }
  async function start(mode = settings.mode) {
    if (creating) return;
    const origin = flow.captureOpening(), e = ++epoch, prev = current, next = structuredClone(profiles[mode]);
    creating = true; stop(); busy = true; searchPhase = ''; error = ''; setH({ 'color-error': true, toast: true }); patch();
    try {
      const v = await api('/api/games', next); if (e !== epoch) return verCtrl(v, 'close');
      if (prev) await verCtrl(prev, 'close').catch(() => {}); if (e !== epoch) return verCtrl(v, 'close');
      current = v; settings = next; replay = null; demo = false; render();
      await flow.enterMatch(origin); if (e !== epoch) return; busy = false; creating = false; patch();
      if (document.hidden) await control('pause'); else if (mode === 'h2m' && current.session.game.turn === 'P2') await step();
    } catch (exc) { if (e === epoch) { busy = false; announce(exc.message); } } finally { creating = false; if (e === epoch) busy = false; patch(); }
  }
  async function requestAI(e) {
    searchPhase = 'read'; patch(); let job = await api(gUrl() + '/ai', idToken());
    while (['QUEUED', 'RUNNING'].includes(job.status)) { const nxt = job.status === 'RUNNING' ? 'search' : 'read'; if (nxt !== searchPhase) { searchPhase = nxt; patch(); } await sleep(80); if (e !== epoch) return null; job = await api('/api/jobs/' + job.job_id); }
    if (e !== epoch || job.status === 'CANCELLED') return null;
    if (job.status !== 'APPLIED') throw new Error(`${job.error?.code || job.status}: ${job.error?.message || '搜索失败'}`);
    searchPhase = 'place'; patch(); return job;
  }
  async function withEpoch(fn, onErr, bump) {
    const e = bump ? ++epoch : epoch; if (bump) stop(); busy = true; if (bump) searchPhase = ''; error = ''; patch();
    try { await fn(e); } catch (exc) { if (e === epoch) { onErr?.(); busy = false; announce(exc.message); await refresh().catch(() => {}); } }
  }
  async function humanMove(action) {
    if (!live() || settings.mode === 'm2m' || (settings.mode === 'h2m' && current.session.game.turn !== 'P1')) return;
    await withEpoch(async e => { const v = await api(gUrl() + '/move', { ...idToken(), action }); if (e !== epoch) return; current = v; busy = false; render(); if (settings.mode === 'h2m' && current.session.status === 'ACTIVE' && current.session.game.turn === 'P2') await step(); });
  }
  async function step() {
    if (!live() || (settings.mode !== 'm2m' && (settings.mode === 'pvp' || current.session.game.turn === 'P1'))) return;
    const e = epoch; try { await withEpoch(async () => { if (await requestAI(e)) await refresh(); }, stop); } finally { if (e === epoch) { busy = false; searchPhase = ''; patch(); schedule(); } }
  }
  const control = op => !current ? undefined : withEpoch(async e => { const latest = await api(gUrl()); if (e !== epoch) return; current = latest; const v = await verCtrl(current, op); if (e !== epoch) return; current = v; busy = false; render(); }, null, true);

  async function toggleRun() {
    if (replay) return running ? (stop(), patch()) : (running = true, playReplay());
    if (settings.mode !== 'm2m') { if (current?.session.status === 'PAUSED') await control('resume'); return step(); }
    if (running || busy) return control('pause'); if (current.session.status === 'PAUSED') await control('resume'); running = true; patch(); await step();
  }
  async function importReplay(file) {
    if (!file) return; const e = epoch;
    try {
      if (file.size > 8_388_608) throw new Error('棋谱文件不能超过 8MiB');
      const d = await api('/api/replays', { record: JSON.parse(await file.text()) }); if (e !== epoch) return;
      if (current?.session.status === 'ACTIVE') await control('pause'); ++epoch; stop(); busy = false; error = ''; replay = d; rIdx = 0; demo = false;
      $('history-dialog').close(); flow.show('game'); render();
    } catch (exc) { announce('导入失败：' + exc.message); }
  }
  function playReplay() { if (running && replay) { if (rIdx < replay.states.length - 1) { rIdx++; render(); timer = setTimeout(playReplay, delay); } else { stop(); patch(); } } }
  const compat = () => (draft.mode === 'm2m' ? ['p1', 'p2'] : draft.mode === 'h2m' ? ['p2'] : []).every(s => draft[s].candidate_id !== F4 || draft.size === 11);
  function popBudget(side) {
    const sp = draft[side], id = sp.candidate_id || 'uct', sel = $('level-' + side), d = catalog.candidate_details[id]; $('group-' + side).dataset.candidate = id;
    sel.replaceChildren(...(d.budgets_s ? d.budgets_s.map(s => new Option(`${s} 秒`, String(s))) : catalog.product.levels.map(l => new Option(`${l.id} · ${l.budget_s} 秒`, l.id))));
    sel.value = d.budgets_s ? String(sp.budget_s ?? d.default_budget_s) : (draft.mode === 'pvp' ? 'L' + draft.difficulty : sp.level);
    setH({ ['model-note-' + side]: id !== F4 }); $('model-note-' + side).textContent = '仅限 11×11 · 独立自研模型';
  }
  function updateCompat() {
    for (const side of ['p1', 'p2']) for (const o of $('e-' + side).options) { o.disabled = !catalog.candidate_details[o.value].supported_sizes.includes(draft.size); if (o.value === F4) o.text = catalog.candidate_details[F4].name + (o.disabled ? '（11×11）' : ''); }
    const f = $('setup-error');
    if (!compat()) { f.dataset.compatibility = 'true'; f.hidden = false; f.textContent = 'F4 仅支持 11×11，请调整棋盘尺寸或选择其他模型。'; }
    else if (f.dataset.compatibility) { delete f.dataset.compatibility; f.hidden = true; } patch();
  }
  function syncAlgoCard() {
    const s = draft.mode === 'm2m' ? focusSide : 'p2', sp = draft[s] || {}, id = sp.candidate_id || 'uct';
    studio.setAlgorithmCard?.(id, id === F4 ? String(sp.budget_s ?? 1) : (sp.level || 'L3'), draft.mode === 'm2m' ? (s === 'p1' ? '模型一' : '模型二') : '');
  }
  function populateSettings() {
    if (!catalog) return; const m2m = draft.mode === 'm2m', pvp = draft.mode === 'pvp';
    qa('[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === draft.mode)));
    $('size').value = draft.size; $('time-control').value = draft.time_control; $('demo-speed').value = String(dDelay);
    $('speed-field').hidden = !m2m; $('model-help').textContent = m2m ? '分别配置两个模型' : pvp ? '两位玩家轮流落子' : '选择对手机器人';
    for (const s of ['p1', 'p2']) { const g = $('group-' + s); g.hidden = g.disabled = pvp || (!m2m && s === 'p1'); g.querySelector('legend').textContent = m2m ? (s === 'p1' ? '模型一' : '模型二') : '对手机器人'; $('e-' + s).value = draft[s].candidate_id || 'uct'; popBudget(s); }
    const { move_s, match_s } = catalog.clock_limits[$('e-p2').value === F4 ? 'L3' : $('level-p2').value];
    $('time-control').options[1].textContent = m2m ? `限时 · 全局 ${match_s / 60} 分钟` : `限时 · 每手 ${move_s} 秒 / 全局 ${match_s / 60} 分钟`; updateCompat(); syncAlgoCard();
  }
  function readSettings() {
    if (!catalog) return; draft.size = Number($('size').value); draft.time_control = $('time-control').value; if (draft.mode === 'm2m') dDelay = Number($('demo-speed').value);
    for (const s of draft.mode === 'm2m' ? ['p1', 'p2'] : draft.mode === 'h2m' ? ['p2'] : []) { const id = $('e-' + s).value; draft[s] = id === F4 ? { level: 'L3', candidate_id: id, budget_s: Number($('level-' + s).value) } : { level: $('level-' + s).value, ...(id !== 'uct' ? { candidate_id: id } : {}) }; }
    draft.difficulty = Number((draft.mode === 'pvp' ? $('level-p2').value : draft.p2.level).slice(1));
  }
  async function openSettings() { if (creating || setupPend) return; drafts = structuredClone(profiles); draft = drafts[settings.mode]; dDelay = delay; error = ''; setH({ 'setup-error': true, 'color-error': true }); flow.show('setup'); populateSettings(); if (!demo && !replay && current?.session.status === 'ACTIVE') { setupPend = true; patch(); await control('pause'); setupPend = false; patch(); } }
  function colorScreen() {
    readSettings(); updateCompat(); if (!compat()) return; $('color-error').hidden = true;
    setT({ 'color-context': draft.mode === 'm2m' ? `为模型一 · ${agentName(draft.p1)} 选择执色` : draft.mode === 'pvp' ? '选择玩家一的开局执色' : '选择你的开局执色', 'match-summary': (draft.mode === 'm2m' ? `${agentName(draft.p1)} × ${agentName(draft.p2)}` : draft.mode === 'pvp' ? '本地双人' : `你 × ${agentName(draft.p2)}`) + ` · ${draft.size} × ${draft.size} · ${draft.time_control === 'untimed' ? '不限时' : '限时'}` });
    setOpenUI(draft.p1_color); flow.previewOpening(draft.size, draft.p1_color); flow.show('color'); patch();
  }
  async function navigate(name, history = false) {
    if (creating || setupPend) return flow.show(flow.screen, { history: false });
    if (name !== 'game' && !demo && !replay && current?.session.status === 'ACTIVE') await control('pause');
    if (name === 'game' && !current && !demo) name = 'home'; flow.show(name, { history });
    if (name === 'setup') populateSettings(); if (name === 'game' && !demo) render();
  }

  const placeOf = n => ({ type: 'PLACE', row: Math.floor(Number(n.dataset.index) / board.state.n), col: Number(n.dataset.index) % board.state.n });
  const trap = (e, fn) => { e.preventDefault(); e.stopImmediatePropagation(); Promise.resolve(fn()).catch(exc => announce(exc.message)); };
  document.addEventListener('submit', e => { if (e.target.id === 'settings-form') trap(e, () => { if (!setupPend && catalog) colorScreen(); }); }, true);
  document.addEventListener('change', e => {
    if (!catalog || !e.target.closest('#settings-form')) return;
    if (e.target.id.endsWith('-p1')) focusSide = 'p1'; else if (e.target.id.endsWith('-p2')) focusSide = 'p2';
    if (['e-p1', 'e-p2'].includes(e.target.id)) { const s = e.target.id.slice(2), id = e.target.value; draft[s] = id === F4 ? { level: 'L3', candidate_id: id, budget_s: 1 } : { level: draft[s].level || 'L3', candidate_id: id }; popBudget(s); }
    readSettings(); populateSettings();
  });
  for (const ev of ['focusin', 'click']) document.addEventListener(ev, e => { const g = draft.mode === 'm2m' && e.target.closest?.('#group-p1,#group-p2'); if (g) { focusSide = g.id.slice(-2); syncAlgoCard(); } });
  const actH = {
    'start-button': openSettings, 'settings-open': openSettings, newGame: openSettings, 'setup-back': () => navigate(current && !demo ? 'game' : 'home', true),
    'color-back': () => { if (!creating) { flow.show('setup'); populateSettings(); } }, 'home-link': () => navigate('home', true), 'home-resume': () => { demo = false; return navigate('game', true); },
    'enter-game': () => { if (creating || !catalog) return; profiles[draft.mode] = structuredClone(draft); delay = dDelay; return start(draft.mode); },
    undo: () => control('undo'), swap: () => humanMove({ type: 'SWAP' }), 'e-step': step, 'play-demo': toggleRun, 'pvp-mode': () => { readSettings(); draft = drafts.pvp; populateSettings(); colorScreen(); },
    'export-record': async () => { if (!current) return; try { const d = await api(gUrl() + '/record'); dlJson(d, `hex-field-${d.record.n}x${d.record.n}-${Date.now()}.json`); } catch (exc) { announce(exc.message); } },
    'demo-load': async () => { if (current?.session.status === 'ACTIVE') await control('pause'); ++epoch; stop(); busy = false; replay = null; demo = true; studio.loadDemo(); setH({ 'play-demo': true, swap: true, 'e-step': true, 'replay-controls': true }); setT({ 'game-notice': '示例棋局 · 非实时决策' }); }
  };
  document.addEventListener('click', e => {
    const t = e.target.closest('button,[data-index]'); if (!t) return;
    if (t.dataset.mode) return trap(e, () => { readSettings(); focusSide = t.dataset.mode === 'm2m' ? 'p1' : 'p2'; draft = drafts[t.dataset.mode]; populateSettings(); });
    if (t.dataset.opening) return trap(e, () => { if (creating) return; draft.p1_color = t.dataset.opening === 'white' ? R.WHITE : R.BLACK; flow.previewOpening(draft.size, draft.p1_color); setOpenUI(draft.p1_color); });
    if (actH[t.id]) return trap(e, actH[t.id]); if (t.hasAttribute('data-index')) trap(e, () => humanMove(placeOf(t)));
  }, true);
  document.addEventListener('keydown', e => { const c = e.target.closest('[data-index]'); if (c && ['Enter', ' '].includes(e.key)) trap(e, () => humanMove(placeOf(c))); }, true);
  document.addEventListener('visibilitychange', () => { if (!document.hidden || demo) return; if (replay) { stop(); patch(); } else if (current?.session.status === 'ACTIVE') control('pause'); });
  window.addEventListener('hex:layers-change', refreshAnalysis);
  studio.connect({ h2m: adp, m2m: adp });
  async function adp(snap) {
    if (demo || !current || snap.version !== current.session.game.version || JSON.stringify(snap.board) !== JSON.stringify(current.session.game.board)) throw new Error('棋局已变化，请刷新状态');
    const e = epoch, job = await requestAI(e); if (!job) throw new Error('搜索已取消');
    setTimeout(() => { if (e === epoch) refresh().catch(exc => announce(exc.message)); }, 0); return { action: job.result.result.action, search_stats: job.result.result };
  }
  const inp = el('input', { type: 'file', accept: '.json,application/json', hidden: true, id: 'e-file' }), imp = el('button', { className: 'tb', id: 'e-import', textContent: '导入棋谱 JSON ↑' }), rSel = el('select', { id: 'e-replay-step' });
  imp.addEventListener('click', () => inp.click()); inp.addEventListener('change', () => { importReplay(inp.files[0]); inp.value = ''; });
  rSel.addEventListener('change', async () => { try { const idx = Number(rSel.value); if (!replay) { const d = await api(gUrl() + '/record'); if (current.session.status === 'ACTIVE') await control('pause'); replay = await api('/api/replays', { record: d }); } ++epoch; stop(); rIdx = idx; render(); } catch (e) { announce(e.message); } });
  $('history-dialog').lastElementChild.before(el('div', { id: 'replay-controls' }, imp, inp, el('label', { htmlFor: 'e-replay-step', textContent: '回放至指定行动（只读）' }), rSel));
  window.HexE = { get state() { return current; }, get busy() { return busy || creating; }, get running() { return running; }, step, refresh, start, pause: () => control('pause'), resume: () => control('resume'), importReplay, exportReplay: () => $('export-record').click(), navigate };
  patch();
  api('/api/config').then(v => { catalog = v; const ms = v.candidates.map(id => [id, (v.candidate_details[id]?.name || namesMap[id] || id) + (id === F4 ? '（11×11）' : '')]); $('engine-settings').replaceChildren(...['p1', 'p2'].map(s => el('fieldset', { id: 'group-' + s, className: 'ag' }, el('legend'), el('div', { className: 'af' }, ...[['模型', 'e-' + s, ms], ['思考预算', 'level-' + s, []]].map(([t, id, o]) => { const sel = el('select', { id }); o.forEach(([val, txt]) => sel.add(new Option(txt, val))); return el('label', {}, t, sel); })), el('small', { id: 'model-note-' + s, className: 'mnote', hidden: true })))); populateSettings(); }).catch(exc => announce('模型加载失败，请刷新重试：' + exc.message));
  setInterval(async () => { if (!current || busy || demo || replay || hbBusy || document.hidden || flow.screen !== 'game' || current.session.status !== 'ACTIVE' || (settings.time_control !== 'timed' && ++hbTicks % 4)) return; hbBusy = true; try { const e = epoch; applyFresh(e, await api(gUrl()), false); } catch (exc) { stop(); announce('后端连接中断：' + exc.message); } finally { hbBusy = false; } }, 1000);
})();
