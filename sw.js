const CACHE_NAME = 'redsea-digital-v1';
const URLS_TO_CACHE = ['./', './index.html'];

self.addEventListener('install', function(event) {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      return cache.addAll(URLS_TO_CACHE);
    })
  );
});

self.addEventListener('activate', function(event) {
  event.waitUntil(
    caches.keys().then(function(cacheNames) {
      return Promise.all(
        cacheNames.filter(function(name) { return name !== CACHE_NAME; })
          .map(function(name) { return caches.delete(name); })
      );
    })
  );
  self.clients.claim();
});

// estrategia: tenta a rede primeiro (pra sempre pegar a versao mais nova),
// se falhar (sem internet), usa o que tiver salvo em cache
self.addEventListener('fetch', function(event) {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request).then(function(response) {
      if (response && response.status === 200) {
        var clone = response.clone();
        caches.open(CACHE_NAME).then(function(cache) {
          cache.put(event.request, clone);
        });
      }
      return response;
    }).catch(function() {
      return caches.match(event.request).then(function(cached) {
        return cached || caches.match('./index.html');
      });
    })
  );
});

// clicar na notificação de alarme traz o Red Sea para a frente
self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list) {
      for (var i = 0; i < list.length; i++) {
        if ('focus' in list[i]) return list[i].focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./');
    })
  );
});

// push recebido com o Red Sea fechado (ou em segundo plano): mostra a notificação do alarme.
// Se o Red Sea estiver aberto e visível, o próprio app já toca o alarme na tela, então não duplica.
self.addEventListener('push', function(event) {
  var d = {};
  try {
    var j = event.data ? event.data.json() : {};
    d = j.data || j.notification || j;
  } catch (e) {}
  var title = d.title || 'Red Sea Digital';
  var opts = {
    body: d.body || '',
    tag: d.tag || 'redsea',
    renotify: true,
    requireInteraction: d.kind !== 'antes',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    vibrate: [200, 100, 200, 100, 200]
  };
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list) {
      var visivel = list.some(function(c) { return c.visibilityState === 'visible'; });
      if (visivel) return;
      return self.registration.showNotification(title, opts);
    })
  );
});
