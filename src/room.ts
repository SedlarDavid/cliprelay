import './local-socket.ts';
import { initializeApp } from 'firebase/app';
import {
  forceWebSockets,
  get,
  getDatabase,
  goOffline,
  goOnline,
  onDisconnect,
  onValue,
  ref,
  remove,
  serverTimestamp,
  set,
} from 'firebase/database';
import { generateCode } from './code.ts';
import { agreeKey, checkNumber, commitTo, createIdentity, open, seal, type Sealed } from './crypto.ts';
import { createDirect, type Direct } from './direct.ts';

const LARGE_TEXT = 20_000;
const DIRECT_TIMEOUT = 12_000;

/** First character of what is sealed in a slot: connection details for the direct channel, or text for the relay. */
const DETAILS = 'D';
const TEXT = 'T';

type Role = 'host' | 'guest';
/** `at` lets others take over a slot that was abandoned without being emptied. */
type Slot = { commit: string; at: object; pub?: string } & Partial<Sealed>;

/** `blocked` waits for the user: text goes through the relay only once one of them asks for it. */
export type Link = 'connecting' | 'direct' | 'blocked' | 'relay' | 'lost';

export type Room = { code: string; send(text: string): void; useRelay(): void; leave(): Promise<void> };

export type RoomEvents = {
  paired(room: Room, check: string): void;
  link(link: Link): void;
  selfOnline(online: boolean): void;
  peerOnline(online: boolean): void;
  text(text: string): void;
  broken(): void;
};

export class JoinError extends Error {
  readonly reason: 'missing' | 'taken' | 'silent';

  constructor(reason: JoinError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

const liveUrl: string | undefined = import.meta.env.VITE_DATABASE_URL;

// The long-polling fallback loads scripts from the database host, which the CSP rightly blocks.
forceWebSockets();
const db = getDatabase(
  initializeApp({
    projectId: 'demo-cliprelay',
    // Without a live database, the page's own server passes the socket on to the emulator (vite.config.ts).
    databaseURL: liveUrl ?? `${location.origin}/?ns=demo-cliprelay-default-rtdb`,
  }),
);

/** Gives up a room nobody joined, and the database connection with it: the free plan allows 100 at a time. */
export async function abandon(room: Room): Promise<void> {
  await room.leave();
  goOffline(db);
}

export async function hostRoom(events: RoomEvents): Promise<Room> {
  goOnline(db);
  for (;;) {
    try {
      return await enter(generateCode(), 'host', events);
    } catch (error) {
      // Another pair is using this code, so draw a new one.
      if (!(error instanceof JoinError)) throw error;
    }
  }
}

export async function joinRoom(code: string, events: RoomEvents): Promise<Room> {
  goOnline(db);
  const host = (await get(ref(db, `rooms/${code}/host`))).val() as Slot | null;
  if (!host) throw new JoinError('missing');
  // A host shows its public key only once it has a guest.
  if (host.pub !== undefined) throw new JoinError('taken');
  return enter(code, 'guest', events, host.commit);
}

/**
 * The host commits to its public key, the guest shows its own, and only then does the host reveal. Neither
 * side, nor anyone in between, can choose a key after seeing the other's to make the check numbers match.
 *
 * With the key agreed, they swap sealed connection details through their slots and open a direct channel. Then both
 * empty their slots and disconnect from the database.
 */
async function enter(code: string, role: Role, events: RoomEvents, hostCommit?: string): Promise<Room> {
  const peerRole: Role = role === 'host' ? 'guest' : 'host';
  const own = ref(db, `rooms/${code}/${role}`);
  const identity = await createIdentity();

  let key: CryptoKey | undefined;
  let peerCommit = hostCommit;
  let text = '';
  let changed = false;
  let sending = false;
  let left = false;
  let link: Link = 'connecting';
  let direct: Direct | undefined;
  let details: string | undefined;
  let introduced = false;
  let peerHere = false;
  let written = Promise.resolve();

  const inDatabase = () => !left && link !== 'direct' && link !== 'lost';

  /** One at a time, each with the newest state, so an older slot never replaces a newer one. */
  const write = () => {
    const next = written.then(async () => {
      const reveal = role === 'guest' || key !== undefined;
      const content = link === 'relay' ? TEXT + text : details && DETAILS + details;
      const slot: Slot = {
        commit: identity.commit,
        at: serverTimestamp(),
        ...(reveal && { pub: identity.pub }),
        ...(key && content && (await seal(key, role, content))),
      };
      if (inDatabase()) await set(own, slot);
    });
    written = next.catch(() => {});
    return next;
  };

  /** Takes the slot, and has the server empty it as soon as this page is gone. */
  const claim = async () => {
    await onDisconnect(own).remove();
    try {
      await write();
    } catch {
      // The slot belongs to someone else, so it must not be emptied when this page closes.
      await onDisconnect(own).cancel();
      throw new JoinError('taken');
    }
  };

  /** Sends the newest text only. Whatever was typed during a write goes out in the next one. */
  const flush = async () => {
    if (sending) return;
    sending = true;
    try {
      while (changed && !left && (link === 'direct' || link === 'relay')) {
        changed = false;
        if (link === 'direct') await direct?.send(text);
        else await write();
        const pause = link === 'direct' ? 20 : text.length > LARGE_TEXT ? 600 : 80;
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    } catch {
      // A direct channel reports its own end.
      if (!left && link === 'relay') events.broken();
    } finally {
      sending = false;
    }
  };

  const setLink = (next: Link) => {
    link = next;
    events.link(next);
    void flush();
  };

  const block = () => {
    if (link === 'connecting' && !left) setLink('blocked');
  };

  const relay = () => {
    direct?.close();
    changed = true;
    setLink('relay');
    events.peerOnline(peerHere);
  };

  /** The direct channel is open, so the database has nothing left to do. */
  const withdraw = async () => {
    stopPeer();
    stopConnection();
    await remove(own);
    goOffline(db);
  };

  const startDirect = () => {
    setTimeout(block, DIRECT_TIMEOUT);
    try {
      direct = createDirect({
        open() {
          if (left || link === 'relay') return;
          events.peerOnline(true);
          setLink('direct');
          void withdraw();
        },
        steady: events.peerOnline,
        text: events.text,
        failed: block,
        lost: () => setLink('lost'),
      });
      // Tells the other side at once, instead of leaving it to notice the silence.
      addEventListener('pagehide', () => direct?.close());
    } catch {
      // WebRTC is switched off in this browser.
      block();
    }
  };

  const introduce = async (describe: () => Promise<string>) => {
    try {
      details = await describe();
    } catch {
      block();
      return;
    }
    await write();
  };

  const receive = async (slot: Slot | null) => {
    if (!inDatabase()) return;
    if (!slot) {
      peerHere = false;
      if (link === 'relay') events.peerOnline(false);
      return;
    }
    // Once the other side is known, a newcomer who takes over its emptied slot is ignored.
    if (peerCommit !== undefined && slot.commit !== peerCommit) return;
    if (!key) {
      if (slot.pub === undefined || (await commitTo(slot.pub)) !== slot.commit) return;
      const [hostPub, guestPub] = role === 'host' ? [identity.pub, slot.pub] : [slot.pub, identity.pub];
      const context = `${code}|${hostPub}|${guestPub}`;
      const [agreed, check] = await Promise.all([
        agreeKey(identity.privateKey, slot.pub, context),
        checkNumber(context),
      ]);
      if (left) return;
      key = agreed;
      peerCommit = slot.commit;
      events.paired(room, check);
      events.link(link);
      startDirect();
      if (role === 'host') {
        await write();
        if (direct) await introduce(direct.offer);
      }
    }
    peerHere = true;
    if (link === 'relay') events.peerOnline(true);
    if (slot.iv === undefined || slot.ct === undefined) return;
    const content = await open(key, peerRole, { iv: slot.iv, ct: slot.ct });
    if (!inDatabase()) return;
    if (content.startsWith(TEXT)) {
      if (link !== 'relay') relay();
      events.text(content.slice(1));
    } else if (direct && !introduced) {
      introduced = true;
      const channel = direct;
      const theirs = content.slice(1);
      if (role === 'guest') await introduce(() => channel.answer(theirs));
      else await channel.accept(theirs).catch(block);
    }
  };

  await claim();

  let received = Promise.resolve();
  const stopPeer = onValue(ref(db, `rooms/${code}/${peerRole}`), (snapshot) => {
    const slot = snapshot.val() as Slot | null;
    received = received
      .then(() => receive(slot))
      .catch(() => {
        // Before pairing this is only someone's malformed key.
        if (key) events.broken();
      });
  });

  let wasOnline = true;
  const stopConnection = onValue(ref(db, '.info/connected'), (snapshot) => {
    const online = snapshot.val() === true;
    events.selfOnline(online);
    // The server emptied the slot when the connection dropped.
    if (online && !wasOnline) claim().catch(() => events.broken());
    wasOnline = online;
  });

  const room: Room = {
    code,
    send(next) {
      text = next;
      changed = true;
      void flush();
    },
    useRelay() {
      if (link === 'blocked') relay();
    },
    async leave() {
      left = true;
      direct?.close();
      stopPeer();
      stopConnection();
      // In this order the server still empties the slot if the connection ends in between.
      await remove(own);
      await onDisconnect(own).cancel();
    },
  };
  return room;
}
