/* 喵喵麻將 — 音效（Web Audio 即時合成，不用音檔）
 * MJSfx.play('draw' | 'discard' | 'chi' | 'pong' | 'kong' | 'hu' | 'toss' | 'paw' | 'bite' | 'boing' | 'ding')
 * 每次播放音高隨機偏移 ±4%，同一種音效 50ms 內只播一次。
 */
(function (root) {
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* 無痕模式 */ } },
  };
  const saved = Number(store.get('mj_vol'));
  let volume = store.get('mj_vol') == null || !Number.isFinite(saved) ? 0.7 : Math.max(0, Math.min(1, saved));
  let muted = store.get('mj_mute') === '1'; // 關閉音效：音量設定保留，打開時恢復
  let ctx = null, master = null, noiseBuf = null;
  const last = {};

  function audio() {
    if (!ctx) {
      const AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return null;
      try { ctx = new AC(); } catch { return null; }
      master = ctx.createGain();
      master.gain.value = volume;
      master.connect(ctx.destination);
      const len = Math.floor(ctx.sampleRate * 0.5);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  // 瀏覽器要求使用者先互動過才能出聲：第一次點擊或按鍵時喚醒
  function unlock() {
    if (volume > 0 && !muted) audio();
    root.removeEventListener('pointerdown', unlock, true);
    root.removeEventListener('keydown', unlock, true);
  }
  root.addEventListener('pointerdown', unlock, true);
  root.addEventListener('keydown', unlock, true);

  // 一個音：attack 很短、指數衰減
  function tone(t, freq, dur, o = {}) {
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(freq, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    const peak = o.gain == null ? 0.3 : o.gain;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + (o.attack || 0.004));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g); g.connect(master);
    osc.start(t); osc.stop(t + dur + 0.02);
  }
  // 一段濾波雜訊：木頭敲擊、摩擦聲
  function noise(t, dur, o = {}) {
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = noiseBuf;
    f.type = o.filter || 'bandpass';
    f.frequency.setValueAtTime(o.freq || 1500, t);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    f.Q.value = o.q || 1;
    const peak = o.gain == null ? 0.4 : o.gain;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(t, Math.random() * 0.3); src.stop(t + dur + 0.02);
  }

  const SOUNDS = {
    // 摸牌：輕輕的「嗒」
    draw(t, p) {
      noise(t, 0.035, { freq: 3800 * p, q: 2.5, gain: 0.22 });
      tone(t, 1900 * p, 0.04, { type: 'triangle', gain: 0.05 });
    },
    // 打牌：牌拍在桌上的木頭聲
    discard(t, p) {
      noise(t, 0.07, { freq: 1300 * p, q: 3.5, gain: 0.55 });
      tone(t, 430 * p, 0.08, { type: 'triangle', to: 250 * p, gain: 0.32 });
      tone(t, 140 * p, 0.06, { gain: 0.25 });
    },
    chi(t, p) {
      tone(t, 660 * p, 0.12, { type: 'triangle', gain: 0.22 });
      tone(t + 0.08, 880 * p, 0.16, { type: 'triangle', gain: 0.22 });
    },
    pong(t, p) {
      noise(t, 0.05, { freq: 1100 * p, q: 3, gain: 0.35 });
      tone(t, 523 * p, 0.14, { type: 'triangle', gain: 0.24 });
      tone(t + 0.09, 784 * p, 0.2, { type: 'triangle', gain: 0.24 });
    },
    kong(t, p) {
      noise(t, 0.06, { freq: 900 * p, q: 3, gain: 0.4 });
      [392, 523, 784].forEach((f, i) => tone(t + i * 0.08, f * p, 0.22, { type: 'triangle', gain: 0.22 }));
    },
    // 胡牌：上行琶音＋亮晶晶的尾音
    hu(t, p) {
      [523, 659, 784, 1047].forEach((f, i) => {
        tone(t + i * 0.09, f * p, 0.5, { gain: 0.24 });
        tone(t + i * 0.09, f * 2 * p, 0.3, { type: 'triangle', gain: 0.05 });
      });
      for (let i = 0; i < 6; i++) tone(t + 0.4 + i * 0.06, (1568 + Math.random() * 900) * p, 0.25, { gain: 0.05 });
    },
    // ---- 互動道具 ----
    // 丟出去：短短的「咻」
    toss(t, p) {
      noise(t, 0.22, { freq: 600 * p, to: 2800 * p, q: 1.4, gain: 0.16 });
    },
    // 貓掌：悶悶的「啪」
    paw(t, p) {
      noise(t, 0.09, { filter: 'lowpass', freq: 1200 * p, to: 300 * p, q: 0.8, gain: 0.6 });
      noise(t, 0.035, { freq: 3200 * p, q: 2, gain: 0.25 });
      tone(t, 190 * p, 0.13, { to: 70 * p, gain: 0.35 });
    },
    // 小魚乾、罐頭：咬兩口「喀滋」
    bite(t, p) {
      [0, 0.12].forEach((d, i) => {
        noise(t + d, 0.05, { freq: (2000 - i * 400) * p, q: 4, gain: 0.42 });
        tone(t + d, (340 - i * 50) * p, 0.06, { type: 'triangle', to: 170 * p, gain: 0.16 });
      });
    },
    // 毛線球：彈兩下「啵嚶」
    boing(t, p) {
      tone(t, 160 * p, 0.12, { to: 460 * p, gain: 0.26 });
      tone(t + 0.1, 460 * p, 0.2, { to: 240 * p, gain: 0.2 });
      tone(t + 0.27, 220 * p, 0.08, { to: 420 * p, gain: 0.13 });
      tone(t + 0.34, 420 * p, 0.14, { to: 260 * p, gain: 0.1 });
    },
    // 愛心：清脆的「叮」
    ding(t, p) {
      tone(t, 1319 * p, 0.7, { gain: 0.2 });
      tone(t, 2637 * p, 0.45, { gain: 0.05 });
      tone(t + 0.09, 1760 * p, 0.8, { gain: 0.15 });
    },
  };

  function play(name) {
    const fn = SOUNDS[name];
    if (!fn || muted || volume <= 0 || (root.document && root.document.hidden)) return;
    const a = audio();
    if (!a || a.state !== 'running') return;
    const now = a.currentTime;
    if (last[name] != null && now - last[name] < 0.05) return;
    last[name] = now;
    const pitch = 1 + (Math.random() * 2 - 1) * 0.04;
    fn(now + 0.005, pitch);
  }
  function setVolume(v) {
    volume = Math.max(0, Math.min(1, Number(v) || 0));
    store.set('mj_vol', String(volume));
    if (master) master.gain.setTargetAtTime(volume, ctx.currentTime, 0.02);
    else if (volume > 0) audio();
  }

  function setMuted(on) {
    muted = !!on;
    store.set('mj_mute', muted ? '1' : '0');
    if (!muted && volume > 0) audio();
  }

  root.MJSfx = { play, setVolume, getVolume: () => volume, setMuted, isMuted: () => muted, names: Object.keys(SOUNDS) };
})(typeof window !== 'undefined' ? window : globalThis);
