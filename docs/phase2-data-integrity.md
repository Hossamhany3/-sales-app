# المرحلة الثانية — سلامة البيانات ونظام الحفظ (تحليل وتصميم)

## 0. الثوابت الحاكمة

- `app_fixed.html` لا يُعدَّل إطلاقاً؛ كل تغيير يُحقن عبر `android-apk/tools/prepare.js` في `android-apk/www/index.html`.
- لا حذف ولا إعادة كتابة ولا تصفير ولا ترحيل إنتاج لأي سجل قديم أو GL.
- الأرصدة المرجعية: ميزان قديم `490400.93 / 490400.93`، ميزان GL `636380.06 / 636380.06`، الفرق `0`.
- IDB يبقى عند الإصدار `8`؛ مخازن GL الخمسة تبقى كما هي.
- لا يُ ادّعى أن `localStorage` وIndexedDB يشتركان في معاملة واحدة؛ كل طبقة تُعامل على حدة.

## 1. مصادر الحقيقة (تحليل قراءة فقط)

| نوع البيانات | مصدر القراءة عند الإقلاع | مسار الكتابة اليوم | الحقيقة الفعلية |
|---|---|---|---|
| `products`, `transactions`, `accounts`, `installments`, `stockMovements`, `merchant*`, `partners`, `arabonSales`, `employees`… | `localStorage` أولاً ثم IDB فقط إن كان المفتاح فارغاً (`index.html:3497-3567`) | `saveData()` → `saveAllToIDB()` → مرآة `lsSet` لكل مفتاح (`index.html:9278-9322`) | مرآة LS/SQLite الأصلية عند الإقلاع، والمصفوفات في الذاكرة أثناء التشغيل؛ IDB هو هدف الالتزام المقصود |
| مخازن GL الخمسة | نفس النمط (`prepare.js:4774-4823`) | نفس `saveData()` | GL عندما تمر بوابات 1د؛ `__legacyBuildTrialBalance()` يبقى احتياطياً |
| `settlementEvents`, `settlementLedger`, `stocktakeSessions`, `voidLog`, `openingCapital`, `receiptSeq`, `periodLockDate`, `recycleBin`, `backups` | LS فقط | مفاتيح LS مباشرة Inside `saveData()` أو عند التعديل | LS/SQLite KV فقط — **غير مغطاة بمعاملة IDB** |
| مرآة أندرويد | shim في `bridge.js:17-377` يقرأ من SQLite | `Storage.setItem` → cache → LS قديم (best effort) → `dbSet` (`bridge.js:302-318`) | SQLite `kv` عندما يكون الـ shim فعّالاً؛ LS القديم نسخة تراجع |
| `accounts[].balance` | مخزن | رصيد افتتاحي فقط | مشتق من المعاملات عبر `accountBalance()` (`app_fixed.html:4639-4647`) |
| `products[].stock`, `partners[].balance`, `arabonSales[].remainingAmount` | مخزن | تحديث تراكمي في دوال التعديل | نسخة مخزنة + إمكانية إعادة الحساب للتشخيص؛ لا تُصحَّح تلقائياً |

> لا يعني وجود البيانات في LS وIDB وSQLite أنها متطابقة؛ مسارات الكتابة منفصلة ولا تشترك في معاملة.

## 2. سلسلة الحفظ اليوم

- `saveAllToIDB()` (`index.html:3255-3286`) يفتح معاملة IDB متعددة المخازن، لكنه يُعيد `false` عند غياب DB أو `onerror`/`onabort`/استثناء.
- `saveData()` (`index.html:9278-9322`) ينفّذ `await saveAllToIDB();` **دون فحص النتيجة**، ثم يكتب ~27 مفتاح LS بالتسلسل.
- الأغلفة: نسخ احتياطي/تنبيهات (`bridge.js:890-906`) لا تنتظر؛ مزامنة (`index.html:22602-22610`) تنتظر وتشتق الـ outbox؛ ملخص يومي (`index.html:23543-23551`) لا ينتظر؛ غلاف GL (`prepare.js:5229-5250`) ينتظر ويعكس القيد عند الرفض لكنه لا يُفعّل لأن الحفظ الأساسي لا يرفض؛ R13 يغلّف `postTransaction` فقط.
- من أصل 108 موضع `saveData(` في `app_fixed.html`: **12 موقعاً** تنتظر النتيجة و**95** تُطلقها دون انتظار. أمثلة خطرة: `sellCash()` (`app_fixed.html:4990`)، `recordArabonPayment()` (`6286`)، إنشاء منتج (`13800`)، تسوية ES (`prepare.js:3318`)، استعادة ES (`3151`).

## 3. العيوب المرتبة حسب الخطورة

1. **فشل IDB يُبتلع**: `false` لا يُحوَّل إلى خطأ، فتُكتب المرآة ويُعطَّل غلاف التراجع → نجاح دون استقرار (P0).
2. **95 مستدعياً يُظهر نجاحاً قبل الحفظ**؛ أغلب دوال `BusinessLogic` متزامنة وتُعيد `{success:true}` فوراً (P0).
3. **فشل LS/SQLite صامت**: `lsSet` (`app_fixed.html:9003-9012`) يُحذّر مرة ثم يعود؛ shim (`bridge.js:151-153,302-318`) يبتلع Quota/failure ويُعطّل نفسه دون إعلام المستدعي (P0).
4. **لا التزام مشترك** بين IDB ومرآة LS/SQLite والـ outbox؛ الإغلاق أثناء الحفظ قد يُبقي IDB_commited مقابل مرآة قديمة، أو العكس (P0).
5. **إرسال الـ outbox أعمى**: الويب يحذف أول 100 عملية بعد أي استجابة ناجحة دون فحص `accepted`؛ الأصلي يفعل الشيء ويأخذ `cursor` من استجابة الدفع (P0).
6. **مؤشر السحب الأصلي مشتق من الدفع** (`SyncManager.java:153`) بينما السيرفر يُعيد `MAX(seq)` عالمياً (`worker.js:161-166`) → تفويت عمليات الجهاز الآخر (P0).
7. **لا سجل فشل دائم ولا حالة إعادة محاولة لكل عملية**؛ الإخفاقات `console.warn`/`Log.w` فقط (P1).
8. **تكافؤ تعارض ناقص**: JS يملك 25 مخزناً و`MASTER_PROTECTED`، الأصلي 18 مخزناً بدون حماية `updatedAt`؛ التعادل في الطابع الزمني يسمح بالداخل (P1).
9. **سلامة النسخ غير شاملة**: التصدير اليدوي والمشفّر يضيفان SHA-256، لكن Share/Drive العادي لا؛ استعادة Drive تتجاوز التحقق؛ `preRestoreBackup` ينقصه GL وبعض المفاتيح؛ استعادة النسخة التلقائية لا تستعيد GL (P1).
10. **مهاجرات بدء التشغيل ما زالت قابلة للكتابة** رغم تعطيل عملي في الجهاز: `convertReducingContractsToFlat`, `ensureContractNumbers`, `repairInstallments`, `repairAccountOpeningBalances`, `deduplicateExistingData`… يجب تجميدها صراحةً في مرحلة الاختبار (P1).
11. **قيم مشتقة مخزّنة** قد تنحرف عن مصدر الأحداث دون تنبيه آلي (P2).
12. **لا اختبارات أعطال** لسبعة سيناريوهات مطلوبة (P2).

## 4. خطة التنفيذ التدريجي

| المرحلة | العمل | بوابة الخروج |
|---|---|---|
| 2أ | هذا التحليل + نسخة أساسية + تجميد المهاجرات + جعل `false` من IDB خطأً صريحاً | `release.js --checks-only` + فحص خطأ IDB في `phase1-test` |
| 2ب | جدولة رسائل النجاح خلف وعد الحفظ النهائي، وكشف فشل KV الأصلي، ومنع النجاح قبل الالتزام | اختبارات واجهة + `device-smoke 16/16` |
| 2ج | سجل نوايا/Idempotency على مستوى العملية + تراجع متسق عبر IDB والمرآة + منع التكرار | مصفوفة إعادة المحاولة + لا قيود مكررة |
| 2د | سلامة شاملة للنسخ، تشفير، استعادة آمنة على بيئة منفصلة | تقرير استعادة + المقارنة قبل/بعد |
| 2هـ | إيصالات الـ outbox، فصل مؤشر السحب، سجل فشل وإعادة محاولة، توافق مع الخادم الحالي | `sync-outbox-retry-test` + فحص جهازي |
| 2و | اختبارات الأعطال الثمانية وتقرير التسليم | 8 معايير قبول |

## 5. الأدلة الأساسية قبل التنفيذ

- نسخة الجهاز: `tools/device-backup-before-phase2.json` (1,553,295 بايت).
- جرد: `node tools/phase2-inventory.js tools/device-backup-before-phase2.json` → 84 مفتاحاً، 50 معاملة، 24 حركة مخزون، 53 JE / 106 JL / 106 GL / 53 meta، `syncOutbox=0`، 5 نسخ محلية.
- `app_fixed.html` SHA256 `F819BFE1588D20265CC7FCA2C9E14DE183C7B80D090D1C1140787C15B8AD95FE`.
- البوابات قبل التغيير: `release.js --checks-only` **13/13**، `device-smoke` **16/16** (من جولة ما قبل انفصال الجهاز).
- الجهاز `AU3N025709001436` انفصل عن ADB أثناء إعداد الفحص القراءة-only؛ لا توجد تغييرات عليه بعد النسخة الأساسية.

## 6. مخاطر مفتوحة

- لا يمكن التحقق الجهازي النهائي إلا بعد عودة الجهاز.
- لا يُعدّل سيرفر الإنتاج؛ إضافة حقول إيصال إلى `/api/ops` يجب أن تكون **تراكمية** ومتوافقة مع العملاء القدامى.
- لا تُطبَّق أي Migration على قاعدة الإنتاج؛ أي تغيير بنية سيُختبر على نسخة منفصلة أولاً.

---

## 7. حالة التنفيذ الفعلية (Phase 2 أ–هـ)

### 7.1 الملفات المعدّلة

| الملف | الغرض |
|---|---|
| `android-apk/tools/prepare.js` | نقطة الحقن الوحيدة: Phase 2أ (فشل IDB صريح وتجميد الإصلاحات)، 2ب (بوابة الحفظ/الرسائل)، 2ج (سجل Idempotency)، 2د (سلامة النسخ)، 2هـ (إيصالات الـ outbox) |
| `android-apk/www/index.html` | الحزمة المولّدة فقط؛ لا تعديل مباشر في `app_fixed.html` |
| `android-apk/src/com/salesapp/manager/SyncManager.java` | فصل مؤشر الدفع عن السحب، والاحتفاظ بالعمليات عند قبول جزئي، وتسجيل فشل المزامنة |
| `tools/release.js` | إضافة أربع بوابات اختبار جديدة |
| `tools/phase2-save-test.js`, `tools/phase2-savegate-test.js`, `tools/phase2-outbox-test.js`, `tools/phase2-backup-test.js` | أجهزة اختبار الأعطال |
| `tools/device-storage-probe.js`, `tools/phase2-inventory.js` | فحص قراءة فقط ومقارنة البيانات |
| `docs/phase2-data-integrity.md` | هذا التقرير |
| `SalesManager-v1.32.51.apk` | البناء الناتج بعد الحقن |

`app_fixed.html` ما زال SHA256 `F819BFE1588D20265CC7FCA2C9E14DE183C7B80D090D1C1140787C15B8AD95FE`.

### 7.2 آلية الحفظ الجديدة

- `saveData()` يرفض أي نتيجة غير `true` من `saveAllToIDB()` بخطأ `idb_save_failed`؛ الاستثناءات تُسجَّل ولا تُبتلع.
- غلاف `saveData()` ينتظر وعد الحفظ النهائي؛ رسائل النجاح/المعلومات تُصفّ فقط بعد استقرار كل الحفظات الجارية، وتُسقط عند أي رفض.
غلاف KV الأصلي `dbSet/dbRemove/dbClear/dbSetBatch` يكشف `false` أو `{ok:false}` أو الاستثناء ويحوّل نجاح الحفظ إلى `native_kv_write_failed` مع رسالة خطأ واضحة وسجل دائم `__phase2SaveFailures`.
- المهاجرات والإصلاحات التلقائية القديمة مجمدة ما لم يُضبط `window.__phase2AllowLegacyRepairs === true` صراحةً.
- لا ادّعاء بمعاملة مشتركة بين IDB وLS/SQLite؛ كل طبقة تُعامل على حدة.

### 7.3 نتائج اختبارات الأعطال

| الاختبار | النتيجة |
|---|---|
| `tools/phase2-save-test.js` | 9/9 — رفض IDB `false` والاستثناء، وعدم كتابة مرآة عند الفشل |
| `tools/phase2-savegate-test.js` | 30/30 — تأخير الرسائل، إسقاطها عند الفشل، فشل KV الأصلي، double-click sale، إعادة الإرسال، إعادة تشغيل التطبيق، منع التكرار، عدم تسريب الرمز |
| `tools/phase2-outbox-test.js` | 12/12 — قبول كامل، قبول جزئي، غياب `accepted`، إعادة المحاولة بنفس `opId`، فصل مؤشر السحب الأصلي |
| `tools/phase2-backup-test.js` | 10/10 — سلامة كل مسارات التصدير، رفض العبث، قبول النسخ القديمة، ثبات البصمة |
| `release.js --checks-only` | 17/17 |
| `release.js` كاملاً | 20 خطوة OK — `adb install -r` + device smoke **16/16** |

### 7.4 منع التكرار (Idempotency)

- سجل دائم `__phase2IdemLedger` في LS/SQLite KV بنافذة 10 دقائق؛ الحالات `in_progress/done/failed` تنجو من إعادة تشغيل التطبيق.
- نافذة البيع النقدي تحصل على مفتاح ثابت `SC-<productId>-<timestamp>`؛ النقر المزدوج على نفس نافذة البيع يُرفض بالسبب `duplicate_operation` ولا يُنشئ معاملة ثانية.
- دوال السداد (`recordInstallmentPayment`, `recordSlotPayment`, `recordArabonPayment`, `recordMerchantPaymentIn/Out`) تقبل `idempotencyKey` صريحاً وتسجّله عند توفّره؛ وإلا تعتمد على `sourceId` الحتمي ودالة `existsDuplicate()` الموجودة أصلاً، حتى لا تُمنع دفعة ثانية مشروعة خلال نافذة القبول. إعادة إرسال بنفس المفتاح/الـ sourceId تُرفض دون تعديل الأرصدة.
- المزامنة تعيد إرسال نفس `opId` بعد القبول الجزئي؛ الخادم الحالي يستخدم `INSERT OR IGNORE` على `op_id`، فلا تتكرر العمليات عند الطرف الآخر.

### 7.5 النسخ الاحتياطي والاستعادة

- كل مسارات التصدير (يدوي، مشفّر، Share، Drive) تضيف بصمة SHA-256؛ النسخ المحلية وسلة المحذوفات تضيف بصمة FNV-1a سريعة.
- `applyBackupData()` تتحقق من البصمة قبل أي تعديل؛ استعادة Drive SAF واستعادة الملفات واستعادة النسخة التلقائية تتمرّ عبر نفس البوابة. النسخ القديمة التي بلا بصمة تُقبل كـ `legacy` دون رفض بيانات المستخدم.
- **استعادة معزولة على نسخة منفصلة من البيانات لم تُجرَ بعد داخل الجهاز**؛ تم التحقق من منطق الاستعادة عبر `phase2-backup-test.js` فقط. هذه نقطة متبقية للقبول النهائي.

### 7.6 المقارنة قبل/بعد

- نسخة ما قبل Phase 2: `tools/device-backup-before-phase2.json`.
- نسخة ما بعد Phase 2: `tools/device-backup-after-phase2.json`.
- المفاتيح البياناتية (`accounts`, `transactions`, `products`, `stockMovements`, `installments`, `arabonSales`, `merchantSales`, `merchantPurchases`, `partners`, `openingCapital`, `chartOfAccounts`, `journalEntries`, `journalLines`, `generalLedger`, `glMeta`): **لا تغيير**.
- التغييرات غير البياناتية: `__lastSnapshotPushAt`, `autoBackup_last`, `backups`, `employeeSession`, `syncCursor`, `syncFailures`, `syncLastAt`, `auditLog`, `stocktakeSessions`.
- ميزان GL على الجهاز: `636380.06 / 636380.06`، `difference=0`، `unexplained=0`، `balanced=true`، `glBalanced=true`، `migrationAllowed=true`، `issues=[]`.
- المخازن: `coa=14 je=53 jl=106 gl=106 meta=53`.
- مؤشرات Phase 2b/ج على الجهاز: `gateReady=true`, `saveGateInstalled=true`, `toastGateInstalled=true`, `allowLegacyRepairs=false`, `dbFailMark=0`, `saveFailures=0`, `idempotencyWrapped=true`, `idempotencyEntries=0`.

### 7.7 مخاطر متبقية

1. الاستعادة المعزولة الكاملة على نسخة منفصلة (ليس في بيانات الجهاز الحية) لم تُنفّذ بعد.
2. سيرفر المزامنة يُعيد `accepted` كعدد مُدرَج فقط، لا قائمة `acceptedOpIds`/`rejected`؛ العميل يتعامل مع أي نقص كقبول جزئي ويعيد الإرسال بأمان بسبب dedupe، لكن تشخيص سبب الرفض على السيرفر محدود.
3. تعارضات المزامنة تُسجَّل جزئياً؛ سجل `syncConflicts` ما زال فارغاً ولم يُختبر تحت تعارض حقيقي متعدد الأجهزة.
4. القيم المشتقة المخزّنة (`products[].stock`, `partners[].balance`, `arabonSales[].remainingAmount`) لا تُعاد حسابياً تلقائياً؛ التدقيق يبقى احترازياً.
5. لا معاملة ذرية مشتركة بين IDB ومرآة LS/SQLite؛ الإغلاق القسري أثناء الحفظ لا يزال نافذة مخاطرة، لكنه الآن يُظهر خطأ بدل نجاح كاذب.
