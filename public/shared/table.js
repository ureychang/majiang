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
     * opts.onHandEnd(records): 每局結束時呼叫，records 為真人玩家的成績（戰績／排行榜用）
     * opts.onMatchEnd({ scores, hands }): 打完一圈（莊家輪完四家、圈風前進）時呼叫，scores 是這一圈各座位的得分（名次積分用）
     * opts.turnTimeout / claimTimeout: 真人逾時 (ms)，0 = 不限時
     * opts.tenpaiOnly: true 時，turnTimeout／claimTimeout 只在這位真人已經聽牌後才計時（休閒場用）
     * opts.endTimeout: 一局結束後，兩位以上真人時最多等多久就自動開下一局 (ms)，0 = 一直等
     *   （好友對戰用：有人掛網沒按「下一局」，全桌不會卡在結算）
     */
    constructor(opts) {
      this.seats = opts.players.map((p) => ({ name: p.name, avatar: p.avatar || null, ai: !!p.ai, human: !p.ai, connected: true, ready: false }));
      this.onUpdate = opts.onUpdate || (() => {});
      this.aiDelay = opts.aiDelay != null ? opts.aiDelay : 800;
      this.aiLevel = opts.aiLevel || 'normal';
      this.onHandEnd = opts.onHandEnd || null;
      this.onMatchEnd = opts.onMatchEnd || null;
      this.turnTimeout = opts.turnTimeout || 0;
      this.claimTimeout = opts.claimTimeout || 0;
      this.endTimeout = opts.endTimeout || 0;
      this.tenpaiOnly = !!opts.tenpaiOnly;
      // claimHold：每張牌打出後固定等這麼久（ms）再讓下一家摸牌，沒人能吃碰也一樣；0 = 不等（休閒場）
      this.claimHold = opts.claimHold || 0;
      this.endTimer = null;
      this.endDeadline = null;
      // 開局動畫（擲骰定莊、換莊提示）的時間：這段時間內電腦先不動作 { first: 第一局, next: 之後每局 }
      this.introDelay = opts.introDelay || { first: 0, next: 0 };
      this.holdUntil = 0;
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
      this.matchBase = [0, 0, 0, 0]; // 這一圈開始時的分數
      this.matchHands = 0;
    }

    startHand() {
      if (this.destroyed) return;
      clearTimeout(this.nextTimer);
      clearTimeout(this.endTimer);
      this.endTimer = null;
      this.endDeadline = null;
      this.game = new MJ.Game({
        dealer: this.dealer, roundWind: this.roundWind, lian: this.lian,
        names: this.seats.map((s) => s.name), claimWindow: this.claimHold > 0,
      });
      this.handNo++;
      this.holdUntil = Date.now() + (this.handNo === 1 ? this.introDelay.first : this.introDelay.next);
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
      if (this.onHandEnd) {
        const records = [];
        this.seats.forEach((st, i) => {
          if (!st.human) return;
          const win = r.type === 'win' && r.winner === i;
          records.push({
            seat: i, name: st.name, delta: r.delta[i], win, tsumo: win && !!r.selfDraw,
            dealin: r.type === 'win' && !r.selfDraw && r.from === i, tai: win ? Math.max(r.tai, ...(r.payments || []).map((p) => p.tai)) : 0, // 含莊家、連莊台，和結算畫面實收的台數一致
          });
        });
        try { if (records.length) this.onHandEnd(records); } catch (e) { /* 戰績失敗不影響遊戲 */ }
      }
      if (r.type === 'draw' || r.winner === this.dealer) {
        this.lian++;
      } else {
        this.lian = 0;
        this.dealer = (this.dealer + 1) % 4;
        if (this.dealer === this.firstDealer) {
          this.roundWind = (this.roundWind + 1) % 4;
          this.matchDone = true;
        }
      }
      this.matchHands++;
      if (this.matchDone) {
        this.matchDone = false;
        const scores = this.scores.map((x, i) => x - this.matchBase[i]);
        const hands = this.matchHands;
        this.matchBase = this.scores.slice();
        this.matchHands = 0;
        if (this.onMatchEnd) { try { this.onMatchEnd({ scores, hands }); } catch (e) { /* 積分失敗不影響遊戲 */ } }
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
        const humans = this.seats.filter((x) => !x.ai).length;
        if (this.endTimeout && humans >= 2 && !this.endTimer) {
          this.endDeadline = Date.now() + this.endTimeout;
          this.endTimer = setTimeout(() => {
            if (this.game === g && g.phase === 'end' && !this.destroyed) this.startHand();
          }, this.endTimeout);
        }
        return;
      }
      const need = [0, 1, 2, 3].filter((s) => g.optionsFor(s));
      const ai = need.filter((s) => this.seats[s].ai);
      const hu = need.filter((s) => !this.seats[s].ai);
      if (!need.length && g.pending && g.pending.kind === 'claim') { // 沒人能吃碰：等一段和電腦考慮差不多的時間再往下
        clearTimeout(this.humanTimer);
        this.humanTimer = null; this.deadline = null; this.deadlineSeq = -1;
        this.aiTimer = setTimeout(() => {
          this.aiTimer = null;
          if (this.game !== g || this.destroyed) return;
          if (g.closeClaimWindow()) this.changed();
        }, Math.max(this.claimHold, this.holdUntil - Date.now()));
        return;
      }
      if (ai.length) {
        const delay = Math.max(g.pending.kind === 'turn' ? this.aiDelay : Math.min(350, this.aiDelay), this.holdUntil - Date.now());
        this.aiTimer = setTimeout(() => {
          this.aiTimer = null;
          if (this.game !== g || this.destroyed) return;
          for (const s of ai) {
            if (g.phase === 'play' && this.seats[s].ai && g.optionsFor(s)) g.act(s, MJ.aiDecide(g, s, this.aiLevel));
          }
          this.changed();
        }, delay);
      }
      const timed = this.tenpaiOnly ? hu.filter((s) => this.isTenpai(s)) : hu;
      let t = timed.length ? (g.pending.kind === 'turn' ? this.turnTimeout : this.claimTimeout) : 0;
      if (t) t += Math.max(0, this.holdUntil - Date.now());
      if (t) {
        if (this.deadlineSeq !== g.seq) {
          clearTimeout(this.humanTimer);
          this.deadlineSeq = g.seq;
          // 同一個決定的期限只算一次：斷線交給電腦再秒連回來，不能重新拿到完整的倒數
          const sd = this.seqDeadline;
          if (sd && sd.game === g && sd.seq === g.seq) this.deadline = Math.max(sd.at, Date.now() + 300);
          else { this.deadline = Date.now() + t; this.seqDeadline = { game: g, seq: g.seq, at: this.deadline }; }
          this.humanTimer = setTimeout(() => this.onTimeout(g), this.deadline - Date.now());
        }
      } else {
        clearTimeout(this.humanTimer);
        this.humanTimer = null;
        this.deadline = null;
        this.deadlineSeq = -1;
      }
    }

    /** 這家是否已聽牌：輪到出牌時看摸牌前的手牌，等吃碰時看現在的手牌 */
    isTenpai(s) {
      const g = this.game;
      const p = g && g.players[s];
      if (!p) return false;
      const hand = p.hand.filter((t) => t < 34);
      if (hand.length % 3 === 2) {
        const k = p.drawn != null ? hand.indexOf(p.drawn) : -1;
        if (k < 0) return false; // 吃碰後要打牌：還沒有「摸牌前」的手牌可看
        hand.splice(k, 1);
      }
      // 用「真的有牌可等」判斷：手上已握 4 張的牌不能再等，shanten 會把這種情況誤算成聽牌
      return MJ.waitsOf(MJ.countsOf(hand)).length > 0;
    }

    onTimeout(g) {
      this.humanTimer = null;
      if (this.game !== g || this.destroyed || g.phase !== 'play') return;
      const seq = g.seq; // 只處理這一次逾時的決定；牌局往下走（輪到下一家）就停，不要順手幫下一位真人出牌
      for (let s = 0; s < 4; s++) {
        if (g.seq !== seq || g.phase !== 'play') break;
        if (this.seats[s].ai) continue;
        if (this.tenpaiOnly && !this.isTenpai(s)) continue;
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
    /** 切換電腦代打；left=true 表示真人已離開房間，之後就當成電腦（不記戰績、不顯示離線） */
    setAI(s, on, name, left) {
      const seat = this.seats[s];
      seat.ai = on;
      seat.connected = !on;
      if (left) { seat.human = false; seat.connected = true; }
      if (name) seat.name = name;
      if (this.game && this.game.phase === 'end' && this.allReady()) {
        clearTimeout(this.nextTimer);
        this.nextTimer = setTimeout(() => {
          if (this.game && this.game.phase === 'end' && this.allReady()) this.startHand();
        }, 3000);
      }
      this.changed();
    }

    /** 加時卡：目前輪到這位真人做決定時，延長倒數 ms 毫秒 */
    /** 現在能不能用加時卡（每次決定限用一張、每局每人最多 3 張） */
    canExtendTime(s) {
      const g = this.game;
      if (!g || g.phase !== 'play' || !this.deadline || !this.humanTimer) return false;
      if (this.seats[s].ai || !g.optionsFor(s)) return false;
      const u = (this.timeUses || {})[s];
      if (!u || u.hand !== this.handNo) return true;
      return u.last !== `${this.handNo}:${g.seq}` && u.count < 3;
    }

    extendTime(s, ms) {
      if (!this.canExtendTime(s)) return false;
      const g = this.game;
      const key = `${this.handNo}:${g.seq}`;
      this.timeUses = this.timeUses || {};
      const u = this.timeUses[s] || { hand: -1, count: 0, last: '' };
      if (u.hand !== this.handNo) { u.hand = this.handNo; u.count = 0; u.last = ''; }
      u.last = key; u.count++;
      this.timeUses[s] = u;
      clearTimeout(this.humanTimer);
      this.deadline += ms;
      if (this.seqDeadline && this.seqDeadline.game === g) this.seqDeadline.at = this.deadline;
      this.humanTimer = setTimeout(() => this.onTimeout(g), Math.max(0, this.deadline - Date.now()));
      this.onUpdate();
      return true;
    }

    /** 畫面序號：局數＋這局的決定序號。出牌時附上，伺服器用來擋掉從舊畫面點出來的操作 */
    stateSeq() {
      return this.game ? `${this.handNo}.${this.game.seq}` : '0';
    }

    view(s) {
      const v = this.game ? this.game.view(s) : { phase: 'waiting', players: [] };
      v.mySeat = s;
      v.seats = this.seats.map((x) => ({ name: x.name, avatar: x.avatar, ai: x.ai, human: x.human, connected: x.connected, ready: x.ready }));
      v.scores = this.scores.slice();
      v.handNo = this.handNo;
      v.deadline = v.options ? this.deadline : null;
      v.endDeadline = v.phase === 'end' ? this.endDeadline : null;
      v.now = Date.now();
      v.nextDealer = this.dealer;
      v.aiLevel = this.aiLevel;
      v.firstDealer = this.firstDealer;
      v.seq = this.stateSeq();
      return v;
    }

    /** 存檔（休閒場存進瀏覽器，重新整理後接回同一局）：牌局狀態都是純資料，亂數函式不存 */
    snapshot() {
      const game = this.game ? Object.assign({}, this.game) : null;
      if (game) delete game.rng;
      return {
        v: 1, seats: this.seats, scores: this.scores, dealer: this.dealer, firstDealer: this.firstDealer, roundWind: this.roundWind,
        lian: this.lian, handNo: this.handNo, history: this.history, aiLevel: this.aiLevel, timeUses: this.timeUses || null, game,
        matchBase: this.matchBase, matchHands: this.matchHands,
      };
    }

    /** 從 snapshot() 接回牌局；資料不對就回傳 null */
    static restore(opts, data) {
      if (!data || data.v !== 1 || !data.game || !Array.isArray(data.seats) || data.seats.length !== 4) return null;
      const t = new Table(Object.assign({}, opts, { players: data.seats.map((x) => ({ name: x.name, avatar: x.avatar, ai: !x.human })) }));
      t.seats = data.seats.map((x) => Object.assign({}, x));
      for (const k of ['scores', 'dealer', 'firstDealer', 'roundWind', 'lian', 'handNo', 'history', 'aiLevel']) t[k] = data[k];
      if (data.timeUses) t.timeUses = data.timeUses;
      if (Array.isArray(data.matchBase)) { t.matchBase = data.matchBase.slice(); t.matchHands = data.matchHands || 0; }
      t.game = Object.assign(Object.create(MJ.Game.prototype), data.game, { rng: Math.random });
      t.settled = t.game.phase === 'end';
      return t;
    }

    /** 接回後重新排程（電腦出牌、倒數）並通知畫面 */
    resume() {
      this.schedule();
      this.onUpdate();
    }

    destroy() {
      this.destroyed = true;
      clearTimeout(this.aiTimer);
      clearTimeout(this.humanTimer);
      clearTimeout(this.nextTimer);
      clearTimeout(this.endTimer);
    }
  }

  // 貓咪角色：/img/cats/c01.webp ～ c24.webp
  Table.AVATARS = Array.from({ length: 24 }, (_, i) => `c${String(i + 1).padStart(2, '0')}`);
  Table.validAvatar = (a) => Table.AVATARS.includes(a);
  // 每隻貓的名字（「依角色造型的形容＋的＋名字」），電腦用這個當暱稱
  Table.CAT_NAMES = {
    c01: '戴櫻花的發發', c02: '愛咖啡的拿鐵', c03: '愛唱歌的音符', c04: '戴皇冠的喵王',
    c05: '會占卜的水晶', c06: '愛下廚的阿廚', c07: '愛看書的書書', c08: '背卷軸的影丸',
    c09: '愛探險的探探', c10: '愛度假的珍奶', c11: '扮恐龍的恐恐', c12: '拿扇子的小雪',
    c13: '戴耳機的節拍', c14: '戴眼鏡的摩卡', c15: '穿唐裝的旺財', c16: '揮魔杖的星星',
    c17: '坐軟墊的王子', c18: '拿鍋鏟的小廚', c19: '愛拍照的葵葵', c20: '擲飛鏢的疾風',
    c21: '戴花冠的櫻子', c22: '打電動的手把', c23: '愛推理的神探', c24: '拿紅中的小恐',
  };
  Table.catName = (a) => Table.CAT_NAMES[a] || '喵喵';
  /** 幫電腦挑 n 個不和 used 重複的角色 */
  Table.pickAvatars = (used, n) => {
    const pool = Table.AVATARS.filter((a) => !used.includes(a));
    const out = [];
    while (out.length < n && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    return out;
  };

  return Table;
});
