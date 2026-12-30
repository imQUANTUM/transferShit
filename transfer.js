"use strict";
/* Files ko 256 KB ke blocks mein baant kar saare connections par ek saath bhejna, aur doosri taraf jodna. */

const PIECE = 65536 - 16, BLOCK = PIECE * 4;     // ek packet 64 KB, ek block 4 packets (store.js mein bhi yahi)
const WINDOW = 200;                              // kul 50 MB tak bina "mil gaya" ke
const READ = 16;                                 // file se 16 blocks (4 MB) ek saath padho, ek ek karke padhna slow hota hai
const newId = () => crypto.getRandomValues(new Uint32Array(1))[0];

class Transfer extends EventTarget {
  constructor() {
    super();
    this.me = String(newId()) + newId(); this.peer = null; this.link = null;
    this.out = []; this.in = []; this.acks = new Map(); this.wake = []; this.disk = true; this.cache = new Map();
    this.store = new Worker("store.js?v=7");
    this.store.onmessage = e => this.stored(e.data);
    this.store.postMessage({ op: "boot", session: this.me });
  }
  changed() { this.dispatchEvent(new Event("change")); }

  /* ---------- connection aana / jaana ---------- */
  attach(link) {
    this.link = link; this.flying = new Map();   // lane -> us par bheje hue blocks jinka jawab baaki hai
    link.addEventListener("msg", e => this.message(e.detail));
    link.ondata = data => this.store.postMessage(data, [data]);
    link.addEventListener("lane", e => this.pump(link, e.detail));
    link.addEventListener("laneclosed", e => this.requeue(e.detail));
    link.addEventListener("down", () => { if (this.link === link) { this.link = null; this.poke(); this.changed(); } });
    for (const lane of link.lanes) this.pump(link, lane);
    link.send({ t: "hello", me: this.me, device: DEVICE, v: VERSION });
    this.watch(link);
  }
  /** 12 second tak ek bhi block na pahunche to dusre phone se poochho kya kya mila hai, aur baaki dobara bhejo. */
  async watch(link) {
    let seen = -1, since = Date.now();
    while (this.link === link) {
      await new Promise(r => setTimeout(r, 2000));
      const live = this.out.filter(f => f.state === "sending"), now = live.reduce((a, f) => a + f.got.size, 0) + this.out.length * 1e9 + live.length * 1e7;
      if (!live.length || now !== seen || document.hidden) { seen = now; since = Date.now(); continue; }
      if (Date.now() - since < 12000 || this.link !== link) continue;
      since = Date.now();
      for (const f of live) { this.forget(f); f.state = "opening"; this.announce(f); }
    }
  }

  message(m) {
    if (m.t === "hello") {
      if (m.v !== VERSION) return this.dispatchEvent(new Event("oldversion"));
      if (this.peer && this.peer !== m.me) {     // koi naya phone: purani adhuri files ab poori nahi hongi
        for (const f of this.in) if (f.state === "coming") { f.state = "failed"; this.store.postMessage({ op: "drop", id: f.id }); }
        for (const f of this.out) if (f.state === "opening" || f.state === "sending") f.state = "waiting";
      }
      this.peer = m.me; this.device = m.device;
      for (const f of this.out) if (f.state === "opening" || f.state === "sending") { f.state = "opening"; this.announce(f); }
      this.next(); this.changed(); return;
    }
    if (!this.peer) return;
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
      for (const n of m.b) { if (f.got) f.got.add(n); for (const sent of this.flying.values()) sent.delete(f.id + ":" + n); }
      this.poke();
    } else if (m.t === "done") { f.state = "done"; f.file = null; this.forget(f); this.next(); }
    else if (m.t === "refuse") this.fail(f, m.why);
    this.changed();
  }

  /* ---------- bhejna ---------- */
  add(files) {
    if (!this.out.some(f => ["waiting", "opening", "sending"].includes(f.state))) this.out = [];      // nayi batch
    for (const file of files) this.out.push({ id: newId(), file, name: file.name, size: file.size, type: file.type, blocks: Math.ceil(file.size / BLOCK), state: "waiting", got: new Set(), todo: [], next: 0 });
    this.next(); this.changed();
  }
  next() {                                       // chhoti photos 32 tak ek saath, taaki har file par rukna na pade
    if (!this.link || !this.peer) return;
    let busy = 0, bytes = 0;
    for (const f of this.out) if (f.state === "opening" || f.state === "sending") { busy++; bytes += f.size; }
    for (const f of this.out) if (busy < 32 && bytes < 100e6 && f.state === "waiting") { f.state = "opening"; busy++; bytes += f.size; this.announce(f); }
    if (busy) this.tune();
  }
  /** Badi file chal rahi ho to har 1.5 second mein speed dekho. 4 aur connections se fayda ho to badhate jao, nahi to ruk jao. */
  async tune() {
    const link = this.link; if (link.tuning) return; link.tuning = true;
    const sent = () => this.out.reduce((a, f) => a + this.sentBytes(f), 0), left = () => this.out.reduce((a, f) => a + (f.state === "failed" ? 0 : f.size - this.sentBytes(f)), 0);
    await new Promise(r => setTimeout(r, 1500));
    let best = 0, flat = 0;
    while (this.link === link && link.lanes.length < MAX_LANES && flat < 2 && left() > 12e6) {
      const from = sent(), t = performance.now(); await new Promise(r => setTimeout(r, 1500));
      const rate = (sent() - from) / (performance.now() - t);
      if (rate > best * 1.06) { best = rate; flat = 0; } else flat++;
      if (flat < 2 && this.link === link) link.grow(link.lanes.length + 4);
    }
    link.tuning = false;
  }
  announce(f) {
    const link = this.link; link.send({ t: "file", id: f.id, name: f.name, size: f.size, type: f.type });
    setTimeout(() => { if (this.link === link && f.state === "opening") this.announce(f); }, 6000);       // jawab na aaye to dobara poochho
  }
  forget(f) {
    for (const sent of (this.flying || new Map()).values()) for (const key of sent.keys()) if (key.startsWith(f.id + ":")) sent.delete(key);
    for (const key of this.cache.keys()) if (key.startsWith(f.id + ":")) this.cache.delete(key);
  }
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
  sleep(ms) { return new Promise(r => { this.wake.push(r); setTimeout(r, ms); }); }

  /** Agla block jo kisi ne nahi uthaya. */
  take() {
    for (const f of this.out) {
      if (f.state !== "sending") continue;
      while (f.todo.length) { const n = f.todo.shift(); if (!f.got.has(n)) return [f, n]; }
      while (f.next < f.blocks) { const n = f.next++; if (!f.got.has(n)) return [f, n]; }
    }
    return null;
  }
  /** Naya kuch nahi bacha aur ye connection khaali hai: jo block kisi dheele connection par atka hai use yahan se bhi bhej do. */
  rescue(mine) {
    let best = null, oldest = performance.now() - 250;
    for (const [, sent] of this.flying) if (sent !== mine) for (const [key, info] of sent) if (info.copies < 2 && info.at < oldest && !mine.has(key)) { best = [key, info]; oldest = info.at; }
    if (!best) return null;
    const [id, n] = best[0].split(":").map(Number), f = this.out.find(x => x.id === id);
    best[1].copies++;
    return f && f.state === "sending" ? [f, n] : null;
  }
  requeue(lane) {                                // ye connection toot gaya: uske blocks baaki connections ko do
    const sent = this.flying && this.flying.get(lane); if (!sent) return;
    this.flying.delete(lane);
    for (const key of sent.keys()) {
      if ([...this.flying.values()].some(s => s.has(key))) continue;
      const [id, n] = key.split(":").map(Number), f = this.out.find(x => x.id === id); if (f && f.state === "sending") f.todo.push(n);
    }
    this.poke();
  }

  /** File ka ek block. 4 MB ek saath padh kar yaad rakhte hain, aur agla 4 MB pehle se mangwa lete hain. */
  async read(f, n) {
    const get = part => {
      const key = f.id + ":" + part;
      if (!this.cache.has(key)) {
        const start = part * READ * BLOCK;
        const data = f.file.slice(start, Math.min(f.size, start + READ * BLOCK)).arrayBuffer(); data.catch(() => {});
        this.cache.set(key, data);
        while (this.cache.size > 10) this.cache.delete(this.cache.keys().next().value);
      }
      return this.cache.get(key);
    };
    const part = Math.floor(n / READ), data = get(part);
    if ((part + 1) * READ < f.blocks) get(part + 1);
    const from = (n - part * READ) * BLOCK;
    return new Uint8Array(await data, from, Math.min(BLOCK, f.size - n * BLOCK));
  }

  async pump(link, lane) {                       // har connection ka apna loop
    const mine = new Map(); this.flying.set(lane, mine);
    const alive = () => this.link === link && lane.readyState === "open";
    const drained = () => new Promise(r => {
      const go = () => { clearTimeout(t); lane.removeEventListener("bufferedamountlow", go); lane.removeEventListener("close", go); r(); }, t = setTimeout(go, 100);
      lane.addEventListener("bufferedamountlow", go); lane.addEventListener("close", go);
    });
    while (alive()) {
      if (lane.bufferedAmount > LOW) { await drained(); continue; }       // pehle jagah, phir block uthao: tez connection ko apne aap zyada kaam milta hai
      let flying = 0; for (const sent of this.flying.values()) flying += sent.size;
      const job = (flying < WINDOW && this.take()) || (flying && !mine.size && this.rescue(mine));
      if (!job) { await this.sleep(flying ? 200 : 5000); continue; }
      const [f, n] = job, key = f.id + ":" + n, start = n * BLOCK;
      mine.set(key, { at: performance.now(), copies: 1 });
      let data;
      try { data = await this.read(f, n); }
      catch (e) { mine.delete(key); if (f.state === "sending") { link.send({ t: "drop", id: f.id }); this.fail(f, "File padh nahi paaye. Ise dobara chuno."); } continue; }
      if (!alive()) return;
      if (f.state !== "sending" || f.got.has(n)) { mine.delete(key); continue; }
      try {
        for (let at = 0; at < data.length; at += PIECE) {
          const piece = data.subarray(at, at + PIECE), packet = new Uint8Array(16 + piece.length), head = new DataView(packet.buffer);
          head.setUint32(0, f.id); head.setFloat64(8, start + at); packet.set(piece, 16);
          lane.send(packet);
        }
      } catch (e) { return; }                    // connection band: requeue() baaki sambhalega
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
