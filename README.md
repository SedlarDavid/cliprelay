# Cliprelay

Send text between two devices, live in the browser. Direct, encrypted, nothing to install and no sign-in.

**Try it: <https://cliprelay.sedlardavid.cz>**

![Four letters on one device, typed into the other](public/og-image.png)

For the moment when the text is on the wrong computer: a command on your Mac that you need on a Windows PC, or an error
message that you want to search for somewhere else.

1. Open the page on both devices.
2. Type the four letters shown on one into the other, or scan the QR code with a phone.
3. Whatever you type or paste on one appears on the other. **Copy** puts it on the clipboard.

Text is limited to 256 KB. Closing or reloading either page ends the pairing. Pair again with a new code.

## Why Firebase

Two browsers cannot find each other on their own: a web page may not search the local network or accept incoming
connections. WebRTC connects them directly, but leaves the first exchange of keys and addresses to the app. Cliprelay
uses Firebase, a Google service, for that exchange, so it needs no server code.

| Part | What it does | What it gets |
|---|---|---|
| Realtime Database | introduces the two devices | a public key and encrypted connection details from each, filed under the four letters and erased once they are connected; encrypted text only if someone presses the relay button |
| Hosting | delivers the page | ordinary web requests |

Sign-in, analytics, Firestore and Cloud Functions are not used. A public Google STUN server, which is not part of
Firebase, tells each device its own internet address.

**Why this and not a small server?** The database already does what one would have to: it tells the other device about a
change at once, empties a slot when its page disconnects, and enforces [rules](database.rules.json) about who may write
what. It is free at this size, and there is nothing to keep running or patched.

**Could it work without it?** Only if people carried the connection details across by hand, in both directions, which is
the problem Cliprelay is meant to solve. Something has to introduce the devices, but it does not have to be Firebase: only
`src/room.ts` talks to it.

## Security

- **Direct:** text goes straight between the two devices over WebRTC, encrypted. The database only introduces them:
  they agree on a key (ECDH P-256, AES-256-GCM), swap connection details sealed with it, then empty their slots and
  disconnect.
- **Relay:** some networks block direct connections. Then the page offers a relay button, and only if someone presses it
  does text go through the database, sealed with the agreed key.
- **Check number:** both devices show six digits derived from the two public keys. If they match, nobody is in the
  middle. If they differ, or only one device connected, disconnect and start again. The first device commits to its
  key before it sees the other one, so an attacker gets a single 1 in 1,000,000 guess per attempt.
- A room takes two devices. Text boxes appear only after pairing, and the server empties a slot when its page
  disconnects.
- An unused code expires after ten minutes. A slot that was left behind can be taken over after an hour.

Not covered:

- Without comparing the check number, someone who guesses a waiting code can pair in place of the other device, or sit
  between the two. Being refused on the second device is a warning sign, but it is not guaranteed.
- Whoever serves the page could change its code, and then no check on the page can be trusted.
- The database and a Google STUN server see both IP addresses, and the two devices see each other's. With the relay, the
  database also sees when text changes and roughly how long it is.
- Anyone who knows a code can disturb that pair while it connects or uses the relay, but not read its text.
- There is no sign-in, so someone could use up the free plan's limits and make the site stop working for a while. They
  would not get at any text that way.

Not independently reviewed. Keep passwords in a password manager. To report a problem, see [SECURITY.md](SECURITY.md).

## Development

Needs Node 22.18+, Java 21+, the [Firebase CLI](https://firebase.google.com/docs/cli) and Chrome.

| Command | Does |
|---|---|
| `npm run dev` | app and database emulator, http://localhost:5173 |
| `npm run share` | the built app on port 4173, for `ngrok http 4173` to reach from another device |
| `npm test` | unit tests |
| `npm run test:e2e` | Chrome sessions paired with each other, and the database rules, against the emulator |
| `npm run verify` | type check and all tests |

A plain `http://` address on the local network does not work: browsers allow encryption and clipboard access only over
HTTPS or on localhost.

## Run your own copy

1. Create a Firebase project with a Realtime Database in `europe-west1`. For another region, change `connect-src` in
   `firebase.json`.
2. Put the database address in `.env.production` and the project ID in `.firebaserc`. Both are public, not secrets:
   `database.rules.json` limits what anyone can do.
3. Replace the site address in `index.html`, `public/robots.txt` and `public/sitemap.xml`.
4. Run `npm run build`, then `firebase deploy --only database,hosting`.

There is no sign-in, so use a project without billing. The free Spark plan allows 100 open database connections: a
waiting page uses one for up to ten minutes, a pair connected directly uses none.

## Support

Cliprelay is free. If it helped you, you can [buy me a coffee](https://ko-fi.com/sedlardavid).

## License

[MIT](LICENSE)
