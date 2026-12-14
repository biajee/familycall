# stt-videocall · 家庭通话

A self-hosted **video call app with live captions in Mandarin Chinese and English**, built for a
family member who is hard of hearing. Everything anyone says is transcribed and shown as large text on
**every** phone, in real time. Calls are one-to-one or a group of up to 6 phones (`MAX_PEERS`).

This is the call engine behind **FamilyCall** — it lives at `callserver/` inside the
[`familycall`](https://github.com/biajee/familycall) repo (one source of truth, full history preserved via
`git subtree`), but still **deploys as its own process** (`call.zbackroom.com`, same box as the app), separate from the `familycall` Next.js
app (account creation, billing, room management, `familycall.zbackroom.com`) one directory up. This server
optionally checks a room against that app before allowing a join and reports finished-call durations to it (see
"FamilyCall shell integration" below) — but still runs standalone with zero configuration if you just want the
original single-family setup; nothing about that path changed.

It was designed around one specific situation — a daughter in the USA calling her father in mainland China — so it
deliberately avoids every service the Great Firewall blocks (Google STUN, Firebase, App Store distribution to
China, etc.). Both phones only ever talk to **your own server**.

```
   Wife's phone (USA)                     Your VPS                          Dad's phone (China)
 ┌──────────────────┐   WebRTC video/audio (P2P, or relayed by coturn)   ┌──────────────────┐
 │  camera + mic    │◄══════════════════════════════════════════════════►│  camera + mic    │
 │                  │                                                    │                  │
 │  own mic as PCM ─┼──► ┌──────────────┐  audio  ┌────────────────┐    │                  │
 │                  │    │ Node server  │────────►│ STT provider   │    │                  │
 │  captions ◄──────┼─── │ (signaling + │◄────────│ OpenAI/Deepgram│    │                  │
 │                  │    │  captions)   │  text   └────────────────┘    │                  │
 │                  │    │              │─────────── captions (text) ───┼─► big captions   │
 └──────────────────┘    └──────────────┘◄────────── own mic as PCM ────┼──               │
                                                                        └──────────────────┘
```

* **Video/audio**: plain WebRTC between the two phones, through your own coturn server when the networks need it.
* **Captions**: each phone streams its *own* microphone (16/24 kHz PCM) to the server over the same WebSocket it
  uses for signaling. The server transcribes it with the speaker's language (中文 / English / auto) and broadcasts
  the text to both phones. The critical path — daughter's speech → text on Dad's screen — sends only **text**
  across the border.
* **App**: a Progressive Web App. Open a link, tap "Add to Home Screen", and it behaves like an app on both iPhone
  and Android — no App Store, no APK sideloading, no Google Play Services (which Chinese Android phones lack).
  The same code can be wrapped with Capacitor later if a store-distributed native app is ever wanted.

## What you need

1. **A VPS** with a public IPv4 (1 vCPU / 1 GB is plenty). For the China leg, a **Hong Kong, Tokyo, Singapore or
   US-West** location works best (Vultr, DigitalOcean, Linode, Alibaba Cloud HK …). Ubuntu 22.04/24.04.
2. **A domain / subdomain** pointed at the VPS (e.g. `call.example.com`). HTTPS is mandatory: browsers only allow
   camera + microphone on secure origins.
3. **A speech-to-text API key** — one of:
   * **OpenAI** (`OPENAI_API_KEY`) — default. Uses the Realtime transcription session with `gpt-live-transcribe`,
     which handles Mandarin and English (including switching between them) with streaming partial results.
   * **Deepgram** (`DEEPGRAM_API_KEY`) — Nova-3 supports `zh-CN` and `en-US`; cheaper, but no mixed-language
     mode for Chinese, so each speaker must pick one language.
   * **iFlytek 讯飞** (`XFYUN_APP_ID` + `XFYUN_API_KEY` + `XFYUN_API_SECRET`) — 实时语音转写大模型
     ([console.xfyun.cn/services/new_rta](https://console.xfyun.cn/services/new_rta)), very strong for Mandarin;
     auto-detects 中/英 and 202 dialects. With the APISecret set the server uses that (newer) endpoint; without
     it, the classic rtasr.xfyun.cn service. Switch any time with `STT_PROVIDER=xfyun`.
   * **Self-hosted FunASR** (`FUNASR_URL`) — free and private: Alibaba's open-source Paraformer streaming
     models running on your own machine (see [Self-hosted FunASR](#self-hosted-funasr) below).

   Each phone can also override the provider mid-call from the ⚙️ settings (any provider with keys in `.env`
   is offered), so you can compare them live.

   Both are cheap for family use: a 30-minute call transcribes ~60 minutes of audio (both sides). Check the
   vendor's current per-minute pricing; expect it to be on the order of cents per call.

## Quick start (local, fake captions)

```bash
npm install
npm run dev              # STT_PROVIDER=mock → fake captions, no API key needed
# open http://localhost:8080/?room=test&name=Alice in two browser tabs/windows
```

Tests:

```bash
npm test                 # unit + integration tests (rooms, TURN creds, resampler, providers, WebSocket flow)
npm run test:e2e         # two headless Chrome "phones" with fake camera/mic: call + captions + hang-up + re-join
                         # (puppeteer is a devDependency; `npm install` fetches it plus Chrome)
```

## Production: the shared zbackroom box (`call.zbackroom.com`)

This is where FamilyCall's call server runs, next to zbackroom, ConfirmPO, alerty and the FamilyCall app
(port 3004 behind nginx, TLS via certbot, its own unprivileged `callserver` user, coturn for the relay).

```bash
# on your machine, from this directory (familycall/callserver/)
bash deploy/sync.sh                       # rsync to zbackroom:/var/www/callserver (never touches .env or data)

# first time only, on the server:
ssh zbackroom 'cd /var/www/callserver && bash deploy/setup-zbackroom.sh'
# then put the speech-to-text key in /var/www/callserver/.env (OPENAI_API_KEY=...) and restart:
ssh zbackroom 'sudo systemctl restart callserver'

# every later update, on the server:
ssh zbackroom 'cd /var/www/callserver && bash deploy/deploy.sh'
```

`setup-zbackroom.sh` is safe to re-run (it keeps `.env`). It does **not** touch the firewall and never runs
`ufw`: on this AWS box the **security group** is the firewall, and it has to allow, for calls between two
different networks to connect through the relay: **TCP+UDP 3478**, **TCP 5349**, **UDP 49152–49951** (the relay
range, deliberately narrower than the standalone installer's; widen `max-port` in `deploy/turnserver-zbackroom.conf`
and the security group together if you ever run out). Ports 80/443 are already open. Check reachability from
outside with a STUN request to `call.zbackroom.com:3478`.

Logs: `journalctl -u callserver -f`, `tail -f /var/log/turnserver.log`. The FamilyCall app and this server share
`FAMILYCALL_INTERNAL_SECRET` (each in its own `.env`, `/var/www/familycall/.env` and `/var/www/callserver/.env`).

## Deploy to a dedicated VPS (alternative)

Not what production uses now. The installer below is for a fresh machine that has nothing else on it: it
brings its own Caddy and **enables `ufw`**, so don't run it on the shared box.

```bash
# on your machine, from this directory (familycall/callserver/) — only
# this subtree goes to the call server's VPS, not the rest of the
# familycall repo
rsync -a --exclude node_modules --exclude .env ./ root@YOUR_VPS:/root/stt-videocall/

# on the VPS
cd /root/stt-videocall
DOMAIN=call.example.com bash deploy/setup-vps.sh
nano /opt/stt-videocall/.env          # paste OPENAI_API_KEY=... (or DEEPGRAM_API_KEY=...)
systemctl restart stt-videocall
curl https://call.example.com/healthz  # {"ok":true,"provider":"openai",...}
```

The script installs Node 20, Caddy (automatic Let's Encrypt HTTPS + WebSocket proxy), coturn (TURN/STUN with
time-limited credentials), a hardened systemd service, and opens the firewall ports
(80, 443, 3478 tcp/udp, 5349 tcp, 49152–65535 udp). Re-running it is safe; it keeps your `.env`.

Logs: `journalctl -u stt-videocall -f`, `tail -f /var/log/turnserver.log`.

## Setting up the two phones

Everything about a phone is in its link, so you can prepare both links on your computer and send them by WeChat.

The easy way: open the app, fill in the room, and tap **🔗 复制房间链接 / Copy room link** (also offered on the
call screen while you wait for the other person). It copies a generic invite — just the room (and key) — that you
can paste into WeChat. Anyone who opens it can join with one tap: they get simple mode, their phone's own
language, and an automatically assigned name. For per-person settings, build the link by hand:

| Parameter | Meaning |
|-----------|---------|
| `room`    | Both phones must use the same room name. Treat it like a password: use something unguessable, e.g. `wang-family-7h3k9q`. |
| `name`    | This person's name (爸爸, 女儿, …); shown in the settings screen. Captions show direction by alignment: incoming on the left, your own on the right. |
| `lang`    | What this person speaks: `zh-CN`, `en-US`, or `auto` (中/英 mixed; OpenAI only). |
| `ui`      | Interface language: `zh` (default) or `en`. |
| `simple=1`| Simple mode: the app opens with a single huge "开始通话" button (for Dad). |
| `font`    | Starting caption size in px (default 30; 36–44 is comfortable for older eyes). |
| `key`     | Only if you set `ROOM_KEY` in `.env`. |

**Dad (China, Chinese UI, simple mode):**

```
https://call.example.com/?room=wang-family-7h3k9q&name=爸爸&lang=zh-CN&ui=zh&simple=1&font=40
```

**Wife (USA):** `lang=auto` lets her switch between Mandarin and English mid-call (with OpenAI).

```
https://call.example.com/?room=wang-family-7h3k9q&name=女儿&lang=auto&ui=zh
```

Anyone else in the family can use a third link with their own name and `lang=en-US`, and join the same call:
up to 6 phones can be in a room at once (`MAX_PEERS` in `.env`, 2–12).

### Group calls

Phones form a full mesh: each one sends its camera to every other phone directly (through coturn when needed),
so no media server is involved. Each phone's video bitrate is split across the others (about 2.4 Mbps in total,
300 kbps–2 Mbps per person), which keeps one phone's upload roughly constant as the call grows. The screen shows
one tile per person with their name; captions from others are tagged with the speaker's name and each person
gets their own colour. The 🗨️ button switches captions off/on for everyone else at once. With two phones it all
looks and behaves exactly like the original one-to-one call.

Caption minutes are counted per phone, so a 30-minute call with four phones sending captions uses up to
120 caption minutes. People who don't need their speech transcribed can turn their own captions off (💬).

### Installing on the home screen

* **iPhone**: open the link in **Safari** → Share button → **Add to Home Screen** (添加到主屏幕). Launch it from
  the icon from then on; allow camera and microphone when asked.
* **Android (Huawei/Xiaomi/OPPO/vivo, Chrome or the vendor browser)**: open the link → browser menu (⋮) →
  **Add to Home screen / Install app** (添加到桌面).
* If the link is opened inside **WeChat**, tap ⋯ → **Open in browser** (在浏览器打开) first. WeChat's built-in
  browser does not reliably grant camera/microphone access.

The link's query string is preserved in the installed app (the server generates the web-app manifest per link),
so Dad's icon always opens straight into the family room with the Chinese UI and big captions.

### Making a call

Everyone taps the icon, then **开始通话 / Start call**. Whoever opens it first sees "等待对方加入…" until someone
else joins. Others can join (or leave) at any time while the call is going on.

### Ringing (来电提醒)

Starting a call rings the other phones in two ways (and an idle phone keeps being offered the call while it
is going on and has room, so a third person can still answer after the second one has):

* **App open on the start screen** — it stays connected and shows a full-screen "女儿 来电 · 接听" with a ring
  tone and vibration the moment the other person taps Start.
* **App closed** — Web Push. Each phone opts in once by tapping **🔔 开启来电提醒 / Enable call alerts** on its
  start screen (allow notifications). After that a call produces a system notification "女儿 正在呼叫你"; tapping
  it opens the app on the answer screen. On **iPhone** this works only after the page was added to the Home
  Screen and launched from there (Apple's push service is reachable from China). On **Android in mainland
  China** the browser's push relies on Google's FCM, which is blocked, so only the open-app ring is reliable
  there; Dad can leave the app open when a call is expected.

The server needs VAPID keys (`setup-vps.sh` generates them into `.env`); subscriptions are kept in `data/`.

In-call buttons: 🔗 copy room link · 🎤 mute · 📷 camera off · 🔄 front/back camera · 💬 my captions on/off ·
🗨️ the other side's captions on/off (e.g. turn off Dad's transcription when you can hear him fine) · A− / A+ caption
size · ⚙️ settings · 📵 hang up.
The dot above the captions is green when the caption service is connected.

## Self-hosted FunASR

[FunASR](https://github.com/modelscope/FunASR) runs a production-grade 2-pass streaming Mandarin recognizer on a
CPU (4 cores / ~3 GB RAM is plenty). The call server only needs to reach its WebSocket port; the simplest way
when the machine sits behind a home router is a reverse SSH tunnel to the VPS — no port forwarding needed.

On the machine that will run it (Python 3.10+):

```bash
mkdir -p ~/funasr && cd ~/funasr && python3 -m venv venv
./venv/bin/pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu
./venv/bin/pip install "funasr>=1.2" modelscope websockets
curl -fsSLO https://raw.githubusercontent.com/modelscope/FunASR/main/runtime/python/websocket/funasr_wss_server.py
# plain ws on localhost (models download from ModelScope on first start, ~1.5 GB)
./venv/bin/python funasr_wss_server.py --host 127.0.0.1 --port 10095 --device cpu --ngpu 0 --ncpu 4 --certfile "" --keyfile ""
```

Keep it (and the tunnel) alive with user-level systemd units — see `deploy/funasr/*.service`:

```bash
cp deploy/funasr/funasr-server.service deploy/funasr/funasr-tunnel.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now funasr-server funasr-tunnel
loginctl enable-linger $USER      # keep user services running without a login session
```

The tunnel unit runs `ssh -N -R 127.0.0.1:10095:127.0.0.1:10095 <vps>`; on the VPS set `FUNASR_URL=ws://127.0.0.1:10095`
in `.env` (and optionally `STT_HOTWORDS={"爸爸":20}` for names) and restart. The provider then appears in the
⚙️ settings as **FunASR**. Mandarin quality is excellent; English inside Chinese speech is fine, but a pure
English speaker is better served by OpenAI.

## Configuration (`.env`)

See [`.env.example`](.env.example) for every option. The important ones:

| Variable | Default | Notes |
|----------|---------|-------|
| `STT_PROVIDER` | auto (`openai` > `deepgram` > `xfyun` by key presence, else `mock`) | Set explicitly to switch providers. |
| `OPENAI_TRANSCRIBE_MODEL` | `gpt-live-transcribe` | `gpt-4o-transcribe` / `gpt-4o-mini-transcribe` also work. |
| `OPENAI_TRANSCRIBE_DELAY` | `low` | `minimal` … `xhigh`: lower = faster partial text, higher = more accurate. |
| `DEEPGRAM_MODEL` | `nova-3` | |
| `STT_PROMPT` | a short family-call description | Add names/places that come up often to improve recognition. |
| `TURN_URLS`, `TURN_SECRET` | set by `setup-vps.sh` | Credentials are HMAC time-limited (`TURN_TTL`). |
| `ROOM_KEY` | empty | Extra shared secret; phones must include `?key=`. |
| `HOST` / `PORT` | `127.0.0.1:8080` | Behind Caddy. |

## FamilyCall shell integration

Optional. Set `FAMILYCALL_SHELL_URL` (the `familycall` app's base URL, e.g. `https://familycall.zbackroom.com`)
and `FAMILYCALL_INTERNAL_SECRET` (its own secret — generate separately from any zbackroom-suite
`INTERNAL_API_SECRET` with `openssl rand -hex 32`, and set the same value in the shell's `.env`) to have this
server:

* Check a room against the shell whenever a phone joins (`GET /api/internal/validate-room?slug=`). A room the
  shell doesn't know is refused (`not_found`). Any known room may call: **calls are unlimited on every plan**.
  What the shell also returns is how many seconds of live captions the room owner's plan has left this month.
* Meter live captions against that allowance (`server/captionQuota.js`). Every audio frame that would go to
  speech-to-text is counted, from both phones. When the allowance hits zero, captions stop on both phones with a
  one-time `caption_limit` notice and **the call carries on**. The first phone into a room sets the allowance;
  later joiners don't refill it.
* Report usage back: each phone's caption seconds when it leaves (`POST /api/internal/caption-usage`, what plans
  are enforced against) and each finished call's duration (`POST /api/internal/call-usage`, informational).

Leave both variables empty to keep running exactly as before — any room name works, captions are unlimited,
nothing is reported anywhere. When the shell **is** configured but briefly unreachable, this server fails *open*
(the call goes through, captions unmetered) rather than blocking a family member because a billing dashboard
hiccupped — see `server/familycall.js`.

## Notes on the China ↔ USA leg

* **Never depend on Google/Firebase** for anything in the call path; `stun.l.google.com` is blocked. Your coturn
  server provides STUN as well, so `STUN_URLS` can stay empty.
* Cross-border UDP is sometimes throttled. The app offers `turn:` UDP, `turn:` TCP and `turns:` TLS (port 5349)
  and the browser picks whichever works. If calls still fail to connect, the classic fix is running the TLS
  TURN listener on port **443** on a second IP or a separate VPS, which looks like ordinary HTTPS traffic.
* Video is captured at 720p (portrait on phones) and capped at ~2 Mbps / 30 fps, preferring H.264 (hardware
  encoders) and keeping resolution rather than frame rate when bandwidth drops; WebRTC scales down automatically
  on lossy international links. Audio (and therefore captions) has priority. Use the 📷 button to go audio-only on a bad connection — captions keep working.
* Dad's phone sends its mic audio to the server for *his* captions. If his upload is poor, that only delays his
  own captions on the daughter's screen; her captions on his screen are unaffected.
* The server keeps no recordings: audio is streamed to the STT provider and discarded; captions are not stored.

## How it is built

```
server/
  index.js        entry point (loads .env, starts the app)
  app.js          HTTP static + WebSocket: rooms, signaling relay, audio ingress, caption broadcast
  rooms.js        room state, peer limit (MAX_PEERS), polite/impolite assignment for perfect negotiation
  familycall.js   optional FamilyCall shell integration (room check + usage reporting)
  captionQuota.js live-caption allowance metering (pure logic)
  turn.js         TURN REST credentials (coturn use-auth-secret)
  static.js       static files + per-link web-app manifest
  stt/            transcriber providers: base.js (reconnecting WS), openai.js, deepgram.js, xfyun.js, mock.js
public/
  app.js          UI + call lifecycle, one     peer.js      RTCPeerConnection per pair, perfect negotiation,
                  tile per person (mesh)                    ICE restart
  signaling.js    reconnecting WebSocket       capture.js   mic → AudioWorklet → int16 PCM chunks
  pcm-worklet.js  worklet processor            resampler.js shared linear resampler (also unit-tested in Node)
  captions.js     caption rendering            i18n.js      zh / en strings
  sw.js, manifest, icons/
deploy/           Caddyfile, turnserver.conf, systemd unit, setup-vps.sh, copy-turn-cert.sh
test/             node:test suites + test/e2e/run.js (puppeteer)
```

Wire protocol (one WebSocket per phone at `/ws`): text frames are JSON control messages
(`join`, `signal`, `update`, `leave` → `joined`, `peer-joined`, `peer-left`, `signal`, `caption`, `stt-status`,
`error`); binary frames are the phone's own microphone as int16 mono PCM at the rate the server announced in
`joined.stt.audioRate` (24 kHz for OpenAI, 16 kHz for Deepgram/mock).

## Troubleshooting

| Symptom | Likely cause |
|---------|--------------|
| "Cannot reach the server" | DNS/HTTPS not ready, or the systemd service is down (`journalctl -u stt-videocall`). |
| Stuck on "Connecting…" with both phones in the room | TURN not reachable: check `ufw status`, `/var/log/turnserver.log`, that `TURN_URLS` uses your domain, and `external-ip` in `/etc/turnserver.conf`. Test with the browser's `chrome://webrtc-internals`. |
| Red dot / "Captions not connected" | Wrong or missing API key, or the provider rejected the session — server log shows the vendor's error. |
| Captions in the wrong language | The speaker's `lang` parameter (or Settings) picks the recognizer language. With Deepgram there is no `auto`. |
| No sound from the other side on iPhone | Tap the video once (browser autoplay rule); check the silent switch. |
| Camera blocked | Phone Settings → Safari/Chrome → Camera & Microphone → Allow. WeChat's browser: open in Safari/Chrome instead. |

## Ideas for later

* **Translation**: when the caller speaks English, show Dad a Chinese translation under the English caption
  (the server already has the text; one LLM call per final segment).
* **Ringing**: Web Push notification ("女儿在等你 / your daughter is calling") so Dad does not have to be told
  by WeChat first.
* **Native wrapper** with Capacitor if a store app is ever needed (the web app runs unchanged inside it).
* **Transcript**: save the captions of a call as a text file for re-reading.
