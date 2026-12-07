# إدارة المشروع — نظام مبيعات ومحاسبة للموبايلات

تطبيق ويب واحد يعمل بلا إنترنت (ملف HTML واحد + خدمة مزامنة اختيارية)، ويُغلَّف كتطبيق أندرويد
(WebView) موقّع. البيانات محلية على الجهاز (localStorage + IndexedDB) مع نسخ احتياطي JSON.

- **رقم الإصدار الوحيد:** `android-apk/version.json` (`version` + `versionCode`).
- **اسم الحزمة:** `com.salesapp.manager`.

## البنية

```
app_fixed.html                 المصدر الأصلي للتطبيق (لا يُعدَّل يدويًا)
android-apk/tools/index-cached-source.html   حزمة العمل التي تُشحن فعليًا (تحتوي كل الوحدات المضافة)
android-apk/tools/prepare.js   يولّد الحزمة من app_fixed.html (مسار الحُقَن)
android-apk/tools/build.js     بناء APK موقّع (aapt2 + javac + d8 + apksigner)
android-apk/www/               نسخة الويب المضمّنة داخل APK
sync-server/                   خدمة المزامنة (Cloudflare Worker)
tools/                         الفحوص والبوابات وأدوات البناء
docs/                          توثيق المخاطر وسلامة البيانات
```

## كيف أبني

المتطلبات: Node.js 22+، JDK 17، Android SDK Build-Tools 35.

```bash
# 1) بناء الحزمة + كل الفحوص
node tools/run-all-tests.js

# 2) بناء APK موقّع (كلمة مرور المفتاح من البيئة فقط)
export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
export KEYSTORE_PASS='<كلمة مرور salesapp.jks>'
node android-apk/tools/build.js
```

الناتج: `android-apk/dist/SalesManager-<version>.apk`.

> المفتاح `android-apk/keystore/salesapp.jks` مستثنى من Git. في CI يُستعاد من السرّ
> `ANDROID_KEYSTORE_BASE64` وتُقرأ كلمة المرور من `KEYSTORE_PASS`
> (واختياريًا `KEYSTORE_ALIAS`، الافتراضي `salesapp`).

### تغيير الإصدار

عدّل `android-apk/version.json` فقط، ثم حدّث سطر الإصدار في `CHANGELOG.md` وملفات README.
`tools/check-versions.js` يفشل إذا اختلف أي مصدر.

## كيف أختبر

```bash
node tools/run-all-tests.js          # البوابة الكاملة (بناء + أمان + محاسبة + تقارير + رواتب + جسر + تسجيل دخول)
node tools/verify-build.js           # الحزمة مطابقة للمصدر + الإصدار/Manifest/SW متسقة
node tools/check-versions.js         # رقم إصدار واحد + لا كلمة مرور في المستودع + لا APK متعقَّبة
node sync-server/worker.js --check   # نحوية خادم المزامنة
```

فحوص تحتاج جهازًا/شبكة (لا تعمل تلقائيًا): `tools/device-smoke.js`, `tools/security-live.js`,
`tools/qa-interactive-simulator.js`.

## تقارير

صفحة «التقارير» تحتوي قائمة الدخل، المركز المالي، التدفق النقدي، التقرير الشهري، كشف الحساب،
المديونية، التقادم، المخزون، شجرة الحسابات، مركز الإصلاح، سجل التدقيق، و**توقّع التدفق النقدي**
(أقساط + عربون + مصروفات متكررة على 1/3/6/12 شهرًا).

## الترخيص

خاص — الاستخدام الشخصي للمالك.
