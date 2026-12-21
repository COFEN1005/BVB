import { padKeys, legacyBytes } from './core.js';

const $ = id => document.getElementById(id);
const symbols = { '÷':'/', '×':'*', '−':'-', '+':'+', '.':'.' };

export function createRemote(bridge, preferences, message) {
  const slider = $('volume-slide'), grid = $('num-grid');
  for (const key of ['⌫','÷','×','−','7','8','9','+','4','5','6','1','2','3','Enter','0','.']) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = key === 'Enter' ? 'primary' : 'secondary';
    if (key === '0') button.classList.add('num-wide');
    if (key === 'Enter' || key === '+') button.classList.add('num-tall');
    if (key === '⌫' || key in symbols) button.classList.add('num-op');
    if (key === '⌫') button.setAttribute('aria-label','Backspace');
    button.textContent = key;
    button.onclick = () => enqueue(key);
    grid.append(button);
  }
  for (const button of document.querySelectorAll('[data-slide]')) {
    button.onclick = () => enqueue(button.dataset.slide);
  }

  const seconds = $('seek-seconds');
  const seekStorage = 'unideck.seekSeconds';
  try {
    const saved = localStorage.getItem(seekStorage);
    if (['5','10','30'].includes(saved)) seconds.value = saved;
  } catch { /* Keep the default when storage is unavailable. */ }
  function seekHint() {
    $('music-hint').textContent = !bridge.ready ? 'ESP32に接続してください'
      : !(bridge.features & 128) ? 'Music操作には最新版のスケッチが必要です'
      : !bridge.pad ? '秒数移動には追加キー対応のスケッチが必要です'
      : seconds.value === '5' ? 'YouTubeの再生バーを選択してください（← / →）'
      : 'PCでYouTubeのプレーヤーを選択してください（J / L）';
  }
  seconds.onchange = () => {
    seekHint();
    try { localStorage.setItem(seekStorage, seconds.value); }
    catch { message('秒数はこの画面でのみ有効です',true); }
  };
  function seek(forward) {
    const five = seconds.value === '5';
    const key = five ? (forward ? '→' : '←') : (forward ? 'L' : 'J');
    enqueue(key, seconds.value === '30' ? 3 : 1);
  }
  $('seek-back').onclick = () => seek(false);
  $('seek-forward').onclick = () => seek(true);
  let generation = 0, running = false;
  const queue = [];
  function enqueue(key, count = 1) {
    if (!bridge.ready || document.hidden) return;
    if (queue.length + count > 20) { message('送信待ちです。少し待ってから入力してください',true); return; }
    for (let i = 0; i < count; ++i) queue.push(key);
    if (!running) void drain();
  }
  async function drain() {
    running = true;
    const session = generation;
    try {
      while (queue.length && session === generation && bridge.ready && !document.hidden) {
        const key = queue.shift();
        if (key === '⌫') await bridge.sendBackspace();
        else if (key === 'ESC') await bridge.sendKey(8,'Esc');
        else if (key in symbols) {
          const settings = preferences();
          await bridge.execute('legacy',legacyBytes(symbols[key],settings.os),{...settings,enter:false});
        } else {
          // Queue the complete chord before yielding, including every release.
          const shift = key === 'current';
          const usage = padKeys.get(shift ? 'F5' : key);
          const writes = [];
          if (shift) writes.push(bridge.sendKey(9,'Shift'));
          writes.push(bridge.writeInput('pad',Uint8Array.of(0,usage),key));
          writes.push(bridge.writeInput('pad',Uint8Array.of(0,0),key));
          if (shift) writes.push(bridge.sendKey(10,'Shift'));
          await Promise.all(writes);
        }
      }
    } catch (error) {
      queue.length = 0;
      message(error.message,true);
    } finally {
      running = false;
      if (queue.length && bridge.ready && !document.hidden) void drain();
    }
  }

  // The ESP32 exposes relative media keys, not the system volume level.
  let pending = 0, last = 0, adjusting = false;
  function center() {
    last = 0;
    slider.value = '0';
    $('volume-change').textContent = '左右にスライド';
  }
  async function volume() {
    adjusting = true;
    try {
      while (pending && bridge.ready && !bridge.busy && !document.hidden) {
        const step = Math.sign(pending);
        pending -= step;
        await bridge.sendKey(step > 0 ? 7 : 6,'音量');
        await new Promise(resolve => setTimeout(resolve,45));
      }
    } catch (error) { message(error.message,true); }
    finally { adjusting = false; pending = 0; }
  }
  slider.oninput = () => {
    const next = Number(slider.value);
    pending = Math.max(-12,Math.min(12,pending + next - last));
    last = next;
    $('volume-change').textContent = (next > 0 ? '+' : '') + next + ' 段階';
    if (!adjusting) void volume();
  };
  slider.onchange = center;
  slider.onpointercancel = () => { pending = 0; center(); };
  function reset() {
    generation++;
    queue.length = 0;
    pending = 0;
    center();
  }
  window.addEventListener('blur',reset);
  function update(extended) {
    if (!bridge.ready || document.hidden) reset();
    slider.disabled = !extended;
    const available = extended && !!bridge.pad;
    $('seek-back').disabled = $('seek-forward').disabled = !available;
    seekHint();
    const hint = !bridge.ready ? 'ESP32に接続してください' :
      !bridge.pad ? '追加キー対応のESP32スケッチが必要です' : '';
    const settings = preferences();
    const configured = settings.os && settings.layout;
    $('num-hint').textContent = hint || (configured ? 'PCの入力欄を選択してください' : '記号の入力には設定でPCと配列を選んでください');
    $('pp-hint').textContent = hint || 'Windows版PowerPointを前面にしてください';
    for (const button of grid.children) {
      button.disabled = !(available || (running && bridge.ready && bridge.pad && !document.hidden)) ||
        (!configured && button.textContent in symbols);
    }
    for (const button of document.querySelectorAll('[data-slide]')) button.disabled = !available;
  }
  return {update,reset};
}
