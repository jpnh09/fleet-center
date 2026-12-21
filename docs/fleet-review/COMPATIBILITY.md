# Fleet Review 與開放 PR 的相容性分析

分析基準：scaffold commit `67088e9`（尚有工作樹進行中的修改）。試合併在暫存 worktree 內進行並已移除，沒有改動任何分支。
堆疊順序：`main <- #9 road-info-lane-rule <- #11 admin-scope <- #12 road-limits <- #13 permit-check <- #14 section-match <- #16 work-zones`。#15、#17 只新增 `docs/rfc/*.md`。

## 1. 各 PR 觸及範圍

| PR | 分支 | fleet_center.js | dashboard.py | hooks.py | public/ | 衝突風險（對本 PR） | 動作 |
|---|---|---|---|---|---|---|---|
| #9 | road-info-lane-rule（本 PR 的基底） | +243（道路分頁、地圖、Alt+4） | 否 | 否 | 無 | 無（基底） | 本 PR 以它為 base |
| #11 | admin-scope | +81：`view` 允許清單加 `admin`、`category` 加 `行政`、`saveState` 加 `adminSection`、tabs 樣板列、`Digit5:'admin'`、`renderResults` 的 `else if` 鏈、`adminList/renderAdmin` | 是：`overview()` 追加 `asset_id:"ADMIN"`、`admin:true` 的公司層級提醒與 `data.admin` | 否 | 無 | 高（5 處同行衝突，見 2） | 改用最小接縫（見 3） |
| #12 | road-limits | 道路分頁加 `limits` 模式（`roadMode` 行、CSS 行、新函式區塊） | 否 | 否 | 無 | 低（不碰本 PR 改動的行） | 無 |
| #13 | permit-check | 限制檢查 UI，少量行 | 否 | 加 `Fleet Permit Route` doc_events | 無 | 低 | 無 |
| #14 | section-match | 少量行（CSS 行、道路檢查） | 否 | 否 | 無 | 低 | 無 |
| #16 | work-zones | +83（施工區 UI） | 否 | 加 scheduler 與 doc_events | 無 | 低（只受 #11 同一批衝突影響） | 無 |
| #15 / #17 | RFC 文件 | 否 | 否 | 否 | 無 | 無 | 無 |

重點：除 #11 外，其餘 PR 與本 PR 的 `fleet_center.js` 改動不重疊。#11 以外的重疊只有 CSS 長行（`.fc-calendar…`、`.fc-map…` 在 #11、#12、#13、#14、#16 都改），本 PR 不得再改任何 `<style>` 長行，新樣式請放在 `inventory.js` 自行注入的 `<style id="fr-style">`。

## 2. 試合併結果（本 PR 對堆疊分支）

| 合併目標 | 本 PR 原樣（scaffold，CRLF） | 本 PR 原樣但轉回 LF | 本 PR 最小接縫版（LF） |
|---|---|---|---|
| #11 admin-scope | 整檔衝突（1 個巨大區塊） | 5 個衝突區塊 | 無衝突，語法檢查通過 |
| #12 road-limits | 未測，與 #11 同 | 未測 | 無衝突 |
| #13 permit-check | 未測，與 #11 同 | 未測 | 無衝突 |
| #14 section-match | 整檔衝突 | 5 個衝突區塊 | 無衝突 |
| #16 work-zones | 整檔衝突 | 5 個衝突區塊 | 無衝突，既有 UI 測試 11/11 通過 |

「最小接縫版」合併後我另外執行了 `node tests/test_fleet_center_ui.cjs`：在 LF 版 8/8、合併進 #16 後 11/11 通過（僅驗既有測試，沒有驗盤點功能）。

### 2.1 最嚴重問題：scaffold 把 fleet_center.js 的換行從 LF 改成 CRLF

`67088e9^` 的 `fleet_center.js` 為純 LF（645 行、0 個 CR），`67088e9` 變成 681 行全部 CRLF。`git diff --stat` 顯示 681 增 / 645 刪，其實真正的內容改動只有約 43 增 / 7 刪（`--ignore-cr-at-eol` 可驗）。#9 與整條堆疊（#11…#16）都是 LF，所以：

- 任何後續 PR 與本 PR 合併或 rebase 時，整份檔案每一行都衝突。
- 審查者看不到真正的差異。

必須在送出前把該檔轉回 LF（`sed -i 's/\r$//'`），並建議新增 `.gitattributes`：`*.js text eol=lf`（本 repo 目前沒有 `.gitattributes`，`core.autocrlf=false`，是 Windows 編輯器造成的）。新增的 `fleet_review/*.js` 也要用 LF。

### 2.2 轉回 LF 後仍會與 #11 衝突的 5 個區塊

| # | 位置 | 本 PR scaffold | #11 | 原因 |
|---|---|---|---|---|
| 1 | `view = [...]` 允許清單行 | 加 `"inventory"` | 加 `"admin"` 與 `adminSection` 行 | 同一行 |
| 2 | `category = [...]` / `month` / `saveState` 三行 | `category` 不變、`month` 末尾 `;` 改 `,` 接 `inv`、整段插入 FR 區塊、`saveState` 加 `inv` | `category` 加 `"行政"`、`saveState` 加 `adminSection` | 相鄰與同行 |
| 3 | `renderResults` 的 `else if` 鏈 | 在 calendar 與 else 之間插入 inventory | 同位置插入 admin | 同一插入點 |
| 4 | `render()` 內的 tabs 巨大樣板列 | 加盤點按鈕、`fr-filter-slot`、`Alt+1～N` 文字 | 加行政按鈕、`Alt+1～5` 文字 | 同一長行，無法自動合併 |
| 5 | `Digit` 快捷鍵表那一行 | 加 `Digit5:inventory` | 加 `Digit5:'admin'` | 同一行且同一個鍵 |

另有語意衝突，不會在 git 層面顯示：本 PR 的 `Alt+5` 與 #11 的 `Alt+5` 都想用；`filters.sanitize` 的 `category` 白名單（`''|保險|通行證|驗車|其他提醒`）會丟掉 #11 新增的 `行政` 值；`ctx.setState` 內 `view` 與 `category` 的白名單同樣沒有 `admin` / `行政`。

## 3. 建議（具體）

1. **PR 目標分支**：以 `road-info-lane-rule`（#9）為 base 開 Draft PR（與 ARCHITECTURE.md 一致）。若以 `main` 為 base，diff 會混入 #9 全部內容，無法審查。#9 合併後 GitHub 會自動把 base 改為 `main`。
2. **合併順序**：本 PR 不依賴 #11–#16，也不被它們依賴。建議順序 #9 → 本 PR → #11 rebase 其上，或 #11 先合併再 rebase 本 PR；採最小接縫後兩種順序都不需要手動解衝突。若 #11 先行，本 PR 只需改兩處語意（Alt+6、`行政` 白名單，見 3.3）。
3. **接縫改成「只新增、不改既有行」**（我已實測，5 個目標分支全部零衝突）：
   - 不改 `view = [...]` 那一行；在宣告鏈之後另起一行 `if (saved.view === "inventory") view = "inventory";`。
   - 不改 `saveState`、`category`、`month`；`inv` 另存 `sessionStorage[stateKey + ":inv"]`，`ctx.persist` 只寫這個鍵。
   - 把 FR 區塊（`FR_FILES`、`frOff`、`FR`、`frReady`、`frCtx`）放在 `const content = root.querySelector(".fc-content");` 之後，不要放在 `saveState` 前。
   - 不改 tabs 樣板列；新增 `frDecorate()`，在 `render()` 的 `renderResults();` 之後一行呼叫，用 `insertAdjacentHTML` 把「盤點表」按鈕插到 `[data-view="road"]` 之後，並把 `fr-filter-slot` 插到 `.fc-results` 之前，再 `filters.mount`。注意呼叫行必須在 `renderResults();` 之後，放在它之前會與 #11 的樣板列相鄰而衝突。
   - 不改 `renderResults` 的 `else if` 鏈；在 `const results = ...` 後面加一行提早返回：`if (view === "inventory" && FR("inventory")) { FR("inventory").mount(results, frCtx()); return; }`。
   - 不改 `Digit` 表；另加獨立的 `keydown` 監聽，**快捷鍵用 `Alt+6`**，避免與 #11 的 `Alt+5`。`Alt+1～4` 的提示文字不動（盤點表按鈕的 `title` 寫 Alt+6 即可）。
   - `load();` 改為 `frReady().then(() => load());` 這一行單獨改，無衝突。
   - 驗證用的完整檔案與產生腳本：`C:/Users/user/AppData/Local/Temp/claude/s/947629970058/scratchpad/fleet_center.minseam.lf.js`、`.../minseam.py`、差異 `.../minseam_vs_9.diff`（以 scaffold 的 FR 區塊為來源，`persist` 已改為獨立鍵）。
4. **#11 的語意相容**（請 B、D、E 注意）：
   - 公司層級項目的 `asset_id === "ADMIN"`、`admin === true`，且不在 `data.assets` 內。矩陣以資產 ID 關聯，自然排除；矩陣仍須明確 `if (r.admin || r.asset_id === 'ADMIN') continue`，且不計入 `otherCategoryRecords` 與疑似重複。它們的 `category` 是 `貨物險 / 公司證照 / 租約與車位`，不屬三欄。
   - `filters.sanitize` 的 `category` 白名單加上 `行政`（#11 之後才有意義）；`ctx.setState` 不認得的值本來就忽略，所以沒有安全問題，只是收藏的「行政」條件會被丟掉。建議白名單寫成 `ctx.getState` 當下允許集合的交集，而不是寫死。
   - **保險欄是否沿用 #11 的車險分類**：#11 沒有新增分類邏輯，「車險」就是 `!r.admin && r.category === '保險'`（再套用 `filteredAssets` 與 `showLow`）。`category` 一律由後端 `reminder_category()` 依描述關鍵字判定（`保險`/`強制險` → 保險，其次 `通行證`，其次 `驗車`，其餘 `其他提醒`；手動提醒用使用者選的類別）。因此矩陣**直接使用 `r.category`**，不要另建關鍵字分類，這樣與車險頁、日期提醒頁的數字一致。已知限制：描述同時含「通行證」與「保險」會被歸為保險（先判斷保險）；`定檢`、`檢驗` 等字樣不含「驗車」會落入「其他提醒」，驗車欄不會出現，應在 coverage notes 說明。
   - 通行證欄：#13/#14/#16 的「通行證逐張自動檢查」使用新的 `Fleet Permit Route` doctype 與 `road_limits.*` 端點，不在 `overview()` 內。盤點表的通行證欄只能用 `overview()` 的 `category === '通行證'` 提醒，**不能**聲稱涵蓋通行證路線清單。coverage notes 要寫明。
5. **Leaflet 外部 CDN（既有問題，非本 PR 引入）**：#9 的道路地圖從 `cdnjs.cloudflare.com` 載入 Leaflet（`fleet_center.js` 內 `loadLeaflet`，CSS 與 JS 各一個網址），並向 `wmts.nlsc.gov.tw` 取圖磚。需求「禁止依賴外部 CDN」只約束本次新增的盤點功能；本 PR 不應改動道路地圖，請在 PR 的「已知問題」列出，另案處理。
6. **加入 `.gitattributes`**（`*.js text eol=lf`），並在 commit 前以 `git diff --stat --ignore-cr-at-eol` 確認 `fleet_center.js` 的改動只有幾十行。
7. `pyproject.toml` 的 `package-data` 改為 `"public/**/*"` 是必要的（否則 pip 安裝的 app 不含 vendor 與 fleet_review 檔），#9–#16 皆未改此行，無衝突。`hooks.py` 沒有 `app_include_js` 或 `page_js`，本 PR 也不需要；檔案由頁面以 `frappe.require` 載入，`/assets/fleet_bridge/...` 需要 `bench build` 或 `bench --site … clear-cache` 後才有（部署說明請寫入 PR，但本 PR 不部署）。

## 4. 是否有 PR 已實作第一、二階段內容

逐一搜尋 #9–#16 的 `fleet_center.js`、`dashboard.py`、`hooks.py` 與 `public/`：沒有車牌正規化搜尋（`filteredAssets` 仍是 `toLocaleLowerCase().includes`）、沒有常用篩選、沒有盤點或矩陣、沒有 Tabulator 或任何 vendored 函式庫、整個 repo 沒有 `public/` 資料夾。#9 只有「`state` 以 `sessionStorage` 暫存、`scheduleRefresh` 400 ms 去抖」這類既有重新整理機制，本 PR 的 refresh 強化是在其上增補，不是重複實作。沒有可重用的現成程式，`frappe.fleet_calendar`（`parseDate`、`dayDiff`、`addDays`、`dayLabel`、`priorityRank`）與 `sourceKind`、`reminderTable` 仍是應重用的既有工具（透過 `ctx`）。

## 5. `overview()` 酬載是否完整（讓盤點表的涵蓋說明屬實）

| 項目 | 觀察（`dashboard.py`，#9 版） | 對盤點表的影響 |
|---|---|---|
| 筆數上限 | `get_list(..., limit_page_length=0)` 用在資產、舊系統紀錄、Truck、Trailers、手動提醒；沒有 `limit`、沒有分頁 | 酬載不截斷。若日後改成分頁，coverage 必須改為不完整。 |
| 權限 | 需 `System Manager` 角色，且需 `Fleet Legacy Asset`、`Fleet Legacy Record` 的 `read`；其餘 `get_list`、`has_permission` 逐筆套用 | 盤點表只有 System Manager 看得到；無讀取權的 Truck/Trailers 不會出現（原生車籍缺席時 `status` 為「待確認」）。 |
| 低優先 | 後端**不排除**；每車與每筆提醒帶 `reminder_priority`、`low_priority`；前端以 `showLow` 預設隱藏 | `summary.hiddenLow` 與 `hiddenLow` 儲存格必須依 `showLow` 計算，並在 coverage 寫「低優先已隱藏 N 台／N 筆」。 |
| 被排除的車 | `custom_is_migration_test` 的原生車、`TEST-526`、已連結舊系統卻被隱藏的原生車（避免繞過）不列入 | coverage 寫「測試車與隱藏封存車不列入」。 |
| 手動提醒 | `reminders_by_vehicle()` 回傳全部手動提醒，只併入已列車輛；`vehicle_key` 不在車輛清單者（含 #11 之前遺留或已隱藏車）被丟棄 | 孤兒提醒不會出現，這是既有行為，coverage 可註記。 |
| 公司層級 | 僅 #11 之後有 `asset_id:"ADMIN"` | 不分攤到車（RFC 規則）。 |
| 日期欄位 | `effective_date`（有通知日期用通知日，否則記錄日）、`recorded_due_date`；`days_remaining` 以伺服器 `today()` 計 | 與 ARCHITECTURE.md 一致；格內需同時標示日期意義，不推論證件失效。 |
| 類別 | 見 3.4；只靠描述關鍵字 | 驗車欄可能漏 `定檢` 類字樣，需在 coverage 說明。 |
| 即時性 | 純讀取；無快取、無版本欄位用於整體酬載 | `refresh.signature` 需自行計算雜湊；沒有 ETag 可用。 |

結論：酬載以「所有可見車輛與所有可見提醒」為範圍、不截斷，因此可誠實標示 `coverage.complete = true`（扣除上表的明確排除與低優先隱藏）。不可宣稱涵蓋通行證路線表、公司證照或權限外資料。

## 6. 給主代理的待辦（摘要）

1. `fleet_center.js` 轉回 LF 並加 `.gitattributes`（阻擋性）。
2. 採 3.3 的最小接縫（已實測零衝突），快捷鍵改 `Alt+6`。
3. 矩陣直接用 `r.category`，排除 `admin`，並在 coverage 註記驗車關鍵字限制與通行證範圍。
4. `filters.sanitize` 的 `category` 白名單與 `ctx.setState` 要容忍 #11 的 `行政` / `admin`。
5. 不改任何 `<style>` 長行；盤點樣式自行注入。
6. PR 描述要列出 Leaflet CDN 為既有問題。
