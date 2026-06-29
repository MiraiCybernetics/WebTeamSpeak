const $ = (selector) => document.querySelector(selector);

const el = {
  authView: $('#authView'),
  appView: $('#appView'),
  loginForm: $('#loginForm'),
  registerForm: $('#registerForm'),
  accountMeta: $('#accountMeta'),
  wsStatus: $('#wsStatus'),
  tsStatus: $('#tsStatus'),
  serverTitle: $('#serverTitle'),
  serverSubtitle: $('#serverSubtitle'),
  serverSelect: $('#serverSelect'),
  serverList: $('#serverList'),
  connectForm: $('#connectForm'),
  colocatedNotice: $('#colocatedNotice'),
  hostPortFields: $('#hostPortFields'),
  disconnectButton: $('#disconnectButton'),
  saveServerButton: $('#saveServerButton'),
  channelTree: $('#channelTree'),
  channelCount: $('#channelCount'),
  clientList: $('#clientList'),
  clientCount: $('#clientCount'),
  currentChannel: $('#currentChannel'),
  messages: $('#messages'),
  messageForm: $('#messageForm'),
  messageInput: $('#messageInput'),
  toast: $('#toast'),
  identityMeta: $('#identityMeta'),
  identityBox: $('#identityBox'),
  generateIdentityButton: $('#generateIdentityButton'),
  exportIdentityButton: $('#exportIdentityButton'),
  importIdentityButton: $('#importIdentityButton'),
  micButton: $('#micButton'),
  deafenButton: $('#deafenButton'),
  voiceWarning: $('#voiceWarning'),
  voiceMeterBar: $('#voiceMeterBar'),
  adminPanel: $('#adminPanel'),
  loadUsersButton: $('#loadUsersButton'),
  adminUsers: $('#adminUsers'),
  refreshButton: $('#refreshButton'),
  logoutButton: $('#logoutButton'),
};

let me = null;
let servers = [];
let appConfig = { colocated: { enabled: false } };
let ws = null;
let tsState = { status: 'disconnected', channels: [], clients: [], messages: [] };
let speakingUntil = new Map();

let audioContext = null;
let encoder = null;
let decoder = null;
let mediaStream = null;
let mediaSource = null;
let mediaProcessor = null;
let micActive = false;
let deafened = false;
let encodeTimestamp = 0;
let decodeTimestamp = 0;
let playbackTime = 0;

function showToast(message) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => { el.toast.hidden = true; }, 4500);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  return payload;
}

function formData(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'string') data[key] = value.trim();
  }
  return data;
}

function setPill(element, text, kind) {
  element.textContent = text;
  element.classList.remove('good', 'warn', 'danger');
  element.classList.add(kind);
}

async function loadAppConfig() {
  appConfig = await api('/api/app/config');
}

function colocatedConfig() {
  return appConfig.colocated || { enabled: false };
}

function applyColocatedConfig() {
  const cfg = colocatedConfig();
  const hostInput = el.connectForm.elements.host;
  const portInput = el.connectForm.elements.port;

  if (!cfg.enabled) {
    el.colocatedNotice.hidden = true;
    el.hostPortFields.hidden = false;
    hostInput.disabled = false;
    portInput.disabled = false;
    return;
  }

  const host = cfg.host || '127.0.0.1';
  const port = Number(cfg.port || 9987);
  if (!hostInput.value || cfg.forceHost) hostInput.value = host;
  if (!portInput.value || cfg.forceHost) portInput.value = port;

  hostInput.disabled = Boolean(cfg.forceHost);
  portInput.disabled = Boolean(cfg.forceHost);
  el.hostPortFields.hidden = Boolean(cfg.hideHostField);
  el.colocatedNotice.hidden = false;
  el.colocatedNotice.innerHTML = cfg.forceHost
    ? `同机部署优化已启用：服务器地址已由管理员锁定为 <strong>${host}:${port}</strong>。`
    : `同机部署优化已启用：默认连接 <strong>${host}:${port}</strong>，可手动修改。`;
}

function applyForcedConnection(data) {
  const cfg = colocatedConfig();
  if (!cfg.enabled) return data;

  data.host ||= cfg.host || '127.0.0.1';
  data.port = Number(data.port || cfg.port || 9987);
  if (cfg.forceHost) {
    data.host = cfg.host || '127.0.0.1';
    data.port = Number(cfg.port || 9987);
  }
  return data;
}

function showAuth() {
  el.authView.hidden = false;
  el.appView.hidden = true;
}

async function showApp(user) {
  me = user;
  el.authView.hidden = true;
  el.appView.hidden = false;
  renderAccount();
  applyColocatedConfig();
  await Promise.all([loadServers(), loadTeamSpeakState()]);
  openSocket();
  await checkVoiceSupport();
}

function renderAccount() {
  el.accountMeta.textContent = `${me.displayName} / ${me.username} / ${me.role}`;
  el.identityMeta.textContent = me.hasIdentity ? `身份 UID：${me.identityUid || '已生成'}` : '尚未生成 TeamSpeak 身份，连接时会自动生成。';
  el.adminPanel.hidden = me.role !== 'admin';
}

function openSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${scheme}://${location.host}/ws`);

  ws.addEventListener('open', () => setPill(el.wsStatus, '实时在线', 'good'));
  ws.addEventListener('close', () => {
    setPill(el.wsStatus, '离线', 'danger');
    if (me) setTimeout(openSocket, 1500);
  });
  ws.addEventListener('message', (event) => handleWsMessage(event.data));
}

function sendWs(type, payload = {}) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    showToast('实时连接尚未就绪');
    return false;
  }
  ws.send(JSON.stringify({ type, payload }));
  return true;
}

function handleWsMessage(raw) {
  const { type, payload } = JSON.parse(raw);
  if (type === 'auth.user') return;
  if (type === 'ts.state') {
    tsState = payload || tsState;
    renderTeamSpeak();
    return;
  }
  if (type === 'chat.message') {
    tsState.messages = [...(tsState.messages || []), payload].slice(-300);
    renderMessages();
    return;
  }
  if (type === 'voice.frame') {
    markSpeaking(payload.clientId);
    if (!deafened) decodeVoice(payload).catch((error) => showToast(`语音播放失败：${error.message}`));
    return;
  }
  if (type === 'ts.disconnected') {
    tsState = { status: 'disconnected', channels: [], clients: [], messages: [] };
    renderTeamSpeak();
    return;
  }
  if (type === 'error') showToast(payload.message || '操作失败');
}

async function loadServers() {
  const payload = await api('/api/servers');
  servers = payload.servers || [];
  renderServers();
}

async function loadTeamSpeakState() {
  const payload = await api('/api/ts/state');
  tsState = payload.state;
  renderTeamSpeak();
}

function renderServers() {
  el.serverSelect.replaceChildren(new Option('手动输入', ''));
  for (const server of servers) el.serverSelect.append(new Option(`${server.name} (${server.host}:${server.port})`, server.id));

  el.serverList.replaceChildren();
  if (!servers.length) {
    el.serverList.textContent = '暂无保存的服务器';
    return;
  }

  for (const server of servers) {
    const row = document.createElement('div');
    row.className = 'server-card';
    const text = document.createElement('div');
    text.className = 'server-name';
    text.textContent = `${server.name} · ${server.host}:${server.port}`;
    const actions = document.createElement('div');
    actions.className = 'button-row';
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'ghost';
    use.textContent = '使用';
    use.addEventListener('click', () => fillServer(server));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ghost';
    del.textContent = '删';
    del.addEventListener('click', async () => {
      await api(`/api/servers/${server.id}`, { method: 'DELETE' });
      await loadServers();
    });
    actions.append(use, del);
    row.append(text, actions);
    el.serverList.append(row);
  }
}

function fillServer(server) {
  const cfg = colocatedConfig();
  if (cfg.enabled && cfg.forceHost) {
    el.connectForm.elements.host.value = cfg.host || '127.0.0.1';
    el.connectForm.elements.port.value = Number(cfg.port || 9987);
  } else {
    el.connectForm.elements.host.value = server.host;
    el.connectForm.elements.port.value = server.port;
  }
  el.connectForm.elements.nickname.value = server.nickname || me.displayName || me.username;
  el.connectForm.elements.defaultChannel.value = server.defaultChannel || '';
  el.serverSelect.value = server.id;
  applyColocatedConfig();
}

function renderTeamSpeak() {
  const connected = tsState.status === 'connected';
  const connecting = tsState.status === 'connecting';
  setPill(el.tsStatus, connected ? '已连接' : connecting ? '连接中' : '未连接', connected ? 'good' : connecting ? 'warn' : 'danger');
  el.serverTitle.textContent = connected || connecting ? `${tsState.host}:${tsState.port}` : '未连接';
  const colocatedLabel = tsState.colocated ? ` · 同机优化${tsState.colocatedForced ? '已锁定' : ''}` : '';
  el.serverSubtitle.textContent = connected ? `昵称：${tsState.nickname} · Client ID：${tsState.selfClientId || '-'}${colocatedLabel}` : '连接服务器后可进入频道、文字聊天和语音通话。';
  renderChannels();
  renderClients();
  renderMessages();
}

function currentChannel() {
  const id = String(tsState.currentChannelId || '');
  return (tsState.channels || []).find((channel) => String(channel.id) === id) || null;
}

function renderChannels() {
  const channels = tsState.channels || [];
  el.channelCount.textContent = String(channels.length);
  el.channelTree.replaceChildren();
  if (!channels.length) {
    el.channelTree.textContent = '暂无频道';
    return;
  }

  const byParent = new Map();
  for (const channel of channels) {
    const parent = String(channel.parentId || '0');
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(channel);
  }

  const visited = new Set();
  const appendBranch = (parentId, depth) => {
    const list = (byParent.get(String(parentId)) || []).sort((a, b) => a.name.localeCompare(b.name));
    for (const channel of list) {
      visited.add(String(channel.id));
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'channel-row';
      row.classList.toggle('active', String(channel.id) === String(tsState.currentChannelId || ''));
      row.style.paddingLeft = `${0.65 + depth * 1}rem`;
      const icon = document.createElement('span');
      icon.textContent = '#';
      const name = document.createElement('span');
      name.className = 'channel-name';
      name.textContent = channel.name;
      row.append(icon, name);
      row.addEventListener('click', () => joinChannel(channel));
      el.channelTree.append(row);
      appendBranch(channel.id, depth + 1);
    }
  };

  appendBranch('0', 0);
  for (const channel of channels) {
    if (!visited.has(String(channel.id))) appendBranch(channel.parentId, 0);
  }

  const channel = currentChannel();
  el.currentChannel.textContent = channel ? channel.name : '未进入频道';
}

function renderClients() {
  const clients = tsState.clients || [];
  el.clientCount.textContent = String(clients.length);
  el.clientList.replaceChildren();
  if (!clients.length) {
    el.clientList.textContent = '暂无用户';
    return;
  }

  const now = Date.now();
  for (const client of clients.slice().sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || a.nickname.localeCompare(b.nickname))) {
    const row = document.createElement('div');
    row.className = 'client-row';
    if ((speakingUntil.get(Number(client.id)) || 0) > now) row.classList.add('speaking');
    const name = document.createElement('span');
    name.className = 'client-name';
    name.textContent = `${client.isSelf ? '你 · ' : ''}${client.nickname}`;
    const channel = document.createElement('span');
    channel.className = 'muted';
    channel.textContent = `#${client.channelId}`;
    row.append(name, channel);
    el.clientList.append(row);
  }
}

function renderMessages() {
  const shouldStick = el.messages.scrollTop + el.messages.clientHeight >= el.messages.scrollHeight - 32;
  el.messages.replaceChildren();

  for (const message of tsState.messages || []) {
    const item = document.createElement('article');
    item.className = `message ${message.kind === 'system' ? 'system' : ''} ${message.direction === 'outgoing' ? 'outgoing' : ''}`;
    if (message.kind === 'system') {
      item.textContent = message.text;
    } else {
      const meta = document.createElement('div');
      meta.className = 'message-meta';
      const sender = document.createElement('strong');
      sender.textContent = message.fromName || 'unknown';
      const time = document.createElement('span');
      time.textContent = message.at ? new Date(message.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      const text = document.createElement('div');
      text.className = 'message-text';
      text.textContent = message.text || '';
      meta.append(sender, time);
      item.append(meta, text);
    }
    el.messages.append(item);
  }

  if (shouldStick) el.messages.scrollTop = el.messages.scrollHeight;
}

async function joinChannel(channel) {
  const password = window.prompt(`进入频道「${channel.name}」的密码（如无密码留空）`, '');
  if (password === null) return;
  sendWs('ts.join', { channelId: channel.id, password });
}

async function checkVoiceSupport() {
  const available = Boolean(window.AudioEncoder && window.AudioDecoder && window.AudioData && navigator.mediaDevices?.getUserMedia);
  if (!available) {
    el.voiceWarning.hidden = false;
    el.voiceWarning.textContent = '当前浏览器缺少 WebCodecs 或麦克风 API，语音功能不可用。建议使用最新版 Chrome / Edge，并通过 HTTPS 或 localhost 访问。';
    el.micButton.disabled = true;
    return false;
  }
  if (AudioEncoder.isConfigSupported) {
    try {
      const support = await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 32000 });
      if (!support.supported) throw new Error('Opus encoder unsupported');
    } catch {
      el.voiceWarning.hidden = false;
      el.voiceWarning.textContent = '当前浏览器不支持 WebCodecs Opus 编码，无法发送语音。';
      el.micButton.disabled = true;
      return false;
    }
  }
  el.voiceWarning.hidden = true;
  return true;
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function ensureAudioContext() {
  if (!audioContext || audioContext.state === 'closed') {
    audioContext = new AudioContext({ sampleRate: 48000 });
  }
  if (audioContext.state === 'suspended') await audioContext.resume();
  return audioContext;
}

async function startMic() {
  if (micActive) return stopMic();
  if (tsState.status !== 'connected') return showToast('请先连接 TeamSpeak 服务器');
  if (!(await checkVoiceSupport())) return;

  const context = await ensureAudioContext();
  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });

  encoder = new AudioEncoder({
    output: (chunk) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      sendWs('voice.frame', { codec: 4, data: bytesToBase64(bytes) });
    },
    error: (error) => showToast(`语音编码失败：${error.message}`),
  });
  encoder.configure({ codec: 'opus', sampleRate: context.sampleRate, numberOfChannels: 1, bitrate: 32000 });

  encodeTimestamp = 0;
  mediaSource = context.createMediaStreamSource(mediaStream);
  mediaProcessor = context.createScriptProcessor(1024, 1, 1);
  mediaProcessor.onaudioprocess = (event) => {
    if (!micActive || !encoder) return;
    const input = event.inputBuffer.getChannelData(0);
    const output = event.outputBuffer.getChannelData(0);
    output.fill(0);

    let peak = 0;
    const frame = new Float32Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const sample = input[i];
      frame[i] = sample;
      peak = Math.max(peak, Math.abs(sample));
    }
    el.voiceMeterBar.style.transform = `scaleX(${Math.min(1, peak * 4)})`;

    const audioData = new AudioData({
      format: 'f32',
      sampleRate: context.sampleRate,
      numberOfFrames: frame.length,
      numberOfChannels: 1,
      timestamp: encodeTimestamp,
      data: frame,
    });
    encodeTimestamp += Math.round((frame.length / context.sampleRate) * 1_000_000);
    encoder.encode(audioData);
    audioData.close();
  };

  mediaSource.connect(mediaProcessor);
  mediaProcessor.connect(context.destination);
  micActive = true;
  el.micButton.textContent = '关闭麦克风';
}

async function stopMic() {
  micActive = false;
  el.micButton.textContent = '开启麦克风';
  el.voiceMeterBar.style.transform = 'scaleX(0)';
  mediaProcessor?.disconnect();
  mediaSource?.disconnect();
  mediaStream?.getTracks().forEach((track) => track.stop());
  mediaProcessor = null;
  mediaSource = null;
  mediaStream = null;
  if (encoder) {
    await encoder.flush().catch(() => {});
    encoder.close();
    encoder = null;
  }
}

async function ensureDecoder() {
  const context = await ensureAudioContext();
  if (!decoder || decoder.state === 'closed') {
    decoder = new AudioDecoder({
      output: (audioData) => playAudio(audioData, context),
      error: (error) => showToast(`语音解码失败：${error.message}`),
    });
    decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
  }
  return decoder;
}

async function decodeVoice(payload) {
  const activeDecoder = await ensureDecoder();
  const bytes = base64ToBytes(payload.data);
  const chunk = new EncodedAudioChunk({ type: 'key', timestamp: decodeTimestamp, data: bytes });
  decodeTimestamp += 20_000;
  activeDecoder.decode(chunk);
}

function playAudio(audioData, context) {
  const channels = Math.min(audioData.numberOfChannels || 1, 2);
  const buffer = context.createBuffer(channels, audioData.numberOfFrames, audioData.sampleRate);
  for (let channel = 0; channel < channels; channel += 1) {
    const data = new Float32Array(audioData.numberOfFrames);
    try {
      audioData.copyTo(data, { planeIndex: channel, format: 'f32-planar' });
    } catch {
      audioData.copyTo(data, { planeIndex: channel });
    }
    buffer.copyToChannel(data, channel);
  }
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  playbackTime = Math.max(playbackTime, context.currentTime + 0.025);
  source.start(playbackTime);
  playbackTime += buffer.duration;
  audioData.close();
}

function markSpeaking(clientId) {
  speakingUntil.set(Number(clientId), Date.now() + 650);
  renderClients();
  clearTimeout(markSpeaking.timer);
  markSpeaking.timer = setTimeout(renderClients, 700);
}

function bindEvents() {
  document.querySelectorAll('[data-auth-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      document.querySelectorAll('[data-auth-tab]').forEach((item) => item.classList.toggle('active', item === button));
      el.loginForm.hidden = button.dataset.authTab !== 'login';
      el.registerForm.hidden = button.dataset.authTab !== 'register';
    });
  });

  el.loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const { user } = await api('/api/auth/login', { method: 'POST', body: JSON.stringify(formData(el.loginForm)) });
      await showApp(user);
    } catch (error) { showToast(error.message); }
  });

  el.registerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const input = formData(el.registerForm);
      await api('/api/auth/register', { method: 'POST', body: JSON.stringify(input) });
      const { user } = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: input.username, password: input.password }) });
      await showApp(user);
    } catch (error) { showToast(error.message); }
  });

  el.logoutButton.addEventListener('click', async () => {
    await stopMic();
    me = null;
    ws?.close();
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    showAuth();
  });

  el.serverSelect.addEventListener('change', () => {
    const server = servers.find((item) => item.id === el.serverSelect.value);
    if (server) fillServer(server);
  });

  el.connectForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = applyForcedConnection(formData(el.connectForm));
    data.port = Number(data.port || 9987);
    sendWs('ts.connect', data);
  });

  el.disconnectButton.addEventListener('click', async () => {
    await stopMic();
    sendWs('ts.disconnect');
  });

  el.refreshButton.addEventListener('click', () => sendWs('ts.refresh'));

  el.messageForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const message = el.messageInput.value.trim();
    if (!message) return;
    sendWs('ts.text', { message, targetMode: 2 });
    el.messageInput.value = '';
  });

  el.saveServerButton.addEventListener('click', async () => {
    const data = applyForcedConnection(formData(el.connectForm));
    const cfg = colocatedConfig();
    data.name = window.prompt('服务器配置名称', cfg.enabled ? cfg.defaultServerName || data.host : data.host || 'TeamSpeak Server');
    if (!data.name) return;
    data.port = Number(data.port || 9987);
    try {
      await api('/api/servers', { method: 'POST', body: JSON.stringify(data) });
      await loadServers();
    } catch (error) { showToast(error.message); }
  });

  el.generateIdentityButton.addEventListener('click', async () => {
    if (!window.confirm('生成新身份会断开当前 TeamSpeak 连接，旧身份请先导出备份。继续？')) return;
    try {
      const payload = await api('/api/account/identity/generate', { method: 'POST', body: JSON.stringify({ level: 8 }) });
      me = payload.user;
      el.identityBox.value = payload.identity;
      renderAccount();
    } catch (error) { showToast(error.message); }
  });

  el.exportIdentityButton.addEventListener('click', async () => {
    try {
      const payload = await api('/api/account/identity/export');
      el.identityBox.value = payload.identity;
      showToast('身份已导出到文本框，请自行安全备份。');
    } catch (error) { showToast(error.message); }
  });

  el.importIdentityButton.addEventListener('click', async () => {
    if (!window.confirm('导入身份会断开当前 TeamSpeak 连接并覆盖已有身份。继续？')) return;
    try {
      const payload = await api('/api/account/identity/import', { method: 'POST', body: JSON.stringify({ identity: el.identityBox.value }) });
      me = payload.user;
      renderAccount();
    } catch (error) { showToast(error.message); }
  });

  el.micButton.addEventListener('click', () => startMic().catch((error) => showToast(error.message)));
  el.deafenButton.addEventListener('click', async () => {
    deafened = !deafened;
    el.deafenButton.textContent = deafened ? '恢复扬声器' : '静音扬声器';
    if (!deafened) await ensureAudioContext();
  });

  el.loadUsersButton.addEventListener('click', loadAdminUsers);
}

async function loadAdminUsers() {
  try {
    const payload = await api('/api/admin/users');
    el.adminUsers.replaceChildren();
    for (const user of payload.users || []) {
      const row = document.createElement('div');
      row.className = 'admin-row';
      const label = document.createElement('span');
      label.textContent = `${user.displayName} · ${user.username} · ${user.role}${user.disabled ? ' · 已禁用' : ''}`;
      const button = document.createElement('button');
      button.className = 'ghost';
      button.textContent = user.disabled ? '启用' : '禁用';
      button.addEventListener('click', async () => {
        await api(`/api/admin/users/${user.id}`, { method: 'PATCH', body: JSON.stringify({ disabled: !user.disabled }) });
        await loadAdminUsers();
      });
      row.append(label, button);
      el.adminUsers.append(row);
    }
  } catch (error) { showToast(error.message); }
}

async function bootstrap() {
  bindEvents();
  try {
    await loadAppConfig();
    const payload = await api('/api/auth/me');
    if (payload.user) await showApp(payload.user);
    else showAuth();
  } catch {
    showAuth();
  }
}

bootstrap();
