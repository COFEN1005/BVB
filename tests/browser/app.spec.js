import { test, expect } from '@playwright/test';
import { installFakeBLE } from '../fake-ble.js';
import { defaults, searchURL, GOOGLE } from '../../dist/core.js';

async function setup(page, options = {}, settings = {}) {
  await page.addInitScript(installFakeBLE, options);
  await page.addInitScript(value => {
    if (!localStorage.getItem('bvb.settings.v2')) localStorage.setItem('bvb.settings.v2', JSON.stringify(value));
  }, { ...defaults, os: 'windows', layout: 'jis', ...settings });
  await page.goto('/');
}
async function connect(page) { await page.locator('#connect').click(); await expect(page.locator('#connection-label')).toHaveText('接続済み'); }
async function operationCount(page, count) { await expect.poll(() => page.evaluate(() => bleMock.operations.length)).toBe(count); }
async function finish(page) { await expect(page.locator('#message')).toContainText('HIDキー操作を送出'); }

test('OS is explicitly selected; first-use theme follows device and saved settings persist', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' }); await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('#settings-open').click(); await expect(page.locator('#os')).toHaveValue('');
  await page.locator('#os').selectOption('mac'); await page.locator('#layout').selectOption('us');
  await page.locator('#theme').selectOption('light'); await page.locator('#launch-ms').fill('4000');
  await page.locator('#phrase').fill('ブラウザを開く'); await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.reload(); await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.locator('#settings-open').click(); await expect(page.locator('#os')).toHaveValue('mac');
  await expect(page.locator('#layout')).toHaveValue('us'); await expect(page.locator('#launch-ms')).toHaveValue('4000');
  await expect(page.locator('#phrase')).toHaveValue('ブラウザを開く');
});

test('disconnected controls, connect and disconnect', async ({ page }) => {
  await setup(page); await page.locator('#text').fill('hello');
  await expect(page.locator('#send')).toBeDisabled(); await expect(page.locator('#chrome')).toBeDisabled();
  await connect(page); await expect(page.locator('#send')).toBeEnabled();
  await page.locator('#connect').click(); await expect(page.locator('#send')).toBeDisabled();
  await expect(page.locator('#connection-label')).toHaveText('未接続');
});

test('touchpad tap clicks and left button held during pad movement selects text', async ({ page }) => {
  await setup(page); await connect(page);
  await page.locator('#mouse-panel summary').click();
  const pad = page.locator('#mouse-pad');
  await pad.click();
  await expect.poll(() => page.evaluate(() => bleMock.mousePackets.length)).toBe(1);
  expect(await page.evaluate(() => bleMock.mousePackets[0])).toEqual([0, 0, 0, 1]);
  const left = page.locator('#mouse-left');
  await page.evaluate(() => {
    const left = document.getElementById('mouse-left'), pad = document.getElementById('mouse-pad');
    left.setPointerCapture = pad.setPointerCapture = () => {};
    const fire = (element, type, pointerId, x, y) => element.dispatchEvent(new PointerEvent(type,
      { bubbles: true, pointerId, button: 0, clientX: x, clientY: y }));
    fire(left, 'pointerdown', 11, 10, 10);
    fire(pad, 'pointerdown', 12, 100, 100);
    fire(pad, 'pointermove', 12, 160, 140);
    fire(pad, 'pointerup', 12, 160, 140);
    fire(left, 'pointerup', 11, 10, 10);
  });
  await expect(left).not.toHaveClass(/holding/);
  await expect.poll(() => page.evaluate(() => bleMock.mousePackets.some(p => p[3] === 4))).toBe(true);
  const packets = await page.evaluate(() => bleMock.mousePackets);
  const press = packets.findIndex(p => p[3] === 3), release = packets.findIndex(p => p[3] === 4);
  expect(press).toBeGreaterThan(0);
  expect(release).toBeGreaterThan(press);
  expect(packets.slice(press + 1, release + 1).some(p => p[0] || p[1])).toBe(true);
});

test('two fingers on the pad scroll without moving the pointer or clicking', async ({ page }) => {
  await setup(page); await connect(page);
  await page.locator('#mouse-panel summary').click();
  await page.evaluate(() => {
    const pad = document.getElementById('mouse-pad');
    pad.setPointerCapture = () => {};
    const fire = (type, pointerId, x, y) => pad.dispatchEvent(new PointerEvent(type,
      { bubbles: true, pointerId, button: 0, clientX: x, clientY: y }));
    fire('pointerdown', 21, 60, 100);
    fire('pointerdown', 22, 140, 100);
    fire('pointermove', 21, 60, 156);
    fire('pointermove', 22, 140, 156);
    fire('pointerup', 21, 60, 156);
    fire('pointerup', 22, 140, 156);
  });
  await expect.poll(() => page.evaluate(() => bleMock.mousePackets.length)).toBeGreaterThan(0);
  const packets = await page.evaluate(() => bleMock.mousePackets);
  expect(packets.some(p => p[2] !== 0)).toBe(true);
  expect(packets.every(p => p[0] === 0 && p[1] === 0 && p[3] === 0)).toBe(true);
});

test('scroll direction setting persists and reverses the right scroll strip', async ({ page }) => {
  await setup(page); await connect(page);
  await page.locator('#mouse-panel summary').click();
  const swipe = async () => page.evaluate(() => {
    const strip = document.getElementById('mouse-scroll');
    strip.setPointerCapture = () => {};
    const fire = (type, y) => strip.dispatchEvent(new PointerEvent(type,
      { bubbles: true, pointerId: 41, button: 0, clientX: 20, clientY: y }));
    fire('pointerdown', 100); fire('pointermove', 58); fire('pointerup', 58);
  });
  await swipe();
  await expect.poll(() => page.evaluate(() => bleMock.mousePackets.length)).toBe(1);
  expect(await page.evaluate(() => new Int8Array([bleMock.mousePackets[0][2]])[0])).toBeLessThan(0);
  await page.locator('#settings-open').click();
  await page.locator('#reverse-scroll').check();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.reload(); await connect(page);
  await page.locator('#settings-open').click();
  await expect(page.locator('#reverse-scroll')).toBeChecked();
  await page.locator('#settings-close').click();
  await page.locator('#mouse-panel summary').click();
  await swipe();
  await expect.poll(() => page.evaluate(() => bleMock.mousePackets.length)).toBe(1);
  expect(await page.evaluate(() => new Int8Array([bleMock.mousePackets[0][2]])[0])).toBeGreaterThan(0);
});

test('right click fires while a finger remains on the pad', async ({ page }) => {
  await setup(page); await connect(page);
  await page.locator('#mouse-panel summary').click();
  await page.evaluate(() => {
    const pad = document.getElementById('mouse-pad');
    const right = document.getElementById('mouse-right');
    pad.setPointerCapture = () => {};
    const fire = (element, type, pointerId, x, y) => element.dispatchEvent(new PointerEvent(type,
      { bubbles: true, pointerId, button: 0, clientX: x, clientY: y }));
    fire(pad, 'pointerdown', 31, 100, 100);
    fire(right, 'pointerdown', 32, 200, 20);
    fire(pad, 'pointermove', 31, 140, 120);
    fire(pad, 'pointerup', 31, 140, 120);
  });
  await expect.poll(() => page.evaluate(() => bleMock.mousePackets.some(p => p[3] === 2))).toBe(true);
  const packets = await page.evaluate(() => bleMock.mousePackets);
  expect(packets.filter(p => p[3] === 2)).toHaveLength(1);
  expect(packets.some(p => p[0] || p[1])).toBe(true);
});

test('PC Backspace button is outside mouse controls and uses the key characteristic', async ({ page }) => {
  await setup(page); await connect(page);
  const button = page.locator('#pc-backspace');
  await expect(button).toBeEnabled();
  expect(await page.evaluate(() => document.getElementById('mouse-panel').contains(document.getElementById('pc-backspace')))).toBe(false);
  await button.click();
  await expect.poll(() => page.evaluate(() => bleMock.keyPackets.length)).toBe(1);
  expect(await page.evaluate(() => bleMock.keyPackets[0])).toEqual([1]);
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(0);
});

test('older firmware leaves PC Backspace disabled while text remains available', async ({ page }) => {
  await setup(page, { noKey: true }); await connect(page);
  await expect(page.locator('#pc-backspace')).toBeDisabled();
  await page.locator('#text').fill('hello');
  await expect(page.locator('#send')).toBeEnabled();
});

test('Chrome opens without text and never sends a nonempty body', async ({ page }) => {
  await setup(page); await connect(page);
  await expect(page.locator('#send')).toBeDisabled(); await page.locator('#chrome').click(); await finish(page);
  await page.locator('#text').fill('本文は送らない'); await page.locator('#chrome').click(); await finish(page);
  const ops = await page.evaluate(() => bleMock.operations);
  expect(ops.map(o => o.op)).toEqual([1, 1]); expect(ops.map(o => o.bytes)).toEqual([[], []]);
  await expect(page.locator('#text')).toHaveValue('本文は送らない');
});

for (const os of ['mac', 'windows']) for (const enter of [false, true]) {
  test(`search wire data: ${os}, Enter ${enter}`, async ({ page }) => {
    await setup(page, {}, { os, enter }); await connect(page);
    const text = '日本語 abc 123 :/?=% &+# 😀\n次の行';
    await page.locator('#text').fill(text); await page.locator('#send').click(); await finish(page);
    const [op] = await page.evaluate(() => bleMock.operations);
    expect(op.op).toBe(2); expect(op.os).toBe(os === 'mac' ? 2 : 1); expect(op.enter).toBe(Number(enter));
    expect(new TextDecoder().decode(Uint8Array.from(op.bytes))).toBe(searchURL(text));
  });
}

test('4096-byte URL boundary is dynamic, not textarea character limit', async ({ page }) => {
  await setup(page); await connect(page);
  await page.locator('#text').fill('a'.repeat(4096 - GOOGLE.length));
  await expect(page.locator('#capacity')).toHaveText('4096 / 4096 B'); await expect(page.locator('#send')).toBeEnabled();
  await page.locator('#text').fill('a'.repeat(4097 - GOOGLE.length));
  await expect(page.locator('#send')).toBeDisabled(); await expect(page.locator('#capacity')).toHaveText('4097 / 4096 B');
  await page.locator('#text').fill('漢'.repeat(500)); await expect(page.locator('#send')).toBeDisabled();
});

test('legacy keeps Alt+X off Chrome search and rejects Mac Unicode', async ({ page }) => {
  await setup(page, {}, { target: 'legacy' }); await connect(page);
  await page.locator('#text').fill('漢'); await page.locator('#send').click(); await finish(page);
  expect(await page.evaluate(() => bleMock.operations[0].op)).toBe(3);
  await page.locator('#settings-open').click(); await page.locator('#os').selectOption('mac');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('#send')).toBeDisabled(); await expect(page.locator('#capacity')).toContainText('Windows専用');
});
test('generic Windows mode sends to the focused app without a Chrome URL', async ({ page }) => {
  await setup(page, {}, { target: 'generic' }); await connect(page);
  await page.locator('#text').fill('漢カabc');
  await page.locator('#send').click(); await finish(page);
  const [operation] = await page.evaluate(() => bleMock.operations);
  expect(operation.op).toBe(4);
  expect(operation.bytes).toEqual([30,54,70,50,50,59,30,51,48,65,66,59,97,98,99]);
  await page.locator('#text').fill('😀');
  await expect(page.locator('#send')).toBeDisabled();
  await expect(page.locator('#capacity')).toContainText('U+FFFF');
});
test('generic mode on older firmware remains unavailable without blocking Chrome', async ({ page }) => {
  await setup(page, { noGeneric: true }, { target: 'generic' }); await connect(page);
  await page.locator('#text').fill('漢');
  await expect(page.locator('#send')).toBeDisabled();
  await expect(page.locator('#generic-hint')).toBeVisible();
  await expect(page.locator('#chrome')).toBeEnabled();
});
test('Windows setup in settings requires confirmation before any BLE operation', async ({ page }) => {
  await setup(page); await connect(page);
  await page.locator('#settings-open').click();
  await expect(page.locator('#hex-setup')).toBeEnabled();
  await page.locator('#hex-setup').click();
  await expect(page.locator('#hex-confirm')).toBeVisible();
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(0);
  await page.locator('#hex-cancel').click();
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(0);
  await page.locator('#hex-setup').click();
  await page.locator('#hex-approve').click();
  await expect.poll(() => page.evaluate(() => bleMock.operations.length)).toBe(1);
  expect(await page.evaluate(() => bleMock.operations[0])).toMatchObject({ op: 5, bytes: [] });
  await expect(page.locator('#settings-message')).toContainText('再起動');
  await page.locator('#hex-reset').click();
  await expect(page.locator('#hex-confirm-description')).toContainText('値を削除');
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(1);
  await page.locator('#hex-cancel').click();
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(1);
  await page.locator('#hex-reset').click();
  await page.locator('#hex-approve').click();
  await expect.poll(() => page.evaluate(() => bleMock.operations.length)).toBe(2);
  expect(await page.evaluate(() => bleMock.operations[1])).toMatchObject({ op: 6, bytes: [] });
});
test('Windows setup is unavailable with old firmware or a Mac target', async ({ page }) => {
  await setup(page, { noConfigure: true }); await connect(page);
  await page.locator('#settings-open').click();
  await expect(page.locator('#hex-setup')).toBeDisabled();
  await expect(page.locator('#hex-reset')).toBeDisabled();
  await page.locator('#os').selectOption('mac');
  await expect(page.locator('#hex-setup')).toBeDisabled();
  await expect(page.locator('#hex-reset')).toBeDisabled();
});

test('busy survives acceptance; rapid clicks and edited input cannot interrupt', async ({ page }) => {
  await setup(page, { hold: true }); await connect(page); await page.locator('#text').fill('first');
  await page.locator('#send').evaluate(el => { el.click(); el.click(); }); await operationCount(page, 1);
  await expect(page.locator('#message')).toHaveText('ESP32で受付');
  await expect(page.locator('#send')).toBeDisabled(); await expect(page.locator('#chrome')).toBeDisabled();
  await page.locator('#text').fill('クロームを開いて'); await page.waitForTimeout(1300);
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(1);
  await page.evaluate(() => bleMock.finish()); await finish(page); await page.waitForTimeout(1300);
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(1);
});

test('phrase only matches the full field after stability and is not replayed', async ({ page }) => {
  await setup(page); await connect(page);
  await page.locator('#text').fill('今日はクロームを開いて調べたい'); await page.waitForTimeout(1300);
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(0);
  await page.locator('#text').fill(' ｸﾛｰﾑ を 開いて。');
  await page.waitForTimeout(500); expect(await page.evaluate(() => bleMock.operations.length)).toBe(0);
  await operationCount(page, 1); await finish(page);
  await page.locator('#text').fill('クロームを開いて！！'); await page.waitForTimeout(1300);
  await page.locator('#send').click(); expect(await page.evaluate(() => bleMock.operations.length)).toBe(1);
  expect(await page.evaluate(() => bleMock.operations[0].bytes)).toEqual([]);
  await page.locator('#clear').click(); await page.locator('#text').fill('クロームを開いて'); await operationCount(page, 2);
});

test('composition blocks phrase evaluation and button sends', async ({ page }) => {
  await setup(page); await connect(page);
  await page.locator('#text').dispatchEvent('compositionstart'); await page.locator('#text').fill('クロームを開いて');
  await expect(page.locator('#send')).toBeDisabled(); await page.waitForTimeout(1300);
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(0);
  await page.locator('#text').dispatchEvent('compositionend'); await operationCount(page, 1);
});

test('hidden and disconnected phrases never fire on return or reconnect', async ({ page }) => {
  await setup(page); await page.locator('#text').fill('クロームを開いて'); await connect(page); await page.waitForTimeout(1300);
  expect(await page.evaluate(() => bleMock.operations.length)).toBe(0);
  await page.locator('#clear').click();
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.locator('#text').fill('クロームを開いて'); await page.waitForTimeout(1300);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(1300); expect(await page.evaluate(() => bleMock.operations.length)).toBe(0);
});

test('a failed phrase preserves text without retry', async ({ page }) => {
  await setup(page, { disconnect: true }); await connect(page); await page.locator('#text').fill('クロームを開いて');
  await operationCount(page, 1); await expect(page.locator('#message')).toContainText('結果不明');
  await expect(page.locator('#text')).toHaveValue('クロームを開いて');
  await connect(page); await page.waitForTimeout(1300); expect(await page.evaluate(() => bleMock.operations.length)).toBe(1);
});

test('old firmware receives no new command or text', async ({ page }) => {
  await setup(page, { old: true }); await page.locator('#connect').click();
  await expect(page.locator('#message')).toContainText('更新'); await expect(page.locator('#chrome')).toBeDisabled();
  expect(await page.evaluate(() => bleMock.frames.length)).toBe(0);
});

for (const theme of ['light', 'dark']) test(`capture ${theme} at phone and narrow widths`, async ({ page }) => {
  await setup(page, {}, { theme }); await connect(page);
  await page.locator('#text').fill('週末の小さな旅\n海が見えるカフェを探す。');
  await page.screenshot({ path: `docs/screenshots/${theme}.png`, fullPage: true });
  await page.locator('#settings-open').click();
  await page.screenshot({ path: `docs/screenshots/${theme}-settings.png`, fullPage: true });
  await page.locator('#settings-close').click();
  for (const width of [320, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});
