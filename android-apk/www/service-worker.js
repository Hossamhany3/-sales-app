/* =====================================================================
   Service Worker — إدارة المشروع
   ---------------------------------------------------------------------
   الغرض:
   - إزالة خطأ 404 الذي كان يظهر في الـconsole عند كل تشغيل.
   - تخزين الأصول الثابتة (الخطوط، QR، الأيقونات) لتعمل بلا إنترنت في المتصفح.
   - دعم إشعارات المتصفح (SHOW_NOTIFICATION) التي يرسلها التطبيق.

   ملاحظات مهمة:
   - صفحات HTML تُجلب دائماً من الشبكة أولاً (network-first) حتى لا يظهر
     إصدار قديم من التطبيق بعد تحديث الحزمة؛ الكاش يُستخدم فقط عند انقطاع الشبكة.
   - لا نستدعي skipWaiting ولا clients.claim حتى لا تُعاد الصفحة تلقائياً
     أثناء الاستخدام؛ التطبيق يعرض تنبيهاً بالتحديث بدلاً من ذلك.
   - اسم الكاش يحمل رقم الإصدار، والتفعيل يحذف كاشات الإصدارات الأقدم.
   ===================================================================== */
'use strict';

var SW_VERSION = '1.33.40';
var CACHE_PREFIX = 'salesapp-static-';
var CACHE_NAME = CACHE_PREFIX + SW_VERSION;

var STATIC_ASSETS = [
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './fonts/cairo.css',
  './vendor/html5-qrcode.min.js'
];

var INDEX_KEY = './index.html';

self.addEventListener('install', function (event) {
  event.waitUntil((async function () {
    var cache = await caches.open(CACHE_NAME);
    await Promise.all(STATIC_ASSETS.map(function (url) {
      return cache.add(new Request(url, { cache: 'reload' })).catch(function () { });
    }));
  })());
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    var keys = await caches.keys();
    await Promise.all(keys.map(function (key) {
      if (key.indexOf(CACHE_PREFIX) === 0 && key !== CACHE_NAME) return caches.delete(key);
      return Promise.resolve(false);
    }));
  })());
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (!request || request.method !== 'GET') return;

  var url;
  try { url = new URL(request.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;

  // الصفحات: الشبكة أولاً ثم الكاش (وضع عدم الاتصال)
  if (request.mode === 'navigate') {
    event.respondWith((async function () {
      try {
        var fresh = await fetch(request);
        if (fresh && fresh.ok) {
          var idxCache = await caches.open(CACHE_NAME);
          idxCache.put(INDEX_KEY, fresh.clone()).catch(function () { });
        }
        return fresh;
      } catch (err) {
        var cached = (await caches.match(INDEX_KEY)) || (await caches.match(request));
        if (cached) return cached;
        throw err;
      }
    })());
    return;
  }

  // الأصول الثابتة: الكاش أولاً ثم الشبكة
  // جسر التطبيق: الشبكة أولاً حتى لا يبقى bridge.js قديمًا في الكاش.
  if (url.pathname === '/bridge.js' || url.pathname.slice(-10) === '/bridge.js') {
    event.respondWith((async function () {
      try {
        var fresh = await fetch(request);
        if (fresh && fresh.ok) {
          var bridgeCache = await caches.open(CACHE_NAME);
          bridgeCache.put(request, fresh.clone()).catch(function () { });
        }
        return fresh;
      } catch (err) {
        var hit = await caches.match(request);
        if (hit) return hit;
        throw err;
      }
    })());
    return;
  }

  event.respondWith((async function () {
    var cached = await caches.match(request);
    if (cached) return cached;
    var response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      var cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone()).catch(function () { });
    }
    return response;
  })());
});

self.addEventListener('message', function (event) {
  var data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type === 'SHOW_NOTIFICATION' && self.registration && self.registration.showNotification) {
    var title = data.title || 'إدارة المشروع';
    var options = data.options || {};
    try {
      self.registration.showNotification(title, options);
    } catch (e) {
      self.registration.showNotification(title, { body: options && options.body ? options.body : '', tag: options && options.tag ? options.tag : 'default' });
    }
  }
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  event.waitUntil((async function () {
    var all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (var i = 0; i < all.length; i++) {
      if ('focus' in all[i]) return all[i].focus();
    }
    if (clients.openWindow) return clients.openWindow(INDEX_KEY);
    return null;
  })());
});
