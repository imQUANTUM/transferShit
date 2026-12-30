"use strict";
/*
 * Aayi hui file ko seedha phone ki storage mein likhne wala Worker (alag thread).
 * Isliye badi file RAM mein jama nahi hoti. Har block (256 KB, 4 pieces) poora likhne ke baad hi "mil gaya" bola jaata hai.
 *
 * Har packet: [file id: 4 bytes][khaali: 4 bytes][file mein jagah: 8 bytes][data]
 */
const PIECE = 65536 - 16, BLOCK = PIECE * 4;     // transfer.js mein bhi yahi numbers hain
const files = new Map();
let folder = null;

async function boot(session) {
  try {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle("phone-transfer", { create: true });
    const live = new Set();
    if (navigator.locks) {
      navigator.locks.request("pt-" + session, () => new Promise(() => {}));          // ye folder is tab ka hai
      for (const l of (await navigator.locks.query()).held || []) live.add(l.name);
      for await (const name of root.keys()) if (name !== session && !live.has("pt-" + name)) root.removeEntry(name, { recursive: true }).catch(() => {});
    }
    folder = await root.getDirectoryHandle(session, { create: true });
    const probe = await folder.getFileHandle("probe", { create: true });
    (await probe.createSyncAccessHandle()).close();
  } catch (e) { folder = null; }                 // private tab: tab file RAM mein rakhni padegi
  postMessage({ op: "booted", disk: !!folder });
}

const after = (ms, value) => new Promise(r => setTimeout(r, ms, value));

/** Storage mein file kholo. Browser kabhi kabhi jawab hi nahi deta, isliye 3 second mein naye naam se dobara koshish. */
async function openDisk(f) {
  for (let i = 0; i < 3; i++) {
    const name = f.id + "-" + i, job = (async () => (await folder.getFileHandle(name, { create: true })).createSyncAccessHandle())();
    const disk = await Promise.race([job, after(3000, null)]);
    if (!disk) { job.then(d => d.close(), () => {}); continue; }
    f.name = name; f.disk = disk;
    if (f.size) await disk.truncate(f.size);     // poori jagah pehle hi le lo: likhna tez, aur jagah kam ho to abhi pata chale
    return;
  }
  if (f.size > 200e6) throw new Error("storage");
  f.ram = new Array(f.blocks);                   // chhoti file hai: RAM mein hi rakh lo
}

async function open({ id, size }) {
  let f = files.get(id);
  if (!f) {
    const blocks = Math.ceil(size / BLOCK);
    f = { id, size, blocks, have: new Uint8Array(Math.ceil(blocks / 8)), left: blocks, part: new Map() };
    files.set(id, f);
    f.opening = folder ? openDisk(f) : (f.ram = new Array(blocks), Promise.resolve());
  }
  await f.opening;
  postMessage({ op: "opened", id, have: f.have });
  if (!f.left) await finish(f);
}

function packet(buffer) {
  const head = new DataView(buffer), f = files.get(head.getUint32(0));
  if (!f || f.finished || f.broken || !(f.disk || f.ram)) return;
  const at = head.getFloat64(8), data = new Uint8Array(buffer, 16), n = Math.floor(at / BLOCK), bit = 1 << (at - n * BLOCK) / PIECE;
  if (!(at >= 0) || at + data.length > f.size || n >= f.blocks) return;
  if (f.have[n >> 3] & 1 << (n & 7)) return postMessage({ op: "block", id: f.id, n });
  const length = Math.min(BLOCK, f.size - n * BLOCK);
  let p = f.part.get(n);
  if (!p) f.part.set(n, p = { got: 0, ram: f.disk ? null : new Uint8Array(length) });
  if (p.got & bit) return;                       // ye piece doosre connection se pehle hi aa gaya
  try {
    if (f.disk) { if (f.disk.write(data, { at }) !== data.length) throw new Error("full"); }
    else p.ram.set(data, at - n * BLOCK);
  } catch (e) { f.broken = true; return postMessage({ op: "error", id: f.id }); }
  if ((p.got |= bit) !== (1 << Math.ceil(length / PIECE)) - 1) return;
  if (!f.disk) f.ram[n] = new Blob([p.ram]);
  f.part.delete(n); f.have[n >> 3] |= 1 << (n & 7); f.left--;
  postMessage({ op: "block", id: f.id, n });
  if (!f.left) finish(f);
}

async function finish(f) {
  if (f.finished) return;
  f.finished = true;
  let blob = null;
  if (f.disk) { await Promise.race([f.disk.flush(), after(3000)]); await Promise.race([f.disk.close(), after(3000)]); blob = await (await folder.getFileHandle(f.name)).getFile(); }
  else { blob = new Blob(f.ram); f.ram = null; }
  postMessage({ op: "complete", id: f.id, blob });
}

async function drop({ id }) {
  const f = files.get(id); if (!f) return;
  files.delete(id);
  try { await f.opening; if (f.disk && !f.finished) await f.disk.close(); if (f.name) await folder.removeEntry(f.name); } catch (e) { /* baad mein apne aap saaf hogi */ }
}

let booted = null;                               // har file apni alag line mein: ek ke atakne se baaki nahi rukti
onmessage = e => {
  if (e.data instanceof ArrayBuffer) return packet(e.data);
  const m = e.data;
  if (m.op === "boot") { booted = boot(m.session); return; }
  booted.then(() => m.op === "open" ? open(m) : drop(m)).catch(() => postMessage({ op: "error", id: m.id }));
};
