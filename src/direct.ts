/** Tells a device its public address, for pairs on different networks. Google already runs the database, so no one new learns it. */
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
/** Also keeps sealed, base64-encoded text under the `ct` limit in database.rules.json. */
export const MAX_BYTES = 256 * 1024;

const GATHER_LIMIT = 1500;
const CHUNK = 16 * 1024;
const MAX_BUFFERED = 256 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type DirectEvents = {
  open(): void;
  /** False while an open connection is interrupted and may still come back. */
  steady(steady: boolean): void;
  text(text: string): void;
  /** Never got through. */
  failed(): void;
  /** Was open and ended. */
  lost(): void;
};

export type Direct = {
  offer(): Promise<string>;
  answer(offer: string): Promise<string>;
  accept(answer: string): Promise<void>;
  send(text: string): Promise<void>;
  close(): void;
};

/**
 * A WebRTC channel straight between the two devices. WebRTC encrypts it, and each side recognises the other by the
 * certificate named in the connection details, so those must reach the other side sealed.
 */
export function createDirect(events: DirectEvents): Direct {
  const connection = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  const channel = connection.createDataChannel('text', { negotiated: true, id: 0 });
  channel.binaryType = 'arraybuffer';
  channel.bufferedAmountLowThreshold = CHUNK;

  let opened = false;
  let closed = false;
  let incoming = new Uint8Array(0);
  let filled = 0;

  const close = () => {
    closed = true;
    connection.close();
  };

  const end = () => {
    if (closed) return;
    close();
    if (opened) events.lost();
    else events.failed();
  };

  channel.addEventListener('open', () => {
    opened = true;
    events.open();
  });
  channel.addEventListener('close', end);
  connection.addEventListener('connectionstatechange', () => {
    if (connection.connectionState === 'failed') end();
    else if (opened && !closed) events.steady(connection.connectionState === 'connected');
  });

  // Each text is its length in bytes, then the bytes in pieces small enough for every browser.
  channel.addEventListener('message', ({ data }: MessageEvent<string | ArrayBuffer>) => {
    const size = typeof data === 'string' ? Number(data) : filled + data.byteLength;
    if (!(size >= 0 && size <= (typeof data === 'string' ? MAX_BYTES : incoming.length))) {
      // This page never sends that, so the other side is not one to keep talking to.
      end();
      return;
    }
    if (typeof data === 'string') {
      incoming = new Uint8Array(size);
      filled = 0;
    } else {
      incoming.set(new Uint8Array(data), filled);
      filled = size;
    }
    if (filled === incoming.length) events.text(decoder.decode(incoming));
  });

  const drained = () =>
    new Promise<void>((resolve) => {
      channel.addEventListener('bufferedamountlow', () => resolve(), { once: true });
      channel.addEventListener('close', () => resolve(), { once: true });
    });

  const describe = async () => {
    await connection.setLocalDescription();
    if (connection.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, GATHER_LIMIT);
        connection.addEventListener('icegatheringstatechange', () => {
          if (connection.iceGatheringState === 'complete') resolve();
        });
      });
    }
    return connection.localDescription?.sdp ?? '';
  };

  return {
    offer: describe,
    async answer(offer) {
      await connection.setRemoteDescription({ type: 'offer', sdp: offer });
      return describe();
    },
    accept: (answer) => connection.setRemoteDescription({ type: 'answer', sdp: answer }),
    async send(text) {
      const bytes = encoder.encode(text);
      channel.send(String(bytes.length));
      for (let i = 0; i < bytes.length; i += CHUNK) {
        if (channel.bufferedAmount > MAX_BUFFERED) await drained();
        channel.send(bytes.subarray(i, i + CHUNK));
      }
    },
    close,
  };
}
