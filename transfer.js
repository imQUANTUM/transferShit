"use strict";
/* Files ko 1 MB ke blocks mein baant kar saare connections par ek saath bhejna, aur doosri taraf jodna. */

const BLOCK = 1 << 20, PIECE = 65536 - 16;       // ek packet 64 KB: har browser itna sambhal leta hai
const BUFFER = 3 << 20, WINDOW = 40;             // ek connection mein 3 MB, kul 40 blocks bina "mil gaya" ke
const newId = () => crypto.getRandomValues(new Uint32Array(1))[0];

class Transfer extends EventTarget {
  constructor() {
    super();
    this.me = String(newId()) + newId(); this.peer = null; this.link = null;
    this.out = []; this.in = []; this.acks = new Map(); this.attempt = 0; this.wake = []; this.disk = true;
    this.store = new Worker("store.js?v=3");
    this.store.onmessage = e => this.stored(e.data);
    this.store.postMessage({ op: "boot", session: this.me });
  }
  changed() { this.dispatchEvent(new Event("change")); }

  /* ---------- connection aana / jaana ---------- */
  attach(link) {
    this.link = link; this.flying = new Map();   // lane -> us par bheje hue blocks jinka jawab baaki hai
    link.addEventListener("msg", e => this.message(e.detail));
    link.addEventListener("data", e => this.store.postMessage(e.detail, [e.detail]));
    link.addEventListener("lane", e => this.pump(link, e.detail));
    link.addEventListener("laneclosed", e => this.requeue(e.detail));
    link.addEventListener("down", () => { if (this.link === link) { this.link = null; this.poke(); this.changed(); } });
    for (const lane of link.lanes) this.pump(link, lane);
    link.send({ t: "hello", me: this.me, device: DEVICE });
  }

  message(m) {
    if (m.t === "hello") {
      if (this.peer && this.peer !== m.me) {     // koi naya phone: purani adhuri files ab poori nahi hongi
        for (const f of this.in) if (f.state === "coming") { f.state = "failed"; this.store.postMessage({ op: "drop", id: f.id }); }
        for (const f of this.out) if (f.state === "opening" || f.state === "sending") f.state = "waiting";
      }
      this.peer = m.me; this.device = m.device;
      for (const f of this.out) if (f.state === "opening" || f.state === "sending") { f.state = "opening"; this.announce(f); }
      this.next(); this.changed(); return;
    }
    if (m.t === "file") return this.incoming(m);
    if (m.t === "drop") {
      const f = this.in.find(x => x.id === m.id);
      if (f && f.state === "coming") { this.in = this.in.filter(x => x !== f); this.store.postMessage({ op: "drop", id: m.id }); this.changed(); }
      return;
    }
    const f = this.out.find(x => x.id === m.id); if (!f) return;
    if (m.t === "ready" && f.state === "opening") {
      const have = b64.from(m.have); f.todo = []; f.next = 0; f.got = new Set();
      for (let n = 0; n < f.blocks; n++) if (have[n >> 3] & 1 << (n & 7)) f.got.add(n);
      f.state = "sending"; this.poke();
    } else if (m.t === "ack") {
      for (const n of m.b) { if (f.got) f.got.add(n); for (const set of this.flying.values()) set.delete(f.id + ":" + n); }
      this.poke();
    } else if (m.t === "done") { f.state = "done"; f.file = null; this.next(); }
    else if (m.t === "refuse") this.fail(f, m.why);
    this.changed();
  }

  /* ---------- bhejna ---------- */
  add(files) {
    if (!this.out.some(f => ["waiting", "opening", "sending"].includes(f.state))) this.out = [];      // nayi batch
    for (const file of files) this.out.push({ id: newId(), file, name: file.name, size: file.size, type: file.type, blocks: Math.ceil(file.size / BLOCK), state: "waiting", got: new Set(), todo: [], next: 0 });
    this.next(); this.changed();
  }
  next() {                                       // chhoti files 8 tak ek saath, taaki har file par rukna na pade
    if (!this.link || !this.peer) return;
    let busy = this.out.filter(f => f.state === "opening" || f.state === "sending").length;
    for (const f of this.out) if (busy < 8 && f.state === "waiting") { f.state = "opening"; busy++; this.announce(f); }
  }
  announce(f) { this.link.send({ t: "file", id: f.id, name: f.name, size: f.size, type: f.type }); }
  forget(f) { for (const set of (this.flying || new Map()).values()) for (const key of set) if (key.startsWith(f.id + ":")) set.delete(key); }
  fail(f, why) { f.state = "failed"; f.error = why; this.forget(f); this.next(); this.poke(); this.changed(); }
  stop() {
    for (const f of this.out) if (["waiting", "opening", "sending"].includes(f.state)) {
      if (this.link && f.state !== "waiting") this.link.send({ t: "drop", id: f.id });
      f.state = "failed"; f.error = "Rok diya"; this.forget(f);
    }
    this.poke(); this.changed();
  }
  retry(f) { Object.assign(f, { id: newId(), state: "waiting", error: "", got: new Set(), todo: [], next: 0 }); this.next(); this.changed(); }
  sentBytes(f) { return f.state === "done" ? f.size : Math.min(f.size, f.got.size * BLOCK); }

  poke() { const w = this.wake; this.wake = []; w.forEach(r => r()); }
  sleep() { return new Promise(r => this.wake.push(r)); }

  take() {                                       // agla block jo kisi ne nahi uthaya
    for (const f of this.out) {
      if (f.state !== "sending") continue;
      while (f.todo.length) { const n = f.todo.shift(); if (!f.got.has(n)) return [f, n]; }
      while (f.next < f.blocks) { const n = f.next++; if (!f.got.has(n)) return [f, n]; }
    }
    return null;
  }
  requeue(lane) {                                // ye connection toot gaya: uske blocks baaki connections ko do
    const set = this.flying && this.flying.get(lane); if (!set) return;
    this.flying.delete(lane);
    for (const key of set) { const [id, n] = key.split(":").map(Number), f = this.out.find(x => x.id === id); if (f && f.state === "sending") f.todo.push(n); }
    this.poke();
  }

  async pump(link, lane) {                       // har connection ka apna loop
    const mine = new Set(); this.flying.set(lane, mine);
    const alive = () => this.link === link && lane.readyState === "open";
    while (alive()) {
      const flying = [...this.flying.values()].reduce((a, s) => a + s.size, 0);
      const job = flying < WINDOW ? this.take() : null;
      if (!job) { await this.sleep(); continue; }
      const [f, n] = job, key = f.id + ":" + n, start = n * BLOCK;
      mine.add(key);
      let data;
      try { data = new Uint8Array(await f.file.slice(start, Math.min(f.size, start + BLOCK)).arrayBuffer()); }
      catch (e) { mine.delete(key); if (f.state === "sending") { link.send({ t: "drop", id: f.id }); this.fail(f, "File padh nahi paaye. Ise dobara chuno."); } continue; }
      const attempt = ++this.attempt;
      try {
        for (let at = 0; at < data.length; at += PIECE) {
          if (!alive()) return;
          if (f.state !== "sending") break;
          if (lane.bufferedAmount > BUFFER) await new Promise(r => { const go = () => { clearTimeout(t); lane.removeEventListener("bufferedamountlow", go); lane.removeEventListener("close", go); r(); }; const t = setTimeout(go, 2000); lane.addEventListener("bufferedamountlow", go); lane.addEventListener("close", go); });
          const piece = data.subarray(at, at + PIECE), packet = new Uint8Array(16 + piece.length), head = new DataView(packet.buffer);
          head.setUint32(0, f.id); head.setUint32(4, attempt); head.setFloat64(8, start + at); packet.set(piece, 16);
          lane.send(packet);
        }
      } catch (e) { return; }                    // connection band: requeue() baaki sambhalega
      if (f.state !== "sending") mine.delete(key);
    }
  }

  /* ---------- lena ---------- */
  incoming(m) {
    let f = this.in.find(x => x.id === m.id);
    if (!f) {
      const size = Number(m.size);
      if (!(size >= 0) || !Number.isInteger(m.id)) return;
      f = { id: m.id, name: cleanName(m.name), size, type: /^[\w.+-]+\/[\w.+-]+$/.test(m.type) ? m.type : "", state: "coming", blocks: 0 };
      this.in.unshift(f);
    }
    if (f.state === "ready") return this.link.send({ t: "done", id: f.id });
    if (f.state === "failed") return this.link.send({ t: "refuse", id: f.id, why: "Dusre phone par jagah nahi bachi" });
    this.store.postMessage({ op: "open", id: f.id, size: f.size });
    this.changed();
  }
  stored(m) {
    if (m.op === "booted") { this.disk = m.disk; return this.changed(); }
    const f = this.in.find(x => x.id === m.id); if (!f) return;
    if (m.op === "opened") { f.blocks = m.have.reduce((a, x) => { while (x) { a += x & 1; x >>= 1; } return a; }, 0); if (this.link) this.link.send({ t: "ready", id: f.id, have: b64.to(m.have) }); }
    if (m.op === "block") {
      f.blocks++;
      if (!this.acks.has(f.id)) this.acks.set(f.id, []);
      this.acks.get(f.id).push(m.n);
      if (!this.ackTimer) this.ackTimer = setTimeout(() => this.flush(), 30);
    }
    if (m.op === "complete") { this.flush(); f.state = "ready"; f.file = new File([m.blob], f.name, { type: f.type || typeOf(f.name) }); if (this.link) this.link.send({ t: "done", id: f.id }); }
    if (m.op === "error") { f.state = "failed"; if (this.link) this.link.send({ t: "refuse", id: f.id, why: "Dusre phone par jagah nahi bachi" }); this.store.postMessage({ op: "drop", id: f.id }); }
    this.changed();
  }
  flush() {
    clearTimeout(this.ackTimer); this.ackTimer = 0;
    for (const [id, b] of this.acks) if (this.link) this.link.send({ t: "ack", id, b });
    this.acks.clear();
  }
  remove(f) { this.in = this.in.filter(x => x !== f); this.store.postMessage({ op: "drop", id: f.id }); this.changed(); }
  gotBytes(f) { return f.state === "ready" ? f.size : Math.min(f.size, f.blocks * BLOCK); }
}

/* iPhone "Save to Photos" tabhi dikhata hai jab file ka type pata ho */
const TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic", heif: "image/heif", mov: "video/quicktime", mp4: "video/mp4", m4v: "video/x-m4v", pdf: "application/pdf", mp3: "audio/mpeg", m4a: "audio/mp4", zip: "application/zip" };
const typeOf = name => TYPES[name.split(".").pop().toLowerCase()] || "application/octet-stream";
const cleanName = raw => (String(raw).replace(/\\/g, "/").split("/").pop().replace(/[<>:"|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "_").replace(/^[.\s]+/, "").trim().slice(-150)) || "file";
