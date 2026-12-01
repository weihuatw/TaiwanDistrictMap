# 臺北市菸害熱區地圖

入口為 `#/smoke/63000`。四個圖層預設顯示。綠色多邊形來自官方禁菸 KML，只有點或線的禁菸資料不轉為範圍。指定吸菸區 CSV 的位置以約 8 公尺紅色正方形標示，資訊卡註明位置示意。原始來源與雜湊見 `public/data/smoke/manifest.json`。重建時以 `python3 scripts/smoke/build.py <禁菸KML> <指定吸菸區CSV>` 生成圖資。

回報送出後公開精確選點、類型、頻率、最近觀察日期、時段與選填備註。熱圖每筆 1 分、頻繁加 0.5、有別於同網路重送的每個附議加 0.25（最多採計 4 個），近 30 天觀察以臺北日期計。第一筆即顯示。附議去重以連線位址的 HMAC 作近似，因此共享網路的訪客可能合計一票。原始連線位址不存入 D1。網站只呈現民眾回報。

## 部署與資料管理

GitHub Pages 工作流程建置前端。Worker 位於 `workers/smoke/`，使用獨立 D1。Worker 需要 `TURNSTILE_SECRET`、`TURNSTILE_SITEKEY` 和 `VISITOR_SECRET` 綁定。正式 Turnstile 驗證 hostname 為 `weihuatw.github.io`，action 分為 `smoke_report` 與 `smoke_vote`。正式 Worker 會驗證地圖主圖層中的臺北市邊界、日期、欄位與來源。

管理者可在 Cloudflare Dashboard 的 D1 SQL 資料庫 Console 使用下列 SQL。CLI 在 Worker 目錄執行 `wrangler d1 execute DB --remote --command '<SQL>'`。先用資訊卡顯示的回報編號核對單筆。清空備註或刪除整筆擇一執行，刪除整筆會透過外鍵同時刪除附議。地圖與熱圖從現存資料重算。

```sql
SELECT id, observed, kind, note FROM reports WHERE id = '回報編號';
UPDATE reports SET note = '' WHERE id = '回報編號';
DELETE FROM reports WHERE id = '回報編號';
```
