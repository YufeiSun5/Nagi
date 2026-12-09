import { contextBridge, ipcRenderer, webFrame } from 'electron'

const bridgeKey = '__nagi_dlg_' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)

contextBridge.exposeInMainWorld(bridgeKey, {
  open(kind: 'alert' | 'confirm' | 'prompt', message: string, defaultValue?: string): unknown {
    return ipcRenderer.sendSync('nagi:web-dialog', { kind, message, defaultValue })
  }
})

void webFrame.executeJavaScript(`(() => {
  const bridge = window[${JSON.stringify(bridgeKey)}];
  try { delete window[${JSON.stringify(bridgeKey)}]; } catch {}
  if (!bridge || typeof bridge.open !== 'function') return;
  const toText = (value) => value === undefined ? '' : String(value);
  window.alert = function alert(message) {
    bridge.open('alert', toText(message));
  };
  window.confirm = function confirm(message) {
    return Boolean(bridge.open('confirm', toText(message)));
  };
  window.prompt = function prompt(message, defaultValue) {
    const result = bridge.open('prompt', toText(message), defaultValue === undefined ? '' : String(defaultValue));
    return typeof result === 'string' ? result : null;
  };
})()`, false).catch(() => undefined)
