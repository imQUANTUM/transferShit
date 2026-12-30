"use strict";
/*
 * Dono phones ko seedha jodna (WebRTC), bina kisi server ke.
 *
 * Flow:
 *   1. Phone A apna "offer" (address + secret) QR mein dikhata hai.
 *   2. Phone B use scan karke apna "answer" QR mein dikhata hai.
 *   3. Phone A wo scan karta hai, aur dono seedha jud jaate hain.
 * (Code wale tareeke mein yahi offer/answer QR ki jagah room.js se jaate hain.)
 *   4. Pehle connection ke andar se 15 aur connections bante hain. File ke tukde sab par ek saath chalte hain.
 */

/*
 * Parallel connections. Wi-Fi par thode packet girte rehte hain, aur browser ka ek connection har baar apni speed aadhi
 * kar deta hai. 16 connections hon to ek ke dheela padne se baaki 15 nahi rukte.
 */
const LANES = 16, MAX_LANES = 28;                // 16 se shuru, badi file mein fayda dikhe to 28 tak
const LOW = 256 * 1024;                          // connection mein itna bacha ho tabhi agla block do. Zyada bharne se dheela connection data pakad kar baith jaata hai
const VERSION = 6;                               // bhejne ka tareeka. Ye tabhi badlo jab purane version ke saath files na ja sakein

/* ---------- offer/answer ko chhota karna, taaki QR mein aaram se aaye ---------- */
const b64 = {
  to: bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  from: text => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)),
};

function packSdp(desc, session) {
  const get = name => (new RegExp(`^a=${name}:(.+)$`, "m").exec(desc.sdp) || [, ""])[1].trim();
  const out = [desc.type === "offer" ? 1 : get("setup") === "passive" ? 3 : 2, ...session];
  for (const s of [get("ice-ufrag"), get("ice-pwd")]) out.push(s.length, ...[...s].map(c => c.charCodeAt(0)));
  out.push(...get("fingerprint").split(" ")[1].split(":").map(h => parseInt(h, 16)));
  const rank = ip => /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01]))/.test(ip) ? 0 : /\.local$/.test(ip) ? 1 : ip.includes(":") ? 3 : 2;
  const hosts = [...desc.sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gim)].map(m => [m[1], +m[2]]);
  hosts.sort((a, b) => rank(a[0]) - rank(b[0]));
  for (const [ip, port] of hosts.slice(0, 6)) {
    if (/^[\d.]+$/.test(ip)) out.push(4, ...ip.split(".").map(Number));
    else if (/^[0-9a-f-]{36}\.local$/i.test(ip)) out.push(7, ...ip.slice(0, 36).replace(/-/g, "").match(/../g).map(h => parseInt(h, 16)));
    else if (ip.includes(":")) out.push(6, ip.length, ...[...ip].map(c => c.charCodeAt(0)));
    else continue;
    out.push(port >> 8, port & 255);
  }
  return b64.to(out);
}

/* Sirf ghar ke andar wale (local) address maano. Isse internet par baitha koi aur is connection mein nahi ghus sakta. */
const isLocal = ip => /\.local$|^(10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.|^f(e80|c|d)[0-9a-f]*:/i.test(ip);

function unpackSdp(text) {
  const b = b64.from(text); let i = 0;
  const kind = b[i++], session = [...b.slice(i, i += 4)];
  if (![1, 2, 3].includes(kind)) throw new Error("code");
  const str = () => { const n = b[i++]; return String.fromCharCode(...b.slice(i, i += n)); };
  const ufrag = str(), pwd = str(), hex = [...b.slice(i, i += 32)].map(x => x.toString(16).padStart(2, "0"));
  if (hex.length < 32 || !/^[\w+/]{4,}$/.test(ufrag) || !/^[\w+/]{22,}$/.test(pwd)) throw new Error("code");
  const lines = [];
  while (i < b.length) {
    const t = b[i++]; let ip;
    if (t === 4) ip = [...b.slice(i, i += 4)].join(".");
    else if (t === 7) ip = [...b.slice(i, i += 16)].map(x => x.toString(16).padStart(2, "0")).join("").replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5") + ".local";
    else if (t === 6) { ip = str(); if (!/^[0-9a-f:]+$/i.test(ip)) throw new Error("code"); }
    else throw new Error("code");
    const port = b[i] << 8 | b[i + 1]; i += 2;
    // iPhone apna asli address chhupata hai (.local). Agar hotspot iPhone ka hai to uska address hamesha 172.20.10.1 hota hai.
    for (const x of t === 7 ? [ip, "172.20.10.1"] : [ip])
      if (isLocal(x)) lines.push(`a=candidate:${lines.length + 1} 1 udp ${2122260223 - lines.length * 256} ${x} ${port} typ host`);
  }
  const sdp = ["v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE 0", "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0",
    ...lines, `a=ice-ufrag:${ufrag}`, `a=ice-pwd:${pwd}`, "a=fingerprint:sha-256 " + hex.join(":").toUpperCase(),
    "a=setup:" + { 1: "actpass", 2: "active", 3: "passive" }[kind], "a=mid:0", "a=sctp-port:5000", "a=max-message-size:262144", ""].join("\r\n");
  return { session, desc: { type: kind === 1 ? "offer" : "answer", sdp } };
}

const ipsIn = sdp => [...new Set([...sdp.matchAll(/^a=candidate:\S+ 1 udp \d+ (\d[\d.]+) \d+ typ host/gim)].map(m => m[1]))];

const gathered = pc => new Promise(done => {     // saare local address aa jaane do (max 3 second)
  if (pc.iceGatheringState === "complete") return done();
  const t = setTimeout(done, 3000);
  pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); done(); } });
});

/* ---------- ek juda hua phone ---------- */
class Link extends EventTarget {
  constructor() {
    super();
    this.pcs = []; this.lanes = []; this.ips = []; this.closed = false; this.ondata = () => {}; this.up = false; this.heard = Date.now();
    this.session = [...crypto.getRandomValues(new Uint8Array(4))];
    this.main = this.peer(0);
    this.ctl = this.main.createDataChannel("ctl", { negotiated: true, id: 0 });
    this.ctl.onopen = () => this.opened();
    this.ctl.onmessage = e => this.message(e.data);
    this.ctl.onclose = () => this.close();
  }

  peer(i) {
    const pc = new RTCPeerConnection({ iceServers: [], ...(Link.cert ? { certificates: [Link.cert] } : {}) });      // sirf local network, bahar ka koi server nahi
    const lane = pc.createDataChannel("data", { negotiated: true, id: 1, ordered: false });
    lane.binaryType = "arraybuffer";
    lane.bufferedAmountLowThreshold = LOW;
    lane.onopen = () => { this.lanes.push(lane); this.emit("lane", lane); };
    lane.onmessage = e => { this.heard = Date.now(); this.ondata(e.data); };
    lane.onclose = () => { this.lanes = this.lanes.filter(l => l !== lane); this.emit("laneclosed", lane); };
    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState !== "failed") return;
      if (i === 0) this.close(); else pc.close(), lane.onclose && lane.onclose();
    });
    return this.pcs[i] = pc;
  }

  emit(name, detail) { this.dispatchEvent(new CustomEvent(name, { detail })); }
  send(msg) { if (this.ctl.readyState === "open") this.ctl.send(JSON.stringify(msg)); }

  /* Phone A */
  async offer() {
    this.host = true;
    await this.main.setLocalDescription(await this.main.createOffer());
    await gathered(this.main);
    return packSdp(this.main.localDescription, this.session);
  }
  async accept(code) {
    const { session, desc } = unpackSdp(code);
    if (desc.type !== "answer" || session.join() !== this.session.join()) return false;       // purana ya kisi aur ka QR
    if (this.main.signalingState !== "have-local-offer") return true;
    this.ips = ipsIn(desc.sdp);
    await this.main.setRemoteDescription(desc);
    return true;
  }

  /**
   * Doosre phone ke ek aur connection ka address jodo. Phone apna address chhupa kar ".local" naam deta hai, aur hotspot par wo naam
   * kaam nahi karta. Isliye pehle connection se jo address pata hain unhe bhi isi port ke saath aazmao, nahi to baaki 15 kabhi nahi khulte.
   */
  async reach(pc, c) {
    if (/ udp .*\.local /i.test(c.candidate)) for (const ip of this.ips)
      await pc.addIceCandidate({ ...c, candidate: c.candidate.replace(/\S+\.local/i, ip) }).catch(() => {});
    pc.addIceCandidate(c).catch(() => {});       // naam dhoondhne mein der lag sakti hai, uske liye mat ruko
  }
  /* Phone B */
  async answer(code) {
    const { session, desc } = unpackSdp(code);
    if (desc.type !== "offer") throw new Error("code");
    this.session = session; this.ips = ipsIn(desc.sdp);
    await this.main.setRemoteDescription(desc);
    await this.main.setLocalDescription(await this.main.createAnswer());
    await gathered(this.main);
    return packSdp(this.main.localDescription, session);
  }

  async opened() {
    this.up = true; this.heard = Date.now();
    this.timer = setInterval(() => {
      this.send({ t: "ping" });
      if (Date.now() - this.heard > 20000 && !document.hidden) this.close();
    }, 3000);
    this.emit("up");
    if (this.host) this.grow(LANES);
  }

  /** Aur connections kholo, isi connection ke andar se. Ye kaam hamesha host karta hai, guest sirf "more" bolta hai. */
  async grow(total) {
    if (!this.host) return this.send({ t: "more", n: total });
    for (let i = this.pcs.length; i < Math.min(total, MAX_LANES) && !this.closed; i++) {
      try {
        const pc = this.peer(i);
        pc.onicecandidate = e => e.candidate && this.send({ t: "ice", i, c: e.candidate });
        await pc.setLocalDescription(await pc.createOffer());
        this.send({ t: "sdp", i, d: pc.localDescription });
      } catch (e) { return; }                                  // phone ne aur connection dene se mana kiya: jitne hain utne kaafi
    }
  }

  async message(text) {
    this.heard = Date.now();
    const m = JSON.parse(text);
    if (m.t === "ping") return;
    if (m.t === "more") { if (this.host && m.n > 0) this.grow(m.n); return; }
    if (m.t !== "sdp" && m.t !== "ice") return this.emit("msg", m);
    if (!(m.i > 0 && m.i < MAX_LANES)) return;
    try {
      let pc = this.pcs[m.i];
      if (!pc) { pc = this.peer(m.i); pc.onicecandidate = e => e.candidate && this.send({ t: "ice", i: m.i, c: e.candidate }); }
      if (m.t === "ice") {
        if (pc.remoteDescription) await this.reach(pc, m.c); else (pc.early = pc.early || []).push(m.c);
        return;
      }
      await pc.setRemoteDescription(m.d);
      for (const c of (pc.early || []).splice(0)) await this.reach(pc, c);
      if (m.d.type === "offer") { await pc.setLocalDescription(await pc.createAnswer()); this.send({ t: "sdp", i: m.i, d: pc.localDescription }); }
    } catch (e) { console.warn("lane", m.i, e); }              // ek extra connection na bane to baaki se kaam chalega
  }

  close() {
    if (this.closed) return;
    this.closed = true; clearInterval(this.timer);
    for (const pc of this.pcs) if (pc) pc.close();
    this.lanes = [];
    this.emit("down");
  }
}

/* Sab connections ek hi certificate use karein, 16 baar naya banane mein phone ka time na jaye */
(async () => { try { Link.cert = await RTCPeerConnection.generateCertificate({ name: "ECDSA", namedCurve: "P-256" }); } catch (e) { /* zaroori nahi */ } })();
