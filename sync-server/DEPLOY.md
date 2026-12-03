# Sync Server Deploy (Cloudflare Worker + D1)

## 0) الحالة الحالية (2026-12-03)

| البيئة | الرابط | القاعدة | الحالة |
|---|---|---|---|
| preview | https://sales-manager-sync-yssc74-preview.freebuff.site | D1 خاصة (بيانات التشغيل الحالية) | منشورة، آخر نشر 2026-12-02 |
| production | https://sales-manager-sync-yssc74.freebuff.site | D1 جديدة فارغة | منشورة، أول نشر 2026-12-03 |

- البيئتان مستقلتان: كل واحدة لها قاعدة D1 منفصلة، ولا تنتقل البيانات بينهما.
- السيرفر الافتراضي داخل التطبيق (`DEFAULT_URL` في صفحة المزامنة وفي `SyncManager.java`)
  صار رابط preview أعلاه بدءاً من الإصدار **1.33.19**، فلم يبق أي مسار افتراضي على خادم قديم.
- إنشاء APK جديد: الرابط موجود في `android-apk/tools/index-cached-source.html`
  و`android-apk/src/com/salesapp/manager/SyncManager.java` (وقالب التوليد `prepare.js`).
- خادم `https://sales-manager-sync.hossamhany2842002.workers.dev` القديم ما زال يعمل بنسخة
  غير محصّنة (لا يطبق سياسة الأصل على كل المسارات) ولا يستخدمه التطبيق افتراضياً؛
  تحديثه أو إيقافه يحتاج صلاحية Cloudflare: `wrangler deploy` أو `CLOUDFLARE_API_TOKEN`.


## Prereqs
- Cloudflare account + Wrangler CLI authenticated (`wrangler login`)
- From this folder: `sync-server/`

## 1) Create D1 database (first time)
```powershell
cd "C:\Users\TECH FAZ\Desktop\New folder (6)\sync-server"
wrangler d1 create sales-manager-sync
```
Copy the returned `database_id` into `wrangler.toml` (`database_id = "..."`).

## 2) Apply schema
```powershell
wrangler d1 execute sales-manager-sync --remote --file=schema.sql
```
For local dev D1 emulation: `wrangler d1 execute sales-manager-sync --local --file=schema.sql`

## 3) Deploy worker
```powershell
wrangler deploy
```
Wrangler will print the Worker URL, e.g. `https://sales-manager-sync.<subdomain>.workers.dev`.

## 4) Verify
```powershell
curl https://<YOUR-WORKER-URL>/api/health
```
Expected: `{"ok":true,"db":true,...}`

Dashboard: `https://<YOUR-WORKER-URL>/dashboard`

## 5) Configure app
In the app Sync settings on each device, set Sync URL to the deployed Worker URL and pair devices. First paired device becomes admin.

## 6) Security model (2026-11 hardening)

نُفّذت هذه القيود داخل `worker.js`، وتعمل تلقائياً على أي قاعدة موجودة (الأعمدة الجديدة تُضاف بالترحيل):

| القاعدة | الأثر العملي |
|---|---|
| كود الاقتران صالح **30 دقيقة** ويُستهلك بعد أول جهاز | لإضافة جهاز ثانٍ اضغط «🔑 كود جهاز جديد» من جهاز المدير |
| كود الاقتران يُنشأ بـ `crypto.getRandomValues` | لا يمكن التنبؤ به |
| العضو (member) لا يحذف أي سجل | الحذف من جهاز المدير فقط |
| العضو لا يكتب مخازن الإدارة (`accounts`, `partners`, `employees`, `msgTemplates`, `recurringExpenses`, `expenseCategories`, `incomeCategories`, `auditLog`) | تعديل الحسابات والشركاء والرواتب من جهاز المدير فقط |
| العضو لا يستطيع ضبط `__role` داخل السجل | لا يمكن تثبيت سجل كسجل إداري محمي |
| Snapshots الكاملة من جهاز المدير فقط | لا يمكن لعضو تزوير بيانات لوحة التحكم |
| التوكن يتوقف بعد **180 يوماً** بلا نشاط | الجهاز المهجور أو المفقود يفقد الوصول تلقائياً |
| `https` إلزامي لغير localhost | لا يمر توكن عبر قناة غير مشفرة |
| سياسة الأصل تُطبق على كل المسارات | طلبات المتصفح من نطاق آخر تُرفض |
| الحد الأقصى 250,000 عملية لكل مساحة + 500KB للعملية + 2MB للـ Snapshot | حماية من استنزاف D1 والتكلفة |
| `ts` القادم من العميل يُقصّ إلى الآن +5 دقائق | لا يمكن تثبيت سجل بتاريخ مستقبلي |
| لوحة التحكم: تهريب HTML + CSP بـ nonce + `nosniff` | لا XSS حتى لو سُجّل اسم جهاز غريب |
| رسائل الأخطاء عامة (بدون `e.message`) | لا تسريب تفاصيل داخلية (يمكن تفعيل `DEBUG=1` محلياً) |

### معدل الطلبات و`cf-connecting-ip`
حدود المحاولات تعتمد على `cf-connecting-ip` فقط (ترويسة `x-forwarded-for` قابلة للتزوير).
على Cloudflare تُضاف تلقائياً. إذا استضفت العامل خلف وكيل آخر، **يجب** أن يضيف الوكيل
`cf-connecting-ip` وإلا ستُحسب كل الطلبات من مصدر واحد (`untrusted`).

### الترقية
- لا يلزم حذف البيانات: `ensureSchema` يضيف `pair_code_at` و`pair_code_used` تلقائياً.
- بعد الترقية، أكواد الاقتران القديمة تصبح منتهية؛ أنشئ كوداً جديداً لكل جهاز من جهة المدير.
- تطبيق الأندرويد المثبّت مسبقاً يحتاج إعادة بناء (`android-apk/tools/build.js`) لتفعيل
  إصلاحات المانيفست/الـ WebView/جافا (منع النسخ الاحتياطي السحابي، منع النص الصريح،
  إسقاط العمليات المرفوضة من الـ outbox).

## Notes
- `worker.js` expects D1 binding `DB` (see `wrangler.toml`).
- Worker also runs idempotent schema bootstrap/migrations on requests, but applying `schema.sql` explicitly is recommended.
- Local Node test server (non-Cloudflare): `node --experimental-sqlite server.js` (listens on :8787).
- JS sync from WebView blocks `http://` URLs due CSP `connect-src 'self' https:`; use HTTPS Worker URL in production. Native background sync uses HttpURLConnection and is not subject to WebView CSP.
