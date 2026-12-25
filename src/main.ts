import './styles.css';
import { CODE_LENGTH, isCode, normalizeCode } from './code.ts';
import { byteLength } from './crypto.ts';
import { MAX_BYTES } from './direct.ts';
import { renderQr } from './qr.ts';
import { abandon, hostRoom, JoinError, joinRoom, type Link, type Room, type RoomEvents } from './room.ts';

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const homeView = element('home');
const relayView = element('relay');
const ownCode = element('own-code');
const ownNote = element('own-note');
const newCodeButton = element<HTMLButtonElement>('new-code');
const qr = element('qr');
const peerCode = element<HTMLInputElement>('peer-code');
const joinNote = element('join-note');
const outgoing = element<HTMLTextAreaElement>('outgoing');
const incoming = element('incoming');
const clearButton = element<HTMLButtonElement>('clear');
const copyButton = element<HTMLButtonElement>('copy');
const statusLine = element('status');
const relayButton = element<HTMLButtonElement>('use-relay');
const checkOutput = element('check');

const JOIN_HINT = joinNote.textContent ?? '';
const OWN_HINT = ownNote.textContent ?? '';
const ANSWER_TIMEOUT = 10_000;
const CODE_LIFETIME = 10 * 60_000;

const JOIN_PROBLEMS = {
  missing: (code: string) => `No device is showing ${code}. Check the letters.`,
  taken: (code: string) => `${code} is already in use. Reload the page on the other device for a new code.`,
  silent: (code: string) => `${code} did not answer. Reload the page on the other device for a new code.`,
};

const GONE = 'The other device is gone. If its page was closed or reloaded, disconnect and pair again.';

const LINK_STATUS: Record<Link, string> = {
  connecting: 'Connecting directly. If the browser asks about your local network, allow it.',
  direct: 'Connected directly, encrypted',
  blocked: 'No direct connection on this network. The relay sees only encrypted text.',
  relay: 'Connected through the relay, encrypted',
  lost: GONE,
};

let hosted: Room | undefined;
let active: Room | undefined;
let joining = false;
let received = '';
let link: Link = 'connecting';
let selfOnline = true;
let peerOnline = true;
let broken = false;
let tooLong = false;

function findProblem(): string | undefined {
  if (broken) return 'The connection broke. Disconnect and pair again with a new code.';
  if (link === 'lost' || link === 'blocked') return LINK_STATUS[link];
  if (tooLong) return `Not sent: the text is over ${MAX_BYTES / 1024} KB. Send it in parts.`;
  if (link === 'direct' && !peerOnline) return 'Connection interrupted. Waiting for it to come back.';
  if (link === 'relay' && !selfOnline) return 'This device is offline. Your text will be sent when it reconnects.';
  if (link === 'relay' && !peerOnline) return GONE;
  return undefined;
}

function renderStatus(): void {
  const problem = findProblem();
  statusLine.textContent = problem ?? LINK_STATUS[link];
  statusLine.classList.toggle('problem', problem !== undefined);
  relayButton.hidden = link !== 'blocked' || broken;
}

const events: RoomEvents = {
  paired(room, check) {
    if (active) {
      void room.leave();
      return;
    }
    active = room;
    if (hosted && hosted !== room) void hosted.leave();
    checkOutput.textContent = check;
    homeView.hidden = true;
    relayView.hidden = false;
    renderStatus();
    // On a phone this would open the keyboard over the received text.
    if (matchMedia('(pointer: fine)').matches) outgoing.focus();
  },
  link(next) {
    link = next;
    renderStatus();
  },
  selfOnline(online) {
    selfOnline = online;
    renderStatus();
  },
  peerOnline(online) {
    peerOnline = online;
    renderStatus();
  },
  text(text) {
    received = text;
    incoming.textContent = text;
    copyButton.disabled = text === '';
  },
  broken() {
    broken = true;
    renderStatus();
  },
};

async function showOwnCode(): Promise<void> {
  const slow = setTimeout(() => {
    ownNote.textContent = 'No connection yet. Check the network, or whether it blocks WebSockets.';
  }, 6000);
  hosted = await hostRoom(events);
  clearTimeout(slow);
  ownNote.textContent = OWN_HINT;
  if (active) {
    void hosted.leave();
    return;
  }
  ownCode.textContent = hosted.code;
  // Another device cannot open a localhost link.
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) {
    renderQr(qr, `${location.origin}/#${hosted.code}`);
    qr.hidden = false;
  }
  setTimeout(expire, CODE_LIFETIME);
}

function expire(): void {
  if (active || !hosted) return;
  if (joining) {
    setTimeout(expire, ANSWER_TIMEOUT);
    return;
  }
  void abandon(hosted);
  hosted = undefined;
  ownCode.textContent = '';
  qr.hidden = true;
  ownNote.textContent = 'The code expired because nobody used it.';
  newCodeButton.hidden = false;
}

function startHosting(): void {
  newCodeButton.hidden = true;
  showOwnCode().catch(() => {
    ownNote.textContent = 'Could not get a code. Reload the page to try again.';
  });
}

async function join(code: string): Promise<void> {
  if (code === hosted?.code) {
    joinNote.textContent = 'That is the code of this device. Type the one from the other device.';
    return;
  }
  joining = true;
  peerCode.readOnly = true;
  joinNote.textContent = 'Connecting';
  try {
    if (!isCode(code)) throw new JoinError('missing');
    const room = await joinRoom(code, events);
    await new Promise((resolve) => setTimeout(resolve, ANSWER_TIMEOUT));
    if (active) return;
    await room.leave();
    throw new JoinError('silent');
  } catch (error) {
    joinNote.textContent =
      error instanceof JoinError
        ? JOIN_PROBLEMS[error.reason](code)
        : 'Could not connect. Check the network and type the code again.';
    peerCode.readOnly = false;
    peerCode.select();
  } finally {
    joining = false;
  }
}

peerCode.addEventListener('input', () => {
  const code = normalizeCode(peerCode.value);
  peerCode.value = code;
  joinNote.textContent = JOIN_HINT;
  if (code.length === CODE_LENGTH) void join(code);
});

function send(): void {
  clearButton.disabled = outgoing.value === '';
  tooLong = byteLength(outgoing.value) > MAX_BYTES;
  if (!tooLong) active?.send(outgoing.value);
  renderStatus();
}

outgoing.addEventListener('input', send);

clearButton.addEventListener('click', () => {
  outgoing.value = '';
  send();
  outgoing.focus();
});

copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(received);
    copyButton.textContent = 'Copied';
    setTimeout(() => (copyButton.textContent = 'Copy'), 1500);
  } catch {
    getSelection()?.selectAllChildren(incoming);
    copyButton.textContent = 'Not copied, text is selected';
    setTimeout(() => (copyButton.textContent = 'Copy'), 4000);
  }
});

relayButton.addEventListener('click', () => active?.useRelay());

// A reload also drops the keys and both texts.
element('disconnect').addEventListener('click', () => location.reload());

newCodeButton.addEventListener('click', startHosting);
startHosting();

// A scanned QR code brings the other device's code along. It works once, so a reload must not try it again.
const scanned = normalizeCode(location.hash.slice(1));
if (scanned) {
  history.replaceState(null, '', location.pathname);
  peerCode.value = scanned;
  void join(scanned);
}
