/** Chrome debugger/CDP boundary for MV3 service worker. State is injected by background. */
export const DEBUGGER_MODULE_VERSION = 2;
export function createDebuggerApi({ chromeApi, attachedDebuggers, attachInFlight, detachInFlight, dialogHandlers }) {
  const withTimeout = (promise, ms, message) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    Promise.resolve(promise).then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
  async function attachDebugger(tabId, timeoutMs = 10000) {
    if (attachedDebuggers.has(tabId)) return;
    const pendingDetach = detachInFlight.get(tabId); if (pendingDetach) await pendingDetach.catch(() => {});
    if (attachedDebuggers.has(tabId)) return;
    let pending = attachInFlight.get(tabId);
    if (!pending) {
      pending = withTimeout(chromeApi.debugger.attach({ tabId }, '1.3'), timeoutMs, `Debugger attach timed out on tab ${tabId}`).then(() => attachedDebuggers.add(tabId)).finally(() => { if (attachInFlight.get(tabId) === pending) attachInFlight.delete(tabId); });
      attachInFlight.set(tabId, pending);
    }
    return pending;
  }
  async function detachDebugger(tabId) {
    dialogHandlers.delete(tabId);
    const pendingAttach = attachInFlight.get(tabId); if (pendingAttach) await pendingAttach.catch(() => {});
    if (!attachedDebuggers.has(tabId) && !detachInFlight.has(tabId)) return false;
    let pending = detachInFlight.get(tabId);
    if (!pending) {
      pending = withTimeout(chromeApi.debugger.detach({ tabId }), 3000, 'Debugger detach timed out').catch(() => {}).finally(() => { if (detachInFlight.get(tabId) === pending) detachInFlight.delete(tabId); attachedDebuggers.delete(tabId); });
      detachInFlight.set(tabId, pending);
    }
    await pending; return true;
  }
  async function cdpSend(tabId, method, params = {}, timeoutMs = 15000) { await attachDebugger(tabId, Math.min(timeoutMs, 10000)); return withTimeout(chromeApi.debugger.sendCommand({ tabId }, method, params), timeoutMs, `CDP ${method} timed out after ${timeoutMs}ms`); }
  return { attachDebugger, ensureDebugger: attachDebugger, detachDebugger, cdpSend };
}
