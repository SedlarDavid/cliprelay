# Cliprelay

Browser page that streams text between two devices. Static site, WebRTC between the devices, and Firebase
Realtime Database to introduce them. No server code.
Live: https://cliprelay.sedlardavid.cz (Firebase project `cliprelay-app`, Spark plan). Usage and security model: `README.md`.

## Invariants

- The database never receives plaintext or a private key.
- Text enters the database only after someone pressed the relay button, and then only sealed.
- WebRTC connection details are always sealed: they name the certificate each side trusts.
- No text is sent before pairing, and a paired page ignores any other key.
- Order in `src/room.ts`: host commits, guest shows its key, host reveals. Revealing earlier breaks the check number.
- Received text is rendered with `textContent` only. No third-party scripts, no inline styles (strict CSP).
- There is no sign-in, so anyone can write to the database within the rules. Host it on a project without billing.

## Layout

- `src/room.ts` pairing, sending, reconnecting; the only file that touches Firebase
- `src/direct.ts` the WebRTC channel; `src/local-socket.ts` local runs only
- `src/crypto.ts` key agreement and sealing; `src/code.ts` room codes; `src/qr.ts` QR code; `src/main.ts` interface
- `index.html` holds the tool and the landing text below it; `public/` has robots.txt, sitemap.xml and the share image
- `database.rules.json` who may write what; `firebase.json` headers, CSP and emulator

## Commands

`npm run verify` is the gate. `npm run dev` starts the app with the emulator. `npm run deploy:live` publishes to production;
there is no staging. It does not run the tests, so run `npm run verify` first.

CI (`.github/workflows/ci.yml`) runs the same checks and must pass before `main` accepts a commit. Actions are pinned to
commit hashes. CI holds no secrets and never deploys.

## Gotchas

- The public address is in `index.html`, `public/robots.txt` and `public/sitemap.xml`; change all three together.
- What the landing text says about privacy and limits must match `README.md` and the code.
- The code alphabet is in both `src/code.ts` and `database.rules.json`; the size limit in `src/direct.ts` and the rules.
- The CSP allows only WebSockets to `europe-west1`. A database in another region needs a new host in `firebase.json`.
- Every write to a slot must carry `at: serverTimestamp()`, or the rules refuse it. Deploy rules and hosting together.
- An unused code expires after ten minutes and closes the database connection, because the free plan allows 100.
- `vite preview` reads its headers from `firebase.json`, so the E2E test runs under the hosted CSP.
