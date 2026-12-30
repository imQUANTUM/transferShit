"use strict";
/*
 * Aayi hui file ko seedha phone ki storage mein likhne wala Worker (alag thread).
 * Isliye badi file RAM mein jama nahi hoti. Har 1 MB block poora likhne ke baad hi "mil gaya" bola jaata hai.
 *
 * Har packet: [file id: 4 bytes][koshish number: 4 bytes][file mein jagah: 8 bytes][data]
 */
const BLOCK = 1 << 20;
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

async function open({ id, size }) {
  let f = files.get(id);
  if (!f) {
    f = { id, size, blocks: Math.ceil(size / BLOCK), have: new Uint8Array(Math.ceil(Math.ceil(size / BLOCK) / 8)), left: Math.ceil(size / BLOCK), part: new Map(), early: [] };
    files.set(id, f);
    if (folder) f.disk = await (await folder.getFileHandle(String(id), { create: true })).createSyncAccessHandle();
    else f.ram = new Array(f.blocks);
  } else f.part.clear();
  postMessage({ op: "opened", id, have: f.have });
  if (!f.left) await finish(f);
}

function packet(buffer) {
  const head = new DataView(buffer), f = files.get(head.getUint32(0));
  if (!f || f.finished || f.broken) return;
  const attempt = head.getUint32(4), at = head.getFloat64(8), data = new Uint8Array(buffer, 16), n = Math.floor(at / BLOCK);
  if (!(at >= 0) || at + data.length > f.size || n >= f.blocks) return;
  if (f.have[n >> 3] & 1 << (n & 7)) return postMessage({ op: "block", id: f.id, n });
  const length = Math.min(BLOCK, f.size - n * BLOCK);
  let p = f.part.get(n);
  if (p && attempt < p.attempt) return;          // purani koshish ka bacha hua packet
  if (!p || attempt > p.attempt) f.part.set(n, p = { attempt, got: 0, ram: f.disk ? null : new Uint8Array(length) });
  try {
    if (f.disk) { if (f.disk.write(data, { at }) !== data.length) throw new Error("full"); }
    else p.ram.set(data, at - n * BLOCK);
  } catch (e) { f.broken = true; return postMessage({ op: "error", id: f.id }); }
  if ((p.got += data.length) < length) return;
  if (!f.disk) f.ram[n] = new Blob([p.ram]);
  f.part.delete(n); f.have[n >> 3] |= 1 << (n & 7); f.left--;
  postMessage({ op: "block", id: f.id, n });
  if (!f.left) finish(f);
}

async function finish(f) {
  if (f.finished) return;
  f.finished = true;
  let blob = null;
  if (f.disk) { await f.disk.flush(); await f.disk.close(); blob = await (await folder.getFileHandle(String(f.id))).getFile(); }
  else { blob = new Blob(f.ram); f.ram = null; }
  postMessage({ op: "complete", id: f.id, blob });
}

async function drop({ id }) {
  const f = files.get(id); if (!f) return;
  files.delete(id);
  try { if (f.disk && !f.finished) await f.disk.close(); if (folder) await folder.removeEntry(String(id)); } catch (e) { /* baad mein apne aap saaf hogi */ }
}

let line = Promise.resolve();                    // open/drop ek ke baad ek
onmessage = e => {
  if (e.data instanceof ArrayBuffer) return packet(e.data);
  const m = e.data;
  line = line.then(() => m.op === "boot" ? boot(m.session) : m.op === "open" ? open(m) : drop(m)).catch(() => postMessage({ op: "error", id: m.id }));
};
