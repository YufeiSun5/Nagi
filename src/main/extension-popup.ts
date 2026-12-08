import type { BrowserWindow, WebContents } from 'electron'

export type ExtensionPopupBridgeContext = {
  popupWebContentsId: number
  targetWebContentsId: number
  slotWebContentsIds: number[]
}

/**
 * Generates an early-injected script for Chrome extension popups in Electron.
 *
 * Electron 45 implements `chrome.tabs`, `chrome.scripting`, and `chrome.permissions`,
 * but reports `active: false` and `windowId: 0` on all WebContentsView tabs — causing
 * `chrome.tabs.query({ active: true, currentWindow: true })` to return `[]` and making
 * extensions (such as Immersive Translate) believe the current page is restricted.
 *
 * This bridge wraps `chrome.tabs.query`/`get`/`create` and provides a lightweight
 * `chrome.windows` shim while preserving all native Electron tab IDs so
 * `chrome.tabs.sendMessage`, `chrome.scripting.executeScript`, and `chrome.permissions`
 * operate directly on the real mounted WebContentsView tab.
 */
export function buildExtensionPopupBridgeScript(ctx: ExtensionPopupBridgeContext): string {
  const payload = JSON.stringify(ctx)
  return `(() => {
    const cfg = ${payload};
    if (!globalThis.chrome) return;
    const slotIds = Array.isArray(cfg.slotWebContentsIds) ? cfg.slotWebContentsIds : [];
    const slotSet = new Set(slotIds);
    const targetId = cfg.targetWebContentsId;
    const popupId = cfg.popupWebContentsId;

    const matchPattern = (url, pattern) => {
      if (!pattern) return true;
      if (Array.isArray(pattern)) return pattern.some((p) => matchPattern(url, p));
      if (typeof url !== 'string' || typeof pattern !== 'string') return false;
      if (pattern === '<all_urls>' || pattern === '*://*/*') return /^https?:\\/\\//i.test(url);
      const escaped = pattern.replace(/[.+?^\${}()|[\\]\\\\]/g, '\\\\$&').replace(/\\\\\\*/g, '.*').replace(/\\*/g, '.*');
      try { return new RegExp('^' + escaped + '$', 'i').test(url); } catch { return true; }
    };

    const decorateTab = (raw) => {
      if (!raw || typeof raw !== 'object') return raw;
      const isTarget = raw.id === targetId;
      const idx = slotIds.indexOf(raw.id);
      return {
        ...raw,
        active: isTarget,
        highlighted: isTarget,
        selected: isTarget,
        windowId: 1,
        index: idx >= 0 ? idx : (raw.index ?? 0),
        status: raw.status || 'complete',
        incognito: Boolean(raw.incognito)
      };
    };

    const filterTabs = (tabs, queryInfo) => {
      const q = queryInfo && typeof queryInfo === 'object' ? queryInfo : {};
      let list = tabs
        .filter((t) => t && t.id !== popupId && (!slotSet.size || slotSet.has(t.id)))
        .map(decorateTab);
      if (q.active !== undefined) list = list.filter((t) => Boolean(t.active) === Boolean(q.active));
      if (q.highlighted !== undefined) list = list.filter((t) => Boolean(t.highlighted) === Boolean(q.highlighted));
      if (q.pinned !== undefined) list = list.filter((t) => Boolean(t.pinned) === Boolean(q.pinned));
      if (q.status !== undefined) list = list.filter((t) => t.status === q.status);
      if (q.url !== undefined) list = list.filter((t) => matchPattern(t.url, q.url));
      if (q.title !== undefined) list = list.filter((t) => matchPattern(t.title, q.title));
      if (q.index !== undefined) list = list.filter((t) => t.index === q.index);
      if (typeof q.windowId === 'number' && q.windowId !== -2 && q.windowId !== 1) list = [];
      return list;
    };

    const wrapResult = (promise, callback) => {
      if (typeof callback === 'function') {
        promise.then((res) => callback(res), () => callback([]));
        return undefined;
      }
      return promise;
    };

    const tabsApi = globalThis.chrome.tabs;
    if (tabsApi && typeof tabsApi.query === 'function') {
      const origQuery = tabsApi.query.bind(tabsApi);
      const readAllTabs = () => new Promise((resolve) => {
        try {
          let settled = false;
          const done = (res) => { if (!settled) { settled = true; resolve(Array.isArray(res) ? res : []); } };
          const maybe = origQuery({}, done);
          if (maybe && typeof maybe.then === 'function') maybe.then(done, () => done([]));
        } catch {
          resolve([]);
        }
      });

      const patchedQuery = function(queryInfo, callback) {
        if (typeof queryInfo === 'function') {
          callback = queryInfo;
          queryInfo = {};
        }
        const promise = readAllTabs().then((all) => filterTabs(all, queryInfo));
        return wrapResult(promise, callback);
      };
      try {
        Object.defineProperty(tabsApi, 'query', { value: patchedQuery, configurable: true, writable: true });
      } catch {
        tabsApi.query = patchedQuery;
      }

      if (typeof tabsApi.get === 'function') {
        const origGet = tabsApi.get.bind(tabsApi);
        const patchedGet = function(id, callback) {
          const promise = new Promise((resolve, reject) => {
            try {
              let settled = false;
              const done = (tab) => { if (!settled) { settled = true; resolve(decorateTab(tab)); } };
              const maybe = origGet(id, done);
              if (maybe && typeof maybe.then === 'function') maybe.then(done, reject);
            } catch (err) {
              reject(err);
            }
          });
          if (typeof callback === 'function') {
            promise.then((res) => callback(res), () => callback(undefined));
            return undefined;
          }
          return promise;
        };
        try {
          Object.defineProperty(tabsApi, 'get', { value: patchedGet, configurable: true, writable: true });
        } catch {
          tabsApi.get = patchedGet;
        }
      }

      if (typeof tabsApi.create !== 'function') {
        const patchedCreate = function(createProps, callback) {
          const url = createProps && typeof createProps.url === 'string' ? createProps.url : 'about:blank';
          try { window.open(url, '_blank'); } catch {}
          const fake = { id: targetId, active: true, windowId: 1, url, title: '', status: 'loading' };
          return wrapResult(Promise.resolve(fake), callback);
        };
        try {
          Object.defineProperty(tabsApi, 'create', { value: patchedCreate, configurable: true, writable: true });
        } catch {
          tabsApi.create = patchedCreate;
        }
      }

      if (!globalThis.chrome.windows) {
        const makeWindow = (tabs) => ({
          id: 1,
          focused: true,
          alwaysOnTop: false,
          incognito: false,
          state: 'normal',
          type: 'normal',
          ...(tabs ? { tabs } : {})
        });
        const getWin = (opts, callback) => {
          if (typeof opts === 'function') { callback = opts; opts = {}; }
          const populate = Boolean(opts && opts.populate);
          const promise = populate
            ? readAllTabs().then((all) => makeWindow(filterTabs(all, {})))
            : Promise.resolve(makeWindow());
          return wrapResult(promise, callback);
        };
        const windowsShim = {
          WINDOW_ID_NONE: -1,
          WINDOW_ID_CURRENT: -2,
          getCurrent: getWin,
          getLastFocused: getWin,
          get: (_id, opts, cb) => getWin(opts, cb),
          getAll: (opts, cb) => {
            if (typeof opts === 'function') { cb = opts; opts = {}; }
            const promise = getWin(opts).then((w) => [w]);
            return wrapResult(promise, cb);
          }
        };
        try {
          Object.defineProperty(globalThis.chrome, 'windows', { value: windowsShim, configurable: true, writable: true });
        } catch {
          globalThis.chrome.windows = windowsShim;
        }
      }
    }
  })();`
}

export async function attachExtensionPopupBridge(contents: WebContents, ctx: ExtensionPopupBridgeContext): Promise<void> {
  const script = buildExtensionPopupBridgeScript(ctx)
  try {
    if (!contents.getURL()) await contents.loadURL('about:blank')
    if (!contents.debugger.isAttached()) contents.debugger.attach('1.3')
    await contents.debugger.sendCommand('Page.enable')
    await contents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: script })
  } catch {
    // Non-fatal fallback: if debugger attach fails, extension popup still opens normally.
  }
}

export async function fitExtensionPopupBounds(
  popup: BrowserWindow,
  host: BrowserWindow,
  desiredRight: number,
  topY: number
): Promise<void> {
  if (popup.isDestroyed() || host.isDestroyed()) return
  try {
    const measured = await popup.webContents.executeJavaScript(`(() => {
      const body = document.body;
      const root = document.documentElement;
      if (!body || !root) return null;
      const bodyStyle = getComputedStyle(body);
      const rootStyle = getComputedStyle(root);
      const px = (v) => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? n : 0; };
      let maxRight = 0;
      let maxBottom = 0;
      for (const el of body.children) {
        if (!(el instanceof HTMLElement)) continue;
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          maxRight = Math.max(maxRight, rect.right + px(bodyStyle.paddingRight));
          maxBottom = Math.max(maxBottom, rect.bottom + px(bodyStyle.paddingBottom));
        }
      }
      const explicitW = Math.max(px(bodyStyle.width), px(rootStyle.width));
      const width = maxRight > 120 ? Math.ceil(maxRight) : Math.ceil(Math.max(explicitW, body.scrollWidth, root.scrollWidth));
      const height = Math.ceil(Math.max(maxBottom, body.scrollHeight, root.scrollHeight));
      return { width, height };
    })()`, true) as { width: number; height: number } | null
    if (!measured || popup.isDestroyed() || host.isDestroyed()) return
    const hostBounds = host.getContentBounds()
    const width = Math.max(280, Math.min(600, measured.width || 360))
    const height = Math.max(180, Math.min(720, measured.height || 480))
    const x = Math.max(hostBounds.x + 8, Math.min(desiredRight - width, hostBounds.x + hostBounds.width - width - 8))
    popup.setBounds({ x, y: topY, width, height })
  } catch {
    // Keep existing bounds if measurement fails.
  }
}
