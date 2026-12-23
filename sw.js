/* 每日学习 Service Worker —— 手写缓存策略（不用 vite-plugin-pwa 自动生成）
 * 三处同步铁律：新增页面/资源时同步改 ① src/routes.tsx ② 本文件 PRECACHE 并升 CACHE 版本 ③ tools/verify.py 清单
 * 版本 v4：GitHub Pages 子路径 /daily-learn/ 部署 —— 全部路径相对化 + HashRouter 导航回退
 * 版本 v3：V1 多课程/搜索/管理端导入，新增三路由预缓存
 * 版本 v2：修离线深层路由回退、install 预缓存构建产物、App Shell network-first、message 更新通道
 */
const CACHE = 'daily-learn-v4';
const PRECACHE = [
  './',
  './index.html',
  './offline.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];
const STATIC_LIMIT = 60; // 图片/静态缓存条目上限，防止无限膨胀

// SW 与页面通信：通知新版本、接受 skipWaiting 指令
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function notifyClients(type, payload) {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const c of clients) c.postMessage({ type, ...payload });
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(PRECACHE);
    // 动态预缓存 Vite 构建产物（带 hash 的 ./assets/*.js|css），保证首次安装后立即离线可用
    try {
      const html = await (await fetch('./index.html')).text();
      const assets = [...html.matchAll(/(?:src|href)="(\.?\/?assets\/[^"]+)"/g)].map((m) => m[1]);
      if (assets.length) await cache.addAll(assets);
    } catch (e) {
      // 预缓存 assets 失败不阻断安装，运行时仍会缓存
    }
    // 若已有旧版本在控制页面，说明这是更新，通知页面提示刷新
    const clients = await self.clients.matchAll({ type: 'window' });
    if (clients.length) await notifyClients('NEW_VERSION', { cache: CACHE });
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('daily-learn-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
    await notifyClients('ACTIVATED', { cache: CACHE });
  })());
});

async function trimCache(cache) {
  const keys = await cache.keys();
  if (keys.length > STATIC_LIMIT) {
    await cache.delete(keys[0]);
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1) 图片：cache-first + 限容量
  if (req.destination === 'image') {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) { await cache.put(req, res.clone()); await trimCache(cache); }
        return res;
      }).catch(() => caches.match('./icons/icon-192.png'))
    );
    return;
  }

  // 2) 课程/题库 JSON：stale-while-revalidate
  if (url.pathname.endsWith('/content/') || url.pathname.endsWith('.json')) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        const net = fetch(req).then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        }).catch(() => hit);
        return hit || net;
      })
    );
    return;
  }

  // 3) API：network-first，失败回缓存（业务数据同时写 IndexedDB，由页面负责）
  if (url.pathname.includes('/api/')) {
    event.respondWith(
      fetch(req).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(req, copy));
        return res;
      }).catch(() => caches.match(req).then((hit) => hit || new Response('{"offline":true}', { status: 200, headers: { 'Content-Type': 'application/json' } })))
    );
    return;
  }

  // 4) SPA 导航请求：network-first，统一缓存到 ./index.html；离线回退到缓存的 App Shell
  //    HashRouter 下路由都在 # 之后，服务器永远只请求 /daily-learn/，不会出现深层路由 404
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
        }
        return res;
      }).catch(async () => {
        const cache = await caches.open(CACHE);
        return (await cache.match('./index.html')) || (await cache.match('./offline.html'));
      })
    );
    return;
  }

  // 5) 静态资源（script/style/font）：cache-first + 运行时补缓存
  if (req.destination === 'script' || req.destination === 'style' || req.destination === 'font') {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) await cache.put(req, res.clone());
        return res;
      })
    );
    return;
  }

  // 6) 其余：network-first 回缓存
  event.respondWith(fetch(req).catch(() => caches.match(req)));
});
