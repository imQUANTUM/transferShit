"use strict";
/*
 * 6 number ke code se do phones ko milana.
 *
 * Chhote code mein phone ka address nahi aa sakta. Isliye dono phones ek free public message server (MQTT) par
 * code se bane ek hi "topic" par milte hain aur wahan apna address (offer/answer) dete hain. Bas itna hi.
 * Files is server se kabhi nahi jaati. Address bhi code se encrypt hota hai.
 *
 * 4 alag server ek saath use hote hain, taaki ek band ho to bhi kaam chale. PeerJS wala normal HTTPS port par hai, isliye
 * office/hotel ke un Wi-Fi par bhi chalta hai jo baaki ports rok dete hain.
 */
const BROKERS = window.BROKERS || ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt", "wss://test.mosquitto.org:8081/mqtt", "wss://0.peerjs.com/peerjs"];
const utf8 = new TextEncoder();

/* ---------- MQTT ke 4 chhote packets, bas itne hi chahiye ---------- */
function mqttPacket(type, ...parts) {
  const body = parts.flatMap(p => [...p]), len = []; let n = body.length;
  do { len.push(n % 128 | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n);
  return new Uint8Array([type, ...len, ...body]);
}
const mqttText = s => { const b = utf8.encode(s); return [b.length >> 8, b.length & 255, ...b]; };

class Broker {
  constructor(url, topic, onData, onState) {
    Object.assign(this, { url, topic, onData, onState, ready: false, dead: false, wait: 1000 }); this.connect();
  }
  connect() {
    if (this.dead) return;
    let ws; this.inbox = new Uint8Array(0);
    try { ws = this.ws = new WebSocket(this.url, "mqtt"); } catch (e) { return; }
    ws.binaryType = "arraybuffer";
    ws.onopen = () => ws.send(mqttPacket(0x10, mqttText("MQTT"), [4, 2, 0, 60], mqttText("pt" + Math.random().toString(36).slice(2, 14))));
    ws.onmessage = e => this.read(new Uint8Array(e.data));
    ws.onclose = () => { clearInterval(this.ping); if (this.ws !== ws) return; this.set(false); if (!this.dead) setTimeout(() => this.connect(), this.wait = Math.min(15000, this.wait * 2)); };
  }
  set(on) { if (this.ready !== on) { this.ready = on; this.onState(); } }
  read(bytes) {
    const all = new Uint8Array(this.inbox.length + bytes.length); all.set(this.inbox); all.set(bytes, this.inbox.length); let at = 0;
    for (;;) {                                   // ek message mein aadha ya kai packet ho sakte hain
      let i = at + 1, len = 0, shift = 0, b = 128;
      while (b & 128) { if (i >= all.length || shift > 21) { this.inbox = all.slice(at); return; } b = all[i++]; len |= (b & 127) << shift; shift += 7; }
      if (i + len > all.length) { this.inbox = all.slice(at); return; }
      this.packet(all[at] >> 4, all.slice(i, i + len)); at = i + len;
    }
  }
  packet(type, body) {
    if (type === 2 && body[1] === 0) this.ws.send(mqttPacket(0x82, [0, 1], mqttText(this.topic), [0]));       // jud gaye: topic suno
    if (type === 9) { this.wait = 1000; this.set(true); this.ping = setInterval(() => this.ws.readyState === 1 && this.ws.send(new Uint8Array([0xc0, 0])), 30000); }
    if (type === 3) this.onData(body.slice(2 + (body[0] << 8 | body[1])));
  }
  send(data) { if (this.ready && this.ws.readyState === 1) this.ws.send(mqttPacket(0x30, mqttText(this.topic), data)); }
  wakeUp() { if (!this.dead && (!this.ws || this.ws.readyState > 1)) { this.wait = 1000; this.connect(); } }
  close() { this.dead = true; clearInterval(this.ping); if (this.ws) this.ws.close(); }
}

/* ---------- PeerJS ka free server: isi kaam ke liye bana hai, normal HTTPS port par ---------- */
class PeerServer {
  constructor(url, topic, onData, onState, owner) {
    const room = topic.replace(/\W/g, "-"), rand = () => Math.random().toString(36).slice(2, 12);
    // jis phone ka code hai uska naam fix hota hai, code dalne wala usi naam par message bhejta hai
    Object.assign(this, { onData, onState, room, owner, id: owner ? room : room + "-" + rand(), callers: [], ready: false, dead: false, wait: 1000 });
    this.url = `${url}?key=peerjs&id=${this.id}&token=${rand()}&version=1.5.4`; this.connect();
  }
  connect() {
    if (this.dead) return;
    let ws; try { ws = this.ws = new WebSocket(this.url); } catch (e) { return; }
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.type === "OPEN") { this.wait = 1000; this.set(true); this.ping = setInterval(() => ws.readyState === 1 && ws.send('{"type":"HEARTBEAT"}'), 5000); }
      if (m.type !== "OFFER" || !m.payload || typeof m.payload.d !== "string") return;
      if (this.owner && m.src) this.callers = [m.src, ...this.callers.filter(c => c !== m.src)].slice(0, 4);
      try { this.onData(b64.from(m.payload.d)); } catch (err) { /* kisi aur ka message */ }
    };
    ws.onclose = () => { clearInterval(this.ping); if (this.ws !== ws) return; this.set(false); if (!this.dead) setTimeout(() => this.connect(), this.wait = Math.min(15000, this.wait * 2)); };
  }
  set(on) { if (this.ready !== on) { this.ready = on; this.onState(); } }
  send(data) {
    if (!this.ready || this.ws.readyState !== 1) return;
    for (const dst of this.owner ? this.callers : [this.room]) this.ws.send(JSON.stringify({ type: "OFFER", dst, payload: { d: b64.to(data) } }));
  }
  wakeUp() { if (!this.dead && (!this.ws || this.ws.readyState > 1)) { this.wait = 1000; this.connect(); } }
  close() { this.dead = true; clearInterval(this.ping); if (this.ws) this.ws.close(); }
}

/* ---------- ek code = ek kamra ---------- */
class Room extends EventTarget {
  constructor(code, me, owner) {
    super(); this.code = code; this.me = me; this.owner = owner; this.brokers = []; this.seen = new Set(); this.closed = false; this.count = 0;
    this.opening = this.open();
  }
  async open() {
    const raw = await crypto.subtle.importKey("raw", utf8.encode(this.code), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: utf8.encode("phone-transfer-room"), iterations: 150000 }, raw, 384));
    this.key = await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
    if (this.closed) return;
    const topic = "phone-transfer/" + [...bits.slice(32)].map(b => b.toString(16).padStart(2, "0")).join("");
    this.brokers = BROKERS.map(url => new (url.endsWith("/peerjs") ? PeerServer : Broker)(url, topic, d => this.receive(d), () => this.dispatchEvent(new Event("state")), this.owner));
  }
  get online() { return this.brokers.some(b => b.ready); }
  whenOnline(ms) {
    return new Promise(done => {
      const check = () => { if (this.online || this.closed) finish(this.online); }, finish = v => { clearTimeout(t); this.removeEventListener("state", check); done(v); };
      const t = setTimeout(() => finish(false), ms); this.addEventListener("state", check); this.opening.then(check, () => finish(false));
    });
  }
  async send(msg) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.key, utf8.encode(JSON.stringify({ ...msg, from: this.me, n: this.me + ":" + ++this.count }))));
    const out = new Uint8Array(12 + data.length); out.set(iv); out.set(data, 12);
    for (const b of this.brokers) b.send(out);
  }
  async receive(data) {
    let m;
    try { m = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12) }, this.key, data.slice(12)))); } catch (e) { return; }      // kisi aur ka message
    if (this.closed || !m || m.from === this.me || this.seen.has(m.n)) return;
    this.seen.add(m.n);
    this.dispatchEvent(new CustomEvent("msg", { detail: m }));
  }
  wakeUp() { this.brokers.forEach(b => b.wakeUp()); }
  close() { this.closed = true; this.brokers.forEach(b => b.close()); this.dispatchEvent(new Event("state")); }
}
