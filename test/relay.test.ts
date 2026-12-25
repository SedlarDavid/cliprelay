import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import decodeQR from 'qr/decode.js';
import { preview, type PreviewServer } from 'vite';

/** Set to a folder to keep screenshots of each screen. */
const shots = process.env.SHOTS;

let server: PreviewServer;
let browser: Browser;
let contexts: BrowserContext[] = [];
let problems: string[] = [];
let origin = '';

before(async () => {
  server = await preview({ preview: { port: 4199, strictPort: true, host: '127.0.0.1' } });
  // Counts as secure like localhost, but the page offers its QR code only when it is not plain localhost.
  origin = 'http://cliprelay.localhost:4199';
  browser = await chromium.launch({ channel: 'chrome' });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

beforeEach(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  contexts = [];
  problems = [];
});

type Options = Parameters<Browser['newContext']>[0];

/** Stands in for a network or browser that allows no direct connection. */
const withoutWebRtc = () => void delete (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection;

async function openPage(options: Options = {}, address = origin, setup?: () => void): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...options });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  contexts.push(context);
  if (setup) await context.addInitScript(setup);
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  await page.goto(address);
  return page;
}

async function computer(options?: Options, setup?: () => void): Promise<Page> {
  const page = await openPage(options, origin, setup);
  await page.waitForFunction(() => document.getElementById('own-code')?.textContent?.length === 4);
  return page;
}

/** Reads a QR code from a screenshot, the way a camera would see it. */
async function scan(png: Buffer): Promise<string> {
  const page = await browser.newPage();
  const image = await page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return { width, height, data: Array.from(context.getImageData(0, 0, width, height).data) };
  }, png.toString('base64'));
  await page.close();
  return decodeQR({ ...image, data: Uint8ClampedArray.from(image.data) });
}

const codeOf = async (page: Page) => (await page.textContent('#own-code')) ?? '';

const shows = (page: Page, selector: string, text: string) =>
  page.waitForFunction(([s, t]) => document.querySelector(s!)?.textContent === t, [selector, text], { timeout: 8000 });

const includes = (page: Page, selector: string, text: string) =>
  page.waitForFunction(
    ([s, t]) => document.querySelector(s!)?.textContent?.includes(t!),
    [selector, text],
    { timeout: 8000 },
  );

async function connect(mac: Page, windows: Page): Promise<string> {
  const code = await codeOf(mac);
  await windows.locator('#peer-code').pressSequentially(code.toLowerCase());
  await Promise.all([mac.waitForSelector('#outgoing'), windows.waitForSelector('#outgoing')]);
  return code;
}

async function connectDirectly(mac: Page, windows: Page): Promise<string> {
  const code = await connect(mac, windows);
  await Promise.all([mac, windows].map((page) => includes(page, '#status', 'Connected directly')));
  return code;
}

/** `windows` must have been opened without WebRTC. Pressing its relay button switches both sides. */
async function connectByRelay(mac: Page, windows: Page): Promise<string> {
  const code = await connect(mac, windows);
  await windows.click('#use-relay');
  await Promise.all([mac, windows].map((page) => includes(page, '#status', 'through the relay')));
  return code;
}

async function assertNothingStored(): Promise<void> {
  for (let i = 0; i < 40 && (await stored()) !== 'null'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await stored(), 'null');
}

async function stored(): Promise<string> {
  const response = await fetch('http://127.0.0.1:9000/.json?ns=demo-cliprelay-default-rtdb', {
    headers: { Authorization: 'Bearer owner' },
  });
  return response.text();
}

test('text streams both ways directly, copies exactly, and never reaches the database', async () => {
  const [mac, windows] = [await computer(), await computer({ colorScheme: 'dark' })];
  if (shots) await mac.screenshot({ path: `${shots}/1-pair-light.png` });
  if (shots) await windows.screenshot({ path: `${shots}/2-pair-dark.png` });
  const waiting = await stored();
  assert.match(waiting, /"commit"/);
  assert.doesNotMatch(waiting, /"pub"/, 'a waiting device shows only its commitment');
  await connectDirectly(mac, windows);
  const check = await mac.textContent('#check');
  assert.match(check ?? '', /^\d{3} \d{3}$/);
  assert.equal(await windows.textContent('#check'), check);
  await assertNothingStored();

  await mac.locator('#outgoing').pressSequentially('ipconfig /flushdns', { delay: 10 });
  await shows(windows, '#incoming', 'ipconfig /flushdns');

  const log = 'Error 0x80070005: přístup odepřen\n  at <img src=x onerror=alert(1)>\n\nC:\\Windows\\Temp\n';
  await windows.locator('#outgoing').fill(log);
  await shows(mac, '#incoming', log);

  await mac.click('#copy');
  await shows(mac, '#copy', 'Copied');
  assert.equal(await mac.evaluate(() => navigator.clipboard.readText()), log);

  assert.equal(await stored(), 'null');

  if (shots) await mac.screenshot({ path: `${shots}/3-relay-light.png` });
  if (shots) await windows.screenshot({ path: `${shots}/4-relay-dark.png` });

  await mac.click('#clear');
  await shows(windows, '#incoming', '');
  assert.deepEqual(problems, []);
});

test('without a direct connection, text waits for the relay button and is stored only encrypted', async () => {
  const [mac, windows] = [await computer(), await computer({}, withoutWebRtc)];
  await connect(mac, windows);
  await includes(windows, '#status', 'No direct connection');
  if (shots) await windows.screenshot({ path: `${shots}/12-blocked.png` });
  await windows.locator('#outgoing').fill('waiting for permission');
  await windows.waitForTimeout(400);
  assert.equal(await mac.textContent('#incoming'), '', 'nothing is sent before the button is pressed');

  await windows.click('#use-relay');
  await shows(mac, '#incoming', 'waiting for permission');
  await mac.locator('#outgoing').fill('answer through the relay');
  await shows(windows, '#incoming', 'answer through the relay');
  await includes(mac, '#status', 'through the relay');
  const database = await stored();
  assert.match(database, /"ct"/);
  assert.doesNotMatch(database, /waiting for|answer through/);
  assert.deepEqual(problems, []);
});

test('a direct connection that never opens offers the relay', async () => {
  const mac = await computer();
  const windows = await openPage({}, origin, () => {
    // Without a TURN server this policy leaves no address to connect to.
    const Native = RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends Native {
      constructor(config?: RTCConfiguration) {
        super({ ...config, iceTransportPolicy: 'relay' });
      }
    };
  });
  await windows.clock.install();
  await windows.reload();
  await windows.waitForFunction(() => document.getElementById('own-code')?.textContent?.length === 4);
  await connect(mac, windows);
  await includes(windows, '#status', 'Connecting directly');
  await windows.clock.runFor(13_000);
  await includes(windows, '#status', 'No direct connection');
  await windows.click('#use-relay');
  await windows.locator('#outgoing').fill('got through');
  await shows(mac, '#incoming', 'got through');
});

test('a third computer is turned away and a wrong code is explained', async () => {
  const [mac, windows, third] = [await computer(), await computer({}, withoutWebRtc), await computer()];
  const code = await connectByRelay(mac, windows);

  await third.locator('#peer-code').pressSequentially(code);
  await includes(third, '#join-note', 'already in use');
  await third.locator('#peer-code').fill('AAAA');
  await includes(third, '#join-note', 'No device is showing AAAA');
  await third.locator('#peer-code').fill(await codeOf(third));
  await includes(third, '#join-note', 'the code of this device');

  // The refused computer closing its page must not cut off the pair.
  await third.close();
  await mac.locator('#outgoing').fill('still here');
  await shows(windows, '#incoming', 'still here');
});

test('large text arrives whole and oversized text is refused', async () => {
  // Two bytes a letter, so the pieces it travels in also cut letters in half.
  const large = 'ř'.repeat(128 * 1024 - 1) + 'xy';
  for (const direct of [true, false]) {
    const [mac, windows] = [await computer(), await computer({}, direct ? undefined : withoutWebRtc)];
    await (direct ? connectDirectly : connectByRelay)(mac, windows);
    await mac.locator('#outgoing').fill(large);
    await shows(windows, '#incoming', large);
    await mac.locator('#outgoing').fill(`${large}z`);
    await includes(mac, '#status', 'Not sent');
  }
});

test('closing a page tells the other side and leaves nothing stored', async () => {
  for (const direct of [true, false]) {
    const [mac, windows] = [await computer(), await computer({}, direct ? undefined : withoutWebRtc)];
    await (direct ? connectDirectly : connectByRelay)(mac, windows);
    await windows.locator('#outgoing').fill('last words');
    await shows(mac, '#incoming', 'last words');
    await windows.reload();
    await includes(mac, '#status', 'The other device is gone');
    assert.equal(await mac.textContent('#incoming'), 'last words');
    await Promise.all([windows.close(), mac.close()]);
    await assertNothingStored();
  }
});

test('a dropped relay connection recovers and delivers what was typed meanwhile', async () => {
  const mac = await computer();
  const context = await browser.newContext();
  contexts.push(context);
  await context.addInitScript(withoutWebRtc);
  const windows = await context.newPage();
  let cut = () => {};
  let offline = false;
  await windows.routeWebSocket(/\/\.ws\?/, (socket) => {
    if (offline) return void socket.close();
    socket.connectToServer();
    cut = () => void socket.close();
  });
  await windows.goto(origin);
  await windows.waitForFunction(() => document.getElementById('own-code')?.textContent?.length === 4);
  await connectByRelay(mac, windows);

  offline = true;
  cut();
  await includes(windows, '#status', 'This device is offline');
  await windows.locator('#outgoing').fill('typed while offline');
  await mac.locator('#outgoing').fill('sent while you were away');
  offline = false;
  await windows.waitForFunction(
    () => document.getElementById('incoming')?.textContent === 'sent while you were away',
    undefined,
    { timeout: 30_000 },
  );
  await shows(mac, '#incoming', 'typed while offline');
  await includes(mac, '#status', 'Connected');
});

test('a phone pairs by scanning the QR code', async () => {
  const mac = await computer({ colorScheme: 'dark', deviceScaleFactor: 2 });
  const link = await scan(await mac.locator('#qr svg').screenshot());
  assert.equal(link, `${origin}/#${await codeOf(mac)}`);

  const phone = await openPage(
    { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    link,
  );
  await Promise.all([mac.waitForSelector('#outgoing'), phone.waitForSelector('#outgoing')]);
  assert.equal(new URL(phone.url()).hash, '');
  assert.equal(await phone.textContent('#check'), await mac.textContent('#check'));

  await phone.locator('#outgoing').fill('sent from the phone');
  await shows(mac, '#incoming', 'sent from the phone');
  await mac.locator('#outgoing').fill('https://example.com/a/long/link?to=open&on=the-phone');
  await shows(phone, '#incoming', 'https://example.com/a/long/link?to=open&on=the-phone');
  await phone.tap('#copy');
  await shows(phone, '#copy', 'Copied');
  if (shots) await phone.screenshot({ path: `${shots}/5-relay-phone.png` });
  const other = await computer({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  if (shots) await other.screenshot({ path: `${shots}/6-pair-phone.png` });
  assert.deepEqual(problems, []);
});

test('a device that never answers is reported', async () => {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(origin);
  await page.waitForFunction(() => document.getElementById('own-code')?.textContent?.length === 4);
  const slot = 'http://127.0.0.1:9000/rooms/BCDF/host.json?ns=demo-cliprelay-default-rtdb';
  await fetch(slot, { method: 'PUT', body: JSON.stringify({ commit: 'a'.repeat(44), at: { '.sv': 'timestamp' } }) });
  try {
    await page.locator('#peer-code').pressSequentially('BCDF');
    await includes(page, '#join-note', 'Connecting');
    await page.waitForTimeout(300);
    await page.clock.runFor(11_000);
    await includes(page, '#join-note', 'BCDF did not answer');
  } finally {
    await fetch(slot, { method: 'DELETE' });
  }
});

test('an unused code expires, frees its connection, and can be replaced', async () => {
  const context = await browser.newContext();
  contexts.push(context);
  const mac = await context.newPage();
  const sockets: { isClosed(): boolean }[] = [];
  mac.on('websocket', (socket) => sockets.push(socket));
  await mac.clock.install();
  await mac.goto(origin);
  await mac.waitForFunction(() => document.getElementById('own-code')?.textContent?.length === 4);
  const first = await codeOf(mac);
  await mac.clock.runFor(10 * 60_000 + 1000);
  await includes(mac, '#own-note', 'expired');
  await assertNothingStored();
  await mac.waitForTimeout(200);
  assert.ok(sockets.every((socket) => socket.isClosed()));
  if (shots) await mac.screenshot({ path: `${shots}/14-expired.png` });

  await mac.click('#new-code');
  await mac.waitForFunction(() => document.getElementById('own-code')?.textContent?.length === 4);
  assert.notEqual(await codeOf(mac), first);
  const windows = await computer();
  await connectDirectly(mac, windows);
});

test('a device that announces more text than allowed is cut off', async () => {
  const mac = await computer();
  const other = await computer({}, () => {
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data: never) {
      send.call(this, (typeof data === 'string' ? '99999999999' : data) as never);
    };
  });
  await connectDirectly(mac, other);
  await other.locator('#outgoing').fill('x');
  await includes(mac, '#status', 'The other device is gone');
  assert.equal(await mac.textContent('#incoming'), '');
  assert.deepEqual(problems, []);
});

test('the landing text is there for visitors and search engines, and gone once paired', async () => {
  const response = await fetch(`http://127.0.0.1:4199/`);
  assert.equal(response.headers.get('x-robots-tag'), null);
  const html = await response.text();
  const site = html.match(/rel="canonical" href="([^"]+)"/)?.[1] ?? '';
  assert.match(site, /^https:\/\/.+\/$/);
  assert.match(html, /Firebase, a Google\s+service/, 'names who runs the database');
  assert.match(html, /<meta name="description" content="[^"]{50,160}"/);
  for (const path of ['robots.txt', 'sitemap.xml']) {
    assert.ok((await (await fetch(`http://127.0.0.1:4199/${path}`)).text()).includes(site), `${path} names ${site}`);
  }
  assert.equal((await fetch('http://127.0.0.1:4199/og-image.png')).headers.get('content-type'), 'image/png');

  const [mac, phone] = [await computer(), await computer({ viewport: { width: 390, height: 844 }, isMobile: true })];
  assert.equal(await mac.locator('h1:visible').count(), 1);
  const coffee = mac.getByRole('link', { name: 'Buy me a coffee' });
  assert.equal(await coffee.count(), 2);
  assert.equal(await coffee.first().getAttribute('href'), 'https://ko-fi.com/sedlardavid');
  assert.equal(await coffee.first().getAttribute('target'), '_blank', 'leaving the page would end the pairing');
  for (const page of [mac, phone]) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
  }
  assert.equal(await mac.getByRole('link', { name: 'GitHub' }).getAttribute('target'), '_blank');
  if (shots) await mac.screenshot({ path: `${shots}/10-landing.png`, fullPage: true });
  if (shots) await phone.screenshot({ path: `${shots}/11-landing-phone.png`, fullPage: true });

  await connect(mac, phone);
  assert.equal(await mac.locator('#about').isVisible(), false);
  assert.ok(await mac.evaluate(() => document.documentElement.scrollHeight <= innerHeight));
  assert.deepEqual(problems, []);
});
