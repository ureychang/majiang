/* 台灣麻將 Online — 前端 */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const WINDS = MJ.WINDS;
  const CALL_WORDS = [['自摸', '自摸'], ['胡了', '胡'], ['加槓', '槓'], ['暗槓', '槓'], [' 槓 ', '槓'], [' 碰 ', '碰'], [' 吃 ', '吃'], ['流局', '流局']];

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* 無痕模式 */ } },
  };

  const S = {
    mode: null,          // 'solo' | 'online'
    ws: null, queue: [],
    view: null, room: null, table: null,
    selected: -1, selKey: '',
    feed: [], logHand: -1, logCount: 0,
    clockOffset: 0,
    hideResult: false, resultHand: -1,
    id: null,
    level: 'normal',
    avatar: null,
  };
  const LEVEL_NAMES = { easy: '簡單', normal: '普通', hard: '困難' };
  if (LEVEL_NAMES[store.get('mj_level')]) S.level = store.get('mj_level');
  S.avatar = store.get('mj_avatar');
  if (!MJTable.validAvatar(S.avatar)) { S.avatar = MJTable.pickAvatars([], 1)[0]; store.set('mj_avatar', S.avatar); }
  // 玩家 ID 以分頁為單位（重新整理仍可接回原座位）
  try { S.id = sessionStorage.getItem('mj_id'); } catch { /* ignore */ }
  if (!S.id) S.id = Math.random().toString(36).slice(2) + Date.now().toString(36);
  try { sessionStorage.setItem('mj_id', S.id); } catch { /* ignore */ }

  // ---------- 共用 ----------
  function show(id) {
    document.querySelectorAll('.screen').forEach((el) => el.classList.toggle('active', el.id === id));
  }
  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }
  function myName() {
    const n = $('#nameInput').value.trim().slice(0, 12) || '玩家';
    store.set('mj_name', n);
    $('#meName').textContent = n;
    return n;
  }
  // 貓咪角色
  const AVATARS = MJTable.AVATARS;
  const catSrc = (a) => `/img/cats/${AVATARS.includes(a) ? a : 'c01'}.webp`;
  const catImg = (a, cls) => `<img class="${cls || 'avatar'}" src="${catSrc(a)}" alt="">`;
  function openPanel(id) { document.querySelectorAll('.modal.panel').forEach((m) => m.classList.add('hidden')); $(id).classList.remove('hidden'); }
  function closePanels() { document.querySelectorAll('.modal.panel').forEach((m) => m.classList.add('hidden')); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function tileEl(t, cls) {
    const d = document.createElement('div');
    d.className = 'tile' + (cls ? ' ' + cls : '');
    if (t == null || t < 0) { d.classList.add('back'); return d; }
    if (t < 27) {
      const s = (t / 9) | 0;
      d.classList.add(['man', 'pin', 'sou'][s]);
      d.innerHTML = `<span class="n">${MJ.NUMS[t % 9]}</span><span class="s">${MJ.SUITS[s]}</span>`;
    } else if (t < 34) {
      d.classList.add('honor', t >= 31 ? ['zhong', 'fa', 'bai'][t - 31] : 'wind');
      d.innerHTML = `<span class="h">${t === 33 ? '' : MJ.HONORS[t - 27]}</span>`;
    } else {
      d.classList.add('flower');
      d.innerHTML = `<span class="h">${MJ.FLOWERS[t - 34]}</span>`;
    }
    d.title = MJ.tileName(t);
    return d;
  }
  function tilesHTML(tiles, cls) {
    const wrap = document.createElement('div');
    tiles.forEach((t) => wrap.appendChild(tileEl(t, cls)));
    return wrap.innerHTML;
  }
  function meldEl(m, cls, mine) {
    const d = document.createElement('div');
    d.className = 'meld';
    let tiles = m.tiles;
    if (m.type === 'ankong') tiles = mine || tiles[0] < 0 ? [-1, tiles[1], tiles[2], -1] : tiles;
    tiles.forEach((t) => d.appendChild(tileEl(t, cls)));
    return d;
  }

  // ---------- 寬螢幕：照設計圖（1672×941）等比例縮放 ----------
  const STAGE_W = 1672, STAGE_H = 941;
  function fitStage() {
    const wide = innerWidth / innerHeight >= 1.2 && innerWidth >= 560;
    document.body.classList.toggle('wide', wide);
    document.documentElement.style.setProperty('--k', Math.min(innerWidth / STAGE_W, innerHeight / STAGE_H));
    if (S.wide !== wide) { S.wide = wide; if (S.view) render(); }
  }
  addEventListener('resize', fitStage);
  fitStage();

  // ---------- 控制器 ----------
  function act(a) {
    if (S.mode === 'solo') {
      const r = S.table.handleAction(0, a);
      if (!r.ok) toast(r.error);
    } else {
      sendWS({ t: 'action', action: a });
    }
  }
  function ready() {
    if (S.mode === 'solo') S.table.ready(0);
    else sendWS({ t: 'ready' });
  }

  function startSolo() {
    const name = myName();
    stopSolo();
    S.mode = 'solo';
    resetGameUI();
    S.table = new MJTable({
      players: (() => {
        const cats = MJTable.pickAvatars([S.avatar], 3);
        return [{ name, avatar: S.avatar }, ...['阿福', '小美', '老王'].map((n, i) => ({ name: `${n}(電腦)`, avatar: cats[i], ai: true }))];
      })(),
      aiDelay: 650,
      aiLevel: S.level,
      dealer: 0,
      onHandEnd: (records) => {
        if (location.protocol === 'file:') return;
        const rec = records[0];
        fetch('/api/record', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...rec, level: S.level }),
        }).catch(() => { /* 離線時不記錄 */ });
      },
      onUpdate: () => {
        if (S.mode !== 'solo' || !S.table) return;
        onView(S.table.view(0));
      },
    });
    show('game');
    $('#chatForm').classList.add('hidden');
    S.table.startHand();
  }
  function stopSolo() {
    if (S.table) { S.table.destroy(); S.table = null; }
  }
  function resetGameUI() {
    S.view = null; S.feed = []; S.logHand = -1; S.logCount = 0; S.selected = -1;
    S.hideResult = false; S.resultHand = -1;
    $('#result').classList.add('hidden');
    $('#logPanel').classList.add('hidden');
    $('#logList').innerHTML = '';
  }

  function exitGame() {
    if (S.mode === 'solo') {
      if (!confirm('確定要離開這場遊戲嗎？')) return;
      stopSolo();
      S.mode = null;
      show('lobby');
    } else if (S.mode === 'online') {
      if (!confirm('確定要離開？離開後由電腦接手你的位置。')) return;
      leaveOnline();
    }
  }

  // ---------- 連線（每個房間一條 WebSocket） ----------
  const ss = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } },
    del(k) { try { sessionStorage.removeItem(k); } catch { /* ignore */ } },
  };
  function setConn(text) { $('#connStatus').textContent = text; }
  let retry = 0;

  function openRoom(code) {
    if (location.protocol === 'file:') { toast('多人模式需要透過網址開啟（伺服器）'); return; }
    stopSolo();
    closeSocket();
    S.roomCode = code;
    ss.set('mj_room', code);
    S.mode = 'online';
    closePanels();
    resetGameUI();
    setConn('連線中…');
    connect();
  }

  function closeSocket() {
    const ws = S.ws;
    S.ws = null;
    S.queue = [];
    if (ws) { try { ws.close(); } catch { /* ignore */ } }
  }

  function leaveOnline() {
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ t: 'leave' }));
    backToLobby();
  }

  function backToLobby() {
    closeSocket();
    S.roomCode = null;
    ss.del('mj_room');
    S.mode = null; S.room = null;
    setConn('');
    history.replaceState(null, '', location.pathname);
    show('lobby');
  }

  function connect() {
    if (!S.roomCode) return;
    if (S.ws && (S.ws.readyState === 0 || S.ws.readyState === 1)) return;
    let ws;
    try {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?room=${encodeURIComponent(S.roomCode)}`);
    } catch {
      toast('無法連線伺服器');
      return;
    }
    S.ws = ws;
    ws.onopen = () => {
      retry = 0;
      setConn('');
      ws.send(JSON.stringify({ t: 'hello', id: S.id, name: myName(), avatar: S.avatar }));
      const q = S.queue; S.queue = [];
      q.forEach((m) => ws.send(JSON.stringify(m)));
    };
    ws.onclose = () => {
      if (S.ws !== ws) return;
      S.ws = null;
      if (S.mode !== 'online' || !S.roomCode) return;
      retry++;
      if (retry === 2) toast('連線中斷，重新連線中…');
      if (retry > 12) { toast('無法連線伺服器，請稍後再試'); backToLobby(); return; }
      setTimeout(connect, Math.min(1000 * retry, 8000));
    };
    ws.onmessage = (e) => {
      if (S.ws !== ws) return;
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      onMessage(msg);
    };
  }
  function sendWS(msg) {
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(msg));
    else { S.queue.push(msg); connect(); }
  }
  // 心跳，避免閒置連線被中斷
  setInterval(() => { if (S.ws && S.ws.readyState === 1) S.ws.send('{"t":"ping"}'); }, 25000);

  function onMessage(msg) {
    switch (msg.t) {
      case 'lobby':
        if (S.mode === 'online') backToLobby();
        break;
      case 'room':
        if (S.mode === 'solo') return;
        if (S.mode !== 'online') return;
        S.room = msg;
        // 房主剛進房時，把大廳選的難度帶進房間
        if (msg.isHost && !msg.started && S.levelSynced !== msg.code) {
          S.levelSynced = msg.code;
          if (msg.level !== S.level) { msg.level = S.level; sendWS({ t: 'level', level: S.level }); }
        }
        history.replaceState(null, '', `?room=${msg.code}`);
        if (!msg.started) { renderRoom(); show('room'); }
        else { show('game'); $('#chatForm').classList.remove('hidden'); }
        break;
      case 'state':
        if (S.mode !== 'online') return;
        show('game');
        onView(msg.view);
        break;
      case 'chat':
        addFeed(`<span class="chat"><b>${esc(msg.name)}：</b>${esc(msg.text)}</span>`);
        if ($('#logPanel').classList.contains('hidden')) toast(`${msg.name}：${msg.text}`);
        break;
      case 'error':
        toast(msg.msg);
        break;
      default: break;
    }
  }

  // ---------- 房間畫面 ----------
  function renderRoom() {
    const r = S.room;
    $('#roomCode').textContent = r.code;
    const ul = $('#memberList');
    ul.innerHTML = '';
    for (let i = 0; i < 4; i++) {
      const m = r.members[i];
      const li = document.createElement('li');
      if (m) {
        li.innerHTML = `${catImg(m.avatar, 'mini-cat')}<span class="mname">${esc(m.name)}</span>${m.connected ? '' : '<span class="off">（離線）</span>'}<span class="tag ${m.host ? 'host' : ''}">${m.host ? '房主' : '玩家'}</span>`;
      } else {
        li.className = 'empty';
        li.innerHTML = `${catImg(AVATARS[i], 'mini-cat ghost')}<span class="mname">空位（電腦補位）</span>`;
      }
      ul.appendChild(li);
    }
    $('#btnStart').classList.toggle('hidden', !r.isHost);
    $('#waitHost').classList.toggle('hidden', !!r.isHost);
    setSeg('#levelRoom', r.level || 'normal');
    $('#levelRoom').classList.toggle('locked', !r.isHost);
    $('#levelNote').textContent = r.isHost ? '' : '（由房主設定）';
  }

  // ---------- 角色選擇 ----------
  function renderAvatarPicker() {
    $('#avatarGrid').innerHTML = AVATARS.map((a) => `<button data-av="${a}" class="${a === S.avatar ? 'on' : ''}"><img src="${catSrc(a)}" alt="" loading="lazy"></button>`).join('');
    $('#meCat').src = catSrc(S.avatar);
  }
  $('#avatarGrid').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-av]');
    if (!b) return;
    S.avatar = b.dataset.av;
    store.set('mj_avatar', S.avatar);
    renderAvatarPicker();
  });
  renderAvatarPicker();

  // ---------- 難度選單 ----------
  function setSeg(sel, level) {
    for (const b of document.querySelectorAll(`${sel} button`)) b.classList.toggle('on', b.dataset.level === level);
  }
  function setLevel(level) {
    if (!LEVEL_NAMES[level]) return;
    S.level = level;
    store.set('mj_level', level);
    setSeg('#levelLobby', level);
    $('#meLevel').textContent = LEVEL_NAMES[level];
  }
  setLevel(S.level);
  $('#levelLobby').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-level]');
    if (b) setLevel(b.dataset.level);
  });
  $('#levelRoom').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-level]');
    if (!b || !S.room || !S.room.isHost) return;
    setLevel(b.dataset.level);
    setSeg('#levelRoom', b.dataset.level);
    sendWS({ t: 'level', level: b.dataset.level });
  });

  // ---------- 排行榜／戰績 ----------
  S.rankMode = 'all';
  const MODE_NAMES = { all: '全部', online: '好友對戰', solo: '休閒場' };
  const catFor = (name) => { if (name === myName()) return S.avatar; let h = 0; for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0; return AVATARS[h % AVATARS.length]; };
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const signed = (n) => (n > 0 ? `+${n}` : `${n}`);

  function openStats(tab) {
    openPanel('#statsPanel');
    setStatsTab(tab || 'rank');
  }
  function setStatsTab(tab) {
    for (const b of document.querySelectorAll('#statsTabs button')) b.classList.toggle('on', b.dataset.tab === tab);
    $('#statsRank').classList.toggle('hidden', tab !== 'rank');
    $('#statsMe').classList.toggle('hidden', tab !== 'me');
    $('#statsTitle').textContent = tab === 'rank' ? '排行榜' : '我的戰績';
    if (tab === 'rank') loadRank(S.rankMode); else loadMe();
  }
  async function getJSON(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  }
  async function loadRank(mode) {
    S.rankMode = mode;
    for (const b of document.querySelectorAll('#rankMode button')) b.classList.toggle('on', b.dataset.mode === mode);
    const list = $('#rankList');
    list.innerHTML = '<li class="empty">讀取中…</li>';
    try {
      const d = await getJSON(`/api/leaderboard?mode=${mode}`);
      if (S.rankMode !== mode) return;
      const me = myName();
      if (!d.rows.length) { list.innerHTML = '<li class="empty">還沒有人上榜，快來打一局！</li>'; return; }
      list.innerHTML = d.rows.map((r, i) => `<li class="${r.name === me ? 'me' : ''}">
        <span class="rk rk${i + 1}">${i + 1}</span>
        <img class="rk-cat" src="${catSrc(catFor(r.name))}" alt="">
        <span class="rk-name">${esc(r.name)}<small>${r.hands} 局・胡牌率 ${pct(r.wins, r.hands)}%</small></span>
        <span class="rk-pts ${r.points < 0 ? 'minus' : ''}"><i class="coin"></i>${signed(r.points)}</span>
      </li>`).join('');
    } catch {
      list.innerHTML = '<li class="empty">讀取失敗，請稍後再試</li>';
    }
  }
  async function loadMe() {
    const box = $('#statsMe');
    const name = myName();
    box.innerHTML = '<p class="hint">讀取中…</p>';
    try {
      const d = await getJSON(`/api/player?name=${encodeURIComponent(name)}`);
      const sum = { hands: 0, wins: 0, tsumo: 0, dealin: 0, points: 0, best_tai: 0 };
      for (const m of d.modes) {
        for (const k of ['hands', 'wins', 'tsumo', 'dealin', 'points']) sum[k] += m[k];
        sum.best_tai = Math.max(sum.best_tai, m.best_tai);
      }
      const byMode = (mode) => d.modes.find((m) => m.mode === mode);
      const modeLine = (mode) => {
        const m = byMode(mode);
        return `<div class="mode-line"><b>${MODE_NAMES[mode]}</b>${m ? `${m.hands} 局・胡 ${m.wins}・<span class="${m.points < 0 ? 'minus' : 'plus'}">${signed(m.points)}</span>` : '<span class="muted">尚無紀錄</span>'}</div>`;
      };
      const recent = d.recent.map((r) => {
        const t = new Date(r.ts);
        const when = `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
        const res = r.win ? (r.tsumo ? `自摸 ${r.tai} 台` : `胡牌 ${r.tai} 台`) : r.dealin ? '放槍' : (r.delta ? '被自摸' : '—');
        return `<li><span class="when">${when}</span><span class="tag ${r.mode}">${MODE_NAMES[r.mode]}</span><span class="res">${res}</span><span class="${r.delta > 0 ? 'plus' : r.delta < 0 ? 'minus' : ''}">${signed(r.delta)}</span></li>`;
      }).join('');
      box.innerHTML = `
        <div class="me-head"><img src="${catSrc(S.avatar)}" alt=""><div><b>${esc(name)}</b><small>暱稱可在「設定」修改</small></div></div>
        <div class="stat-grid">
          <div><small>累積分數</small><b class="${sum.points < 0 ? 'minus' : ''}">${signed(sum.points)}</b></div>
          <div><small>總局數</small><b>${sum.hands}</b></div>
          <div><small>胡牌率</small><b>${pct(sum.wins, sum.hands)}%</b></div>
          <div><small>自摸</small><b>${sum.tsumo}</b></div>
          <div><small>放槍</small><b>${sum.dealin}</b></div>
          <div><small>最高台數</small><b>${sum.best_tai}</b></div>
        </div>
        ${modeLine('online')}${modeLine('solo')}
        <h3>最近 20 局</h3>
        ${recent ? `<ul class="recent">${recent}</ul>` : '<p class="hint">還沒有紀錄，打完一局就會出現在這裡。</p>'}`;
    } catch {
      box.innerHTML = '<p class="hint">讀取失敗，請稍後再試</p>';
    }
  }
  $('#statsTabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) setStatsTab(b.dataset.tab); });
  $('#rankMode').addEventListener('click', (e) => { const b = e.target.closest('button[data-mode]'); if (b) loadRank(b.dataset.mode); });
  $('#btnRank').onclick = () => openStats('rank');
  $('#btnRankG').onclick = () => openStats('rank');
  $('#btnRankS').onclick = () => openStats('rank');
  $('#btnBagG').onclick = () => toast('背包（遊戲技能）即將推出，敬請期待！');
  $('#btnStats').onclick = () => openStats('me');

  // ---------- 遊戲畫面 ----------
  function onView(v) {
    S.clockOffset = v.now ? v.now - Date.now() : 0;
    // 新的紀錄
    if (v.handNo !== S.logHand) { S.logHand = v.handNo; S.logCount = 0; addFeed(`<i>— 第 ${v.handNo} 局 —</i>`); }
    const n = (v.logCount || 0) - S.logCount;
    if (n > 0) {
      const fresh = v.log.slice(-Math.min(n, v.log.length));
      fresh.forEach((line) => {
        addFeed(esc(line));
        for (const [k, word] of CALL_WORDS) if (line.includes(k)) { bigCall(word); break; }
      });
      S.logCount = v.logCount;
    }
    if (v.handNo !== S.resultHand && v.phase !== 'end') S.hideResult = false;
    S.view = v;
    render();
  }

  function addFeed(html) {
    S.feed.push(html);
    if (S.feed.length > 150) S.feed.shift();
    const list = $('#logList');
    const div = document.createElement('div');
    div.innerHTML = html;
    list.appendChild(div);
    while (list.children.length > 150) list.removeChild(list.firstChild);
    list.scrollTop = list.scrollHeight;
  }

  function bigCall(word) {
    const el = document.createElement('div');
    el.className = 'big-call';
    el.textContent = word;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 950);
  }

  function seatName(v, s) { return v.seats[s] ? v.seats[s].name : `玩家${s + 1}`; }

  function render() {
    const v = S.view;
    if (!v || !v.players || !v.players.length) return;
    const me = v.mySeat;
    const myScore = v.scores[me];
    const rank = 1 + v.scores.filter((x) => x > myScore).length;
    const handIdx = (((v.dealer - (v.firstDealer || 0)) % 4) + 4) % 4;
    const roundName = `${WINDS[v.roundWind]}${'一二三四'[handIdx]}局`;
    $('#roundInfo').innerHTML = `<span>我的分數：<b>${myScore > 0 ? '+' : ''}${myScore}</b></span><span class="sep"></span>` +
      `<span>排名：<b>${rank}</b> / 4</span><span class="sep ri-x"></span>` +
      `<span class="ri-x">${roundName}・莊家 ${esc(seatName(v, v.dealer))}${v.lian ? `・連 ${v.lian}` : ''}</span>`;
    $('#modeLabel').textContent = S.mode === 'online'
      ? `好友對戰・房號 ${S.roomCode || ''}`
      : `休閒場・電腦${LEVEL_NAMES[v.aiLevel] || ''}`;

    for (let rel = 0; rel < 4; rel++) {
      const seat = (me + rel) % 4;
      renderSeat(v, rel, seat);
      const river = document.querySelector(`.river[data-rel="${rel}"]`);
      river.innerHTML = '';
      const ds = v.players[seat].discards;
      ds.forEach((t, i) => {
        const isLast = v.lastDiscard && v.lastDiscard.seat === seat && i === ds.length - 1;
        river.appendChild(tileEl(t, 'rv' + (isLast ? ' last' : '')));
      });
    }

    // 中央資訊：局數、剩餘張數，四周是各家的風位
    const badges = [0, 1, 2, 3].map((rel) => {
      const seat = (me + rel) % 4;
      const on = v.phase === 'play' && v.turn === seat;
      return `<span class="cw cw-r${rel} ${on ? 'on' : ''}">${WINDS[v.players[seat].wind]}</span>`;
    }).join('');
    $('#centerInfo').innerHTML = `<div class="ci-box"><div class="ci-round">${roundName}</div><div class="ci-left">剩 <b>${v.wallLeft}</b> 張</div></div>${badges}`;

    renderActions(v);
    renderHand(v);
    renderResult(v);
  }

  function renderSeat(v, rel, seat) {
    const p = v.players[seat];
    const info = v.seats[seat] || {};
    const active = v.phase === 'play' && v.turn === seat && v.pendingKind === 'turn';
    const score = v.scores[seat];
    document.querySelector(`.seat[data-rel="${rel}"]`).innerHTML = `<div class="pcard ${active ? 'active' : ''}">
      ${catImg(info.avatar, 'pcat')}
      <div class="pplate">
        <div class="pname">${esc(info.name || '')}${rel === 0 ? '<span class="you">你</span>' : ''}</div>
        <div class="pscore"><i class="coin"></i>${score > 0 ? '+' : ''}${score}</div>
        ${info.human && !info.connected ? '<div class="off">離線・電腦代打</div>' : ''}
        <span class="wind w${p.wind}">${WINDS[p.wind]}</span><img class="wimg" src="/img/ui/wind-${p.wind}.webp" alt="${WINDS[p.wind]}">
        ${v.dealer === seat ? `<span class="dealer">莊${v.lian ? v.lian : ''}</span>` : ''}
      </div>
    </div>`;

    const el = rel === 0 ? document.querySelector('.me-bar') : document.querySelector(`.opp[data-rel="${rel}"]`);
    el.innerHTML = '';
    if (rel !== 0) {
      const hand = document.createElement('div');
      if (p.hand) {
        hand.className = 'row';
        p.hand.forEach((t) => hand.appendChild(tileEl(t, 'sm')));
      } else {
        hand.className = 'backs' + (rel === 2 ? '' : ' vert');
        for (let i = 0; i < p.handCount; i++) hand.appendChild(tileEl(-1));
      }
      el.appendChild(hand);
    }
    if (p.melds.length) {
      const ms = document.createElement('div'); ms.className = 'melds';
      p.melds.forEach((m) => ms.appendChild(meldEl(m, 'sm', rel === 0)));
      el.appendChild(ms);
    }
    if (p.flowers.length) {
      const fl = document.createElement('div'); fl.className = 'row flowers';
      p.flowers.forEach((f) => fl.appendChild(tileEl(f, 'sm')));
      el.appendChild(fl);
    }
  }

  function renderHand(v) {
    const me = v.mySeat;
    const p = v.players[me];
    const el = $('#hand');
    el.innerHTML = '';
    const opt = v.options;
    const canPlay = !!(opt && opt.kind === 'turn' && v.phase === 'play');
    const key = `${v.handNo}-${v.turn}-${p.hand.length}-${v.pendingKind}-${p.melds.length}`;
    if (!canPlay || key !== S.selKey) S.selected = -1;
    S.selKey = key;
    el.classList.toggle('can-play', canPlay);
    const tiles = p.hand || [];
    const fb = document.querySelector('.felt-bottom');
    if (S.wide) {
      const extra = p.melds.reduce((n, m) => n + m.tiles.length, 0) + p.flowers.length;
      const tw = Math.min(78, (1080 - 12 * (p.melds.length + 1)) / (tiles.length + 0.4 + 0.62 * extra));
      fb.style.setProperty('--tw', `${tw.toFixed(1)}px`);
    } else fb.style.removeProperty('--tw');
    tiles.forEach((t, i) => {
      const isDrawn = p.hasDrawn && i === tiles.length - 1;
      const te = tileEl(t, (isDrawn ? 'drawn' : '') + (i === S.selected ? ' sel' : ''));
      te.addEventListener('click', () => {
        if (!canPlay) return;
        if (S.selected === i) {
          S.selected = -1;
          act({ type: 'discard', tile: t });
        } else {
          S.selected = i;
          render();
        }
      });
      el.appendChild(te);
    });
  }

  function actBtn(cls, label, tiles, onClick) {
    const b = document.createElement('button');
    b.className = 'act ' + cls;
    const img = ['chi', 'pong', 'kong', 'hu', 'pass'].includes(cls) ? `<img class="act-img" src="/img/ui/act-${cls}.webp" alt="">` : '';
    b.innerHTML = img + `<span class="pawi">🐾</span><span class="act-label">${label}</span>` + (tiles ? `<span class="act-tiles">${tilesHTML(tiles)}</span>` : '');
    b.addEventListener('click', onClick);
    return b;
  }

  function renderActions(v) {
    const el = $('#actions');
    el.innerHTML = '';
    const opt = v.options;
    el.classList.toggle('multi-chi', !!(opt && opt.actions && opt.actions.filter((a) => a.type === 'chi').length > 1));
    if (v.phase !== 'play') {
      if (v.phase === 'end' && S.hideResult) showPeekBar();
      return;
    }
    if (!opt) {
      const hint = document.createElement('span');
      hint.className = 'act-hint';
      hint.textContent = v.pendingKind === 'claim' ? '等待其他玩家…' : `等待 ${seatName(v, v.turn)} 出牌…`;
      el.appendChild(hint);
      return;
    }
    if (opt.kind === 'turn') {
      for (const a of opt.actions) {
        if (a.type === 'tsumo') el.appendChild(actBtn('hu', '自摸', null, () => act(a)));
        if (a.type === 'ankong') el.appendChild(actBtn('kong', '暗槓', [a.tile], () => act(a)));
        if (a.type === 'addkong') el.appendChild(actBtn('kong', '加槓', [a.tile], () => act(a)));
      }
      const hint = document.createElement('span');
      hint.className = 'act-hint';
      hint.textContent = S.selected >= 0 ? '再點一次打出' : '點選一張牌打出';
      el.appendChild(hint);
    } else {
      const t = opt.tile;
      const hint = document.createElement('span');
      hint.className = 'act-hint';
      hint.innerHTML = `${esc(seatName(v, opt.from))} ${opt.rob ? '加槓' : '打出'} `;
      hint.appendChild(tileEl(t, 'sm'));
      el.appendChild(hint);
      for (const a of opt.actions) {
        if (a.type === 'hu') el.appendChild(actBtn('hu', '胡', null, () => act(a)));
        if (a.type === 'pong') el.appendChild(actBtn('pong', '碰', null, () => act(a)));
        if (a.type === 'kong') el.appendChild(actBtn('kong', '槓', null, () => act(a)));
        if (a.type === 'chi') el.appendChild(actBtn('chi', '吃', [a.tiles[0], t, a.tiles[1]].sort((x, y) => x - y), () => act(a)));
      }
      el.appendChild(actBtn('pass', '過', null, () => act({ type: 'pass' })));
    }
    if (v.deadline) {
      const cd = document.createElement('span');
      cd.className = 'countdown';
      cd.id = 'countdown';
      el.appendChild(cd);
      tickCountdown();
    }
  }

  function tickCountdown() {
    const cd = $('#countdown');
    if (!cd || !S.view || !S.view.deadline) return;
    const left = Math.max(0, Math.ceil((S.view.deadline - (Date.now() + S.clockOffset)) / 1000));
    cd.textContent = `⏱ ${left}`;
  }
  setInterval(tickCountdown, 250);

  function renderResult(v) {
    const box = $('#result');
    if (v.phase !== 'end' || !v.result || S.hideResult) { box.classList.add('hidden'); return; }
    S.resultHand = v.handNo;
    const r = v.result;
    let html = '<div class="modal-card">';
    if (r.type === 'draw') {
      html += '<h2>流局</h2><p class="sub">牌摸完了，沒有人胡牌。莊家連莊。</p>';
    } else {
      const w = v.players[r.winner];
      html += `<h2>${esc(seatName(v, r.winner))} ${r.selfDraw ? '自摸！' : '胡牌！'}</h2>`;
      html += `<p class="sub">${r.selfDraw ? '三家各付' : `${esc(seatName(v, r.from))} ${r.robKong ? '被搶槓' : '放槍'}`}</p>`;
      // 胡牌手牌
      const hand = document.createElement('div');
      hand.className = 'win-hand';
      w.melds.forEach((m) => hand.appendChild(meldEl(m, '', false)));
      const row = document.createElement('div'); row.className = 'row';
      let marked = false;
      const tiles = w.hand.slice();
      // 把胡的那張放到最後
      const wi = tiles.lastIndexOf(r.winTile);
      if (wi >= 0) { tiles.splice(wi, 1); tiles.push(r.winTile); }
      tiles.forEach((t, i) => {
        const isWin = !marked && i === tiles.length - 1 && t === r.winTile;
        if (isWin) marked = true;
        row.appendChild(tileEl(t, isWin ? 'win' : ''));
      });
      hand.appendChild(row);
      if (w.flowers.length) {
        const fl = document.createElement('div'); fl.className = 'row';
        w.flowers.forEach((f) => fl.appendChild(tileEl(f, 'sm')));
        hand.appendChild(fl);
      }
      html += hand.outerHTML;
      html += '<div class="tai-list">';
      r.items.forEach(([n, t]) => { html += `<span>${esc(n)} <b>${t}</b></span>`; });
      if (!r.items.length) html += '<span>無台（屁胡）</span>';
      html += `<span>共 <b>${r.tai}</b> 台</span></div>`;
      html += '<p class="sub">';
      html += r.payments.map((p) => {
        const ex = p.extra.map((e) => `${e[0]}+${e[1]}`).join('、');
        return `${esc(seatName(v, p.seat))} 付 ${p.amount}（${p.tai} 台${ex ? '，含' + ex : ''}）`;
      }).join('<br>');
      html += '</p>';
    }
    html += '<table class="score-table">';
    for (let s = 0; s < 4; s++) {
      const d = r.delta[s];
      html += `<tr><td>${esc(seatName(v, s))}${s === v.mySeat ? '（你）' : ''}</td>
        <td class="${d > 0 ? 'plus' : d < 0 ? 'minus' : ''}">${d > 0 ? '+' : ''}${d}</td>
        <td>總分 ${v.scores[s]}</td></tr>`;
    }
    html += '</table><div class="modal-actions">';
    const meReady = v.seats[v.mySeat].ready;
    html += `<button class="btn primary big" id="btnNext" ${meReady ? 'disabled' : ''}>${meReady ? '已準備，等待其他玩家…' : '下一局'}</button>`;
    const waiting = v.seats.filter((s) => !s.ai && !s.ready).map((s) => s.name);
    if (meReady && waiting.length) html += `<p class="hint">等待：${waiting.map(esc).join('、')}</p>`;
    html += '<button class="btn ghost small" id="btnPeek">查看牌桌</button></div></div>';
    box.innerHTML = html;
    box.classList.remove('hidden');
    $('#btnNext').onclick = () => ready();
    $('#btnPeek').onclick = () => { S.hideResult = true; render(); showPeekBar(); };
  }

  function showPeekBar() {
    const el = $('#actions');
    el.innerHTML = '';
    el.appendChild(actBtn('text', '回到結算', null, () => { S.hideResult = false; render(); }));
  }

  // ---------- 事件 ----------
  $('#nameInput').value = store.get('mj_name') || '';
  myName();
  $('#nameInput').addEventListener('input', myName);
  const params = new URLSearchParams(location.search);
  if (params.get('room')) {
    $('#codeInput').value = params.get('room').toUpperCase().slice(0, 4);
    openPanel('#friendsPanel');
  }
  $('#btnFriends').onclick = () => openPanel('#friendsPanel');
  document.querySelector('.lobby-stage').addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]');
    if (!b) return;
    ({ solo: () => $('#btnSolo').click(), friends: () => openPanel('#friendsPanel'),
      bag: () => $('#btnBag').click(), settings: () => openPanel('#settingsPanel') })[b.dataset.go]();
  });
  $('#btnSettings').onclick = () => openPanel('#settingsPanel');
  $('#btnMe').onclick = () => openPanel('#settingsPanel');
  $('#btnBag').onclick = () => toast('背包（遊戲技能）即將推出，敬請期待！');
  document.querySelectorAll('.modal.panel').forEach((m) => {
    m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-close]')) m.classList.add('hidden'); });
  });

  $('#btnSolo').onclick = startSolo;
  $('#btnCreate').onclick = async () => {
    myName();
    const btn = $('#btnCreate');
    btn.disabled = true;
    try {
      const r = await fetch('/api/create', { method: 'POST' });
      if (!r.ok) throw new Error(String(r.status));
      const { code } = await r.json();
      openRoom(code);
    } catch {
      toast('無法建立房間，請稍後再試');
    } finally {
      btn.disabled = false;
    }
  };
  $('#btnJoin').onclick = () => {
    const code = $('#codeInput').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(code)) return toast('請輸入 4 碼房號');
    myName();
    openRoom(code);
  };
  $('#codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btnJoin').click(); });
  $('#btnStart').onclick = () => sendWS({ t: 'start' });
  $('#btnLeaveRoom').onclick = leaveOnline;
  $('#btnCopy').onclick = async () => {
    const link = `${location.origin}${location.pathname}?room=${S.room.code}`;
    try { await navigator.clipboard.writeText(link); toast('已複製邀請連結，傳給朋友吧！'); }
    catch { prompt('複製這個連結傳給朋友：', link); }
  };
  $('#btnExit').onclick = exitGame;
  $('#btnLog').onclick = () => {
    const p = $('#logPanel');
    p.classList.toggle('hidden');
    $('#logList').scrollTop = 1e9;
  };
  $('#chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('#chatInput').value.trim();
    if (!text) return;
    sendWS({ t: 'chat', text });
    $('#chatInput').value = '';
  });

  // 重新整理後自動回到原本的房間
  const savedRoom = ss.get('mj_room');
  if (savedRoom) openRoom(savedRoom);
})();
