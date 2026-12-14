import { setupSharing } from './sharing.js';
import { padKeys } from './core.js';

const $ = id => document.getElementById(id);
const storage = 'unideck.layouts.v1';
const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
const title = p => p.name || (p.field ? 'マウス' : p.key);
const specials = new Map([
  ['SPACE', [9,10]], ['左クリック',[3,4]], ['右クリック',[7,8]],
  ['SHIFT',[9,10,'key']], ['CTRL',[11,12,'key']], ['ESC',[8,0,'key']], ['Backspace',[1,0,'key']]
]);

export function createEditor({bridge, message, bindMouseSurface, resetMouse, selectTab, preferences}) {
  const panel = $('panel-custom'), board = $('deck-board'), add = $('deck-add');
  let decks = [], index = -1, draft = null, selected, gesture;
  try {
    const data = JSON.parse(localStorage.getItem(storage));
    if (Array.isArray(data)) decks = data.filter(d => typeof d?.name === 'string' && Array.isArray(d.parts));
  } catch { /* Editing remains available when storage is disabled. */ }
  const held = new Map(), slots = new Set();
  const fail = error => message(error.message, true);
  function press(key) {
    if (!bridge.ready || bridge.busy || document.hidden) return;
    if (specials.has(key)) {
      const [down, up, channel] = specials.get(key);
      if (!(bridge.features & 128) || !(channel ? bridge.key : bridge.mouse)) return;
      const send = code => channel ? bridge.sendKey(code,key) : bridge.sendMouse(0,0,0,code);
      send(down).catch(fail);
      return () => { if (up && bridge.ready) send(up).catch(fail); };
    }
    if (!bridge.pad) { message('追加キー対応のESP32スケッチが必要です',true); return; }
    const slot = [0,1,2].find(n => !slots.has(n));
    if (slot === undefined) { message('割り当てキーは同時に3つまで押せます',true); return; }
    const send = usage => bridge.writeInput('pad',new Uint8Array([slot,usage]),key).catch(fail);
    slots.add(slot);
    send(padKeys.get(key));
    return () => { slots.delete(slot); if (bridge.ready && bridge.pad) send(0); };
  }
  function bindButton(button,key) {
    let pointer;
    button.onpointerdown = e => {
      if (e.button !== 0 || pointer !== undefined) return;
      let state = held.get(key);
      if (!bridge.ready) { message('ESP32に接続してください',true); return; }
      if (!state) {
        const release = press(key);
        if (!release) return;
        state = {release,buttons:new Set()};
        held.set(key,state);
      }
      pointer = e.pointerId;
      button.setPointerCapture(pointer);
      button.classList.add('holding');
      state.buttons.add(button);
    };
    button.onpointerup = button.onpointercancel = button.onlostpointercapture = e => {
      if (e.pointerId !== pointer) return;
      pointer = undefined;
      button.classList.remove('holding');
      const state = held.get(key);
      if (state && state.buttons.delete(button) && !state.buttons.size) {
        held.delete(key); state.release();
      }
    };
  }
  function release() {
    for (const state of held.values()) state.release();
    held.clear();
    if (!panel.hidden) { resetMouse(); render(); }
  }
  function persist(next) {
    try { localStorage.setItem(storage,JSON.stringify(next)); decks = next; return true; }
    catch { message('保存できません。ブラウザのストレージ設定を確認してください',true); return false; }
  }
  function tabs() {
    document.querySelectorAll('[data-deck]').forEach(el => el.remove());
    decks.forEach((deck,i) => {
      const tab = document.createElement('button');
      tab.className = 'mode-tab'; tab.dataset.tab = 'custom'; tab.dataset.deck = i;
      tab.textContent = deck.name;
      tab.setAttribute('role','tab'); tab.setAttribute('aria-controls','panel-custom');
      tab.setAttribute('aria-selected','false');
      add.before(tab);
    });
  }
  function show(i) {
    index = i;
    render();
  }
  function editing(value) {
    draft = value;
    selected = null;
    panel.classList.toggle('editing',!!draft);
    for (const el of document.querySelectorAll('.mode-tab,#deck-add,#settings-open')) el.disabled = !!draft;
    message(draft ? 'ドラッグで移動・右下でサイズ変更・タップで設定' : '');
    render();
  }
  function openSaved(i) {
    tabs();
    selectTab(i < 0 ? $('tab-keyboard') : document.querySelector('[data-deck="' + i + '"]'));
  }
  function newDeck() {
    if (bridge.busy) return;
    index = decks.length;
    const tab = document.createElement('button');
    tab.className = 'mode-tab'; tab.dataset.tab = 'custom'; tab.dataset.deck = index;
    tab.textContent = 'カスタム ' + (index + 1);
    add.before(tab);
    selectTab(tab);
    editing({name:tab.textContent,parts:[]});
    options();
  };
  setupSharing({
    add, newDeck, place, specials, release, getDecks: () => decks, current: () => decks[index],
    busy: () => bridge.busy || !!draft,
    append(deck) {
      if (!persist([...decks,deck])) return false;
      openSaved(decks.length - 1);
      message('「' + deck.name + '」を追加しました');
      return true;
    }
  });
  $('deck-edit').onclick = () => {
    release();
    editing(JSON.parse(JSON.stringify(decks[index])));
  };
  $('deck-save').onclick = () => {
    if (!draft.parts.length) { message('ボタンかマウスを追加してください',true); return; }
    const next = decks.slice(); next[index] = draft;
    if (!persist(next)) return;
    editing(null); openSaved(index); message('この端末に保存しました');
  };
  $('deck-cancel').onclick = () => {
    editing(null); openSaved(decks[index] ? index : -1);
  };
  function place(el,p) {
    for (const [prop,key] of [['left','x'],['top','y'],['width','w'],['height','h']]) el.style[prop] = p[key] + '%';
  }
  function render() {
    gesture = null;
    board.replaceChildren();
    const deck = draft || decks[index];
    if (!deck) return;
    $('deck-title').textContent = deck.name;
    for (const p of deck.parts) {
      const el = document.createElement('button');
      el.className = 'secondary deck-part' + (p.field ? ' field-pad' : '');
      const label = document.createElement('span'); label.textContent = title(p); el.append(label);
      el.oncontextmenu = e => e.preventDefault();
      place(el,p); board.append(el);
      if (draft) bindDrag(el,p);
      else if (p.field) bindMouseSurface(el,false,p);
      else bindButton(el,p.key);
    }
  }
  function highlight(el) {
    board.querySelector('.selected')?.classList.remove('selected');
    board.querySelector('.deck-grip')?.remove();
    el.classList.add('selected');
    const grip = document.createElement('b'); grip.className = 'deck-grip'; grip.textContent = '↘'; el.append(grip);
  }
  function bindDrag(el,p) {
    if (selected === p) highlight(el);
    el.onpointerdown = e => {
      if (gesture || e.button !== 0) return;
      const resize = e.target.classList.contains('deck-grip');
      el.setPointerCapture(e.pointerId);
      if (selected !== p) { selected = p; highlight(el); }
      gesture = {id:e.pointerId,resize,start:{...p},rect:board.getBoundingClientRect(),x:e.clientX,y:e.clientY};
    };
    el.onpointermove = e => {
      const g = gesture;
      if (!g || g.id !== e.pointerId) return;
      const dx = e.clientX-g.x, dy = e.clientY-g.y;
      if (!g.moved && Math.hypot(dx,dy)<4) return;
      g.moved = true;
      const a = g.start, w = g.rect.width, h = g.rect.height;
      if (g.resize) {
        p.w = Math.min(100-a.x, Math.max(4400/w,a.w+100*dx/w));
        p.h = Math.min(100-a.y, Math.max(4400/h,a.h+100*dy/h));
      } else {
        p.x = clamp(a.x+100*dx/w,0,100-a.w);
        p.y = clamp(a.y+100*dy/h,0,100-a.h);
      }
      place(el,p);
    };
    el.onpointerup = el.onpointercancel = el.onlostpointercapture = e => {
      if (gesture?.id !== e.pointerId) return;
      const tap = !gesture.moved && e.type === 'pointerup';
      gesture = null;
      if (tap) configure(p);
    };
    el.onclick = e => { if (!e.detail && !e.pointerType && !partDialog.open) configure(p); };
  }
  for (const key of [...specials.keys(),...padKeys.keys()]) $('part-key').add(new Option(key,key));
  const partDialog = $('part-dialog'), deckDialog = $('deck-dialog');
  for (const dialog of [partDialog,deckDialog]) dialog.querySelector('.icon').onclick = () => dialog.close();
  const speed = $('part-speed');
  speed.oninput = () => { $('part-speed-label').textContent = speed.value + '×'; };
  let minWidth, minHeight;
  function configure(p) {
    selected = p;
    // The software keyboard can shrink the board while the dialog is open.
    minWidth = Math.min(100,4400/Math.max(1,board.clientWidth));
    minHeight = Math.min(100,4400/Math.max(1,board.clientHeight));
    $('part-title').textContent = p.field ? 'マウスフィールド' : 'ボタン設定';
    $('part-name').value = p.name;
    $('part-key-row').style.display = p.field ? 'none' : '';
    $('part-key').value = p.key;
    $('part-mouse').hidden = !p.field;
    speed.value = p.mouseSpeed; speed.oninput();
    $('part-tap').value = p.tap === false ? 'off' : p.tapAction || 'left';
    $('part-reverse').checked = p.reverseScroll;
    $('part-width').value = +p.w.toFixed(2);
    $('part-height').value = +p.h.toFixed(2);
    $('part-delete').hidden = !draft.parts.includes(p);
    partDialog.showModal();
  }
  function insert(field) {
    const n = draft.parts.length;
    const pref = preferences();
    const w = field ? 52 : Math.min(100,Math.max(20,6400/board.clientWidth));
    const h = Math.min(100,Math.max(field ? 48 : 16,5200/board.clientHeight));
    let x = 0, y = 0, found = false;
    for (let top=0;top+h<=100 && !found;top+=2) {
      for (let left=0;left+w<=100;left+=2) {
        if (draft.parts.every(p => left+w+1<=p.x || p.x+p.w+1<=left || top+h+1<=p.y || p.y+p.h+1<=top)) {
          x=left; y=top; found=true; break;
        }
      }
    }
    if (!found) { x=(100-w)/2; y=(100-h)/2; }
    configure({field,x,y,w,h,name:'',key:['Q','E','R'][n%3],mouseSpeed:pref.mouseSpeed,reverseScroll:pref.reverseScroll,tap:pref.tapAction !== 'off',tapAction:pref.tapAction});
  }
  $('deck-button').onclick = () => insert(false);
  $('deck-field').onclick = () => insert(true);
  $('part-form').onsubmit = e => {
    e.preventDefault();
    const p = selected;
    p.name = $('part-name').value.trim(); p.key = $('part-key').value;
    p.mouseSpeed = Number(speed.value); p.tapAction = $('part-tap').value; p.tap = p.tapAction !== 'off'; p.reverseScroll = $('part-reverse').checked;
    p.w = clamp(Number($('part-width').value),minWidth,100);
    p.h = clamp(Number($('part-height').value),minHeight,100);
    p.x = Math.min(p.x,100-p.w); p.y = Math.min(p.y,100-p.h);
    if (!draft.parts.includes(p)) draft.parts.push(p);
    partDialog.close(); render();
  };
  $('part-delete').onclick = () => {
    draft.parts = draft.parts.filter(p => p !== selected);
    selected = null; partDialog.close(); render();
  };
  function options() {
    $('deck-name').value = draft.name;
    $('deck-delete').hidden = !decks[index];
    $('part-list').replaceChildren();
    draft.parts.forEach((p,i) => {
      const item = document.createElement('button');
      item.className = 'secondary'; item.textContent = (i+1) + '  ' + title(p);
      item.onclick = () => { deckDialog.close(); configure(p); };
      $('part-list').append(item);
    });
    deckDialog.showModal();
  }
  $('deck-options').onclick = options;
  $('deck-form').onsubmit = e => {
    e.preventDefault();
    draft.name = $('deck-name').value.trim() || draft.name;
    document.querySelector('[data-deck="' + index + '"]').textContent = draft.name;
    deckDialog.close();
  };
  $('deck-delete').onclick = () => {
    if (!confirm('「' + decks[index].name + '」を削除しますか？')) return;
    if (!persist(decks.filter((_,i) => i !== index))) return;
    deckDialog.close(); editing(null); openSaved(-1);
  };
  tabs();
  window.addEventListener('blur', () => { if (!draft && !panel.hidden) release(); });
  window.addEventListener('pagehide', () => { if (!draft && !panel.hidden) release(); });
  return {show,release,editing:() => !!draft,dragging:() => held.has('左クリック') || held.has('右クリック')};
}
