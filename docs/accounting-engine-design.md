# محرك المحاسبة المزدوجة — تقرير التحليل والتصميم (ما قبل التنفيذ)

**الحالة:** تحليل قراءة فقط. لم يُعدّل أي ملف، ولم يُنشئ أي قيد أو مخزن جديد.
**المرجع:** `HEAD = 9592c4e` (إصدار `1.32.51`)، `app_fixed.html` بدون تغيير، شجرة العمل نظيفة.
**القيود الحاكمة:** لا تعديل على `app_fixed.html`؛ كل تغيير يُحقن عبر `android-apk/tools/prepare.js`؛ لا حذف ولا إعادة إنشاء ولا تعديل مباشر لبيانات الإنتاج؛ لا دفع لأي ترحيل تلقائي أثناء التطوير.

---

## 0. مصادر الدليل وحدوده

اعتمد التقرير على أربعة مسوحات قراءة فقط:

1. `app_fixed.html` + `prepare.js` + الحزمة المولّدة `android-apk/www/index.html` + الاختبارات (محرك المحاسبة).
2. كل دوال/أحداث تغيير الأرصدة في الملفات نفسها + `bridge.js`.
3. بنية التخزين: IndexedDB / localStorage / النسخ الاحتياطي / المزامنة / العلامات الأحادية.
4. Git log/show + الاختبارات لاستعادة سياق المرحلة صفر.

**حد مهم:** لا توجد وثيقة أصلية محفوظة تحمل عنوان «Phase 0» أو سجل المخاطر الخمسة عشر. الجدول أدناه **مُعاد بناؤه** من الالتزامات والاختبارات، ومُصنّف صراحةً بين `مؤكد من الملفات` و`مستنتج`. لا يُتعامل معه كبديل للوثيقة الأصلية.

---

## 1. استعادة المرحلة صفر والحالة الحالية للمخاطر

| # | الخطر (مُعاد بناؤه) | الحالة عند `9592c4e` | الدليل |
|---|---|---|---|
| 1 | تجاوز قفل الفترة بالحذف/التعديل | مُعالج في الأساس `5263b67` | `tests/accounting.test.js:43-160` |
| 2 | تسعير مخزون خاطئ (لا متوسط مرجح) | مُعالج في الأساس | `tests/accounting.test.js:163-208` |
| 3 | فرق الميزان مخفي داخل `313-OPEN` | **جزئي — ما زال مفتوحًا كمحاسبة مزدوجة** | `app_fixed.html` حول `4482-4511` |
| 4 | الجرد بلا قيد متوازن | مُعالج في الأساس | `tests/accounting.test.js:253-338` |
| 5 | الحذف النهائي يدمر السجل | جزئي (سجل `voidLog` لا قيد حي) | `app_fixed.html` حول `3886-3918` |
| 6 | صلاحية مدير ضمنية عند غياب الجلسة | مُعالج في `7a6fbda` | `tools/phase1-test.js:37-38` |
| 7 | سباق الكتابة بين IDB و localStorage | مُعالج في `7a6fbda` | `tools/phase1-test.js:25-30` |
| 8 | المزامنة تُطبّق عمليات في فترة مقفلة | مُعالج في `7a6fbda` | `tools/phase1-test.js:32-36` |
| 9 | مزامنة قديمة overwrite للبيانات الرئيسية | مُعالج في `7a6fbda` | `tools/phase1-test.js:54` |
| 10 | تكرار IMEI للمنتجات | مُعالج في `7a6fbda` | `tools/phase1-test.js:52-53` |
| 11 | تحويل أربون→تقسيط بلا تدقيق | مُعالج في `7a6fbda` | `tools/phase1-test.js:55` |
| 12 | فشل صامت لـ `postTransaction()` | أُضيف تدقيق فقط، السبب الجذري مفتوح | `tools/phase1-test.js:173-177` |
| 13 | اسم المستخدم الخاطئ في التدقيق | مُعالج في `7a6fbda` | `prepare.js` حول `4536-4540` |
| 14 | ازدواج شاشة القفل القديمة/الحديثة | مُعالج في `9592c4e` | `tools/phase1-test.js:41-50` |
| 15 | جاهزية النسخ/التراجع لحالة المحاسبة | **مفتوح/جزئي** (`voidLog` مفقود من بعض اللقطات) | `app_fixed.html` حول `9030-9048`، `20833+` |

**الخلاصة المؤكدة:** الإصدارات `1.32.50` و`1.32.51` عالجت 10 مخاطر أمنية/دخول. **لم يُبنَ أي General Ledger**؛ المخاطر المتبقية كلها في طبقة المحاسبة المزدوجة.

---

## 2. الحسابات الحالية فعليًا (Current chart)

### 2.1 مخزن الحسابات الحقيقي `accounts`

- التعريف: `app_fixed.html:3093-3094` → `DB_VERSION = 7` و18 مخزنًا، من ضمنها `accounts`. لا توجد مخازن `journalEntries` / `journalLines` / `generalLedger`.
- شكل السجل (من `accountForm` حول `19848-19859`):

| الحقل | المعنى | ملاحظة |
|---|---|---|
| `id` | مفتاح المخزن | رقم |
| `code` | رمز محسوب (`normalizeAccountCode` / `nextAccountCode`) | ليس رمزًا محاسبيًا تسلسليًا كاملًا |
| `name`, `type` | الاسم والنوع | `type` مقصور على `cash | bank | vodafone` فقط |
| `accountNumber` | رقم الحساب البنكي | نص حر |
| `balance` | **رصيد افتتاحي** | يُضاف إليه ملخص الحركات دائمًا؛ لا يوجد حقل `openingBalance` مستقل |
| `notes`, `archived`, `archivedAt`, `createdAt` | بيانات وصفية | — |

- `BusinessLogic.validateAccount()` (`4320-4347`) يمنع الجمع بين `openingCapital` وأرصدة الحسابات (`double_opening`)، ويثبّت `type` بعد أول نشاط.
- **لا يوجد** `nature` (مدين/دائن)، ولا `parent` حقيقي، ولا حسابات أصول/التزامات/إيرادات/مصروفات قابلة للترحيل.

### 2.2 «شجرة الحسابات» المعروضة هي تقرير مشتق لا مخزن

`BusinessLogic.buildTrialBalance()` (`4391-4625`) ينشئ صفوفًا صناعية:

`CAP-CASH`, `111-UNALLOC`, `114-INV`, `115-AR`, `116-MAR`, `117-GW`, `118-ASSET`, `211-AP`, `212-PTR`, `213-COMM`, `311-CAP`, `411-SAL`, `412-OTH`, `413-INT`, `511-COGS`, `521-EXP`, `522-COM`, `525`, `313-OPEN`, `322-UNEXPLAINED`, `323` (مذكورة فقط).

هذه الرموز **لا تُخزَّن كحسابات**، وتُحقن في الميزان من تقارير متفرقة. صفوف `313-OPEN` و`322-UNEXPLAINED` و`111-UNALLOC` هي **موازنات (plugs)** بُنيت لإجبار الطرفين على التساوي.

### 2.3 مصادر الافتتاح

1. `openingCapital` (scalar في localStorage).
2. `accounts[].balance` لكل حساب.
3. حركات `opening_stock` في `stockMovements`.
4. أرصدة `partners[].balance`.
5. قيود صناعية `opening_balance` يُضيفها `prepare.js` (`patchAccountOpeningBalance`، والإصلاح الأحادي `__account_opening_balance_v1__` في `prepare.js:4743-4762` / الحزمة `8197`).

هذه المصادر متعددة ومتداخلة؛ أي تصميم جديد يجب أن يوثّق كل واحد منها في قيد افتتاحي بمصدر صريح، ويمنع الرصيد المجهول المصدر.

---

## 3. مصادر الأرصدة (Balance sources)

| المصدر | المخزن/المفتاح | المحسب | طبيعته |
|---|---|---|---|
| أرصدة الحسابات النقدية | `transactions`, `accounts[].balance` | `accountBalance()` `4639-4648`، `liquidTotals()` `4651-4674` | مشتق من `INCOME_TRANS_TYPES` / `EXPENSE_TRANS_TYPES` |
| رأس المال الافتتاحي | `openingCapital` | `openingLiquid()` `4183-4185`، `registeredOpenings()` `4188-4202` | إعداد مباشر |
| المخزون | `products[].stock/costPrice/expenses`, `stockMovements` | `stockUnitCost()` `3776`، `stockValue()` `3781` | متوسط مرجح + فرق تسعير مشتق `3788-3801` |
| العملاء (أقساط + أربون) | `installments`, `arabonSales` | `receivablesTotal()` `3804-3828` | مشتق من جداول الأقساط |
| التجار | `merchantSales/Payments/Purchases/PaymentsOut` | `merchantBalanceParts()` `4706-4731` | مشتق، **بدون قيود يومية** |
| الشركاء/الشهرة | `partners`, `transactions` | `goodwillBalance()` `6946-6950` | مشتق + كتابة مباشرة |
| قائمة الدخل | `transactions`, `installments`, `merchantSales`, `arabonSales`, عمولات | `computeIncomeStatement()` `9409-9512` | مشتق |
| التسوية المبكرة | `settlementLedger` (حقن فقط) | `esPostLedger()` `prepare.js:3080-3097` | **قيود يومية حقيقية لكن معزولة** |
| الإلغاء/العكس | `voidLog.reversals` | `voidOperation()` `3889-3919` | **سجل محاسبي لا قيد حي** |

**حكم قاطع:** لا توجد مجموعة قيود يومية (`journalEntries`) ولا سطور قيود (`journalLines`) ولا دفتر أستاذ عام (`generalLedger`) في التطبيق. `settlementLedger` نموذج أولي خاص بميزة واحدة ولا يقرأه `buildTrialBalance()`.

---

## 4. خريطة عمليات تغيير الأرصدة

العلامات: `PT` = استدعاء `postTransaction`؛ `DIRECT` = كتابة مباشرة؛ `VOID` = إلغاء/عكس في `voidLog`؛ `RESTORE` = استبدال كامل للحالة؛ `SYNC` = تطبيق من بعيد؛ `NO_PT` = تجاوز متعمد للقيد.

### 4.1 عمليات تمرّ عبر `postTransaction` (قابلة للربط بقيد مزدوج)

| العملية | الدالة | الأثر | تدقيق |
|---|---|---|---|
| بيع نقدي | `sellCash` `4950` | `sell_cash.amount` + مخزون + حركة مخزون | نعم |
| شراء مخزون نقدي/بنكي | `purchaseStock` `4995` | `purchase.amount` مقسّم + مخزون | لا |
| إيراد/مصروف يدوي | `addIncome` `5082` / `addExpense` `5102` | `income` / `expense` | نعم |
| مردود بيع/شراء | `returnSale` `7679` / `returnPurchase` `7733` | `sale_return` / `purchase_return` + مخزون | نعم |
| إنشاء قسط + دفعة مقدمة | `createInstallment` `5122` | عقد + `payment_in` + مخزون | نعم |
| دفعة قسط/بند | `recordInstallmentPayment` `5442` / `recordSlotPayment` `5535` | `payment_in` + جدول + أرصدة | نعم |
| أربون + دفعة متبقية | `createArabon` `5872` / `recordArabonPayment` `6208` | `payment_in` + أربون + مخزون | نعم |
| تحويل بين حسابات | `transferBetweenAccounts` `6817` | `transfer_out` + `transfer_in` | نعم |
| دفعة تاجر واردة/صادرة | `recordMerchantPaymentIn` `6643` / `...Out` `6711` | `payment_in/out` | لا |
| شريك إيداع/سحب/توزيع | `partnerTransaction` `6862`، `distributePartnerProfits` `7436` | `partner_*` + `partners[].balance` مباشر | جزئي |
| عمولة/استهلاك شهرة | `payoutCommission` `12454`، `amortizeGoodwill` `6953` | `expense` | نعم |
| تسوية مبكرة | `esSettle` (`prepare.js:3171`) | `payment_in` + `settlementLedger` + عقد | نعم |
| عكس تسوية | `esReverseSettlement` (`prepare.js:3328`) | `payment_out` + `settlementLedger` | نعم |

هذه الطبقة هي الأنسب لربط القيد المزدوج تلقائيًا عبر **تغليف `postTransaction`** بنفس نمط `wrapPostTransaction` الموجود في `prepare.js:4648-4663`، مع الحفاظ على قيمة الإرجاع الأصلية.

### 4.2 عمليات تتجاوز `postTransaction` (تحتاج معالجة صريحة)

| العملية | الدالة | السبب/الملاحظة |
|---|---|---|
| بيع آجل للتاجر | `sellToMerchant` `6519` | تعليق صريح: «لا قيد يومي» (`6544`) |
| شراء آجل من تاجر | `purchaseFromMerchant` `6567` | تعليق صريح: «لا قيد يومي» (`6617`) |
| تحويل أربون إلى قسط | `convertArabonToInstallment` `6145` | تعليق صريح: «لا قيد مالي جديد» (`6190`) |
| تعديلات تاجر/دفعات ذرية | `editMerchantSaleAtomic` `6313`، `editMerchantPurchaseAtomic` `6414`، `editMerchantPayment` `17583`، `editMerchantPaymentOut` `17635` | تعديل مبلغ مباشر |
| تعديلات الأقساط/الأربون | `editInstallment` `5634`، `editArabon` `5947`، `updateInstallmentPayment` `5349` | تعديل/حذف القديم + قيد جديد |
| إلغاءات | `voidOperation` `3889`، `deleteInstallment` `5817`، `deleteArabon` `6093`، `deleteManualTransaction` `7611` | `voidLog.reversals` فقط، لا قيد حي |
| أرصدة الشركاء | مواضع متعددة `6879,6921,7104,7126,...` | كتابة مباشرة على `partners[].balance` |
| رأس المال/الحسابات | `saveCapitalBtn` `14370`، `accountForm` `19810` | كتابة مباشرة + حقن Android لقيد افتتاحي |
| جرد المخزون | `_applyStocktakeLines` `4849` | تعديل `products[].stock` + قيد صافٍ واحد |
| استعادة/نسخ/مزامنة | `restoreAllSnap` `9052`، `applyBackupData` `21472`، `esRestoreBackup` (`prepare.js:3137`)، `applyRemote` (`index.html:22341`) | استبدال كامل للسجلات المالية |

**النتيجة:** أكثر من 25 مسارًا يغيّر أرقامًا مالية؛ نصفها تقريبًا لا يمرّ بقيد. أي تصميم يعتمد على `postTransaction` وحده سيترك نصف الأرصدة بلا أثر في الدفتر.

### 4.3 مسارات استبدال كامل للحالة (حساسة للترحيل)

`_restoreState` `3871`، `snapshotAll` `9030`، `restoreAllSnap` `9052`، `createBackup/restoreBackup` `11541/11552`، recycle bin `11484-11531`، `applyBackupData` `21472`، `esTakeBackup/esRestoreBackup`، `applyRemote`، `clearAllData` `4770`. كلها يجب أن تشمل المخازن الجديدة، وإلا ضاعت سجلات القيود عند استعادة نسخة قديمة.

---

## 5. الفجوات الحرجة قبل كتابة أي كود

1. **لا JE/JL/GL** — المعطى الأساسي مفقود، وليس مجرد خلل في التقارير.
2. **الميزان مشتق من التقارير** لا من القيود: `computeIncomeStatement` + `liquidTotals` + `stockValue` + `receivablesTotal` + `merchantBalanceParts` + `goodwillBalance`.
3. **صفوف موازنة (plugs)** تُجبر التساوي؛ `balanced` محسوب كـ `|unexplained| < 0.01` لا كـ `Σdebit == Σcredit`.
4. **`explained` ليس قيدًا**: `merchantPurchaseValuationDiff()` يُخصم من الفرق وصف `323` يُضاف للعرض فقط.
5. **القيود غير قابلة للتعديل فعليًا**: `editTransaction` `4116-4129` و`editManualTransaction` `7645-7675` يعدّلان المبلغ في مكانه.
6. **منع التكرار ضعيف**: `existsDuplicate` `3831-3837` يتطلب `sourceType` و`sourceId` غير فارغين، ولا يوجد قيد تفرد في قاعدة البيانات.
7. **الأثر المجهول الهوية**: `post_failed` يسجّل `sourceType` فقط (`prepare.js:4653-4658`)؛ طابور المزامنة المقفلة يسجّل `opId` فقط.
8. **التراجع غير مكتمل**: `snapshotAll` و`auto backup` في الحزمة لا يشملان `voidLog` ولا `stocktakeSessions`.
9. **فجوة الاختبار**: `tests/harness.js` يقرأ `app_fixed.html`؛ أي محرك يُحقن في الحزمة لن يختبره `accounting.test.js` تلقائيًا.
10. **لا مفهوم `branch` في البيانات الحالية** — يجب ألا يُخترع فرع؛ يُستخدم فرع افتراضي موثّق حتى يتوفر تعريف حقيقي.

---

## 6. التصميم المستهدف

### 6.1 المخازن الجديدة (كلها تُحقن عبر `prepare.js` فقط)

| المخزن | الغرض | حقول إلزامية |
|---|---|---|
| `chartOfAccounts` | دليل الحسابات المزدوج | `id, code, name, type, nature(debit|credit), parentCode, group, isControl, active, source, createdAt, updatedAt` |
| `journalEntries` | رأس القيد | `id, entryNo, date, branch, memo, sourceType, sourceId, operationType, sourceKey, status:'posted', reversalOf, createdBy, createdAt` |
| `journalLines` | سطور القيد | `id, entryId, lineNo, accountCode, debit, credit, currency, sourceType, sourceId` |
| `generalLedger` | نموذج قراءة للدفتر (append-only) | `id, lineId, entryId, entryNo, date, branch, accountCode, debit, credit, sourceType, sourceId, operationType, reversalOf` |
| `glMeta` | منع التكرار + بيانات الترحيل | `id(=sourceKey), entryId, kind, createdAt` (سجلات صغيرة، لا تُعدّل) |

المصدر: `chartOfAccounts` يُبنى من `accounts` بمعرّفات حتمية `acc-<legacyId>` مع `source:'legacy-account'`، ومن رموز التقرير الحالية بمعرّفات `coa-111-INV` إلخ مع `source:'legacy-report'`. **لا تُنشأ حسابات `313-OPEN` أو `322-UNEXPLAINED` أو `111-UNALLOC` كحسابات دفترية**؛ تبقى هذه علامات عرض قديمة فقط.

### 6.2 ثوابت المحاسبة المزدوجة

- `Σdebit == Σcredit` لكل قيد قبل الكتابة؛ أي قيد غير متوازن يُرفض ويُسجَّل تدقيق `journal_rejected`.
- كل سطر إما `debit > 0, credit = 0` أو العكس؛ يُمنع الجمع.
- **الحساب بالعدد الصحيح**: كل المبالغ تُحوَّل إلى وحدات صغرى (قروش/سنتات) عبر `decimalToMinor()` تعتمد تحليل النص لا `Math.round(x*100)`؛ الحد الأقصى منزلتان عشريتان؛ أي تجاوز يُرفض صراحةً. الجمع كله أعداد صحيحة، والعرض فقط يقسم على 100.
- `sourceKey = sourceType|sourceId|operationType|legIndex`؛ مفاتيح العكس تبدأ بـ `reversal:`؛ الإدراج في `glMeta` نفسه عملية ذرية مع القيد.
- القيد المُثبَّت غير قابل للتعديل أو الحذف: لا توجد دالة تعديل تعمل على `journalEntries/journalLines/generalLedger`. أي تصحيح = قيد عكس بالكامل + قيد تصحيحي جديد، كلاهما بمصدر موثّق.
- `date` قبل `periodLockDate` يُرفض عبر `assertOperationUnlocked`؛ لا استثناءات إلا مسار الترحيل الوثّق.
- `branch` من `journalEntries.branch`؛ الافتراضي `MAIN` للبيانات القديمة، و`workspaceId` إن وُجد. لا يُخترع فرع.

### 6.3 خط أنابيب الترحيل من العمليات الحالية إلى القيود

يُطبَّق على مراحل، ويُختبر كل نمط على حدة قبل الانتقال للتالي:

| نمط العملية | القيد المزدوج المقترح |
|---|---|
| بيع نقدي | مدين نقد/بنك (`accountId`) / دائن مبيعات `411-SAL`؛ ومدين تكلفة المبيعات `511-COGS` / دائن مخزون `114-INV` بـ `unitCost` |
| شراء نقدي/بنكي | مدين مخزون `114-INV` / دائن نقد/بنك |
| إيراد / مصروف | مدين نقد / دائن إيراد `412-OTH`؛ أو مدين مصروف `521-EXP` / دائن نقد |
| تحصيل قسط/أربون/تاجر | مدين نقد / دائن عملاء `115-AR` أو تجار `116-MAR` |
| دفع تاجر/مصروف/عمولة/شريك | مدين دائنين `211-AP` أو مصروف / دائن نقد |
| تحويل حسابات | مدين الحساب الوجهة / دائن الحساب المصدر |
| بيع/شراء آجل للتاجر | مدين `116-MAR` / دائن `411-SAL` + COGS/مخزون؛ أو مدين مخزون / دائن `211-AP` |
| تحويل أربون→قسط | **صفر قيد مالي جديد** (كما في المنطق الحالي)، مع ربط `sourceId` بالعقد فقط، وتدقيق `NO_JOURNAL` موثّق |
| تسوية مبكرة | تُترجم سطور `settlementLedger` الحالية (المتوازنة أصلًا) إلى JE/JL مع نفس `opId` كمصدر |
| عكس/إلغاء | قيد معكوس كامل بـ `reversalOf` + مفتاح مصدر جديد، والسجلات الأصلية تبقى كما هي |
| افتتاح | مدين نقد/بنك/مخزون/عملاء / دائن `311-CAP` بـ `source='opening:legacy-account | openingCapital | opening_stock'، sourceId` إلى السجل الأصلي |

**قاعدة التوقف:** إذا ظلّ أي فرق غير مفسَّر أثناء بناء القيود الافتتاحية، **يُوقف الترحيل** ولا يُفعّل ميزان GL. لا يُسمح بـ «حساب موازنة وهمي» ولا بقيد بمصدر `unknown`.

### 6.4 ميزان المراجعة من GL فقط

`Accounting.buildGLTrialBalance()` يحسب لكل حساب: افتتاحي (من قيود الافتتاح الموثقة)، حركة مدينة، حركة دائنة، رصيد ختامي، ثم:

- `debitTotal = Σ أرصدة مدينة`، `creditTotal = Σ أرصدة دائنة`، `difference = debitTotal - creditTotal`.
- `balanced = (difference === 0)` فقط؛ لا علاقة له بـ `unexplained`.
- لا صفوف ` OPEN` / `UNEXPLAINED` / `UNALLOC` / `323` في الناتج.
- if `glReconciled !== true` ⇒ يُعاد تقرير يحمل `balanced:false` ورسالة «غير متوازن — لا يُعد متوازنًا»، ولا يُستبدل الميزان القديم في الواجهة.
- بيانات البيان التفصيلي: `Accounting.statement({accountCode, from, to, branch})` تُرجع الافتتاحي + السطور (مع `sourceType/sourceId/entryNo` قابلة للنقر) + الختامي، مع فلاتر التاريخ/الحساب/الفرع.

### 6.5 طبقة التوافق

- تُبقى `accounts/transactions/installments/...` وأسماء حقولها كما هي؛ الواجهة القديمة تستمر بالقراءة منها.
- `postTransaction` يحتفظ بنفس شكل الإرجاع؛ التغليف يضيف القيد ولا يغيّر المتصلين.
- تعديلات السجلات القديمة تُنتج قيود عكس/تصحيح في GL بينما تبقى الحقول القديمة قابلة للتعديل للواجهة فقط؛ **القيود المنشورة نفسها لا تُمسّ**.
- `snapshotAll/restoreAllSnap` وكل مسارات النسخ/الاستعادة/المزامنة تتضمن المخازن الخمسة الجديدة.

---

## 7. خطة التنفيذ المرحلي (بعد الموافقة)

| المرحلة | العمل | بوابة الخروج |
|---|---|---|
| 1أ | حقن المخازن الخمسة + دورة حياة كاملة (IDB v8، localStorage، لقطات، نسخ، مزامنة، clearAllData) + دوال `decimalToMinor/post/reverse/statement` | `release.js --checks-only` + `phase1-test.js` + فحص Prepare الذاتي |
| 1ب | ربط `postTransaction` بالقيود لكل أنماط PT + منع التكرار + رفض غير المتوازن | اختبارات البيع/الشراء/المصروف/الإيصال/الدفع/التحويل |
| 1ج | تغطية مسارات `NO_PT` (تاجر، أربون، شركاء، جرد، تعديلات، إلغاءات) بقوالب صريحة | اختبار التسوية + العكس + التدقيق |
| 1د | المطابقة: GL ↔ قيود ↔ السجلات القديمة؛ إيقاف عند أي فرق غير مفسَّر | تقرير مطابقة صفر فرق |
| 1هـ ✅ | تحويل `buildTrialBalance()` إلى مصدر GL فقط بعد نجاح 1د، ثم بناء/تثبيت الإصدار | كل البوابات + جهاز فعلي 16/16 (تم التنفيذ) |

**الترحيل في الإنتاج لا يُشغَّل تلقائيًا**؛ الدالة `window.__runAccountingMigration()` تبين خاملة أثناء التطوير، ولا تُستدعى إلا بقرار صريح بعد نسخة احتياطية موثقة.

---

## 8. الترحيل والتراجع

### قبل أي تغيير

1. نسخة احتياطية كاملة (تشمل `voidLog`, `stocktakeSessions`, `settlementEvents`, `settlementLedger`, `openingCapital`, `receiptSeq`, `periodLockDate`) تحت `__accounting_migration_snapshot_v1__` مع بصمة تحقق.
2. `await saveData()`First (IDB قبل localStorage كما يختبره `phase1-test.js`)، ثم كتابة العلامة.
3. معرّفات القيود حتمية مشتقة من السجلات القديمة؛ إعادة التشغيل لا تُنتج نسخًا مكررة.

### التراجع

- **البيانات:** حذف المفاتيح الخمسة الجديدة + وعلامتي الترحيل، وتفريغ مخازن IDB الخمسة؛ العلامات القديمة تُترك كما هي. لا تُمسّ البيانات القديمة أصلًا.
- **الحزمة:** إلغاء استدعاء `patchAccountingStores` في `prepare.js` وإعادة التوليد. **يُبقى `DB_VERSION = 8`** في الحزمة الراجعة (أو يُرفع إلى 9) لتجنّب `VersionError`؛ المخازن الفارغة غير مؤذية.
- **المزامنة:** العمليات ذات الأسماء الجديدة يتجاهلها الإصدار القديم بأمان؛ يمكن تصفية `syncOutbox` من هذه الأسماء فقط بدون إلغاء الاقتران.
- **APK:** `SalesManager-v1.32.51-baseline.apk` هو هدف التراجع (hash `75CC0F27…039`)؛ النسخة المبنية بعد 1د كتبت فوق `SalesManager-v1.32.51.apk`. استخدم `adb install -r` مع حزمة تُبقي `DB_VERSION = 8` أو ترفعه إلى `9`.

---

## 9. خطة الاختبار الإلزامية

ملف جديد `tools/accounting-gl-test.js` يستخرج الوحدة المحقونة من `android-apk/www/index.html` (بنمط `es-tb-test.js`) ويشغّلها في VM مع حماية `app_fixed.html` من التعديل، ثم يُضاف إلى `tools/release.js` بعد `phase1-test.js`.

| # | الحالة | المعيار |
|---|---|---|
| 1 | بيع نقدي | قيد متوازن 4 أسطر + مخزون صحيح |
| 2 | شراء نقدي/بنكي | مدين مخزون = دائن نقد + متوسط مرجح |
| 3 | مصروف | مدين مصروف = دائن نقد |
| 4 | إيصال (تسجيل قسط/أربون) | مدين نقد = دائن عميل |
| 5 | دفع (تاجر/شريك) | مدين دائن = دائن نقد |
| 6 | تحويل نقدي | طرفان متوازنان، لا صافي صفري مخفي |
| 7 | تسوية مبكرة | مطابقة `settlementLedger` + القيد الناتج |
| 8 | عكس | قيد معكوس كامل + الأصلي غير معدّل |
| 9 | رفض غير متوازن | لا تُكتب أي سطور + تدقيق `journal_rejected` |
| 10 | رفض تكرار | نفس `sourceKey` لا يُنشئ قيدًا ثانيًا |
| 11 | إعادة بناء الميزان | افتتاحي/حركة/ختامي من GL فقط |
| 12 | مطابقة GL↔القيود | `ΣGL = ΣjournalLines`، صفر فروق |
| 13 | فشل الحفظ | فشل IDB يمنع القيد ولا يترك أثرًا نصف مكتوب |
| 14 | انقطاع أثناء النشر | إما قيد كامل أو لا شيء (ذرة) |

يُضاف إليها: اختبار الحفظ/الاستعادة/المزامنة للمخازن الجديدة، وفحص أن `322-UNEXPLAINED` لم يعد يظهر في ميزان GL.

---

## 10. معايير القبول ونقاط مفتوحة

**القبول:** كل قيد منشور متوازن؛ الميزان من GL وحده؛ لا تكرار؛ كل سطر مرتبط بمصدر؛ المنشور غير قابل للتعديل/الحذف؛ كل الاختبارات أعلاه ناجحة؛ صفر فرق قديم غير مفسَّر؛ خطة التراجع مُجرَّبة.

**نقاط تحتاج تأكيدك قبل المرحلة 1أ (القيم المقترحة مُرجّحة):**

1. الفرع الافتراضي `MAIN` للبيانات القديمة بدل اختراع فروع — **الموصى به**.
2. تعديل السجل القديم يبقى متاحًا للواجهة، لكن GL يسجّل عكسًا + تصحيحًا — **الموصى به**.
3. تشغيل الترحيل على الجهاز الفعلي بعد إعادة الاتصال وتأكيد `unexplained = 0`، وليس أثناء التطوير — **الموصى به**.

---

---

## 11. حالة التنفيذ — المراحل 1أ حتى 1هـ (مكتملة)

نُفّذت المراحل 1أ–1ج دون ترحيل إنتاج، ثم بُني الإصدار التطويري ورُكّب على الجهاز في 1د بعد نسخة احتياطية كاملة، وأُتمّ تحويل ميزان الواجهة إلى GL في 1هـ:

| العنصر | الحالة |
|---|---|
| المخازن الخمسة (`chartOfAccounts`, `journalEntries`, `journalLines`, `generalLedger`, `glMeta`) | مُحقنة بالكامل: IDB v8، `assignData`، `allData`، تحميل، مرآة `saveData` بعد `await saveAllToIDB()`، لقطات، 7 builders نسخ احتياطي، استيراد، `clearAllData`، مزامنة `STORES/APPEND_ONLY/MASTER_PROTECTED` |
| محرك القيد | `window.Accounting`: تحليل عشري إلى وحدات صغرى، `post` متسلسل، `reverse`، `statement`، `buildGLTrialBalance`، `reconcile`، `migrate` الخامل |
| منع التكرار/التوازن/الذرة | `sourceKey` فريد في `glMeta`؛ رفض قيد غير متوازن أو بسطر مزدوج؛ تراجع دقيق بالمعرفات عند فشل الحفظ؛ طابور تسلسلي يمنع تأثير انقطاع واحد على التالي |
| ربط `postTransaction` (1ب) | غلاف جديد بعد غلاف التدقيق القديم: قيمة الإرجاع والصلاحيات كما هما؛ قيود تلقائية للبيع النقدي (إيراد + تكلفة)، الشراء، الإيراد، المصروف، التحصيل، الدفع، التحويل، المرتجعات، الجرد، وإيداع/سحب الشركاء؛ `transfer_in` يُسجَّل كـ `journal_skipped` لأن `transfer_out` يحمل السطرين؛ المسارات غير المعروفة لا تُنشئ قيدًا وهميًا |
| حفظ متزامن آمن | القيد يُضاف إلى المخازن قبل عودة `postTransaction`، ويُحفظ ذريًا مع بقية المخازن عبر `saveData`؛ فشل الحفظ يُتراجع عن القيود والسجلات المصدر، وحذف السجل المصدر قبل الحفظ يُسقط قيده تلقائيًا |
| تغطية المسارات المباشرة (1ج) | أغلفة صريحة حول `sellToMerchant` و`purchaseFromMerchant` (ذمة + إيراد/مخزون + تكلفة بيع)، والتعديل/الحذف (عكس القديم ثم قيد تصحيحي بمفتاح مصدر جديد)، و`voidOperation` (عكس آلي)، ودخول الشركاء وعكسه (حساب شريك `212-PTR-<id>`)، والتعديلات المباشرة للمبالغ، مع تدقيق `journal_skipped` لتحويل الأربون وإطفاء الشهرة بدل قيد وهمي؛ أُضيفت قيود `partner_profit` / `partner_loss` |
| متانة أغلفة 1ج | القيود تُضاف قبل عودة العملية، ويُعاد حفظ المخازن صراحةً بعدها؛ أي فشل في العملية يُتراجع فيه عن القيود الجديدة بالمعرفات، ومنع التكرار يمنع عكسًا مزدوجًا عند تداخل التعديل مع `voidOperation` |
| النسخ الأصلي | `app_fixed.html` لم يُعدَّل: `F819BFE1588D20265CC7FCA2C9E14DE183C7B80D090D1C1140787C15B8AD95FE` |
| الاختبارات | `tools/accounting-gl-test.js`: **70/70** (منها 19 فحصًا للمرحلتين 1ب و1ج، و3 فحوص لمحوّل 1هـ)؛ أُضيف إلى `tools/release.js` |
| البوابة | `node tools/release.js --checks-only` → **12/12 steps OK**؛ البناء الكامل `node tools/release.js` → **15 steps OK**؛ `device-smoke` **16/16**؛ `phase1-test 19/19`؛ `accounting.test 93/93 + 7/7`؛ `es-trial 84/84`؛ `es-tb 16/16`؛ `ui-responsive 26/26` |
| مطابقة 1د (للقراءة فقط) | `window.Accounting.reconcileLegacy(input)` / `window.__runAccountingReconciliation(input)`؛ `tools/accounting-recon-test.js` **16/16**؛ `tools/accounting-recon-real.js` **8/8** على نسخة الجهاز المحلية؛ لا يكتب أي مخزن ولا يُفعّل الترحيل |
| ترحيل 1د المحمي | `window.__backfillAccountingGL()` أنشأ **53** JE / **106** JL / **106** GL من المصادر الموثقة نفسها؛ ثم `window.__runAccountingMigration()` أضاف **14** صف COA ووضع علامة النسخة؛ بعد إعادة تشغيل التطبيق بقيت المطابقة ناجحة |
| ميزان الواجهة (1هـ) | محوّل توافق حقنه `prepare.js` يجعل `BusinessLogic.buildTrialBalance()` يقرأ من `Accounting.buildGLTrialBalance()` فقط بعد بوابة 1د الناجحة؛ الميزان القديم متاح عبر `window.__legacyBuildTrialBalance()` كمسار احتياطي وللفحص الجهازي |

### 11.1 المرحلة 1د — قواعد الافتتاح والمطابقة

**مصادر الافتتاح المعتمدة بعد المطابقة:**

| المصدر | السجل المُعتمد | المعاملة |
|---|---|---|
| `openingCapital` | قيمة الإعدادات | يُرفض الجمع مع أرصدة الحسابات (`ACC_DOUBLE_OPENING`) |
| `opening:legacy-account` | `accounts[].balance` | المصدر المُعتمد؛ قيد `ACC-x ↔ 311-CAP` |
| `legacy-transaction:opening_stock` | `transactions` ذات `sourceType=opening_stock` | المصدر المُعتمد للمخزون الافتتاحي (`114-INV ↔ 311-CAP`)؛ يحمل `sourceId`/`productId` |
| `opening:opening_stock` | `stockMovements` فقط عندما لا يوجد سجل `transactions` مقابل | يُستخدم `costPrice + expenses` من `products` عند غياب `unitCost` |
| `opening:partner` | `partners[].balance` | `311-CAP ↔ 212-PTR` بمصدر و`sourceId` صريحين |
| `MIRROR_ACCOUNT_OPENING` / `MIRROR_OPENING_STOCK` | قيود `account_opening` / حركات المخزون المطابقة | `NO_JOURNAL` موثّق؛ لا يُثقّل الرصيد مرتين |

**قواعد التوقف (كلها تُوقف الترحيل):** `ACC_DOUBLE_OPENING`، `OPENING_ACCOUNT_MISSING`، `UNMAPPED_LEGACY_OPERATION`، `AMOUNT_PRECISION`، `ORPHAN_GL`، `GL_JOURNAL_MISMATCH`، `MISSING_GL`، `AMOUNT_MISMATCH`، `UNEXPECTED_GL_SOURCE`، أو `glBalanced=false`. شرط الإذن الوحيد: `issues.length === 0 && unexplained === 0 && glBalanced === true && migrationAllowed === true`.

**نتيجة نسخة الجهاز المحلية (`tools/device-backup-before-es.json`):** `openingCapital=0`، أرصدة افتتاحية `128000` و`155000`، **51** مفتاح مصدر موثّق، **11** مرآة مخزون افتتاحي و**2** مرآة رصيد حساب، صفر عمليات غير معروفة، صفر مصادر مجهولة، صفر ازدوج افتتاح. الرقم `490400.93` غير موجود في أي ملف أو مراجعة داخل المستودع. التقرير يوقف الترحيل على هذه النسخة لأنها بلا GL؛ هذا متوقع قبل التشغيل على الجهاز.

**نتيجة الجهاز المتصل (`AU3N025709001436`، `1.32.51`):**
- نسخة احتياطية كاملة لـ `localStorage` قبل التركيب: `tools/device-backup-before-phase1d.json` (600,608 بايت)؛ بعد الترحيل: `tools/device-backup-after-phase1d.json`.
- قبل الـ backfill: `53` مصدر موثّق، `0` سطر GL، `unexplained=1743840.12` و`migrationAllowed=false` (كلها `MISSING_GL`).
- بعد `window.__backfillAccountingGL()`: `53` قيد، `106` سطر قيد، `106` سطر GL، `unexplained=0`، `migrationAllowed=true`، ميزان GL `636380.06 / 636380.06` وفرق `0`.
- بعد `window.__runAccountingMigration()`: `14` صف COA وعلامة `__accounting_migration_snapshot_v1__`؛ إعادة تشغيل التطبيق أبقت `stop=false` و`glBalanced=true` و`unexplained=0`.
- الميزان القديم لم يتغير: `490400.93 / 490400.93`، الفرق `0`، `unexplained=0`، السيولة `136095.06`، رأس المال الافتتاحي `283000`، المخزون `54240`، العملاء `75150.87`.
- مقارنة `localStorage` قبل/بعد: `accounts`، `transactions`، `products`، `stockMovements`، `installments`، `arabonSales`، `merchantSales`، `merchantPurchases`، `partners` و`openingCapital` **مطابقة تماماً**. تغيّرت فقط مفاتيح متوقعة: مخازن GL الجديدة، `auditLog`، `syncCursor`/`syncLastAt`، `backups`، `employeeSession` وعلامة الترحيل.

**إجراء الجهاز المُتبع:** فتح التطبيق → `window.__runAccountingReconciliation()` → إيقاف فوري عند أي `issue` أو `unexplained` → عند `migrationAllowed=true` فقط: `window.__backfillAccountingGL()` ثم `__runAccountingReconciliation()` مجدداً ثم `window.__runAccountingMigration()` وإعادة الفحص بعد restarting → `device-smoke.js`.

**التراجع على الجهاز:** إعادة تثبيت `SalesManager-v1.32.51-baseline.apk` (hash `75CC0F27686070AE10CD764124B0B41010464D320D140CC38370D2495EAE0039`) مع الانتباه إلى أن قاعدة الجهاز الآن v8؛ يجب أن يبقى `DB_VERSION = 8` في حزمة التراجع أو يُرفع إلى `9`. بيانات GL مضافة فقط ويمكن إزالتها من مفاتيح `journalEntries/journalLines/generalLedger/glMeta/chartOfAccounts` مع علامة الترحيل دون لمس السجلات القديمة.

### 11.2 المرحلة 1هـ — ميزان الواجهة من GL فقط

- الحقن في `prepare.js` بعد وحدة GL وتحت علامة `/* accounting-ui-1e:`؛ `app_fixed.html` لم يُعدَّل.
- `window.BusinessLogic.buildTrialBalance()` يستبدل المزوّد القديم بحفظه في `window.__legacyBuildTrialBalance()`، ولا يستخدم GL إلا إذا تحققت كل شروط 1د: `stop=false`، `balanced=true`، `glBalanced=true`، `migrationAllowed=true`، `unexplained=0`، `issues=[]`، `__glReconciled=true`، ووجود سطور GL فعلية. أي خلل أو استثناء يعيد الميزان القديم فورًا، وتُسجَّل الحالة في `window.__glUiAdapter`.
- المحوّل يحوّل أوراق GL إلى شكل الواجهة: الاسم من `chartOfAccounts`، `balance = debit - credit`، شجرة من 5 مجموعات، `summary` و`income` محسوبان من GL، و`totals.explained/unexplained = 0`. لا توجد حسابات موازنة وهمية في `leaves`.
- نتيجة الجهاز بعد التركيب: `adapter.active=true`، `source='GL'`؛ ميزان الواجهة **636380.06 / 636380.06**، الفرق `0`، `reconciled=true`. الملخص من GL: أصول `469115`، التزامات `0`، رأس مال `504130`، نتيجة `-35015` (ومجموعها `469115` = الأصول).
- الميزان القديم ما زال محفوظًا دون تغيير: **490400.93 / 490400.93**، الفرق `0`، `unexplained=0`. فحص الجهاز يتحقق من الاثنين معًا ويبقى **16/16**.
- نسخة `localStorage` بعد التركيب: `tools/device-backup-after-phase1e.json`؛ مفاتيح السجلات القديمة (`accounts`، `transactions`، `products`، `stockMovements`، `installments`، `arabonSales`، `merchantSales`، `merchantPurchases`، `partners`، `openingCapital`) **لم تتغير**. تغيّرت فقط مفاتيح النسخ/الجلسة/المزامنة المتوقعة.

### 11.3 R9 — صلاحيات سيرفر المزامنة وR13 — لاحقة الجهاز على `sourceId`

**R9 (مكتمل):**
- العنوان المعتمد الموحَّد: `https://sales-manager-sync.hossamhany2842002.workers.dev` في قالب المزامنة داخل `prepare.js` وفي `SyncManager.java`؛ نطاق `freebuff.site` مُتاح لكنه workspace مختلف ويُعيد `401` على رمز الجهاز، فلم يعد عنوانًا افتراضيًا.
- `tools/sync-permissions-check.js` فحص للقراءة فقط: لا يعرض الرمز، يستدعي `health/state/devices/snapshot/list` ويؤكد رفض طلب بلا رمز. النتيجة على الجهاز: **8/8**؛ الدور `admin`، جهازان (`admin` + `member`)، `ops=1720`، `cursor=1726`، آخر لقطة `2026-11-27T23:09:01.226Z`.
- ملاحظة موثقة: السيرفر يسمح لأي جهاز مُصادَّق عليه بكتابة `POST /api/ops` ويسجّل `device_role`، بينما صلاحية الإدارة تُطبَّق عمليًا في عميل الويب/الأندرويد؛ لا توجد صلاحية إضافية مُنحت أو غيّرت على السيرفر.

**R13 (مكتمل):**
- حقن نهائي في `prepare.js` تحت العلامة `/* accounting-r13:` بعد كل التحويلات وقبل كتابة `index.html`؛ `app_fixed.html` لم يُعدَّل (SHA256 `F819BFE1…95FE`).
- لاحقة مستقرة `~d` + أول 8 خانات سداسية عشرية من `syncDeviceId`؛ إن لم يوجد جهاز مقترن تُولَّد لاحقة عشوائية محلية وتُحفظ في `__r13DeviceTag` حتى لا تتغير بين الجلسات. الدوال: `window.__r13Tag/__r13Strip/__r13Base/__r13WithTag`.
- `BusinessLogic.postTransaction` يُغلَّف مرة أخرى بعد غلاف GL: كل `sourceId` جديد يُلصق باللاحقة قبل إنشاء السجل القديم والقيد، فيبقى السجل والقيد والمطابقة بنفس المفتاح. السجلات القديمة لا تُعاد كتابتها، ومفاتيحها غير المُلحقة مقبولة كما هي.
- مُطبِّعات `_c/_b` الأصلية (الحذف، البحث، المرتجعات، عمولات الدفع، إصلاح الأطراف النقدية) صارت تمر عبر `__r13Base` قبل المقارنة، فلا تنكسر عند وجود اللاحقة.
- اختبار جديد `tools/r13-test.js`: **19/19**، ويُضاف إلى بوابة `release.js` (أصبحت **13/13** في `--checks-only` و**16/16** مع البناء والجهاز). يتحقق من اشتقاق اللاحقة، ثباتها، idempotency، تطبيع اللاحقة القديمة في المنتصف، وعدم تصادم جهازين على نفس `sourceId`.
- على الجهاز: `ready=true`، `wrapped=true`، اللاحقة `80b61a27` مطابقة لبادئة `syncDeviceId`، مثال `R13-PROBE~d80b61a27`، ولا توجد سجلات قديمة معدّلة (`taggedTxns=0` قبل أول عملية جديدة). الميزان ما زال GL `636380.06 / 636380.06` والقديم `490400.93 / 490400.93`، والمطابقة `stop=false`, `unexplained=0`, `issues=[]`.
- مقارنة `localStorage` قبل/بعد (`tools/device-backup-before-r9-r13.json` مقابل `tools/device-backup-after-r9-r13.json`): مفاتيح السجلات القديمة ومخازن GL **كلها مطابقة**؛ تغيّرت فقط `__lastSnapshotPushAt` و`autoBackup_last` و`backups` و`employeeSession` و`syncLastAt`.

**الحالة النهائية:** كل مراحل الخطة (1أ–1هـ) وR9 وR13 منفذة ومُختبرة على الجهاز `AU3N025709001436`. لا يوجد ترحيل إنتاج خارج الجهاز المُختبر. أُضيف remote باسم `origin` إلى `https://github.com/Hossamhany3/-sales-app.git` وجُلِب `main`؛ التاريخان غير مرتبطين، لذلك يُدفع فرع `feature/rule78-settlement` كفرع جديد دون تعديل `main`.
