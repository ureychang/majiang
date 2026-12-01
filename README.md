# 🀄 台灣麻將 Online

台灣十六張麻將網頁遊戲，支援：

- **單機模式**：跟 3 個電腦對打，完全在瀏覽器內執行
- **線上多人**：建立房間 → 把邀請連結傳給朋友 → 2～4 人一起打，空位由電腦補上
- 斷線時電腦自動代打，重新整理或重新連線可接回座位
- 手機、平板、電腦都能玩

## 本機執行

需要 Node.js 18 以上。

```bash
npm install
npm start
```

打開 <http://localhost:3000>。同一個 Wi-Fi 下的朋友可用 `http://你的電腦IP:3000` 連進來。

測試規則引擎（讓電腦自動對打 300 局）：

```bash
npm test
```

## 部署到網路上（讓其他人可以玩）

這是一個 Node.js + WebSocket 伺服器，任何支援 Node.js 長駐服務的平台都可以。

### 方法一：Render（有免費方案）

1. 把這個資料夾推到 GitHub
2. 到 [render.com](https://render.com) → New → **Web Service** → 選你的 repo
3. 設定：
   - Build Command：`npm install`
   - Start Command：`npm start`
4. 部署完成後會得到一個 `https://xxx.onrender.com` 網址，分享給朋友即可

> 免費方案閒置一段時間會休眠，第一次打開需要等幾十秒喚醒。

### 方法二：Railway / Fly.io / 自己的 VPS

- 啟動指令都是 `npm start`，伺服器會讀取環境變數 `PORT`
- 專案內附 `Dockerfile`，支援 Docker 的平台可直接使用：

```bash
docker build -t mahjong .
docker run -p 3000:3000 mahjong
```

> 注意：GitHub Pages、Netlify 這類「純靜態網站」只能跑單機模式，多人模式需要上面的 Node.js 伺服器。

## 規則摘要

| 項目 | 規則 |
|---|---|
| 牌數 | 144 張（含 8 張花牌），每人 16 張，莊家 17 張 |
| 胡牌 | 5 組（順子/刻子/槓）＋ 1 對 |
| 動作 | 吃（只能吃上家）、碰、明槓、暗槓、加槓（可被搶槓），花牌自動補花 |
| 流局 | 牌牆剩 16 張時流局 |
| 連莊 | 莊家胡牌或流局連莊，其餘換下家坐莊，莊家輪完一圈換圈風 |
| 計分 | 底 50、每台 20；自摸三家付、放槍者單獨付 |
| 限時 | 多人模式出牌 25 秒、吃碰胡 12 秒，逾時自動處理 |

**台數**：莊家 1、連 N 拉 N（2N）、門清 1、自摸 1、門清自摸 3、圈風 1、門風 1、三元牌 1、正花 1、春夏秋冬 2、梅蘭竹菊 2、平胡 2、獨聽 1、全求人 2、三暗刻 2、四暗刻 5、五暗刻 8、碰碰胡 4、混一色 4、清一色 8、字一色 16、小三元 4、大三元 8、小四喜 8、大四喜 16、海底撈月 1、河底撈魚 1、槓上開花 1、搶槓 1。

底分與台分可在 `shared/mahjong.js` 開頭的 `BASE_POINTS`、`TAI_POINTS` 修改；限時在 `server.js` 的 `TURN_TIMEOUT`、`CLAIM_TIMEOUT` 修改。

## 專案結構

```
server.js            伺服器：網頁、WebSocket 房間、斷線重連
shared/mahjong.js    規則引擎、台數計算、電腦 AI（前後端共用）
shared/table.js      牌桌控制：多局、分數、莊家輪替、電腦出牌、逾時
public/              前端（index.html / style.css / app.js）
test/sim.js          自動對局測試
```
