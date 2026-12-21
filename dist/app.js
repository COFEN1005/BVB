import { createRemote } from './remote.js';
import { createEditor } from './editor.js';
import { padKeys, defaults, settingsFrom, timingBounds, payloadFor, MAX_BYTES, isPhrase, normalizePhrase, PhraseGate, wheelDelta } from './core.js';
import { Bridge } from './transport.js';
const $ = id => document.getElementById(id);
const brandLogo = $('brand-logo');
brandLogo.addEventListener('contextmenu', event => event.preventDefault());
brandLogo.addEventListener('dragstart', event => event.preventDefault());
brandLogo.addEventListener('copy', event => event.preventDefault());
const storageKey = 'bvb.settings.v3';
let settings = { ...defaults }, composing = false, phraseTimer;
let activeTab = 'keyboard';
try {
  const current = localStorage.getItem(storageKey);
  if (current) settings = settingsFrom(JSON.parse(current));
  else {
    const previous = JSON.parse(localStorage.getItem('bvb.settings.v2') || 'null');
    if (previous?.target === 'search') previous.target = 'legacy';
    settings = settingsFrom(previous);
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* usable without storage */ }
  }
} catch { /* usable without storage */ }
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const theme = settings.theme || (systemTheme.matches ? 'dark' : 'light');
  const root = document.documentElement;
  const accent = settings.accent || (theme === 'dark' ? 'green' : 'blue');
  root.dataset.theme = theme;
  root.dataset.accent = accent;
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(root).getPropertyValue('--bg').trim();
  $('theme-auto').setAttribute('aria-pressed', String(!settings.theme));
  for (const tile of $('theme-grid').children) {
    tile.setAttribute('aria-pressed', String(tile.dataset.theme === theme && tile.dataset.accent === accent));
  }
}
for (const mode of ['light','dark']) {
  for (const [accent,label] of Object.entries({green:'グリーン',red:'レッド',blue:'ブルー',pink:'ピンク'})) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'theme-choice';
    tile.dataset.theme = mode;
    tile.dataset.accent = accent;
    tile.textContent = label;
    tile.setAttribute('aria-label', (mode === 'dark' ? '黒' : '白') + '・' + label);
    tile.onclick = () => chooseTheme(mode,accent);
    $('theme-grid').append(tile);
  }
}
function chooseTheme(theme,accent) {
  settings.theme = theme;
  settings.accent = accent;
  applyTheme();
  save();
}
$('theme-auto').onclick = () => chooseTheme('',settings.accent);
applyTheme(); systemTheme.addEventListener('change', () => { if (!settings.theme) applyTheme(); });
function updateViewportSize() {
  const viewport = window.visualViewport;
  document.documentElement.style.setProperty('--app-height', `${viewport?.height || window.innerHeight}px`);
}
function refreshViewportLayout() {
  requestAnimationFrame(() => requestAnimationFrame(updateViewportSize));
}
updateViewportSize();
window.addEventListener('resize', refreshViewportLayout, { passive: true });
window.addEventListener('orientationchange', refreshViewportLayout, { passive: true });
window.visualViewport?.addEventListener('resize', refreshViewportLayout, { passive: true });
function pointerPosition(event) {
  // client coordinates and getBoundingClientRect share the same origin.
  return { x: event.clientX, y: event.clientY };
}
function save() {
  const status = $('save-status');
  try {
    localStorage.setItem(storageKey,JSON.stringify(settings));
    status.classList.remove('error');
    status.textContent = '保存済み';
    return true;
  } catch {
    status.classList.add('error');
    status.textContent = '保存できません';
    message('設定を保存できません。この画面でのみ有効です', true);
    return false;
  }
}
function message(text, error = false) { $('message').textContent = text; $('message').classList.toggle('error', error); }
document.addEventListener('copy', event => event.preventDefault(), true);
document.addEventListener('cut', event => event.preventDefault(), true);
document.addEventListener('dragstart', event => event.preventDefault(), true);
const gate = new PhraseGate();
const bridge = new Bridge(() => {
  clearTimeout(phraseTimer);
  if (!bridge.ready) { if (activeTab === 'custom') editor.release(); releasePadKeys(); gamepadMask = desiredGamepadMask = 0; gamepadMapping = desiredGamepadMapping = 0; stickPointer = undefined; }
  update(); observePhrase();
}, text => message(text));
const remote = createRemote(bridge, () => settings, message);
function configured() { return !!settings.os && !!settings.layout; }
function eligible() { return activeTab === 'keyboard' && bridge.ready && !bridge.busy && !bridge.connecting && configured() && !document.hidden && !$('settings').open && !$('uni-dialog').open; }
function observePhrase() { gate.observe($('text').value, isPhrase($('text').value, settings), eligible(), composing); }
function update() {
  const text = $('text').value;
  const emptyEnter = text.length === 0;
  let size = 0, error = '';
  try { size = emptyEnter ? 1 : payloadFor(settings.target, text, settings.os).length; } catch (e) { error = e.message; }
  $('count').textContent = `${[...text].length}文字`;
  $('capacity').textContent = error || `${size} / ${MAX_BYTES} B`;
  $('capacity').classList.toggle('over', !!error || size > MAX_BYTES);
  const blocked = !bridge.ready || bridge.busy || !configured() || composing;
  $('send-mode').value = settings.target;
  $('send-mode').disabled = bridge.busy;
  $('chrome').disabled = blocked;
  $('browser-search').disabled = blocked || !text.trim();
  document.querySelector('.send-mode-hint').textContent = settings.target === 'browser'
    ? 'Chrome・Braveを前面にしてください。「送信」で現在のタブにGoogle検索URLを入力します。'
    : 'WindowsのChrome・Braveでは「検索」で日本語を検索できます。';
  const genericUnavailable = !emptyEnter && settings.target === 'generic' && bridge.ready && !(bridge.features & 8);
  $('send').disabled = blocked || genericUnavailable || !!error || (!emptyEnter && size === 0) || size > MAX_BYTES;
  $('generic-hint').hidden = !genericUnavailable;
  $('clear').disabled = bridge.busy || !text;
  $('enter').disabled = bridge.busy;
  $('settings-fields').disabled = bridge.busy;
  $('connect').disabled = bridge.busy || bridge.connecting;
  $('connect').classList.toggle('connected', bridge.ready);
  $('connection-label').textContent = bridge.connecting ? '接続中' : bridge.busy ? '処理中' : bridge.ready ? '接続済み' : '未接続';
  $('connect').setAttribute('aria-label', bridge.ready ? 'ESP32から切断' : 'ESP32に接続');
  $('pc-backspace').disabled = !bridge.ready || !bridge.key || bridge.busy || document.hidden;
  $('pc-backspace').title = bridge.ready && !bridge.key ? 'Backspaceには更新したESP32スケッチが必要です' : '';
  $('pc-enter').disabled = !bridge.ready || !bridge.key || !(bridge.features & 64) || bridge.busy || document.hidden;
  $('pc-enter').title = bridge.ready && !(bridge.features & 64) ? '改行信号には更新したESP32スケッチが必要です' : '';
  const extended = bridge.ready && !!(bridge.features & 128) && !!bridge.key && !bridge.busy && !document.hidden;
  remote.update(extended);
  $('pc-escape').disabled = !extended;
  $('pc-escape').title = bridge.ready && !(bridge.features & 128) ? 'ESCには最新版ESP32スケッチが必要です' : '';
  $('music-hint').textContent = !bridge.ready ? 'ESP32に接続してください'
    : !(bridge.features & 128) ? 'Music操作には最新版ESP32スケッチの書き込みが必要です'
    : 'PCで再生中の音楽を操作します';
  for (const id of ['music-previous','music-toggle','music-next','music-volume-down','music-volume-up']) $(id).disabled = !extended;
  for (const id of ['gamepad-left','gamepad-right']) $(id).disabled = !bridge.ready || !bridge.mouse || bridge.busy || document.hidden;
  for (const id of ['pad1','pad2','pad3']) {
    $(id).textContent = settings[id];
    $(id).disabled = !extended || !bridge.pad;
  }
  $('pad-update').hidden = !bridge.ready || !!bridge.pad;
  $('gamepad-key-mode').disabled = bridge.busy;
  $('gamepad-stick').setAttribute('aria-disabled', String(!extended));
  for (const id of ['gamepad-escape','gamepad-shift','gamepad-ctrl']) $(id).disabled = !extended;
  $('gamepad-space').disabled = !bridge.ready || !bridge.mouse || !(bridge.features & 128) || bridge.busy || document.hidden;
  if (!extended && gamepadMask) void setGamepadMask(0);
  if (extended && (gamepadMask !== desiredGamepadMask || gamepadMapping !== desiredGamepadMapping)) void setGamepadMask(desiredGamepadMask);
  $('backspace-hint').hidden = !bridge.ready || !!bridge.key;
  updateHexSetup();
  updateMouse();
}
function updateHexSetup() {
  const unavailable = !bridge.ready || bridge.busy || bridge.connecting ||
    $('os').value !== 'windows' || !['us', 'jis'].includes($('layout').value);
  $('hex-setup').disabled = unavailable || !(bridge.features & 16);
  $('hex-reset').disabled = unavailable || !(bridge.features & 32);
}
async function execute(kind, textOverride, enterOverride) {
  if (!eligible() || composing) return;
  clearTimeout(phraseTimer);
  if (gamepadMask || desiredGamepadMask) releaseStick();
  try {
    const text = textOverride === undefined ? $('text').value : textOverride;
    const sendSettings = { ...settings, ...(enterOverride === undefined ? {} : { enter: enterOverride }) };
    const bytes = payloadFor(kind, text, settings.os);
    if (kind === 'browser' && bytes.length > MAX_BYTES) throw new Error('検索語が長すぎます。短くしてください');
    message('ESP32へ送信中');
    await bridge.execute(kind, bytes, sendSettings);
    message(kind === 'browser' ? (sendSettings.enter ? '検索URLとEnterを送信しました' : '検索URLを送信しました。PCでEnterを押してください') : 'HIDキー操作を送出。PCを確認してください');
  } catch (error) { message(error.message, true); }
  update();
}
function schedulePhrase() {
  clearTimeout(phraseTimer); observePhrase();
  if (composing || !eligible()) return;
  const snapshot = $('text').value;
  phraseTimer = setTimeout(() => {
    if ($('text').value !== snapshot) return;
    if (gate.take(snapshot, isPhrase(snapshot, settings), eligible(), composing)) void execute('open');
  }, 1200);
}
$('text').addEventListener('input', () => { update(); schedulePhrase(); });
$('text').addEventListener('compositionstart', () => { composing = true; clearTimeout(phraseTimer); update(); });
$('text').addEventListener('compositionend', () => { composing = false; update(); schedulePhrase(); });
document.addEventListener('visibilitychange', () => { clearTimeout(phraseTimer); observePhrase(); });
window.addEventListener('pagehide', () => { clearTimeout(phraseTimer); bridge.disconnect(); });
$('browser-search').addEventListener('click', () => {
  if ($('text').value.trim()) void execute('browser');
});
$('chrome').addEventListener('click', () => {
  if (isPhrase($('text').value, settings)) gate.attempted = true;
  void execute('open');
});
$('send').addEventListener('click', () => {
  if ($('text').value.length === 0) {
    void execute('legacy', '\n', false);
    return;
  }
  if (isPhrase($('text').value, settings)) {
    if (gate.take($('text').value, true, eligible(), composing)) void execute('open');
    else message('合言葉は実行済みです。再実行にはクリアしてください');
    return;
  }
  void execute(settings.target);
});
async function sendBackspace() {
  if ($('pc-backspace').disabled) return;
  $('pc-backspace').disabled = true;
  try {
    await bridge.sendBackspace();
    message('PCへBackspaceを送信しました');
  } catch (error) { message(error.message || 'Backspaceを送信できませんでした', true); }
  update();
}
const backspaceButton = $('pc-backspace');
backspaceButton.addEventListener('pointerdown', event => { if (event.button === 0) void sendBackspace(); });
backspaceButton.addEventListener('click', event => { if (event.detail === 0) void sendBackspace(); });
backspaceButton.addEventListener('contextmenu', event => event.preventDefault());
async function sendPcEnter() {
  if ($('pc-enter').disabled) return;
  $('pc-enter').disabled = true;
  try {
    await bridge.sendEnter();
    message('PCへ改行を送信しました');
  } catch (error) { message(error.message || '改行を送信できませんでした', true); }
  update();
}
const pcEnterButton = $('pc-enter');
pcEnterButton.addEventListener('pointerdown', event => { if (event.button === 0) void sendPcEnter(); });
pcEnterButton.addEventListener('click', event => { if (event.detail === 0) void sendPcEnter(); });
pcEnterButton.addEventListener('contextmenu', event => event.preventDefault());
async function sendEscape() {
  if (!bridge.ready || !(bridge.features & 128) || !bridge.key || bridge.busy || document.hidden) return;
  $('pc-escape').disabled = $('gamepad-escape').disabled = true;
  try { await bridge.sendKey(8, 'ESC'); message('PCへESCを送信しました'); }
  catch (error) { message(error.message || 'ESCを送信できませんでした', true); }
  update();
}
for (const id of ['pc-escape','gamepad-escape']) {
  $(id).addEventListener('pointerdown', event => { if (event.button === 0) void sendEscape(); });
  $(id).addEventListener('click', event => { if (event.detail === 0) void sendEscape(); });
  $(id).addEventListener('contextmenu', event => event.preventDefault());
}
let heldModifiers = 0;
function bindModifier(id, bit, down, up, label) {
  const button = $(id); let pointer;
  const release = event => {
    if (pointer === undefined || (event && event.pointerId !== pointer)) return;
    pointer = undefined; heldModifiers &= ~bit; button.classList.remove('holding');
    void bridge.sendKey(up, `${label}を離す`).catch(() => {});
  };
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || button.disabled || pointer !== undefined) return;
    pointer = event.pointerId; heldModifiers |= bit; button.classList.add('holding');
    button.setPointerCapture(pointer); void bridge.sendKey(down, label).catch(error => message(error.message, true));
  });
  for (const name of ['pointerup','pointercancel','lostpointercapture']) button.addEventListener(name, release);
  button.addEventListener('contextmenu', event => event.preventDefault());
  return () => release();
}
const padReleases = [1, 2, 3].map(index => {
  const button = $('pad' + index), select = $('bind' + index);
  for (const key of padKeys.keys()) select.add(new Option(key, key));
  let pointer;
  function send(usage) {
    if (!bridge.ready || !bridge.pad || bridge.busy) return;
    void bridge.writeInput('pad', new Uint8Array([index - 1, usage]), 'Game Pad')
      .catch(error => message(error.message, true));
  }
  function release(event) {
    if (pointer === undefined || (event && pointer !== event.pointerId)) return;
    pointer = undefined;
    button.classList.remove('holding');
    send(0);
  }
  button.addEventListener('pointerdown', event => {
    if (button.disabled || event.button !== 0 || pointer !== undefined) return;
    button.setPointerCapture(event.pointerId);
    pointer = event.pointerId;
    button.classList.add('holding');
    send(padKeys.get(settings[button.id]));
  });
  for (const name of ['pointerup','pointercancel','lostpointercapture']) button.addEventListener(name, release);
  button.addEventListener('contextmenu', event => event.preventDefault());
  return release;
});
function releasePadKeys() { for (const release of padReleases) release(); }
const releaseShift = bindModifier('gamepad-shift', 1, 9, 10, 'SHIFT');
const releaseCtrl = bindModifier('gamepad-ctrl', 2, 11, 12, 'CTRL');
function bindMouseModifier(id, down, up, label) {
  const button = $(id); let pointer;
  const release = event => {
    if (pointer === undefined || (event && event.pointerId !== pointer)) return;
    pointer = undefined; button.classList.remove('holding');
    void bridge.sendMouseAction(up, `${label}を離す`).catch(() => {});
  };
  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || button.disabled || pointer !== undefined) return;
    pointer = event.pointerId; button.classList.add('holding');
    button.setPointerCapture(pointer); void bridge.sendMouseAction(down, label).catch(error => message(error.message, true));
  });
  for (const name of ['pointerup','pointercancel','lostpointercapture']) button.addEventListener(name, release);
  button.addEventListener('contextmenu', event => event.preventDefault());
  return () => release();
}
const releaseSpace = bindMouseModifier('gamepad-space', 9, 10, 'SPACE');
$('clear').addEventListener('click', () => { $('text').value = ''; message(''); update(); schedulePhrase(); $('text').focus(); });
$('enter').checked = settings.enter;
$('enter').addEventListener('change', () => { settings.enter = $('enter').checked; save(); });
$('send-mode').addEventListener('change', () => { settings.target = $('send-mode').value; save(); update(); });
$('connect').addEventListener('click', async () => {
  clearTimeout(phraseTimer);
  if (bridge.ready) { bridge.disconnect(); message('切断しました'); return; }
  try { await bridge.connect(); message(configured() ? '接続しました' : '設定で対象PCと配列を選択してください'); }
  catch (e) { message(e.message || '接続できませんでした', true); }
});
const fields = { pad1: 'bind1', pad2: 'bind2', pad3: 'bind3', os: 'os', layout: 'layout', target: 'target', phrase: 'phrase',
  tapAction: 'tap-action', mouseSpeed: 'mouse-speed', shortcutMs: 'shortcut-ms', launchMs: 'launch-ms', focusMs: 'focus-ms', keyMs: 'key-ms' };
$('settings-open').addEventListener('click', () => {
  remote.reset();
  if (activeTab === 'custom') editor.release();
  if (activeTab === 'gamepad') { releaseStick(); releaseShift(); releaseCtrl(); releaseSpace(); releasePadKeys(); updateMouse(true); }
  clearTimeout(phraseTimer);
  for (const [key, id] of Object.entries(fields)) $(id).value = settings[key];
  $('mouse-speed-value').textContent = `${Number(settings.mouseSpeed).toFixed(2).replace(/0$/, '').replace(/\.0$/, '')}×`;
  $('phrase-enabled').checked = settings.phraseEnabled;
  $('reverse-scroll').checked = settings.reverseScroll;
  $('settings-message').textContent = '';
  if (!$('save-status').classList.contains('error')) $('save-status').textContent = '自動保存';
  $('settings').showModal(); $('settings').scrollTop = 0; updateHexSetup(); observePhrase();
});
$('mouse-speed').addEventListener('input', () => { $('mouse-speed-value').textContent = `${Number($('mouse-speed').value).toFixed(2).replace(/0$/, '').replace(/\.0$/, '')}×`; });
$('settings-close').addEventListener('click', () => $('settings').close());
for (const id of ['os', 'layout']) $(id).addEventListener('change', updateHexSetup);
let hexAction = 'configureHex';
const hexCommands = {
  configureHex: 'reg.exe add "HKCU\\Control Panel\\Input Method" /v EnableHexNumpad /t REG_SZ /d 1 /f',
  resetHex: 'reg.exe delete "HKCU\\Control Panel\\Input Method" /v EnableHexNumpad /f',
};
function openHexConfirm(action) {
  if ($(action === 'configureHex' ? 'hex-setup' : 'hex-reset').disabled) return;
  hexAction = action;
  $('hex-confirm-title').textContent = action === 'configureHex' ? 'Windowsの設定変更' : 'Windowsの設定を元に戻す';
  $('hex-confirm-description').textContent = action === 'configureHex'
    ? 'PCのレジストリにEnableHexNumpad = 1を設定します。PCをロック解除してください。反映にはPCの再起動が必要です。'
    : 'EnableHexNumpadの値を削除し、Windowsの既定状態へ戻します。以前の値が別にあった場合、その値は復元できません。PCをロック解除してください。反映にはPCの再起動が必要です。';
  $('hex-confirm-command').textContent = hexCommands[action];
  $('hex-confirm').showModal();
}
$('hex-setup').addEventListener('click', () => openHexConfirm('configureHex'));
$('hex-reset').addEventListener('click', () => openHexConfirm('resetHex'));
$('hex-cancel').addEventListener('click', () => $('hex-confirm').close());
$('hex-approve').addEventListener('click', async () => {
  $('hex-confirm').close();
  if ($(hexAction === 'configureHex' ? 'hex-setup' : 'hex-reset').disabled) { $('settings-message').textContent = 'ESP32へ再接続してから実行してください'; return; }
  $('hex-setup').disabled = $('hex-reset').disabled = true;
  $('settings-message').textContent = 'Windowsへ設定コマンドを送信中';
  try {
    await bridge.execute(hexAction, new Uint8Array(), { ...settings, os: 'windows', layout: $('layout').value });
    $('settings-message').textContent = 'コマンドを送信しました。PCで結果を確認し、再起動してください';
  } catch (error) { $('settings-message').textContent = error.message || '設定コマンドを送信できませんでした'; }
  update();
});
const autoFields = { ...fields, phraseEnabled:'phrase-enabled', reverseScroll:'reverse-scroll' };
for (const [key,id] of Object.entries(autoFields)) {
  const control = $(id);
  function commit(event) {
    if (bridge.busy || event.isComposing) return;
    const value = control.type === 'checkbox' ? control.checked :
      key in timingBounds || key === 'mouseSpeed' ? Number(control.value) : control.value;
    // Leave the last valid setting intact during partial numeric or IME input.
    if (!control.validity.valid || (key === 'phrase' && !normalizePhrase(value))) {
      control.setAttribute('aria-invalid','true');
      $('save-status').textContent = '入力を確認してください';
      return;
    }
    control.removeAttribute('aria-invalid');
    if (settings[key] !== value) {
      settings = settingsFrom({ ...settings, [key]:value });
      save();
      update();
    }
    if ($('settings-fields').querySelector('[aria-invalid="true"]')) $('save-status').textContent = '入力を確認してください';
    else if (!$('save-status').classList.contains('error')) $('save-status').textContent = '保存済み';
  }
  control.addEventListener('input',commit);
  control.addEventListener('change',commit);
  control.addEventListener('compositionend',commit);
  control.addEventListener('blur', () => {
    if (control.hasAttribute('aria-invalid')) {
      control.value = settings[key];
      control.removeAttribute('aria-invalid');
      if (!$('save-status').classList.contains('error')) $('save-status').textContent = '前の値を維持しました';
    }
  });
}
$('settings-form').addEventListener('submit', event => {
  event.preventDefault();
  $('settings').close();
});
$('settings').addEventListener('close', () => {
  for (const el of $('settings-fields').querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
  observePhrase();
});

let moveX = 0, moveY = 0, wheel = 0, mouseFrame = 0, sendingMouse = false, leftHeld = false, rightHeld = false;
const mouseActions = [];
function canUseMouse() {
  return (['mouse','gamepad'].includes(activeTab) || (activeTab === 'custom' && !editor.editing())) && bridge.ready && !!bridge.mouse && !bridge.busy && !document.hidden;
}
function updateMouse(forceRelease = false) {
  const enabled = canUseMouse();
  $('mouse-pad').setAttribute('aria-disabled', String(!enabled));
  $('mouse-scroll').setAttribute('aria-disabled', String(!enabled));
  for (const id of ['mouse-left','mouse-right','gamepad-left','gamepad-right']) $(id).disabled = !enabled;
  $('mouse-back').disabled = $('mouse-forward').disabled = !enabled || !(bridge.features & 128);
  $('mouse-hint').textContent = !bridge.ready ? 'ESP32に接続してください'
    : !bridge.mouse ? 'マウス操作には最新版のESP32スケッチを書き込んでください'
    : bridge.busy ? '文字の送信中はマウス操作が一時停止します' : 'パッドは2本指でスクロール。左クリックを押しながらなぞると範囲選択できます';
  if (!enabled || forceRelease) {
    moveX = moveY = wheel = 0;
    mouseActions.length = 0;
    cancelAnimationFrame(mouseFrame);
    mouseFrame = 0;
    if (leftHeld || rightHeld) {
      const releaseLeft = leftHeld, releaseRight = rightHeld;
      leftHeld = rightHeld = false;
      leftPointer = rightPointer = undefined;
      document.querySelectorAll('.mouse-button.holding').forEach(button => button.classList.remove('holding'));
      // Release even when the panel closes or the page becomes hidden.
      if (bridge.ready && !bridge.busy) void (async () => {
        try {
          if (releaseLeft) await bridge.sendMouse(0, 0, 0, 4);
          if (releaseRight) await bridge.sendMouse(0, 0, 0, 8);
        } catch { /* Disconnect also releases the USB button. */ }
      })();
    }
  }
}
function mouseAction(action) {
  if (!canUseMouse()) return;
  if (activeTab === 'gamepad') {
    void bridge.sendMouse(0, 0, 0, action).catch(error => message(error.message, true));
    return;
  }
  mouseActions.push(action);
  scheduleMouse();
}
function scheduleMouse() {
  if (!mouseFrame && !sendingMouse && canUseMouse()) mouseFrame = requestAnimationFrame(flushMouse);
}
async function flushMouse() {
  mouseFrame = 0;
  if (!canUseMouse()) return;
  const step = value => Math.trunc(Math.max(-127, Math.min(127, value)));
  const action = mouseActions.shift() || 0;
  // A press must reach the PC before any movement made while holding it.
  const x = action === 3 ? 0 : step(moveX);
  const y = action === 3 ? 0 : step(moveY);
  const scroll = action === 3 ? 0 : step(wheel);
  if (!(x || y || scroll || action)) return;
  // Discard excess game motion instead of replaying old swipes after a stall.
  if (activeTab === 'gamepad') {
    moveX -= Math.trunc(moveX); moveY -= Math.trunc(moveY);
  } else { moveX -= x; moveY -= y; }
  wheel -= scroll;
  sendingMouse = true;
  try { await bridge.sendMouse(x, y, scroll, action); }
  catch { message('マウス操作の通信が途切れました。ESP32に再接続してください', true); }
  finally {
    sendingMouse = false;
    if (activeTab === 'gamepad' && canUseMouse() && (Math.trunc(moveX) || Math.trunc(moveY) || Math.trunc(wheel))) void flushMouse();
    else scheduleMouse();
  }
}
function bindMouseSurface(surface, scrolling, field = null) {
  const pointers = new Map();
  let tapPointer, startX, startY, startTime, tapEligible = false;
  surface.addEventListener('pointerdown', event => {
    if (!canUseMouse() || event.button !== 0 || pointers.has(event.pointerId)) return;
    if ((scrolling && pointers.size) || pointers.size >= 2) { tapEligible = false; return; }
    const point = pointerPosition(event);
    if (!pointers.size) {
      tapPointer = event.pointerId;
      startX = point.x; startY = point.y;
      startTime = performance.now(); tapEligible = true;
    } else {
      tapEligible = false;
      moveX = moveY = 0;
    }
    pointers.set(event.pointerId, point);
    surface.setPointerCapture(event.pointerId);
  });
  surface.addEventListener('pointermove', event => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const point = pointerPosition(event);
    const dx = point.x - previous.x, dy = point.y - previous.y;
    pointers.set(event.pointerId, point);
    if (event.pointerId === tapPointer && Math.hypot(point.x - startX, point.y - startY) > 8) tapEligible = false;
    if (!canUseMouse()) return;
    if (scrolling || pointers.size === 2) {
      const scrollDy = scrolling ? dy : dy / 2;
      wheel = Math.max(-16, Math.min(16, wheel + wheelDelta(scrollDy, (field || settings).reverseScroll)));
    }
    else {
      moveX = Math.max(-254, Math.min(254, moveX + dx * (field || settings).mouseSpeed));
      moveY = Math.max(-254, Math.min(254, moveY + dy * (field || settings).mouseSpeed));
    }
    scheduleMouse();
  });
  surface.addEventListener('pointerup', event => {
    if (!pointers.delete(event.pointerId)) return;
    const action = field ? (field.tap === false ? 'off' : field.tapAction || 'left') : settings.tapAction;
    if (action !== 'off' && !scrolling && event.pointerId === tapPointer && tapEligible &&
        !leftHeld && !rightHeld && !(field && editor.dragging()) && performance.now() - startTime < 500) {
      mouseAction(action === 'right' ? 2 : 1);
    }
    if (!pointers.size) tapEligible = false;
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    surface.addEventListener(name, event => { if (pointers.delete(event.pointerId)) tapEligible = false; });
  }
}
bindMouseSurface($('mouse-pad'), false);
bindMouseSurface($('mouse-scroll'), true);
bindMouseSurface($('gamepad-mouse'), false);
let leftPointer, rightPointer;
function bindHeldMouseButton(button, side) {
  const isLeft = side === 'left';
  const press = isLeft ? 3 : 7, release = isLeft ? 4 : 8, pulse = isLeft ? 1 : 2;
  button.classList.add('mouse-button');
  button.addEventListener('contextmenu', event => event.preventDefault());
  button.addEventListener('pointerdown', event => {
    if (!canUseMouse() || event.button !== 0 || (isLeft ? leftHeld : rightHeld)) return;
    if (isLeft) { leftHeld = true; leftPointer = event.pointerId; }
    else { rightHeld = true; rightPointer = event.pointerId; }
    button.classList.add('holding'); button.setPointerCapture(event.pointerId); mouseAction(press);
  });
  const releaseButton = event => {
    const pointer = isLeft ? leftPointer : rightPointer;
    if (event.pointerId !== pointer) return;
    if (isLeft) { leftHeld = false; leftPointer = undefined; }
    else { rightHeld = false; rightPointer = undefined; }
    button.classList.remove('holding'); mouseAction(release);
  };
  for (const name of ['pointerup','pointercancel','lostpointercapture']) button.addEventListener(name, releaseButton);
  button.addEventListener('click', event => { if (event.detail === 0) mouseAction(pulse); });
}
for (const id of ['mouse-left','gamepad-left']) bindHeldMouseButton($(id), 'left');
for (const id of ['mouse-right','gamepad-right']) bindHeldMouseButton($(id), 'right');
for (const [id, action] of [['mouse-back',5],['mouse-forward',6]]) {
  $(id).addEventListener('pointerdown', event => { if (event.button === 0) mouseAction(action); });
  $(id).addEventListener('click', event => { if (event.detail === 0) mouseAction(action); });
  $(id).addEventListener('contextmenu', event => event.preventDefault());
}
for (const [id, command, label] of [['music-toggle',3,'再生 / 停止'],['music-next',4,'次の曲'],['music-previous',5,'前の曲'],['music-volume-down',6,'音量を下げる'],['music-volume-up',7,'音量を上げる']]) {
  $(id).addEventListener('click', async () => {
    if ($(id).disabled) return;
    for (const button of ['music-toggle','music-next','music-previous','music-volume-down','music-volume-up']) $(button).disabled = true;
    try { await bridge.sendKey(command, label); message(`PCへ${label}を送信しました`); }
    catch (error) { message(error.message || `${label}を送信できませんでした`, true); }
    update();
  });
}
let gamepadMask = 0, desiredGamepadMask = 0, gamepadMapping = 0, desiredGamepadMapping = 0, gamepadSending = false;
async function setGamepadMask(mask) {
  desiredGamepadMask = mask & 15;
  desiredGamepadMapping = $('gamepad-key-mode').value === 'arrows' ? 1 : 0;
  if (gamepadSending || !bridge.ready || !(bridge.features & 128) || !bridge.key || bridge.busy) return;
  gamepadSending = true;
  try {
    while ((gamepadMask !== desiredGamepadMask || gamepadMapping !== desiredGamepadMapping) && bridge.ready && !bridge.busy) {
      // Sample after earlier BLE operations finish, so the next write uses the
      // current stick position even when a button was being sent.
      const key = bridge.key;
      if (bridge.inputWrite) await bridge.inputWrite;
      if (!bridge.ready || bridge.key !== key || bridge.busy) break;
      const next = desiredGamepadMask, mapping = desiredGamepadMapping;
      if (next === gamepadMask && mapping === gamepadMapping) break;
      await bridge.sendGamepad(next, mapping);
      if (bridge.key !== key) break;
      gamepadMask = next; gamepadMapping = mapping;
    }
  } catch (error) { message(error.message || '方向キーを送信できませんでした', true); }
  finally { gamepadSending = false; }
}
const stick = $('gamepad-stick'), knob = $('joystick-knob');
let stickPointer;
function updateStick(event) {
  const rect = stick.getBoundingClientRect();
  const radius = Math.min(rect.width, rect.height) * .36;
  const point = pointerPosition(event);
  const dx = point.x - (rect.left + rect.width / 2), dy = point.y - (rect.top + rect.height / 2);
  const length = Math.hypot(dx, dy), scale = length > radius ? radius / length : 1;
  knob.style.transform = `translate(calc(-50% + ${dx * scale}px), calc(-50% + ${dy * scale}px))`;
  // Eight sectors, with a small overlap to absorb thumb jitter at boundaries.
  const previous = desiredGamepadMask;
  if (length <= radius * (previous ? .17 : .23)) { void setGamepadMask(0); return; }
  const vertical = length * (previous & 5 ? .32 : .44);
  const horizontal = length * (previous & 10 ? .32 : .44);
  let mask = 0;
  if (dy < -vertical) mask |= 1;
  if (dx < -horizontal) mask |= 2;
  if (dy > vertical) mask |= 4;
  if (dx > horizontal) mask |= 8;
  void setGamepadMask(mask);
}
stick.addEventListener('pointerdown', event => {
  if (stickPointer !== undefined || stick.getAttribute('aria-disabled') === 'true' || event.button !== 0) return;
  stickPointer = event.pointerId; stick.setPointerCapture(event.pointerId); updateStick(event);
});
stick.addEventListener('pointermove', event => { if (event.pointerId === stickPointer) updateStick(event); });
function releaseStick(event) {
  if (event && event.pointerId !== stickPointer) return;
  stickPointer = undefined; knob.style.transform = ''; void setGamepadMask(0);
}
for (const name of ['pointerup','pointercancel','lostpointercapture']) stick.addEventListener(name, releaseStick);
window.addEventListener('blur', () => {
  if (activeTab !== 'gamepad') return;
  releaseStick(); releaseShift(); releaseCtrl(); releaseSpace(); releasePadKeys();
  updateMouse(true);
});
stick.addEventListener('contextmenu', event => event.preventDefault());
$('gamepad-key-mode').addEventListener('change', () => { void setGamepadMask(desiredGamepadMask); });
$('deck-add').addEventListener('click', () => {
  clearTimeout(phraseTimer);
  if (activeTab === 'gamepad') { releaseStick(); releaseShift(); releaseCtrl(); releaseSpace(); releasePadKeys(); }
  if (activeTab === 'gamepad' || activeTab === 'mouse') updateMouse(true);
});
const editor = createEditor({ bridge, message, bindMouseSurface, resetMouse: () => updateMouse(true), selectTab, preferences: () => settings });
document.querySelector('.mode-tabs').addEventListener('click', event => {
  const tab = event.target.closest('.mode-tab');
  if (tab && !tab.disabled) selectTab(tab);
});
function selectTab(tab) {
  clearTimeout(phraseTimer);
  if (activeTab === 'custom') editor.release();
  const next = tab.dataset.tab;
  if (activeTab !== next) { remote.reset(); updateMouse(true); }
  if (activeTab === 'gamepad' && next !== 'gamepad') releaseStick();
  if (activeTab === 'gamepad' && next !== 'gamepad') { releaseShift(); releaseCtrl(); releaseSpace(); releasePadKeys(); }
  activeTab = next;
  if (next === 'custom') editor.show(Number(tab.dataset.deck));
  tab.scrollIntoView({block:'nearest',inline:'center'});
  for (const item of document.querySelectorAll('.mode-tab')) {
    const selected = item === tab;
    item.classList.toggle('active', selected); item.setAttribute('aria-selected', String(selected));
  }
  for (const panel of document.querySelectorAll('.tab-panel')) panel.hidden = panel.id !== `panel-${next}`;
  updateMouse(); update();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && activeTab === 'custom') editor.release();
  updateMouse();
  if (document.hidden) releaseStick();
  if (document.hidden) { releaseShift(); releaseCtrl(); releaseSpace(); releasePadKeys(); }
  update();
});
update();
