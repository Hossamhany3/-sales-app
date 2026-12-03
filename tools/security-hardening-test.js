/*
 * Static security-hardening gate.
 * يتحقق أن رموز المزامنة/Drive تُخزَّن مشفّرة، وأن حدود محاولات الدخول
 * مطبَّقة، وأن إقلاع المزامنة ينتظر جهوزية الخزنة. لا شبكة ولا جهاز.
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  [' + detail + ']' : ''));
}

const secureStore = read('android-apk/src/com/salesapp/manager/SecureStore.java');
const mainActivity = read('android-apk/src/com/salesapp/manager/MainActivity.java');
const syncManager = read('android-apk/src/com/salesapp/manager/SyncManager.java');
const bridge = read('android-apk/www/bridge.js');
const prepare = read('android-apk/tools/prepare.js');
const bundle = read('android-apk/www/index.html');

/* ------- native encrypted store ------- */
check('SecureStore uses AndroidKeyStore AES-GCM',
  secureStore.indexOf('AndroidKeyStore') !== -1
  && secureStore.indexOf('AES/GCM/NoPadding') !== -1
  && secureStore.indexOf('KeyGenParameterSpec') !== -1
  && secureStore.indexOf('setUserAuthenticationRequired(false)') !== -1);
check('SecureStore persists ciphertext synchronously',
  secureStore.indexOf('enc_v1:') !== -1
  && secureStore.indexOf('.commit()') !== -1
  && secureStore.indexOf('getString(prefKey(name), null)') !== -1);
check('SecureStore never writes plaintext to prefs',
  secureStore.indexOf('putString(prefKey(name), value)') === -1);

/* ------- Java bridge wiring ------- */
['secretReady', 'secretGet', 'secretSet', 'secretRemove'].forEach((name) => {
  check('NativeBridge exposes ' + name,
    mainActivity.indexOf('public String ' + name) !== -1
    || mainActivity.indexOf('public boolean ' + name) !== -1);
});
check('native bridge methods are @JavascriptInterface',
  /@JavascriptInterface\s+public\s+String\s+secretGet/.test(mainActivity)
  && /@JavascriptInterface\s+public\s+boolean\s+secretSet/.test(mainActivity));

/* ------- native sync reads secure token + migrates ------- */
check('SyncManager reads token from SecureStore',
  syncManager.indexOf('SecureStore.get(ctx, "syncToken")') !== -1);
check('SyncManager migrates legacy plaintext token',
  syncManager.indexOf('SecureStore.set(ctx, "syncToken", legacyToken)') !== -1
  && syncManager.indexOf('db.remove("syncToken")') !== -1);

/* ------- web/native token vault ------- */
check('bridge installs token vault before app code',
  bridge.indexOf('function installTokenVault()') !== -1
  && bridge.indexOf('if (A) installDbStorageShim();') !== -1
  && bridge.indexOf('if (A) installDbStorageShim();') < bridge.indexOf('installTokenVault();')
  && bridge.indexOf('installTokenVault();') < bridge.indexOf('if (!A) return;'));
check('token vault covers syncToken and driveToken',
  /syncToken:\s*1/.test(bridge) && /driveToken:\s*1/.test(bridge));
check('web fallback encrypts with AES-GCM in IndexedDB',
  bridge.indexOf('crypto.subtle.generateKey') !== -1
  && bridge.indexOf("name: 'AES-GCM'") !== -1
  && bridge.indexOf('salesapp_secure_v1') !== -1
  && bridge.indexOf("idbPut('keys', 'aes', key)") !== -1);
check('vault exposes readiness promise',
  bridge.indexOf('window.__secureTokenReady = ready;') !== -1
  && bridge.indexOf('window.__secureToken = {') !== -1);
check('vault strips legacy plaintext after secure persist',
  bridge.indexOf('return idbPut(\'tokens\', k, rec);') !== -1
  && bridge.indexOf('rawErase(k)') !== -1);
check('owner PIN lockout is persistent (5/15m)',
  prepare.indexOf('esOwnerAttempts') !== -1
  && prepare.indexOf('esOwnerLockUntil') !== -1
  && prepare.indexOf('15 * 60 * 1000') !== -1);
check('employee PIN lockout is persistent (5/15m)',
  bridge.indexOf("'empPinAttempts:'") !== -1
  && bridge.indexOf("'empPinLockUntil:'") !== -1
  && bridge.indexOf('PIN_MAX_ATTEMPTS = 5') !== -1);

/* ------- generated bundle boot sequencing ------- */
check('bundle waits for secure token before sync boot',
  bundle.indexOf('window.__syncTokenHydrated') !== -1
  && bundle.indexOf('var __tokenReady = window.__secureTokenReady;') !== -1);
check('bundle hydrates Drive token when vault becomes ready',
  bundle.indexOf('__driveFresh') !== -1
  && bundle.indexOf('updateDriveUI(); } catch (e) { }') !== -1);
// التوقع الصحيح: القراءة النصية القديمة غائبة، والقراءة تمرّ بالخزنة السرّية.
check('bundle no longer ships a plaintext Drive token read only',
  bundle.indexOf("let driveToken = localStorage.getItem('driveToken') || null;") === -1
  && bundle.indexOf("let driveToken = window.__secureStoreGet('driveToken', null) || null;") !== -1);

console.log('\n' + pass + '/' + (pass + fail) + ' security-hardening checks passed');
process.exit(fail ? 1 : 0);
