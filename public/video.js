// 好友對戰視訊（WebRTC 點對點）：影像、聲音直接在玩家之間傳，伺服器只轉交握手訊息（t: 'rtc'）。
// 每位真人玩家和其他真人各開一條 RTCPeerConnection（一桌最多 4 人，網狀連線）。
// 第一版只用公開 STUN，不用 TURN 中繼：網路太嚴格的人可能看不到別人的畫面，但遊戲照常進行。
// 握手用「perfect negotiation」寫法：座位號大的一方讓步（polite），雙方同時發 offer 也不會卡住。
(function () {
  const ICE = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  const VIDEO = { width: { ideal: 240 }, height: { ideal: 240 }, frameRate: { ideal: 15, max: 20 }, facingMode: 'user' };
  const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const VIDEO_BITRATE = 160000; // 頭像很小，壓低畫質省流量

  const R = {
    send: () => {}, toast: () => {},
    active: false, mySeat: null,
    peers: new Map(), // seat -> peer
    local: { video: null, audio: null }, // 自己的 MediaStreamTrack
    stream: new MediaStream(),
    selfEl: null,
    busy: { video: false, audio: false }, // 各自鎖住，連按鏡頭再按麥克風也不會被吃掉
    fails: new Map(), // seat -> { n, until }：連線失敗後等一段時間再重連（2、4、8…秒，最多 60 秒）
    // 自己按過鏡頭或麥克風才主動發起連線；沒按過的人只接受別人的連線（只收看、不送畫面），這樣一方開視訊另一方也看得到
    joined: false,
    lastView: null,
  };
  const has = () => typeof RTCPeerConnection === 'function' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const sig = (to, d) => R.send({ t: 'rtc', to, d });
  const state = () => ({ video: !!R.local.video, audio: !!R.local.audio });

  function mkVideo(muted) {
    const v = document.createElement('video');
    v.className = 'cam-video';
    v.autoplay = true; v.playsInline = true; v.muted = muted;
    v.setAttribute('playsinline', '');
    return v;
  }
  // 聲音放在固定的隱藏容器，座位重畫時不會被打斷
  function audioBox() {
    let box = document.getElementById('rtcAudio');
    if (!box) { box = document.createElement('div'); box.id = 'rtcAudio'; box.hidden = true; document.body.appendChild(box); }
    return box;
  }

  function createPeer(seat) {
    const pc = new RTCPeerConnection({ iceServers: ICE });
    const p = {
      seat, pc, polite: R.mySeat > seat, makingOffer: false, ignoreOffer: false,
      senders: { video: null, audio: null }, state: { video: false, audio: false },
      stream: new MediaStream(), videoEl: mkVideo(true), audioEl: document.createElement('audio'),
    };
    p.audioEl.autoplay = true;
    p.videoEl.srcObject = p.stream;
    p.audioEl.srcObject = p.stream;
    audioBox().appendChild(p.audioEl);
    pc.onnegotiationneeded = async () => {
      try {
        p.makingOffer = true;
        await pc.setLocalDescription();
        sig(seat, { desc: pc.localDescription });
      } catch (e) { /* 下一次 negotiationneeded 再試 */ } finally { p.makingOffer = false; }
    };
    pc.onicecandidate = (e) => { if (e.candidate) sig(seat, { cand: e.candidate }); };
    pc.ontrack = (e) => {
      const t = e.track;
      if (!p.stream.getTrackById(t.id)) p.stream.addTrack(t);
      t.onunmute = () => refresh();
      t.onmute = () => refresh();
      p.audioEl.play().catch(() => {});
      refresh();
    };
    pc.onconnectionstatechange = () => {
      // 連線斷掉：丟掉重建（下一次 sync 會重新連）
      if (pc.connectionState === 'connected') R.fails.delete(seat);
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (pc.connectionState === 'failed') {
          const f = R.fails.get(seat) || { n: 0, until: 0 };
          f.n++;
          f.until = Date.now() + Math.min(60000, 2000 * 2 ** (f.n - 1));
          R.fails.set(seat, f);
        }
        dropPeer(seat);
      }
    };
    R.peers.set(seat, p);
    for (const kind of ['video', 'audio']) if (R.local[kind]) addSender(p, kind);
    sig(seat, { state: state() });
    return p;
  }
  function dropPeer(seat) {
    const p = R.peers.get(seat);
    if (!p) return;
    R.peers.delete(seat);
    try { p.pc.close(); } catch (e) { /* ignore */ }
    p.audioEl.remove(); p.videoEl.remove();
  }
  function addSender(p, kind) {
    const track = R.local[kind];
    if (p.senders[kind]) { p.senders[kind].replaceTrack(track).catch(() => {}); }
    else {
      try { p.senders[kind] = p.pc.addTrack(track, R.stream); } catch (e) { return; }
    }
    if (kind === 'video') {
      try {
        const prm = p.senders.video.getParameters();
        if (!prm.encodings || !prm.encodings.length) prm.encodings = [{}];
        prm.encodings[0].maxBitrate = VIDEO_BITRATE;
        p.senders.video.setParameters(prm).catch(() => {});
      } catch (e) { /* 舊瀏覽器不支援就算了 */ }
    }
  }

  // 同一家的握手訊息一則一則依序處理：避免重建連線時，還在處理中的 ICE 候選送進舊的連線而遺失
  const sigQueue = new Map();
  function onSignal(from, d) {
    const prev = sigQueue.get(from) || Promise.resolve();
    const next = prev.then(() => handleSignal(from, d)).catch(() => {});
    sigQueue.set(from, next);
    next.then(() => { if (sigQueue.get(from) === next) sigQueue.delete(from); });
    return next;
  }
  async function handleSignal(from, d) {
    if (!R.active || !d || typeof d !== 'object' || from === R.mySeat) return;
    // 還沒開過鏡頭／麥克風也照樣回應：只收看對方的畫面和聲音
    let p = R.peers.get(from) || createPeer(from);
    try {
      if (d.desc) {
        const collision = d.desc.type === 'offer' && (p.makingOffer || p.pc.signalingState !== 'stable');
        p.ignoreOffer = !p.polite && collision;
        if (p.ignoreOffer) return;
        try { await p.pc.setRemoteDescription(d.desc); } catch (e) {
          // 對方重新整理後是全新的連線，舊的接不上：重建再試一次
          if (d.desc.type !== 'offer') return;
          dropPeer(from); p = createPeer(from);
          await p.pc.setRemoteDescription(d.desc);
        }
        if (d.desc.type === 'offer') {
          await p.pc.setLocalDescription();
          sig(from, { desc: p.pc.localDescription });
        }
      } else if (d.cand) {
        try { await p.pc.addIceCandidate(d.cand); } catch (e) { if (!p.ignoreOffer) { /* 候選位址過期，忽略 */ } }
      } else if (d.state) {
        p.state = { video: !!d.state.video, audio: !!d.state.audio };
        refresh();
      }
    } catch (e) { /* 握手失敗：之後重連 */ }
  }

  // 每次收到牌桌狀態：和「連線中的其他真人」維持連線
  function sync(v) {
    if (!has() || !v || v.mySeat == null) return;
    if (!R.active || R.mySeat !== v.mySeat) { stop(); R.active = true; R.mySeat = v.mySeat; }
    R.lastView = v;
    showBar(true);
    for (let s = 0; s < 4; s++) {
      if (s === R.mySeat) continue;
      const info = (v.seats && v.seats[s]) || {};
      const live = info.human && info.connected;
      const f = R.fails.get(s);
      // 沒開過鏡頭／麥克風的人不主動連（等開了的人來連），但對方斷線一樣要收掉
      if (R.joined && live && !R.peers.has(s) && !(f && Date.now() < f.until)) createPeer(s);
      if (!live && R.peers.has(s)) dropPeer(s);
    }
  }

  // 座位重畫後把鏡頭畫面放回貓頭像的位置
  function place(rel, seat) {
    if (!R.active) return;
    const pcat = document.querySelector(`.seat[data-rel="${rel}"] .pcat`);
    if (!pcat) return;
    let el = null;
    if (seat === R.mySeat) {
      if (R.local.video) {
        if (!R.selfEl) { R.selfEl = mkVideo(true); R.selfEl.classList.add('self'); }
        if (R.selfEl.srcObject !== R.stream) R.selfEl.srcObject = R.stream;
        el = R.selfEl;
      }
    } else {
      const p = R.peers.get(seat);
      const vt = p && p.stream.getVideoTracks()[0];
      if (p && p.state.video && vt && vt.readyState === 'live' && !vt.muted) el = p.videoEl;
    }
    if (!el) return;
    pcat.classList.add('has-cam');
    pcat.appendChild(el);
    el.play().catch(() => {});
  }
  function refresh() {
    if (!R.active) return;
    for (let rel = 0; rel < 4; rel++) {
      const seat = (R.mySeat + rel) % 4;
      const pcat = document.querySelector(`.seat[data-rel="${rel}"] .pcat`);
      if (!pcat) continue;
      const old = pcat.querySelector('.cam-video');
      if (old) old.remove();
      pcat.classList.remove('has-cam');
      place(rel, seat);
    }
  }

  async function toggle(kind) {
    if (!R.active || R.busy[kind]) return;
    if (R.local[kind]) {
      R.local[kind].stop();
      R.stream.removeTrack(R.local[kind]);
      R.local[kind] = null;
      for (const p of R.peers.values()) if (p.senders[kind]) p.senders[kind].replaceTrack(null).catch(() => {});
    } else {
      R.busy[kind] = true;
      try {
        const ms = await navigator.mediaDevices.getUserMedia(kind === 'video' ? { video: VIDEO } : { audio: AUDIO });
        const track = ms.getTracks()[0];
        if (!R.active) { track.stop(); return; }
        R.local[kind] = track;
        R.stream.addTrack(track);
        for (const p of R.peers.values()) addSender(p, kind);
        if (!R.joined) { R.joined = true; if (R.lastView) sync(R.lastView); }
      } catch (e) {
        R.toast(kind === 'video' ? '無法開啟攝影機：請確認瀏覽器已允許使用攝影機' : '無法開啟麥克風：請確認瀏覽器已允許使用麥克風');
      } finally { R.busy[kind] = false; }
    }
    for (const p of R.peers.values()) sig(p.seat, { state: state() });
    updateBar();
    refresh();
  }

  function showBar(on) {
    const bar = document.getElementById('rtcBar');
    if (bar) bar.classList.toggle('hidden', !on);
    updateBar();
  }
  function updateBar() {
    const cam = document.getElementById('rtcCam');
    const mic = document.getElementById('rtcMic');
    if (cam) { cam.classList.toggle('on', !!R.local.video); cam.setAttribute('aria-pressed', String(!!R.local.video)); cam.title = R.local.video ? '關閉鏡頭' : '開啟鏡頭'; }
    if (mic) { mic.classList.toggle('on', !!R.local.audio); mic.setAttribute('aria-pressed', String(!!R.local.audio)); mic.title = R.local.audio ? '關閉麥克風' : '開啟麥克風'; }
  }

  // 離開房間：關掉所有連線和自己的鏡頭、麥克風
  function stop() {
    for (const s of [...R.peers.keys()]) dropPeer(s);
    for (const kind of ['video', 'audio']) if (R.local[kind]) { R.local[kind].stop(); R.stream.removeTrack(R.local[kind]); R.local[kind] = null; }
    if (R.selfEl) { R.selfEl.remove(); R.selfEl = null; }
    R.active = false; R.mySeat = null; R.fails.clear(); R.joined = false; R.lastView = null;
    document.querySelectorAll('.pcat.has-cam').forEach((e) => e.classList.remove('has-cam'));
    showBar(false);
  }

  function init(opts) {
    R.send = opts.send; R.toast = opts.toast || R.toast;
    const cam = document.getElementById('rtcCam');
    const mic = document.getElementById('rtcMic');
    if (cam) cam.onclick = () => toggle('video');
    if (mic) mic.onclick = () => toggle('audio');
  }

  window.MJVideo = { init, sync, place, signal: onSignal, stop, supported: has };
})();
