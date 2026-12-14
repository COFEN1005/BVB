import { padKeys } from './core.js';

const $ = id => document.getElementById(id);
const limit = 1024 * 1024;

// Rebuild only the fields understood by the editor. Never load executable content.
function layout(data, specials) {
  if (data?.format !== 'UniDeck' || !data.tab) throw new Error('UniDeckのタブファイルを選んでください。');
  if (data.version !== 1) throw new Error('このバージョンの .uni には対応していません。');
  const {name, parts} = data.tab;
  if (typeof name !== 'string' || !name.trim() || name.length > 18 ||
      !Array.isArray(parts) || !parts.length || parts.length > 1000)
    throw new Error('タブ名またはパーツ数が不正です。');
  return {name:name.trim(), parts:parts.map((p,i) => {
    const invalid = () => { throw new Error((i+1) + ' 番目のパーツの設定が不正です。'); };
    if (!p || typeof p.field !== 'boolean' || typeof p.name !== 'string' || p.name.length > 24) invalid();
    const {x,y,w,h,field,key,mouseSpeed,tap,reverseScroll} = p;
    if (![x,y,w,h].every(Number.isFinite) || x<0 || y<0 || w<=0 || h<=0 ||
        x+w>100.000001 || y+h>100.000001) invalid();
    if (!field && !specials.has(key) && !padKeys.has(key)) invalid();
    if (field && (!Number.isFinite(mouseSpeed) || mouseSpeed<.25 || mouseSpeed>4 ||
        typeof tap !== 'boolean' || typeof reverseScroll !== 'boolean')) invalid();
    // Earlier .uni files only stored the tap enable switch.
    const tapAction = p.tapAction === undefined ? (tap ? 'left' : 'off') : p.tapAction;
    if (field && !['left','right','off'].includes(tapAction)) invalid();
    return {x,y,w,h,field,name:p.name,key:field?'Q':key,
      mouseSpeed:field?mouseSpeed:1,tap:field?tapAction !== 'off':true,tapAction:field?tapAction:'left',reverseScroll:field?reverseScroll:false};
  })};
}

function uniqueName(name,decks) {
  const taken = new Set(['Keyboard','Mouse','Music','Game Pad',...decks.map(d=>d.name)]);
  let candidate = name;
  for (let n=2; taken.has(candidate); n++) {
    const suffix = ' (' + n + ')';
    candidate = name.slice(0,18-suffix.length).replace(/[\uD800-\uDBFF]$/,'') + suffix;
  }
  return candidate;
}

export function setupSharing({add,newDeck,place,specials,release,getDecks,current,busy,append}) {
  const dialog = $('uni-dialog'), notice = $('uni-notice'), input = $('uni-file');
  const download = $('uni-download'), share = $('uni-share'), confirm = $('uni-confirm');
  let pending, file, url, readId = 0;
  function show(section,heading) {
    for (const id of ['uni-start','uni-preview','uni-out']) $(id).hidden = id !== section;
    $('uni-heading').textContent = heading;
    notice.textContent = '';
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  function cleanup() {
    readId++;
    pending = file = null;
    input.value = '';
    $('uni-import').disabled = false;
    if (url) {
      const old = url;
      setTimeout(() => URL.revokeObjectURL(old), 60000);
      url = null;
      download.removeAttribute('href');
    }
  }
  dialog.onclose = cleanup;
  $('uni-close').onclick = () => dialog.close();
  add.onclick = () => {
    if (busy()) return;
    release();
    show('uni-start','タブを追加');
  };
  $('uni-new').onclick = () => { dialog.close(); newDeck(); };
  // Leave accept unset so iOS Files can select a custom extension.
  $('uni-import').onclick = () => { input.value = ''; input.click(); };
  input.onchange = async () => {
    const chosen = input.files[0];
    if (!chosen) return;
    const id = ++readId;
    $('uni-import').disabled = true;
    notice.textContent = '';
    try {
      if (!/\.uni$/i.test(chosen.name)) throw new Error('拡張子が .uni のファイルを選んでください。');
      if (chosen.size > limit) throw new Error('1 MB以下のファイルを選んでください。');
      const raw = await chosen.text();
      if (!dialog.open || id !== readId) return;
      const deck = layout(JSON.parse(raw.replace(/^\uFEFF/,'')),specials);
      deck.name = uniqueName(deck.name,getDecks());
      $('uni-name').textContent = deck.name;
      const map = $('uni-map'), list = $('uni-parts');
      map.replaceChildren(); list.replaceChildren();
      let fields = 0;
      for (const p of deck.parts) {
        const block = document.createElement('div');
        block.className = 'secondary deck-part' + (p.field?' field-pad':'');
        block.textContent = p.name || (p.field?'マウス':p.key);
        place(block,p); map.append(block);
        const item = document.createElement('li');
        item.textContent = (p.name ? p.name + ' → ' : '') + (p.field ?
          'マウス ' + p.mouseSpeed + '×' + (p.tap ? (p.tapAction === 'right' ? '・右クリック' : '・左クリック') : '・タップ無効') + (p.reverseScroll?'・反転':'') : p.key);
        list.append(item);
        if (p.field) fields++;
      }
      $('uni-summary').textContent = 'ボタン ' + (deck.parts.length-fields) + '個・マウス ' + fields + '個の設定';
      list.parentElement.open = false;
      pending = deck;
      show('uni-preview','インポートの確認');
    } catch (error) {
      if (id === readId) notice.textContent = error instanceof SyntaxError ? 'ファイルの内容を読み取れません。' : error.message;
    } finally { if (id === readId) $('uni-import').disabled = false; }
  };
  confirm.onclick = () => {
    if (!pending || busy()) return;
    if (append(pending)) dialog.close();
    else notice.textContent = '保存できません。ブラウザの空き容量を確認してください。';
  };
  $('deck-export').onclick = () => {
    if (!current() || busy()) return;
    release();
    const data = {format:'UniDeck',version:1,tab:current()};
    try {
      data.tab = layout(data,specials);
      const base = data.tab.name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/[. ]+$/,'') || 'UniDeck';
      const name = (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)?'_':'') + base + '.uni';
      file = new File([JSON.stringify(data)],name,{type:'application/octet-stream'});
      if (file.size > limit) throw new Error('タブが1 MBを超えています。');
      url = URL.createObjectURL(file);
      download.href = url; download.download = name;
      $('uni-filename').textContent = name;
      share.hidden = true;
      try { share.hidden = !(navigator.share && navigator.canShare?.({files:[file]})); } catch {}
      show('uni-out','エクスポート');
    } catch (error) {
      show(null,'エクスポートできません');
      notice.textContent = error.message;
    }
  };
  share.onclick = async () => {
    try { await navigator.share({files:[file]}); }
    catch (error) {
      if (error.name !== 'AbortError') notice.textContent = 'ダウンロード後にファイルアプリから共有してください。';
    }
  };
}
