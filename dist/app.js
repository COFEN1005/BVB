import { defaults, settingsFrom, timingBounds, payloadFor, MAX_BYTES, isPhrase, normalizePhrase, PhraseGate, wheelDelta } from './core.js';
import { Bridge } from './transport.js';
const $ = id => document.getElementById(id);
const brandLogo = $('brand-logo');
brandLogo.addEventListener('contextmenu', event => event.preventDefault());
brandLogo.addEventListener('dragstart', event => event.preventDefault());
brandLogo.addEventListener('copy', event => event.preventDefault());
const storageKey = 'bvb.settings.v2';
let settings = { ...defaults }, composing = false, phraseTimer;
try { settings = settingsFrom(JSON.parse(localStorage.getItem(storageKey))); } catch { /* usable without storage */ }
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const theme = settings.theme || (systemTheme.matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#111918' : '#f7f9fc';
}
applyTheme(); systemTheme.addEventListener('change', () => { if (!settings.theme) applyTheme(); });
function save() {
  try { localStorage.setItem(storageKey, JSON.stringify(settings)); return true; }
  catch { message('設定を保存できません。この画面でのみ有効です', true); return false; }
}
function message(text, error = false) { $('message').textContent = text; $('message').classList.toggle('error', error); }
const gate = new PhraseGate();
const bridge = new Bridge(() => { clearTimeout(phraseTimer); update(); observePhrase(); }, text => message(text));
function configured() { return !!settings.os && !!settings.layout; }
function eligible() { return bridge.ready && !bridge.busy && !bridge.connecting && configured() && !document.hidden && !$('settings').open; }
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
  $('chrome').disabled = blocked;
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
  $('pc-backspace').disabled = !bridge.ready || !bridge.key || bridge.busy || !!bridge.keyWrite || document.hidden;
  $('pc-backspace').title = bridge.ready && !bridge.key ? 'Backspaceには更新したESP32スケッチが必要です' : '';
  $('pc-enter').disabled = !bridge.ready || !bridge.key || !(bridge.features & 64) || bridge.busy || !!bridge.keyWrite || document.hidden;
  $('pc-enter').title = bridge.ready && !(bridge.features & 64) ? '改行信号には更新したESP32スケッチが必要です' : '';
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
  try {
    const text = textOverride === undefined ? $('text').value : textOverride;
    const sendSettings = { ...settings, ...(enterOverride === undefined ? {} : { enter: enterOverride }) };
    const bytes = payloadFor(kind, text, settings.os);
    message('ESP32へ送信中');
    await bridge.execute(kind, bytes, sendSettings);
    message('HIDキー操作を送出。PCを確認してください');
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
$('clear').addEventListener('click', () => { $('text').value = ''; message(''); update(); schedulePhrase(); $('text').focus(); });
$('enter').checked = settings.enter;
$('enter').addEventListener('change', () => { settings.enter = $('enter').checked; save(); });
$('connect').addEventListener('click', async () => {
  clearTimeout(phraseTimer);
  if (bridge.ready) { bridge.disconnect(); message('切断しました'); return; }
  try { await bridge.connect(); message(configured() ? '接続しました' : '設定で対象PCと配列を選択してください'); }
  catch (e) { message(e.message || '接続できませんでした', true); }
});
const fields = { os: 'os', layout: 'layout', theme: 'theme', target: 'target', phrase: 'phrase',
  shortcutMs: 'shortcut-ms', launchMs: 'launch-ms', focusMs: 'focus-ms', keyMs: 'key-ms' };
$('settings-open').addEventListener('click', () => {
  clearTimeout(phraseTimer);
  for (const [key, id] of Object.entries(fields)) $(id).value = key === 'theme' ? document.documentElement.dataset.theme : settings[key];
  $('phrase-enabled').checked = settings.phraseEnabled;
  $('reverse-scroll').checked = settings.reverseScroll;
  $('settings-message').textContent = '';
  $('settings').showModal(); updateHexSetup(); observePhrase();
});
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
$('settings-form').addEventListener('submit', event => {
  event.preventDefault();
  if (bridge.busy) return;
  const next = { ...settings, phraseEnabled: $('phrase-enabled').checked, reverseScroll: $('reverse-scroll').checked };
  for (const [key, id] of Object.entries(fields)) next[key] = key in timingBounds ? Number($(id).value) : $(id).value;
  if (!normalizePhrase(next.phrase)) { $('settings-message').textContent = '合言葉を入力してください'; return; }
  settings = settingsFrom(next); save(); applyTheme(); $('settings').close(); update(); observePhrase();
});

let moveX = 0, moveY = 0, wheel = 0, mouseFrame = 0, sendingMouse = false, leftHeld = false;
const mouseActions = [];
const mousePanel = $('mouse-panel');
function canUseMouse() {
  return mousePanel.open && bridge.ready && !!bridge.mouse && !bridge.busy && !document.hidden;
}
function updateMouse() {
  const enabled = canUseMouse();
  $('mouse-pad').setAttribute('aria-disabled', String(!enabled));
  $('mouse-scroll').setAttribute('aria-disabled', String(!enabled));
  $('mouse-left').disabled = $('mouse-right').disabled = !enabled;
  $('mouse-hint').textContent = !bridge.ready ? 'ESP32に接続してください'
    : !bridge.mouse ? 'マウス操作には最新版のESP32スケッチを書き込んでください'
    : bridge.busy ? '文字の送信中はマウス操作が一時停止します' : 'パッドは2本指でスクロール。左クリックを押しながらなぞると範囲選択できます';
  if (!enabled) {
    moveX = moveY = wheel = 0;
    mouseActions.length = 0;
    cancelAnimationFrame(mouseFrame);
    mouseFrame = 0;
    if (leftHeld) {
      leftHeld = false;
      leftPointer = undefined;
      $('mouse-left').classList.remove('holding');
      // Release even when the panel closes or the page becomes hidden.
      if (bridge.ready && !bridge.busy) void (async () => {
        try {
          if (bridge.mouseWrite) await bridge.mouseWrite;
          await bridge.sendMouse(0, 0, 0, 4);
        } catch { /* Disconnect also releases the USB button. */ }
      })();
    }
  }
}
function mouseAction(action) {
  if (!canUseMouse()) return;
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
  moveX -= x; moveY -= y; wheel -= scroll;
  sendingMouse = true;
  try { await bridge.sendMouse(x, y, scroll, action); }
  catch { message('マウス操作の通信が途切れました。ESP32に再接続してください', true); }
  finally {
    sendingMouse = false;
    scheduleMouse();
  }
}
function bindMouseSurface(surface, scrolling) {
  const pointers = new Map();
  let tapPointer, startX, startY, startTime, tapEligible = false;
  surface.addEventListener('pointerdown', event => {
    if (!canUseMouse() || event.button !== 0 || pointers.has(event.pointerId)) return;
    if ((scrolling && pointers.size) || pointers.size >= 2) { tapEligible = false; return; }
    if (!pointers.size) {
      tapPointer = event.pointerId;
      startX = event.clientX; startY = event.clientY;
      startTime = performance.now(); tapEligible = true;
    } else {
      tapEligible = false;
      moveX = moveY = 0;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    surface.setPointerCapture(event.pointerId);
  });
  surface.addEventListener('pointermove', event => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const dx = event.clientX - previous.x, dy = event.clientY - previous.y;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (event.pointerId === tapPointer && Math.hypot(event.clientX - startX, event.clientY - startY) > 8) tapEligible = false;
    if (!canUseMouse()) return;
    if (scrolling || pointers.size === 2) {
      const scrollDy = scrolling ? dy : dy / 2;
      wheel = Math.max(-16, Math.min(16, wheel + wheelDelta(scrollDy, settings.reverseScroll)));
    }
    else {
      moveX = Math.max(-254, Math.min(254, moveX + dx * 1.35));
      moveY = Math.max(-254, Math.min(254, moveY + dy * 1.35));
    }
    scheduleMouse();
  });
  surface.addEventListener('pointerup', event => {
    if (!pointers.delete(event.pointerId)) return;
    if (!scrolling && event.pointerId === tapPointer && tapEligible && !leftHeld && performance.now() - startTime < 500) mouseAction(1);
    if (!pointers.size) tapEligible = false;
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    surface.addEventListener(name, event => { if (pointers.delete(event.pointerId)) tapEligible = false; });
  }
}
bindMouseSurface($('mouse-pad'), false);
bindMouseSurface($('mouse-scroll'), true);
const leftButton = $('mouse-left');
let leftPointer;
for (const button of [leftButton, $('mouse-right')]) {
  button.addEventListener('contextmenu', event => event.preventDefault());
}
leftButton.addEventListener('pointerdown', event => {
  if (!canUseMouse() || leftHeld || event.button !== 0) return;
  leftPointer = event.pointerId;
  leftHeld = true;
  leftButton.classList.add('holding');
  leftButton.setPointerCapture(leftPointer);
  mouseAction(3);
});
function releaseLeft(event) {
  if (event.pointerId !== leftPointer) return;
  leftPointer = undefined;
  if (leftHeld) {
    leftHeld = false;
    leftButton.classList.remove('holding');
    mouseAction(4);
  }
}
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) leftButton.addEventListener(name, releaseLeft);
leftButton.addEventListener('click', event => { if (event.detail === 0) mouseAction(1); });
const rightButton = $('mouse-right');
rightButton.addEventListener('pointerdown', event => {
  if (event.button === 0) mouseAction(2);
});
rightButton.addEventListener('click', event => { if (event.detail === 0) mouseAction(2); });
mousePanel.addEventListener('toggle', updateMouse);
document.addEventListener('visibilitychange', updateMouse);
update();
