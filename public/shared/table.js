/*
 * 牌桌控制器：管理多局、分數、莊家輪替、電腦出牌與逾時。
 * 單機模式在瀏覽器內執行；多人模式在伺服器上執行。
 */
(function (root, factory) {
  const MJ = root.MJ || (typeof require === 'function' ? require('./mahjong') : null);
  const mod = factory(MJ);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else root.MJTable = mod;
})(typeof self !== 'undefined' ? self : this, function (MJ) {
  'use strict';

  class Table {
    /**
     * opts.players: [{name, ai}] ×4
     * opts.onUpdate(): 狀態改變時呼叫
     * opts.aiDelay: 電腦思考時間 (ms)
     * opts.aiLevel: 電腦難度 'easy' | 'normal' | 'hard'
     * opts.turnTimeout / claimTimeout: 真人逾時 (ms)，0 = 不限時
     */
    constructor(opts) {
      this.seats = opts.players.map((p) => ({ name: p.name, ai: !!p.ai, human: !p.ai, connected: true, ready: false }));
      this.onUpdate = opts.onUpdate || (() => {});
      this.aiDelay = opts.aiDelay != null ? opts.aiDelay : 800;
      this.aiLevel = opts.aiLevel || 'normal';
      this.turnTimeout = opts.turnTimeout || 0;
      this.claimTimeout = opts.claimTimeout || 0;
      this.scores = [0, 0, 0, 0];
      this.dealer = opts.dealer != null ? opts.dealer : Math.floor(Math.random() * 4);
      this.firstDealer = this.dealer;
      this.roundWind = 0;
      this.lian = 0;
      this.handNo = 0;
      this.game = null;
      this.aiTimer = null;
      this.humanTimer = null;
      this.nextTimer = null;
      this.deadline = null;
      this.deadlineSeq = -1;
      this.settled = false;
      this.destroyed = false;
      this.history = [];
    }

    startHand() {
      if (this.destroyed) return;
      clearTimeout(this.nextTimer);
      this.game = new MJ.Game({
        dealer: this.dealer, roundWind: this.roundWind, lian: this.lian,
        names: this.seats.map((s) => s.name),
      });
      this.handNo++;
      this.settled = false;
      this.deadlineSeq = -1;
      this.seats.forEach((s) => { s.ready = false; });
      this.game.start();
      this.changed();
    }

    changed() {
      const g = this.game;
      if (g && g.phase === 'end' && !this.settled) this.settle();
      this.schedule();
      this.onUpdate();
    }

    settle() {
      const g = this.game;
      const r = g.result;
      this.settled = true;
      for (let i = 0; i < 4; i++) this.scores[i] += r.delta[i];
      this.history.push({ handNo: this.handNo, type: r.type, winner: r.winner, delta: r.delta.slice() });
      if (r.type === 'draw' || r.winner === this.dealer) {
        this.lian++;
      } else {
        this.lian = 0;
        this.dealer = (this.dealer + 1) % 4;
        if (this.dealer === this.firstDealer) this.roundWind = (this.roundWind + 1) % 4;
      }
    }

    schedule() {
      clearTimeout(this.aiTimer);
      this.aiTimer = null;
      const g = this.game;
      if (!g || this.destroyed) return;
      if (g.phase === 'end') {
        clearTimeout(this.humanTimer);
        this.humanTimer = null;
        this.deadline = null;
        return;
      }
      const need = [0, 1, 2, 3].filter((s) => g.optionsFor(s));
      const ai = need.filter((s) => this.seats[s].ai);
      const hu = need.filter((s) => !this.seats[s].ai);
      if (ai.length) {
        const delay = g.pending.kind === 'turn' ? this.aiDelay : Math.min(350, this.aiDelay);
        this.aiTimer = setTimeout(() => {
          this.aiTimer = null;
          if (this.game !== g || this.destroyed) return;
          for (const s of ai) {
            if (g.phase === 'play' && this.seats[s].ai && g.optionsFor(s)) g.act(s, MJ.aiDecide(g, s, this.aiLevel));
          }
          this.changed();
        }, delay);
      }
      const t = hu.length ? (g.pending.kind === 'turn' ? this.turnTimeout : this.claimTimeout) : 0;
      if (t) {
        if (this.deadlineSeq !== g.seq) {
          clearTimeout(this.humanTimer);
          this.deadlineSeq = g.seq;
          this.deadline = Date.now() + t;
          this.humanTimer = setTimeout(() => this.onTimeout(g), t);
        }
      } else {
        clearTimeout(this.humanTimer);
        this.humanTimer = null;
        this.deadline = null;
        this.deadlineSeq = -1;
      }
    }

    onTimeout(g) {
      this.humanTimer = null;
      if (this.game !== g || this.destroyed || g.phase !== 'play') return;
      for (let s = 0; s < 4; s++) {
        if (g.phase !== 'play' || this.seats[s].ai) continue;
        const opt = g.optionsFor(s);
        if (!opt) continue;
        if (opt.kind === 'turn') {
          if (opt.actions.some((a) => a.type === 'tsumo')) g.act(s, { type: 'tsumo' });
          else {
            const p = g.players[s];
            const tile = p.drawn != null ? p.drawn : MJ.aiChooseDiscard(g, s);
            g.act(s, { type: 'discard', tile });
          }
        } else {
          g.act(s, opt.actions.some((a) => a.type === 'hu') ? { type: 'hu' } : { type: 'pass' });
        }
      }
      this.deadlineSeq = -1;
      this.changed();
    }

    handleAction(s, a) {
      const g = this.game;
      if (!g) return { ok: false, error: '遊戲尚未開始' };
      if (this.seats[s].ai) return { ok: false, error: '目前由電腦代打' };
      const r = g.act(s, a);
      if (r.ok) this.changed();
      return r;
    }

    allReady() {
      return this.seats.every((s) => s.ai || s.ready);
    }

    ready(s) {
      if (!this.game || this.game.phase !== 'end') return;
      this.seats[s].ready = true;
      if (this.allReady()) this.startHand();
      else this.onUpdate();
    }

    /** 斷線/離開時改由電腦代打；回來時交還 */
    setAI(s, on, name) {
      const seat = this.seats[s];
      seat.ai = on;
      seat.connected = !on;
      if (name) seat.name = name;
      if (this.game && this.game.phase === 'end' && this.allReady()) {
        clearTimeout(this.nextTimer);
        this.nextTimer = setTimeout(() => {
          if (this.game && this.game.phase === 'end' && this.allReady()) this.startHand();
        }, 3000);
      }
      this.changed();
    }

    view(s) {
      const v = this.game ? this.game.view(s) : { phase: 'waiting', players: [] };
      v.mySeat = s;
      v.seats = this.seats.map((x) => ({ name: x.name, ai: x.ai, human: x.human, connected: x.connected, ready: x.ready }));
      v.scores = this.scores.slice();
      v.handNo = this.handNo;
      v.deadline = v.options ? this.deadline : null;
      v.now = Date.now();
      v.nextDealer = this.dealer;
      v.aiLevel = this.aiLevel;
      return v;
    }

    destroy() {
      this.destroyed = true;
      clearTimeout(this.aiTimer);
      clearTimeout(this.humanTimer);
      clearTimeout(this.nextTimer);
    }
  }

  return Table;
});
