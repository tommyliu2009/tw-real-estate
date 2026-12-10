# 台灣不動產市場觀察

https://real-estate.moneyflow.tw — 以官方開放資料追蹤台灣房市的儀表板（價、量、供給、資金、租金、壓力、營建股）。

## 資料來源
| 指標 | 來源 |
|---|---|
| 房價／總價／坪數／屋齡／租金 | 內政部 實價登錄 批次資料（plvr.land.moi.gov.tw） |
| 買賣、第一次登記、拍賣、繼承、贈與、信託棟數 | 內政部統計查詢網 c0510302 |
| 建照／使照（住宅類） | 內政部統計查詢網 c0850101 / c0850201 |
| 都市地價指數 | 內政部統計查詢網 c0540401 |
| 購置住宅貸款、建築貸款 | 央行 cpx EF99M01 |
| 五大銀行新承做購屋貸款金額與利率 | 央行 新聞稿附表 XLSX |
| 10 年公債殖利率 | 央行 cpx EG43M01 |
| 臺北市住宅價格月指數 | data.taipei |
| 建材營造類指數 | TWSE MI_INDEX |

## 更新
- `python scripts/fetch.py` 產生 `data/re.json`（實價登錄季檔快取於 `cache/`，不進 git）。
- Windows 排程「tw-real-estate update」每日執行 `scripts/local-update.ps1`：pull → fetch → 健康檢查 → push → 檢查線上站。
- GitHub Pages 從 `main` 分支部署（帳號 Actions 受 billing 鎖定，與姊妹站相同做法）。

前端：`index.html` + `assets/app.js`（ECharts 5.6）+ `assets/style.css`，純靜態。

## 更新排程（2026-12-11 起）
每日更新改由 Grok Bot 的雲端盒子執行（`box_update.sh`，邏輯在盒子的 `/workspace/moneyflow-sites/update_site.sh`），Windows 工作排程請停用。
