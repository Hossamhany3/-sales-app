# Sales Manager - Change Log

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.33.40] - 2026-12-07

### Added
- تقرير «توقّع التدفق النقدي»: أقساط + عربون + مصروفات متكررة على مدى 1/3/6/12 شهرًا مع رصيد تراكمي.
- `tools/check-versions.js`: بوابة تفرض رقم إصدار واحد بين `version.json` و`CHANGELOG` وملفات README واسم ملف APK.

### Changed
- توحيد الإصدار: `version.json` (1.33.40 / 196) هو المرجع الوحيد، وREADME-APK وREADME-AR صارا يذكران نفس الرقم ونفس اسم ملف APK.
- كلمة مرور keystore لم تعد مكتوبة في الكود أو التوثيق: `android-apk/tools/build.js` يقرأ `KEYSTORE_PASS` (و`KEYSTORE_ALIAS`) من البيئة فقط.
- استبدال الإجراء الخارجي `stychn/xyz@master` في CI بمجموعة `concurrency` الرسمية، وإضافة مهمة فحوص قبل البناء.
- حذف نسخ APK القديمة من تتبّع Git ومنع إعادة إضافتها.

### Documentation
- إضافة `README.md` قصير في الجذر يشرح البنية وخطوات البناء والاختبار.

## [1.33.20] - 2026-12-04

### Changed
- Simplified the Settings screen by removing unused sections and keeping only daily workflow essentials.
- Kept: daily auto summary, categories/recurring expenses, appearance, cloud sync, backup, recycle bin, period lock, fiscal close, and about.
- Removed: settings search/collapse, security, employee session, opening capital, browser notifications, diagnostics, license, multiple backups, backup health, branches, employee/module permissions, danger-zone reset, clear cache, and message templates.
- Updated the About screen version label to `v1.33.20`.

### Fixed
- Guarded settings initialization against elements removed with the deleted sections.

## [1.33.19] - 2026-12-03

### Added
- Cloudflare Workers sync server integration (R9, R13)
- Advanced financial reporting with General Ledger support
- Installment/coupon print preview in Android WebView
- Arabic font (Cairo) embedded locally for offline use

### Changed
- Updated AndroidManifest.xml to version 1.33.19 (versionCode: 175)
- Migrated sync default URL to preview environment
- Improved bridge.js for better print/notification handling
- Enhanced storage bar and quota diagnostics

### Fixed
- Fixed barcode scanner camera permission flow
- Fixed storage size calculation edge case
- Fixed toast dismissal timing on fast interactions
- Fixed Arabic locale number formatting in reports

### Known Issues
- Sync server requires HTTPS for production use
- Offline mode limited to cached assets only
- Print functionality requires Android WebView compatibility

---

## [1.33.18] - YYYY-MM-DD

_(Previous version - details pending)_

---

## Future Roadmap

- **General Ledger (GL) full implementation** - Phase 2 integration
- **Automated backup verification** - SHA-256 checksum validation
- **Cross-device synchronization** - Enhanced Cloudflare D1 sync
- **Advanced permission system** - Role-based access control
- **PDF export for all reports** - Including financial statements

---

*This project follows Semantic Versioning. Breaking changes will be major version increments (1.x.x → 2.x.x).*
