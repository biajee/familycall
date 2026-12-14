import { STRINGS, applyI18n } from './i18n.js';
import { Signaling } from './signaling.js';
import { Call } from './peer.js';
import { MicCapture } from './capture.js';
import { Captions } from './captions.js';

const PROFILE_KEY = 'familycall.profile.v1';
const FONT_MIN = 20;
const FONT_MAX = 64;
const $ = (s) => document.querySelector(s);

const ui = {
  setup: $('#setup'),
  quick: $('#quick'),
  call: $('#call'),
  form: $('#setupForm'),
  quickJoin: $('#quickJoin'),
  quickSettings: $('#quickSettings'),
  quickInfo: $('#quickInfo'),
  remotes: $('#remotes'),
  localVideo: $('#localVideo'),
  status: $('#callStatus'),
  captions: $('#captions'),
  sttDot: $('#sttDot'),
  capLabel: $('#capLabel'),
  toast: $('#toast'),
  btnMute: $('#btnMute'),
  btnCam: $('#btnCam'),
  btnFlip: $('#btnFlip'),
  btnFontUp: $('#btnFontUp'),
  btnFontDown: $('#btnFontDown'),
  btnHangup: $('#btnHangup'),
  btnInvite: $('#btnInvite'),
  btnInviteCall: $('#btnInviteCall'),
  btnSettings: $('#btnSettings'),
  settingsPanel: $('#settingsPanel'),
  selProvider: $('#selProvider'),
  selLang: $('#selLang'),
  selConn: $('#selConn'),
  connHint: $('#connHint'),
  btnCloseSettings: $('#btnCloseSettings'),
  btnMyStt: $('#btnMyStt'),
  btnPeerStt: $('#btnPeerStt'),
  btnAlerts: $('#btnAlerts'),
  btnAlertsSetup: $('#btnAlertsSetup'),
  alertsHint: $('#alertsHint'),
  incoming: $('#incoming'),
  incomingFrom: $('#incomingFrom'),
  btnAnswer: $('#btnAnswer'),
  btnIgnore: $('#btnIgnore'),
};

const PROVIDER_LABELS = { openai: 'OpenAI', deepgram: 'Deepgram', xfyun: '讯飞', funasr: 'FunASR', mock: 'Mock' };

const state = {
  inCall: false,
  signaling: null,
  capture: null,
  audioCtx: null,
  localStream: null,
  me: null,
  iceServers: [],
  iceOptions: null, // relays the server offers by name, for the "connection" setting
  stt: null,
  // Everyone else in the room, by id: { info, call, stream, connectionState, tile }.
  // Each one has its own RTCPeerConnection (full mesh).
  peers: new Map(),
  muted: false,
  camOff: false,
  facing: 'user',
  swapped: false, // small window tapped (1:1 calls only): local video in the big window, remote in the small one
  wakeLock: null,
  connectionState: 'new', // 'connected' once every peer connection is connected
  sttOk: null,
  sttOff: false, // my transcription is currently off (by me or by the other side)
  sttProviders: [],
};

const captions = new Captions(ui.captions);
let profile = loadProfile();
saveProfile(); // persist URL-derived identity and any auto-assigned name
let T = STRINGS[profile.ui];
let toastTimer = null;

// Debug / end-to-end test hook.
window.__familycall = { state, profile, captions, roomLink: (...a) => roomLink(...a), showIncoming, hideIncoming };

/* ---------- profile ---------- */

function loadProfile() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}') || {}; } catch { /* ignore */ }
  // The URL defines identity (so a home-screen shortcut is enough to configure a phone);
  // localStorage keeps in-app preferences such as caption size.
  const q = new URLSearchParams(location.search);
  for (const k of ['name', 'room', 'lang', 'ui', 'key', 'stt', 'conn']) if (q.has(k)) p[k] = q.get(k).trim();
  if (q.has('simple')) p.simple = q.get('simple') === '1';
  if (q.has('font')) p.font = Number(q.get('font'));
  if (!['zh', 'en'].includes(p.ui)) p.ui = 'zh'; // Chinese by default; ?ui=en or the settings switch it
  if (!['zh-CN', 'en-US', 'auto'].includes(p.lang)) p.lang = p.ui === 'zh' ? 'zh-CN' : 'en-US';
  if (!['auto', 'direct', 'home', 'aws'].includes(p.conn)) p.conn = 'auto';
  p.font = clamp(Number(p.font) || 30, FONT_MIN, FONT_MAX);
  p.name = (p.name || '').slice(0, 32);
  p.room = (p.room || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 64);
  // A generic room link carries no name: assign one so the person can join
  // with a single tap (kept in localStorage, so it stays stable).
  if (!p.name) p.name = (p.ui === 'zh' ? '家人' : 'Guest') + Math.floor(100 + Math.random() * 900);
  // Stable per-phone id: keeps a caller from ringing their own phone.
  if (!p.device) p.device = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random())).replace(/-/g, '').slice(0, 12);
  return p;
}

/**
 * What to hand RTCPeerConnection for the chosen connection mode. Behind the
 * Great Firewall one route may get through when another does not: direct only,
 * relay via the home server, relay via the cloud server, or all of them (auto).
 */
function iceConfig() {
  const o = state.iceOptions;
  if (!o) return { iceServers: state.iceServers };
  const stun = [...(o.stun || [])];
  const host = o.home?.urls?.[0]?.match(/^turns?:([^:?]+)/)?.[1];
  if (host) stun.push(`stun:${host}:3478`);
  const servers = stun.length ? [{ urls: stun }] : [];
  const mode = profile.conn;
  if (mode === 'direct') return { iceServers: servers, iceTransportPolicy: 'all' };
  if (mode === 'home' && o.home) return { iceServers: [o.home], iceTransportPolicy: 'relay' };
  if (mode === 'aws' && o.aws) return { iceServers: [o.aws], iceTransportPolicy: 'relay' };
  return { iceServers: [...servers, ...[o.home, o.aws].filter(Boolean)], iceTransportPolicy: 'all' };
}

function saveProfile() {
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch { /* private mode */ }
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/* ---------- UI helpers ---------- */

function show(screen) {
  for (const s of [ui.setup, ui.quick, ui.call]) s.classList.toggle('hidden', s !== screen);
}

function toast(msg, ms = 3500) {
  ui.toast.textContent = msg;
  ui.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.add('hidden'), ms);
}

function setStatus(text) {
  ui.status.textContent = text || '';
  ui.status.classList.toggle('hidden', !text);
}


function setSttStatus(ok, message, provider) {
  state.sttOk = ok;
  const name = provider || state.stt?.name;
  const label = name === 'off' ? T.sttOff : ((name && PROVIDER_LABELS[name]) || name || '');
  // The dot is the status indicator; the text is just the provider's name
  // (plus the error message when something is wrong). Tap it to open settings.
  ui.sttDot.className = 'dot ' + (ok === null ? '' : ok ? 'ok' : 'bad');
  ui.capLabel.textContent = ok === false
    ? `${label || T.captionsOff}${message ? ' · ' + message : ''}`
    : (label || T.captionsIdle);
}

function applyFont() {
  document.documentElement.style.setProperty('--cap-size', profile.font + 'px');
}

function fillForm() {
  const f = ui.form;
  f.name.value = profile.name || '';
  f.room.value = profile.room || '';
  f.lang.value = profile.lang;
  f.ui.value = profile.ui;
  f.conn.value = profile.conn;
  f.simple.checked = !!profile.simple;
}

function setManifestLink() {
  const link = document.querySelector('link[rel="manifest"]');
  if (link) link.href = 'manifest.webmanifest' + location.search;
}

function idleScreen() {
  if (profile.simple && profile.room && profile.name) {
    ui.quickInfo.textContent = T.quickInfo(profile);
    show(ui.quick);
  } else {
    fillForm();
    show(ui.setup);
  }
  startPresence();
  updateAlertsUI();
}

/* ---------- ringing: presence connection + incoming-call overlay ---------- */

let presence = null;
let ringTimer = null;
let ringAudio = null;

// While the app is open on the start screen, stay connected so the server can
// ring us the moment the other person starts a call in our room.
function startPresence() {
  if (presence || !profile.room || state.inCall) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const sig = new Signaling(`${proto}://${location.host}/ws`);
  sig.onopen = () => sig.send({ type: 'listen', room: profile.room, key: profile.key || '', device: profile.device });
  sig.onmessage = (msg) => {
    if (msg.type === 'ring') showIncoming(msg.from);
    else if (msg.type === 'ring-cancel') hideIncoming();
  };
  sig.onfail = () => {};
  presence = sig;
  sig.connect();
}

function stopPresence() {
  presence?.close();
  presence = null;
}

function showIncoming(from) {
  ui.incomingFrom.textContent = T.incomingCall(from || '');
  ui.incoming.classList.remove('hidden');
  startRinging();
}

function hideIncoming() {
  ui.incoming.classList.add('hidden');
  stopRinging();
}

// A simple ring tone + vibration pattern. Browsers may keep audio silent until
// the user has interacted with the page; the overlay and vibration still show.
function startRinging() {
  stopRinging();
  try { navigator.vibrate?.([600, 300, 600, 300, 600]); } catch { /* unsupported */ }
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    ringAudio = new Ctx();
    const beep = () => {
      if (!ringAudio) return;
      const g = ringAudio.createGain();
      g.gain.value = 0.25;
      g.connect(ringAudio.destination);
      for (const [f, t] of [[880, 0], [660, 0.35]]) {
        const o = ringAudio.createOscillator();
        o.type = 'sine';
        o.frequency.value = f;
        o.connect(g);
        o.start(ringAudio.currentTime + t);
        o.stop(ringAudio.currentTime + t + 0.3);
      }
    };
    beep();
    ringTimer = setInterval(() => { beep(); try { navigator.vibrate?.([600, 300, 600]); } catch { /* ignore */ } }, 2500);
  } catch { /* no audio */ }
}

function stopRinging() {
  clearInterval(ringTimer);
  ringTimer = null;
  try { navigator.vibrate?.(0); } catch { /* ignore */ }
  ringAudio?.close().catch(() => {});
  ringAudio = null;
}

/* ---------- ringing: push notifications ("开启来电提醒") ---------- */

const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent);
const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  && location.protocol === 'https:';

async function currentPushSubscription() {
  if (!pushSupported) return null;
  try {
    const reg = await navigator.serviceWorker.ready;
    return await reg.pushManager.getSubscription();
  } catch { return null; }
}

async function updateAlertsUI() {
  const buttons = [ui.btnAlerts, ui.btnAlertsSetup];
  if (!pushSupported || !profile.room) {
    for (const b of buttons) b.classList.add('hidden');
    // iOS only allows push for apps launched from the Home Screen.
    ui.alertsHint.textContent = T.alertsIosHint;
    ui.alertsHint.classList.toggle('hidden', !(isIOS && !isStandalone && profile.room));
    return;
  }
  ui.alertsHint.classList.add('hidden');
  const sub = await currentPushSubscription();
  const on = !!sub && Notification.permission === 'granted';
  for (const b of buttons) {
    b.textContent = on ? T.alertsOn : T.alertsEnable;
    b.classList.toggle('on', on);
    b.classList.remove('hidden');
  }
}

function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function enableCallAlerts() {
  try {
    const cfg = await fetch('push/config', { cache: 'no-store' }).then((r) => r.json());
    if (!cfg.enabled) { toast(T.alertsFailed); return; }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast(T.alertsDenied, 6000); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription()
      || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.publicKey) });
    const res = await fetch('push/subscribe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ room: profile.room, key: profile.key || '', name: profile.name, device: profile.device, subscription: sub }),
    });
    if (!res.ok) throw new Error(`subscribe ${res.status}`);
    toast(T.alertsOn);
  } catch (err) {
    console.warn('call alerts failed', err);
    toast(T.alertsFailed, 6000);
  }
  updateAlertsUI();
}

/* ---------- media ---------- */

async function getMedia() {
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  // 720p (phones deliver it portrait-oriented) instead of 640x480: the big
  // window fills a portrait screen, so a small landscape frame gets upscaled
  // and looks soft. WebRTC still scales down when the link cannot carry it.
  const video = {
    facingMode: state.facing,
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 24, max: 30 },
  };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio, video });
    for (const t of stream.getVideoTracks()) t.contentHint = 'detail';
    return stream;
  } catch (err) {
    console.warn('video capture failed, falling back to audio only:', err);
    toast(T.mediaAudioOnly);
    return navigator.mediaDevices.getUserMedia({ audio });
  }
}

async function requestWakeLock() {
  try {
    state.wakeLock = await navigator.wakeLock?.request('screen');
  } catch { /* not supported or denied */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.inCall && !state.wakeLock) requestWakeLock();
});

/* ---------- video windows: one tile per person, swap on tap, drag the small one ---------- */

// The remote side is a grid of tiles, one per other person (a single
// placeholder tile while waiting alone). The small draggable window shows our
// own camera. In a 1:1 call a tap swaps the two, as before; with more people
// the swap is off. The element showing the local camera stays muted (no echo)
// and mirrored when the front camera is used.
let emptyTile = null;

function makeTile() {
  const tile = document.createElement('div');
  tile.className = 'tile';
  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  const label = document.createElement('span');
  label.className = 'tile-name';
  tile.append(video, label);
  return { tile, video, label };
}

function syncTiles() {
  const entries = [...state.peers.values()];
  for (const e of entries) {
    if (!e.tile) e.tile = makeTile();
    const connected = e.connectionState === 'connected';
    e.tile.label.textContent = connected ? e.info.name : `${e.info.name} · ${T.connecting}`;
    e.tile.tile.classList.toggle('pending', !connected);
  }
  const want = entries.length
    ? entries.map((e) => e.tile.tile)
    : [(emptyTile ||= makeTile()).tile];
  const have = [...ui.remotes.children];
  if (want.length !== have.length || want.some((t, i) => t !== have[i])) ui.remotes.replaceChildren(...want);
  ui.remotes.dataset.n = String(want.length);
}

function setVideo(el, stream, isLocal) {
  if (el.srcObject !== stream) el.srcObject = stream;
  el.muted = isLocal;
  el.classList.toggle('mirror', isLocal && state.facing === 'user');
  if (stream) el.play().catch(() => { if (!isLocal) toast(T.tapToPlay, 6000); });
}

function applyVideoLayout() {
  syncTiles();
  const entries = [...state.peers.values()];
  if (entries.length > 1) state.swapped = false;
  const bigVideo = entries.length ? entries[0].tile.video : emptyTile.video;
  for (const e of entries.slice(1)) setVideo(e.tile.video, e.stream, false);
  const remote = entries[0]?.stream || null;
  if (state.swapped) {
    setVideo(bigVideo, state.localStream, true);
    setVideo(ui.localVideo, remote, false);
  } else {
    setVideo(bigVideo, remote, false);
    setVideo(ui.localVideo, state.localStream, true);
  }
  captions.showNames = entries.length > 1;
}

function swapVideos() {
  if (state.peers.size > 1) return;
  state.swapped = !state.swapped;
  applyVideoLayout();
}

// Drag the small window anywhere over the video; a tap (no movement) swaps.
function makeDraggable(el, area, onTap) {
  let id = null;
  let sx = 0; let sy = 0; let ox = 0; let oy = 0; let moved = false;
  el.addEventListener('pointerdown', (e) => {
    id = e.pointerId;
    sx = e.clientX; sy = e.clientY;
    const r = el.getBoundingClientRect();
    const a = area.getBoundingClientRect();
    ox = r.left - a.left; oy = r.top - a.top;
    moved = false;
    el.setPointerCapture?.(id);
    e.preventDefault();
  });
  el.addEventListener('pointermove', (e) => {
    if (id === null || e.pointerId !== id) return;
    const dx = e.clientX - sx; const dy = e.clientY - sy;
    if (!moved && Math.hypot(dx, dy) < 6) return;
    moved = true;
    const a = area.getBoundingClientRect();
    const x = Math.max(0, Math.min(a.width - el.offsetWidth, ox + dx));
    const y = Math.max(0, Math.min(a.height - el.offsetHeight, oy + dy));
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.right = 'auto';
  });
  const end = (e) => {
    if (id === null || e.pointerId !== id) return;
    id = null;
    if (!moved) onTap();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', () => { id = null; });
}
makeDraggable(ui.localVideo, $('#videos'), swapVideos);

/* ---------- call lifecycle ---------- */

async function joinCall() {
  if (state.inCall) return;
  state.inCall = true;
  hideIncoming();
  stopPresence();
  // The AudioContext must be created inside the tap handler on iOS.
  state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  captions.clear();
  setSttStatus(null);
  applyVideoLayout();
  show(ui.call);
  setStatus(T.gettingMedia);

  try {
    state.localStream = await getMedia();
  } catch (err) {
    console.error(err);
    toast(T.mediaError, 7000);
    leaveCall();
    return;
  }
  applyVideoLayout();
  setStatus(T.connecting);
  requestWakeLock();

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const sig = new Signaling(`${proto}://${location.host}/ws`);
  sig.onopen = () => {
    sig.send({
      type: 'join', room: profile.room, name: profile.name, lang: profile.lang,
      key: profile.key || '', stt: profile.stt || '', device: profile.device,
    });
  };
  sig.onclose = () => {
    if (!state.inCall) return;
    setStatus(T.reconnecting);
    teardownPeers();
  };
  sig.onfail = () => toast(T.wsError, 8000);
  sig.onmessage = handleMessage;
  state.signaling = sig;
  sig.connect();
}

function handleMessage(msg) {
  switch (msg.type) {
    case 'joined':
      state.me = msg.id;
      state.iceServers = msg.iceServers || [];
      state.iceOptions = msg.iceOptions || null;
      state.stt = msg.stt;
      state.sttProviders = msg.sttProviders || [];
      captions.setSelf(msg.id);
      applySttInfo(msg.stt);
      if (msg.stt.autoLang === false && profile.lang === 'auto') toast(T.noAutoLang, 6000);
      // We are the newcomer: polite towards everyone already here.
      for (const p of msg.peers || []) addPeer(p, msg.polite);
      updateCallStatus();
      break;
    case 'peer-joined':
      addPeer(msg.peer, msg.polite);
      if (state.peers.size > 1) toast(T.personJoined(msg.peer.name));
      break;
    case 'peer-updated': {
      const entry = state.peers.get(msg.peer.id);
      if (entry) entry.info = msg.peer;
      syncTiles();
      updateSttButtons();
      break;
    }
    case 'peer-left':
      onPeerLeft(msg.id);
      break;
    case 'signal':
      state.peers.get(msg.from)?.call.handleSignal(msg.data);
      break;
    case 'caption':
      captions.update(msg);
      break;
    case 'stt-status':
      setSttStatus(!!msg.ok, msg.ok ? '' : msg.message, msg.provider);
      break;
    case 'stt-info':
      // Provider switched server-side (or captions turned off): re-capture as needed.
      applySttInfo(msg.stt);
      if (msg.by === 'peer') {
        const off = msg.stt.name === 'off';
        toast(msg.byName && state.peers.size > 1
          ? (off ? T.captionsOffByName(msg.byName) : T.captionsOnByName(msg.byName))
          : (off ? T.captionsOffByPeer : T.captionsOnByPeer), 5000);
      }
      break;
    case 'error':
      console.warn('server error', msg);
      toast(T[msg.code] || msg.message || msg.code, 6000);
      // room_unavailable/not_found come from the optional FamilyCall shell's room
      // check (server/familycall.js) — same "give up and go back to setup"
      // treatment as a bad room/key, not just a toast left hanging on the call
      // screen. caption_limit is deliberately NOT here: the call carries on.
      if (['room_full', 'bad_key', 'bad_room', 'room_unavailable', 'not_found'].includes(msg.code)) leaveCall();
      break;
    default:
      break;
  }
}

// Every copy of our video shares one upload: about 2.4 Mbps in total, at
// least 300 kbps (a readable face) and at most 2 Mbps per person.
function videoKbpsFor(n) {
  return Math.min(2000, Math.max(300, Math.round(2400 / Math.max(1, n))));
}

function retuneBitrates() {
  const kbps = videoKbpsFor(state.peers.size);
  for (const e of state.peers.values()) e.call.setMaxVideoKbps(kbps);
}

function addPeer(info, polite) {
  removePeer(info.id);
  const entry = { info, call: null, stream: null, connectionState: 'new', tile: null };
  entry.call = new Call({
    polite,
    initiator: polite, // the newcomer (polite) opens each pair's negotiation
    iceServers: iceConfig(),
    localStream: state.localStream,
    maxVideoKbps: videoKbpsFor(state.peers.size + 1),
    sendSignal: (data) => state.signaling?.send({ type: 'signal', to: info.id, data }),
    onRemoteStream: (stream) => {
      if (entry.stream !== stream) {
        entry.stream = stream;
        applyVideoLayout();
      }
    },
    onConnectionState: (s) => {
      entry.connectionState = s;
      if (s === 'failed') {
        // Full re-join: the server tells everyone else to rebuild their connection to us too.
        setStatus(T.reconnecting);
        state.signaling?.reconnect();
        return;
      }
      syncTiles();
      updateCallStatus();
    },
  });
  state.peers.set(info.id, entry);
  retuneBitrates();
  applyVideoLayout();
  updateCallStatus();
  updateSttButtons();
}

function removePeer(id) {
  const entry = state.peers.get(id);
  if (!entry) return null;
  entry.call.close();
  state.peers.delete(id);
  return entry;
}

function onPeerLeft(id) {
  const entry = removePeer(id);
  if (!entry) return;
  retuneBitrates();
  applyVideoLayout();
  updateSttButtons();
  if (state.peers.size === 0) {
    state.connectionState = 'new';
    setStatus(`${T.peerLeft} · ${T.waitingPeer}`);
  } else {
    toast(T.personLeft(entry.info.name));
    updateCallStatus();
  }
}

function teardownPeers() {
  for (const id of [...state.peers.keys()]) removePeer(id);
  state.connectionState = 'new';
  applyVideoLayout();
  updateSttButtons();
}

// The centre status line speaks for the whole call; with several people each
// tile also says "connecting" until its own connection is up.
function updateCallStatus() {
  const states = [...state.peers.values()].map((e) => e.connectionState);
  state.connectionState = states.length && states.every((s) => s === 'connected') ? 'connected' : 'new';
  if (!states.length) setStatus(T.waitingPeer);
  else if (states.some((s) => s === 'connected')) setStatus('');
  else if (states.some((s) => s === 'disconnected')) setStatus(T.reconnecting);
  else setStatus(T.connecting);
}

function updateSttButtons() {
  ui.btnMyStt.classList.toggle('active', state.sttOff);
  ui.btnMyStt.textContent = state.sttOff ? '💬' : '💬';
  const others = [...state.peers.values()].map((e) => e.info);
  ui.btnPeerStt.disabled = !others.length;
  ui.btnPeerStt.classList.toggle('active', others.length > 0 && others.every((p) => p.captions === false));
}

function applySttInfo(info) {
  state.stt = info;
  state.sttOff = info.name === 'off';
  updateSttButtons();
  if (info.name === 'off') {
    stopCapture(); // nothing is sent to any transcription service
    setSttStatus(null, '', 'off');
  } else {
    setSttStatus(null);
    startCapture(info.audioRate);
  }
}

function stopCapture() {
  if (!state.capture) return;
  state.capture.stop();
  state.capture = null;
}

async function startCapture(rate) {
  if (state.capture) {
    if (state.capture.targetRate === rate) return;
    state.capture.stop();
    state.capture = null;
  }
  try {
    const capture = new MicCapture(state.audioCtx, state.localStream, rate, (buf) => {
      if (!state.muted && state.signaling) state.signaling.sendBinary(buf);
    });
    await capture.start();
    state.capture = capture;
  } catch (err) {
    console.error('microphone capture for captions failed', err);
    setSttStatus(false, err.message);
  }
}

function leaveCall() {
  state.inCall = false;
  if (state.signaling) {
    state.signaling.send({ type: 'leave' });
    state.signaling.close();
    state.signaling = null;
  }
  teardownPeers();
  if (state.capture) {
    state.capture.stop();
    state.capture = null;
  }
  for (const t of state.localStream?.getTracks() || []) t.stop();
  state.localStream = null;
  state.swapped = false;
  applyVideoLayout();
  state.audioCtx?.close().catch(() => {});
  state.audioCtx = null;
  state.wakeLock?.release().catch(() => {});
  state.wakeLock = null;
  state.muted = false;
  state.camOff = false;
  ui.btnMute.classList.remove('active');
  ui.btnCam.classList.remove('active');
  ui.settingsPanel.classList.add('hidden');
  setStatus('');
  idleScreen();
}

/* ---------- controls ---------- */

ui.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const fd = new FormData(ui.form);
  profile.name = String(fd.get('name') || '').trim().slice(0, 32);
  profile.room = String(fd.get('room') || '').trim().toLowerCase();
  profile.lang = String(fd.get('lang'));
  profile.ui = String(fd.get('ui'));
  profile.conn = String(fd.get('conn') || 'auto');
  profile.simple = fd.get('simple') === 'on';
  saveProfile();
  T = applyI18n(profile.ui);
  joinCall();
});

// Values as currently on screen: the live form when the setup screen is open,
// the saved profile otherwise (the hidden form's selects would report defaults).
function currentConfig() {
  if (ui.setup.classList.contains('hidden')) return profile;
  const fd = new FormData(ui.form);
  return {
    ...profile,
    name: String(fd.get('name') || '').trim().slice(0, 32),
    room: String(fd.get('room') || '').trim().toLowerCase(),
    lang: String(fd.get('lang')),
    ui: String(fd.get('ui')),
    simple: fd.get('simple') === 'on',
  };
}

// Generic invite: anyone opening it joins this room. No name in the link —
// the app assigns one automatically — and simple mode gives one-tap joining;
// UI and spoken language fall back to the phone's own language.
function roomLink() {
  const room = currentConfig().room;
  if (!room) return null;
  const p = new URLSearchParams({ room, simple: '1' });
  if (profile.key) p.set('key', profile.key);
  return `${location.origin}/?${p.toString()}`;
}

async function copyLink(url, copiedMsg) {
  if (!url) { toast(T.inviteNeedRoom); return; }
  let ok = false;
  try {
    await navigator.clipboard.writeText(url);
    ok = true;
  } catch {
    const ta = document.createElement('textarea'); // older vendor browsers
    ta.value = url;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
  }
  if (ok) toast(copiedMsg, 6000);
  else window.prompt(T.inviteManual, url);
}
ui.btnInvite.addEventListener('click', () => copyLink(roomLink(), T.inviteCopied));
ui.btnInviteCall.addEventListener('click', () => copyLink(roomLink(), T.inviteCopied));
captions.onCopy = (text) => copyLink(text, T.capCopied); // tap a caption bubble to copy it

ui.quickJoin.addEventListener('click', () => joinCall());
ui.btnAlerts.addEventListener('click', enableCallAlerts);
ui.btnAlertsSetup.addEventListener('click', enableCallAlerts);
ui.btnAnswer.addEventListener('click', () => joinCall());
ui.btnIgnore.addEventListener('click', hideIncoming);
ui.quickSettings.addEventListener('click', () => {
  fillForm();
  show(ui.setup);
});

ui.btnMute.addEventListener('click', () => {
  state.muted = !state.muted;
  for (const t of state.localStream?.getAudioTracks() || []) t.enabled = !state.muted;
  ui.btnMute.classList.toggle('active', state.muted);
  ui.btnMute.textContent = state.muted ? '🔇' : '🎤';
});

ui.btnCam.addEventListener('click', () => {
  state.camOff = !state.camOff;
  for (const t of state.localStream?.getVideoTracks() || []) t.enabled = !state.camOff;
  ui.btnCam.classList.toggle('active', state.camOff);
});

ui.btnFlip.addEventListener('click', async () => {
  if (!state.localStream) return;
  const old = state.localStream.getVideoTracks()[0];
  if (!old) return;
  state.facing = state.facing === 'user' ? 'environment' : 'user';
  try {
    const s = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { exact: state.facing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } },
    });
    const track = s.getVideoTracks()[0];
    track.enabled = !state.camOff;
    state.localStream.removeTrack(old);
    old.stop();
    state.localStream.addTrack(track);
    for (const v of document.querySelectorAll('#videos video')) {
      if (v.srcObject === state.localStream) v.srcObject = null; // re-attach so the element picks up the new track
    }
    applyVideoLayout();
    await Promise.all([...state.peers.values()].map((e) => e.call.replaceVideoTrack(track)));
  } catch (err) {
    console.warn('camera switch failed', err);
    state.facing = state.facing === 'user' ? 'environment' : 'user';
  }
});

function changeFont(delta) {
  profile.font = clamp(profile.font + delta, FONT_MIN, FONT_MAX);
  saveProfile();
  applyFont();
}
ui.btnFontUp.addEventListener('click', () => changeFont(4));

// 💬 my transcription on/off (remembered like the settings picker);
// 🗨️ the other phone's transcription on/off, applied by the server.
ui.btnMyStt.addEventListener('click', () => {
  if (state.sttOff) {
    if (profile.stt === 'off') profile.stt = profile.sttPrev || '';
  } else {
    profile.sttPrev = profile.stt;
    profile.stt = 'off';
  }
  saveProfile();
  state.signaling?.send({ type: 'update', stt: profile.stt });
  toast(state.sttOff ? T.myCaptionsOn : T.myCaptionsOff);
});
// With several people this switches everyone else's at once: off if anyone's is on.
ui.btnPeerStt.addEventListener('click', () => {
  const others = [...state.peers.values()].map((e) => e.info);
  if (!others.length) return;
  const off = others.some((p) => p.captions !== false);
  state.signaling?.send({ type: 'peer-stt', off });
  if (others.length > 1) toast(off ? T.othersCaptionsOff : T.othersCaptionsOn);
  else toast(off ? T.peerCaptionsOff : T.peerCaptionsOn);
});
ui.btnFontDown.addEventListener('click', () => changeFont(-4));

ui.btnHangup.addEventListener('click', () => {
  if (window.confirm(T.hangupConfirm)) leaveCall();
});

/* ---------- in-call settings ---------- */

function openSettings() {
  ui.selProvider.textContent = '';
  const def = document.createElement('option');
  def.value = '';
  def.textContent = T.sttDefault;
  ui.selProvider.append(def);
  for (const p of state.sttProviders) {
    const o = document.createElement('option');
    o.value = p;
    o.textContent = PROVIDER_LABELS[p] || p;
    ui.selProvider.append(o);
  }
  const off = document.createElement('option');
  off.value = 'off';
  off.textContent = T.sttOff;
  ui.selProvider.append(off);
  ui.selProvider.value = profile.stt === 'off' || state.sttProviders.includes(profile.stt) ? profile.stt : '';
  ui.selLang.value = profile.lang;
  // Only offer the relays this server actually has.
  for (const o of ui.selConn.options) {
    if (o.value === 'home' || o.value === 'aws') o.disabled = !!state.iceOptions && !state.iceOptions[o.value];
  }
  ui.selConn.value = profile.conn;
  ui.connHint.textContent = T.connHint;
  ui.settingsPanel.classList.remove('hidden');
}

ui.btnSettings.addEventListener('click', () => {
  if (ui.settingsPanel.classList.contains('hidden')) openSettings();
  else ui.settingsPanel.classList.add('hidden');
});
ui.btnCloseSettings.addEventListener('click', () => ui.settingsPanel.classList.add('hidden'));
$('#capBar').addEventListener('click', () => { if (state.inCall) openSettings(); });

ui.selProvider.addEventListener('change', () => {
  profile.stt = ui.selProvider.value;
  saveProfile();
  state.signaling?.send({ type: 'update', stt: profile.stt });
});

ui.selConn.addEventListener('change', () => {
  profile.conn = ui.selConn.value;
  saveProfile();
  for (const e of state.peers.values()) e.call.setIce(iceConfig());
});

ui.selLang.addEventListener('change', () => {
  profile.lang = ui.selLang.value;
  saveProfile();
  state.signaling?.send({ type: 'update', lang: profile.lang });
  if (profile.lang === 'auto' && state.stt?.autoLang === false) toast(T.noAutoLang, 6000);
});

// Tapping the video area retries playback (browsers may block un-gestured audio playback).
ui.remotes.addEventListener('click', () => {
  for (const v of document.querySelectorAll('#videos video')) v.play().catch(() => {});
});

window.addEventListener('pagehide', () => {
  state.signaling?.send({ type: 'leave' });
});

/* ---------- boot ---------- */

setManifestLink();
T = applyI18n(profile.ui);
applyFont();
setSttStatus(null);
idleScreen();
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then(() => updateAlertsUI()).catch(() => {});
}
// Opened from a "xx 来电" notification: show the answer screen right away
// (the presence connection cancels it if the caller already hung up).
{
  const q = new URLSearchParams(location.search);
  if (q.get('ring') === '1' && profile.room) showIncoming(q.get('from') || '');
}
