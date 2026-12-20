# 員工排班與薪資系統：登入保護修補

本目錄保存 2026-12-20 登入保護更新的後端元件及整合說明。前端仍使用原有 Apps Script Web App 網址，薪資頁與員工 App 共用同一個後端。

**Repository 根目錄的 `Code.gs` 是較舊的歷史快照，不代表目前正式後端。不可直接用它覆蓋正式 Apps Script。** 本次更新必須以取得授權後讀取的正式專案現行原始碼為基底，保留既有薪資、班表、代班、里程、公告及推播功能。

這份文件記錄整合方式與本機驗證結果；檔案出現在 GitHub 不代表 Apps Script 已部署。實際上線版本與時間應以 Apps Script 部署紀錄為準。

### 本次實際部署核對

2026-12-20 12:45（Asia/Taipei），Apps Script 管理部署畫面已顯示原部署更新成功，版本為 **23**。本次保留原部署 ID、執行身分與存取設定；正式主程式只移出下列 8 個被取代的函式，其餘內容逐字核對保留。新檔案貼入後也已核對完整內容，整合後的 `doGet` 已在 Apps Script 正常執行完畢。

密碼函式庫另以完全虛構的固定測試輸入在 Apps Script 驗證與標準 PBKDF2 結果一致，執行時間為 4,209 ms。這些檢查沒有使用或讀取真實員工密碼，不代表已替任何真實帳號完成登入測試。

## 正式專案識別

| 項目 | 識別資料 |
| --- | --- |
| Apps Script project ID | `1Q_vjsyEIPRTPQ6xanaCDmiWgIAVFvkLBmbK1EhVlwFlogLVJ0CROtim_` |
| 編輯器 | <https://script.google.com/home/projects/1Q_vjsyEIPRTPQ6xanaCDmiWgIAVFvkLBmbK1EhVlwFlogLVJ0CROtim_/edit> |
| 原有 deployment ID | `AKfycbzbKd4NFaC9_ZsQ0GKYtGU8c3sd3uAp4BMipyX-5BhFYSbbh4S78ubgG_oMLFFU7FWg` |
| 前端共用 API | <https://script.google.com/macros/s/AKfycbzbKd4NFaC9_ZsQ0GKYtGU8c3sd3uAp4BMipyX-5BhFYSbbh4S78ubgG_oMLFFU7FWg/exec> |

以上是專案及部署識別，不是登入憑證。本 repository 不應保存真實員工紀錄、原始密碼、Session token、API secret 或正式工作表匯出。

## 三個後端檔案

| 檔案 | 用途 |
| --- | --- |
| `AuthSecurity.gs` | 登入驗證、成功登入後的舊密碼格式遷移、Session 有效期限與版本核對、密碼更新後撤銷既有登入、正式登出、登入失敗暫停及員工帳號編輯。包含 5 個需取代原定義的函式，以及新的輔助函式。 |
| `AuthIntegration.gs` | 取代原有 `legacyDoPost_`、`doPost`、`out_`，接入 logout、維持既有操作路由、整理登入錯誤碼，並協調寫入鎖。 |
| `PasswordKdf.gs` | 供 Apps Script 使用的 CryptoJS 4.2.0 必要模組，對外名稱為 `PayrollKdf`。保留檔頭的來源版本與 MIT 授權文字；不包含正式密碼或其他秘密。 |

## 整合方式：移除 8 個舊定義，再加入新元件

先在正式專案取得目前原始碼及版本識別，另存於有適當權限的維護位置。不要將包含正式秘密的完整原始碼或員工資料提交到公開 repository。

在保留現行業務程式的前提下，移除原始專案內以下 **8 個函式的舊定義**：

| 新定義所在檔案 | 要移除的舊函式 |
| --- | --- |
| `AuthSecurity.gs` | `login_`、`sess_`、`users_`、`saveEmployee_`、`toggleEmployee_` |
| `AuthIntegration.gs` | `legacyDoPost_`、`doPost`、`out_` |

接著加入本目錄的三個 `.gs` 檔。每個函式與全域常數在整個 Apps Script 專案中只能有一份定義；如果曾經整合過這次修補，應更新既有的新檔案，而非重複貼入。`logout_` 及 `auth..._` 輔助函式是這次新增的登入處理元件。

整合時保留正式版既有的資料欄位投影，尤其管理員清單與一般回應不得直接輸出 `users_()` 的內部密碼資料或登入版本。也應保留既有 `autoScheduleApi`、`payloadObj_`、`readRequest_` 及其他業務函式。

完成程式整合及驗證後，在 Apps Script 建立新版本，編輯**原有 deployment ID**使它指向新版本。維持原本的執行身分、存取設定及 `/exec` 網址，避免前端另指向一個新部署。前端新版應配合具備 `logout` 與重新登入回應契約的後端發布。

## 密碼遷移與回復原則

舊帳號只有在**正確密碼成功驗證後**，才將該帳號的舊儲存格式改為新的驗證格式並建立登入版本。沒有登入的舊帳號不會因為部署程式就被整批改寫；失敗登入也不會替換儲存的密碼。這個過程不要求員工先更換既有短密碼。

新建立或重新設定的密碼，前後端都使用 trim 後 **8～256 個 Unicode 字元**的規則。編輯員工而將密碼留空時保留原密碼；角色、姓名、員工編號或密碼改變，以及停用／恢復帳號，會依新版本規則要求受影響的登入重新驗證。

**開始遷移後不可直接退回 v22。** v22 不理解新的密碼驗證格式，直接退版可能讓已遷移帳號無法登入。若更新後發現問題，應基於新的儲存格式修復，或由維護者提供保留新驗證能力的相容版本。不要用舊工作表備份整批覆蓋現有員工與薪資資料，也不要把新驗證資料改回原始密碼。

新版會要求更新前的 Session 重新登入。登出會撤銷指定的後端 Session；改密碼及變更帳號狀態後，既有 Session 在後續請求會被拒絕。前端會立即清除本機敏感畫面；若網路中斷導致後端登出結果無法確認，會明確顯示該狀態。

## 本機假資料驗證

測試位於 repository 的 `tests/`，只使用合成員工、假工作表、假 Cache、假 fetch／DOM／推播 SDK，不會連接正式 API、工作表或 OneSignal，也不會讀取真實員工資料。這批整理使用 Node.js `v24.24.0` 驗證，不需要安裝額外 npm 套件。

在 repository 根目錄執行：

```bash
node --check app.js
node --test tests/frontend-auth.test.mjs
node tests/backend-auth.test.cjs
```

完整驗證範圍為 **36 項前端測試及 29 項後端測試**。前端每個應用程式各 18 項，涵蓋正常登入／登出、帳號切換時的晚回應、網路錯誤、密碼長度邊界、自己改密碼後重新登入、跨分頁畫面及推播身分同步。後端使用合成資料驗證登入遷移、Session 生命週期、密碼／角色更新、登出、資料保存、錯誤碼及操作路由。

### 只有此 repository 的 clone

前端測試直接讀取此 repository 根目錄的 `app.js`、`index.html`，不依賴 clone 資料夾名稱。若未找到同層的 `savage-staff-app/app.js` 與 `index.html`，會執行本 repository 的 18 項測試，並以清楚的 **SKIP** 訊息列出未執行的員工 App 測試。這不表示兩套前端均已驗證。

後端 29 項測試完全位於本 repository，沒有 sibling repository 也能執行。

### 一起驗證員工 App

將 `savage-staff-app` checkout 放在此 repository 的同層，即可讓同一個前端測試指令涵蓋兩套程式。也可以指定既有 checkout：

```bash
SAVAGE_STAFF_APP_DIR=/absolute/path/to/savage-staff-app node --test tests/frontend-auth.test.mjs
```

兩份前端檔案齊全時，測試會跑完整 36 項。原有測試案例與斷言皆保留；整理只改了檔案定位與缺少選用 sibling 時的明確跳過處理。

本機測試通過不等於正式 Apps Script 已發布，也不取代部署後對新版本、原部署網址及正常登入流程的確認。正式密碼、員工資料及秘密值不可加入測試 fixture。
