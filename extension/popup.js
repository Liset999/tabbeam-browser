async function refresh() {
  const badge = document.getElementById('badge');
  const meta = document.getElementById('meta');
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'get_status' });
    let hint = '';
    if (resp?.connected) {
      badge.textContent = '已连接';
      badge.className = 'badge ok';
    } else if (resp?.daemonReachable === false) {
      badge.textContent = '守护进程未运行';
      badge.className = 'badge err';
      hint = '\n本机守护进程没有在监听。请在终端运行 npx -y tabbeam-browser 并保持窗口打开';
    } else {
      badge.textContent = resp?.pairingRequired ? '需要配对' : '未连接';
      badge.className = 'badge err';
    }
    meta.textContent = `地址: ${resp?.wsUrl || '读取中'}\n版本: v${chrome.runtime.getManifest().version} (仅限当前 Chrome 账号)${hint}`;
  } catch (err) {
    badge.textContent = '异常';
    badge.className = 'badge err';
    meta.textContent = String(err?.message || err);
  }
}

const reconnect = document.getElementById('reconnect');
const aiCursorToggle = document.getElementById('ai-cursor-toggle');
const aiCursorSoundToggle = document.getElementById('ai-cursor-sound-toggle');
if (aiCursorToggle || aiCursorSoundToggle) {
  chrome.storage.local.get(['aiCursorEnabled', 'aiCursorSoundEnabled']).then((res) => {
    if (aiCursorToggle) aiCursorToggle.checked = res?.aiCursorEnabled !== false;
    if (aiCursorSoundToggle) aiCursorSoundToggle.checked = Boolean(res?.aiCursorSoundEnabled);
  }).catch(() => {});
  const syncCursorPrefs = async () => {
    const enabled = Boolean(aiCursorToggle?.checked);
    const soundEnabled = Boolean(aiCursorSoundToggle?.checked);
    await chrome.storage.local.set({ aiCursorEnabled: enabled, aiCursorSoundEnabled: soundEnabled }).catch(() => {});
    await chrome.runtime.sendMessage({ type: 'set_ai_cursor', enabled, soundEnabled }).catch(() => {});
  };
  aiCursorToggle?.addEventListener('change', syncCursorPrefs);
  aiCursorSoundToggle?.addEventListener('change', syncCursorPrefs);
}
reconnect.addEventListener('click', async () => {
  reconnect.disabled = true;
  reconnect.textContent = '正在重连…';
  try {
    await chrome.runtime.sendMessage({ type: 'reconnect' });
  } catch (error) {
    document.getElementById('meta').textContent = String(error?.message || error);
  } finally {
    reconnect.disabled = false;
    reconnect.textContent = '立即重连';
    await refresh();
  }
});

async function monitor() {
  await refresh();
  setTimeout(monitor, 1000);
}

monitor();

document.getElementById('pair-file').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  const result = document.getElementById('pair-result');
  try {
    if (file.size > 2048) throw new Error('请选择 pairing-token 或 pairing.local.json 文件');
    const text = (await file.text()).trim();
    let token = text;
    let wsUrl = '';
    if (text.startsWith('{')) {
      const config = JSON.parse(text);
      token = config.token;
      wsUrl = config.wsUrl || '';
    }
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('配对文件格式不正确');
    await chrome.storage.local.set({ pairingToken: token, ...(wsUrl ? { wsUrl } : {}) });
    await chrome.runtime.sendMessage({ type: 'reconnect' });
    result.textContent = '已读取，正在验证';
  } catch (error) {
    result.textContent = error.message;
  }
  event.target.value = '';
});
