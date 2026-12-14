import { GOOGLE, padKeys, SERVICE, WRITE, STATUS, CAPS, CHUNK, MAX_BYTES, parseCaps, makeHeader, completionMs } from './core.js';

const MOUSE = '7f510005-6f3b-4f37-9d9a-6c7f5f11b001';
const PAD = '7f510007-6f3b-4f37-9d9a-6c7f5f11b001';
const KEY = '7f510006-6f3b-4f37-9d9a-6c7f5f11b001';
const errors = { 1: '処理中です', 2: '同じ操作IDは実行しません', 3: 'データ形式エラー',
  4: '容量を超えています', 5: 'データ順序エラー', 6: '入力形式エラー', 7: '受信が中断しました', 8: 'HID送出を中断しました' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function bounded(promise, ms = 10000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('通信が応答しません。結果不明です')), ms); })]); }
  finally { clearTimeout(timer); }
}
export class Bridge {
  constructor(onState, onProgress) {
    this.onState = onState; this.onProgress = onProgress; this.busy = false; this.ready = false; this.connecting = false;
  }
  async connect() {
    if (this.busy || this.connecting) return;
    if (!navigator.bluetooth) throw new Error('iPhoneではBluefyを使用してください');
    this.connecting = true; this.onState();
    let phase = '機器の選択';
    try {
      this.device = await navigator.bluetooth.requestDevice({ filters: [{ name: 'ESP-BVB Bridge', services: [SERVICE] }] });
      this.disconnectListener = () => this.disconnected();
      this.device.addEventListener('gattserverdisconnected', this.disconnectListener);
      phase = 'Bluetooth接続';
      const server = await bounded(this.device.gatt.connect());
      phase = 'BVBサービスの取得';
      const service = await bounded(server.getPrimaryService(SERVICE));
      // A separate read-only capability characteristic is mandatory. Never probe
      // old firmware by writing bytes into its text characteristic.
      phase = 'ファームウェアの確認';
      this.capability = await bounded(service.getCharacteristic(CAPS));
      const caps = parseCaps(await bounded(this.capability.readValue()));
      if (caps.state) throw new Error('ESP32が処理中です。後で再接続してください');
      this.boot = caps.boot; this.lastId = caps.lastId; this.features = caps.features;
      phase = 'ESP32の通知設定';
      this.status = await bounded(service.getCharacteristic(STATUS));
      this.listener = event => this.receive(event.target.value);
      this.status.addEventListener('characteristicvaluechanged', this.listener);
      await bounded(this.status.startNotifications());
      phase = '送信先の取得';
      this.writer = await bounded(service.getCharacteristic(WRITE));
      try {
        const mouse = await bounded(service.getCharacteristic(MOUSE), 2500);
        if (mouse?.uuid?.toLowerCase() === MOUSE) this.mouse = mouse;
      } catch { /* Older firmware can still send text. */ }
      try {
        const key = await bounded(service.getCharacteristic(KEY), 2500);
        if (key?.uuid?.toLowerCase() === KEY) this.key = key;
      } catch { /* Backspace requires the updated firmware. */ }
      if (this.key && (this.features & 128)) {
        try {
          const pad = await bounded(service.getCharacteristic(PAD), 2500);
          if (pad?.uuid?.toLowerCase() === PAD) this.pad = pad;
        } catch { /* Earlier sketches still support the original controls. */ }
      }
      if (!this.device.gatt.connected) throw new Error('Bluetooth接続が切れました');
      this.ready = true;
    } catch (error) {
      this.disconnect();
      if (phase === 'ファームウェアの確認' && error?.name === 'NotFoundError') {
        throw new Error('ESP32でBVB v2が見つかりません。最新版のスケッチへ更新してください');
      }
      const detail = error?.message || error?.name || (typeof error === 'string' && error) || '';
      throw new Error(detail ? `${phase}に失敗しました（${detail}）` : `${phase}に失敗しました`);
    } finally { this.connecting = false; this.onState(); }
  }
  disconnected() {
    if (this.ready && !this.pending) this.onProgress('切断されました');
    this.ready = false; this.inputWrite = null;
    this.pending?.reject(new Error('切断されました。結果不明です'));
    if (this.status && this.listener) this.status.removeEventListener('characteristicvaluechanged', this.listener);
    if (this.device && this.disconnectListener) this.device.removeEventListener('gattserverdisconnected', this.disconnectListener);
    this.writer = null; this.status = null; this.mouse = null; this.key = null; this.pad = null; this.features = 0;
    this.onState();
  }
  disconnect() { this.device?.gatt.disconnect(); this.disconnected(); }
  // Only wait on the previous operation. Reading another live queue after
  // awaiting can leave keyboard and mouse writes waiting on each other.
  async writeInput(channel, packet, label) {
    const target = this[channel], previous = this.inputWrite;
    const write = (async () => {
      if (previous) await previous;
      if (!this.ready || this[channel] !== target) throw new Error(label + 'を送信できません');
      await bounded(target.writeValueWithResponse(packet), 2000);
    })();
    this.inputWrite = write;
    try { await write; }
    catch (error) {
      if (this[channel] === target) this.disconnect();
      throw error;
    } finally {
      if (this.inputWrite === write) this.inputWrite = null;
    }
  }
  async sendMouse(x, y, wheel, click) {
    if (!this.ready || !this.mouse || this.busy) return;
    return this.writeInput('mouse', new Uint8Array([x, y, wheel, click]), 'Mouse');
  }
  async sendMouseAction(action, label) {
    if (!this.ready || !this.mouse || this.busy || !(this.features & 128)) throw new Error(label + 'を送信できません');
    return this.sendMouse(0, 0, 0, action);
  }
  async sendBackspace() { return this.sendKey(1, 'Backspace'); }
  async sendEnter() { return this.sendKey(2, '改行'); }
  async sendKey(command, label) {
    return this.sendKeyPacket(new Uint8Array([command]), label, command >= 3);
  }
  async sendGamepad(mask, mapping) {
    if (!(this.features & 128)) throw new Error('Game Padには更新したESP32スケッチが必要です');
    return this.sendKeyPacket(new Uint8Array([0x10, mask & 15, mapping ? 1 : 0]), 'Game Pad', true);
  }
  async sendKeyPacket(packet, label, extended = false) {
    if (!this.ready || !this.key || this.busy) throw new Error(`${label}を送信できません`);
    if (packet[0] === 2 && !(this.features & 64)) throw new Error('改行信号には更新したESP32スケッチが必要です');
    if (packet[0] === 8 && !(this.features & 128)) throw new Error('ESCには最新版ESP32スケッチが必要です');
    if (extended && !(this.features & 128)) throw new Error('この操作には更新したESP32スケッチが必要です');
    return this.writeInput('key', packet, label);
  }
  receive(v) {
    const p = this.pending;
    if (!p || v.byteLength !== 7 || v.getUint8(0) !== 0xc2 || v.getUint32(2, true) !== p.id) return;
    const type = v.getUint8(1);
    if (type === 1) { p.accepted = true; this.onProgress('ESP32で受付'); }
    else if (type === 2 && p.accepted) p.resolve();
    else if (type === 3) p.reject(new Error(errors[v.getUint8(6)] || 'ESP32エラー'));
  }
  async focusBrowser(waitMs) {
    // Use the existing held-key commands, then release both keys before typing.
    const key = this.key, pad = this.pad;
    const write = async (target, ...packet) => {
      if (!this.ready || key !== this.key || pad !== this.pad) throw new Error('接続が切れました');
      await bounded(target.writeValueWithResponse(Uint8Array.from(packet)), 2000);
    };
    await write(key, 11);
    try {
      await write(pad, 0, padKeys.get('L'));
      await sleep(35);
      await write(pad, 0, 0);
    } finally {
      await write(key, 12);
    }
    await sleep(waitMs);
    if (!this.ready || key !== this.key || pad !== this.pad || document.hidden) throw new Error('ブラウザ検索を中断しました');
  }
  async execute(kind, bytes, settings) {
    if (!this.ready || this.busy) throw new Error('未接続または処理中です');
    if (!['windows', 'mac'].includes(settings.os) || !['us', 'jis'].includes(settings.layout)) throw new Error('設定でPCを選択してください');
    const browser = kind === 'browser';
    if (browser) {
      if (settings.os !== 'windows') throw new Error('開いているブラウザでの検索はWindows専用です');
      if (!this.key || !this.pad) throw new Error('ブラウザ検索には追加キー対応のESP32スケッチが必要です');
      const url = new TextDecoder().decode(bytes);
      if (!url.startsWith(GOOGLE) || !/^(?:[A-Za-z0-9._-]|%[0-9A-F]{2})+$/.test(url.slice(GOOGLE.length))) throw new Error('検索語を確認してください');
      // The legacy operation types ASCII literally, with no Alt or Chrome launch.
      kind = 'legacy';
    }
    if (kind === 'generic' && (settings.os !== 'windows' || !(this.features & 8))) throw new Error('汎用版にはWindowsと更新したESP32スケッチが必要です');
    if (kind === 'configureHex' && (settings.os !== 'windows' || !(this.features & 16))) throw new Error('設定変更にはWindowsと更新したESP32スケッチが必要です');
    if (kind === 'resetHex' && (settings.os !== 'windows' || !(this.features & 32))) throw new Error('設定を戻すにはWindowsと更新したESP32スケッチが必要です');
    if (bytes.length > MAX_BYTES || (['open', 'configureHex', 'resetHex'].includes(kind) ? bytes.length !== 0 : bytes.length === 0)) throw new Error('送信容量を確認してください');
    this.busy = true; this.onState();
    let timer;
    try {
      if (this.inputWrite) await this.inputWrite;
      const caps = parseCaps(await bounded(this.capability.readValue()));
      if (caps.state || caps.boot !== this.boot) throw new Error('ESP32の状態が変わりました。再接続してください');
      const id = Math.max(caps.lastId, this.lastId) + 1;
      if (id > 0xffffffff) throw new Error('ESP32を再起動してください');
      if (browser) await this.focusBrowser(settings.focusMs);
      this.lastId = id;
      let resolve, reject;
      const completion = new Promise((res, rej) => { resolve = res; reject = rej; });
      // Observe early disconnects/errors even while awaiting a BLE write.
      completion.catch(() => {});
      this.pending = { id, resolve, reject, accepted: false };
      const packets = Math.ceil(bytes.length / CHUNK) + 2;
      const uploadBudget = 10000 + packets * 1200;
      const hidBudget = completionMs(kind, bytes, settings);
      timer = setTimeout(() => reject(new Error('応答待ちが終了しました。結果不明です')), uploadBudget + hidBudget);
      const write = async bytes => {
        if (!this.ready || this.pending?.id !== id) throw new Error('切断されました。結果不明です');
        await bounded(this.writer.writeValueWithResponse(bytes));
        await sleep(18);
      };
      const upload = async () => {
        await write(makeHeader(id, kind, settings, bytes.length));
        for (let offset = 0; offset < bytes.length; offset += CHUNK) {
          const chunk = bytes.slice(offset, offset + CHUNK), packet = new Uint8Array(7 + chunk.length);
          packet[0] = 0xb2; const v = new DataView(packet.buffer);
          v.setUint32(1, id, true); v.setUint16(5, offset, true); packet.set(chunk, 7);
          await write(packet);
        }
        const end = new Uint8Array(5); end[0] = 0xb3; new DataView(end.buffer).setUint32(1, id, true);
        await write(end);
      };
      // Race the whole upload as well: a hung write must not freeze the UI.
      await Promise.race([upload().then(() => completion), completion]);
    } catch (error) {
      this.disconnect(); // Uncertain execution requires deliberate reconnect, never retry.
      throw error;
    } finally { clearTimeout(timer); this.pending = null; this.busy = false; this.onState(); }
  }
}
