"use strict";
/* Screen: jodna, chunna, progress dikhana, save karna. */

const $ = (s, root = document) => root.querySelector(s);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const UA = navigator.userAgent;
const isIPad = /iPad/.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
const DEVICE = isIPad ? "iPad" : /iPhone/.test(UA) ? "iPhone" : /Android/.test(UA) ? "Android" : "PC";
const APPLE = DEVICE === "iPad" || DEVICE === "iPhone";
const HOME = location.origin + location.pathname;

const transfer = new Transfer();
let link = null, camera = null, turn = 0;

/* ---------- camera se QR padhna ---------- */
async function openCamera() {
  if (!navigator.mediaDevices) throw new Error("no camera");
  camera = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } } });
  return camera;
}
function closeCamera() { if (camera) camera.getTracks().forEach(t => t.stop()); camera = null; }

function viewfinder(onCode) {
  const video = el("video", { muted: true, autoplay: true, playsInline: true }); video.setAttribute("playsinline", ""); video.srcObject = camera;
  const canvas = el("canvas"), ctx = canvas.getContext("2d", { willReadFrequently: true }), mine = turn;
  video.play().catch(() => {});
  (async () => {
    while (mine === turn && camera) {
      const w = video.videoWidth, h = video.videoHeight;
      if (w) {
        const side = Math.min(w, h), out = Math.min(720, side);
        canvas.width = canvas.height = out;
        ctx.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, out, out);
        const hit = jsQR(ctx.getImageData(0, 0, out, out).data, out, out, { inversionAttempts: "dontInvert" });
        if (hit && hit.data && await onCode(hit.data)) return;
      }
      await new Promise(r => setTimeout(r, 120));
    }
  })();
  return el("div", { id: "view" }, video);
}
const codeIn = (text, kind) => (new RegExp(`#${kind}=([\\w-]{60,})`).exec(text) || [])[1];

/* ---------- jodna ---------- */
const card = $("#card");
const title = t => el("h2", { textContent: t }), step = t => el("h3", { textContent: t }), note = t => el("p", { className: "note", textContent: t });
const button = (text, cls, fn) => { const b = el("button", { type: "button", className: cls, textContent: text }); b.onclick = fn; return b; };
const help = (question, ...lines) => el("details", {}, el("summary", { textContent: question }), ...lines);
function qrOf(text) {
  const q = qrcode(0, "L"); q.addData(text, "Byte"); q.make();
  const d = el("div", { id: "qr" }); d.setAttribute("role", "img"); d.setAttribute("aria-label", "Dusre phone se scan karne ke liye QR code");
  d.innerHTML = q.createSvgTag({ cellSize: 8, margin: 0, scalable: true }); return d;
}

/* link = chalu connection, trying = jo abhi ban raha hai, mine = is phone ke code ka kamra, theirs = dusre phone ke code ka kamra */
let trying = null, mine = null, theirs = null, tries = 0;
const freshCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, "0");
const pretty = code => code.slice(0, 3) + " " + code.slice(3);
const NONET = "Internet nahi mil raha. Dono phone par internet on karo. Office ya hotel ka Wi-Fi ise rok sakta hai, tab mobile data use karo, ya neeche 'Internet bilkul nahi hai' dekho.";
const NOPATH = "Connection nahi bana. Dekho ki dono phone same Wi-Fi ya hotspot par hain, aur VPN band hai.";
const LOST = "Connection toot gaya. Jo files baaki hain wo wahin se aage chalengi.";
const drop = l => { if (trying === l) trying = null; if (l) l.close(); };
const giveUp = l => { if (trying === l && l) { report = why(l); drop(l); if (!link) l.onfail(); } };       // ye koshish nahi bani: user ko batao

/* Jud na paaye to wajah samajhne ke liye: kaunse raaste mile (poora address nahi dikhate) */
let report = "";
function why(l) {
  const kinds = d => [...((d && d.sdp) || "").matchAll(/^a=candidate:\S+ \d (\w+) \d+ (\S+)/gm)].map(m => /\.local$/.test(m[2]) ? "chhupa" : m[2].includes(":") ? "ipv6" : m[2].split(".").slice(0, 2).join(".") + ".x.x").join(", ") || "koi nahi";
  return `${DEVICE}, ${(mine ? mine.brokers.filter(b => b.ready).length : 0)} server chalu\nYe phone: ${kinds(l.main.localDescription)}\nDusra phone: ${kinds(l.main.remoteDescription)}\nHaalat: ${l.main.iceConnectionState}, ${l.main.connectionState}`;
}

/* Shuru ki screen: upar is phone ka code, neeche dusre ka code dalne ki jagah */
function home(problem) {
  turn++; closeCamera(); drop(trying); if (theirs) { theirs.close(); theirs = null; }
  show(false);
  if (!window.RTCPeerConnection || !window.crypto || !crypto.subtle) return card.replaceChildren(title("Ye browser purana hai"), note("iPhone par Safari aur Android par Chrome mein kholo, aur browser update karo."));
  if (!mine) listen();
  const digits = el("p", { id: "code", textContent: pretty(mine.code) }), state = note("");
  const input = el("input", { id: "enter", type: "text", inputMode: "numeric", autocomplete: "off", maxLength: 7, placeholder: "000 000" });
  input.setAttribute("aria-label", "Dusre phone ka 6 number ka code");
  input.oninput = () => {
    const n = input.value.replace(/\D/g, "").slice(0, 6); input.value = n.length > 3 ? pretty(n) : n;
    if (n.length === 6) { input.blur(); join(n); }
  };
  const at = turn, room = mine, paintState = () => {
    if (at !== turn) return room.removeEventListener("state", paintState);
    state.textContent = room.online ? "Dusre phone ke Camera se ye QR scan karo, ya wahan website khol kar code dalo." : "Code chalu ho raha hai, ek pal ruko.";
  };
  room.addEventListener("state", paintState); paintState();
  setTimeout(() => { if (at === turn && !room.online) state.textContent = NONET; }, 9000);
  const share = button("Website ka link bhejo", "plain", async () => {
    const url = `${HOME}#c=${mine.code}`;
    try { if (navigator.share) await navigator.share({ url }); else { await navigator.clipboard.writeText(url); share.textContent = "Link copy ho gaya"; } } catch (e) { /* user ne band kar diya */ }
  });
  card.replaceChildren(...(problem ? [el("p", { className: "bad", textContent: problem, role: "alert" })] : []),
    title("Is phone ka code"), digits, qrOf(`${HOME}#c=${mine.code}`), state, share,
    el("hr"), title("Ya dusre phone ka code dalo"), input, button("Ya uska QR scan karo", "go", guestScan),
    note("Dono phone same Wi-Fi par hone chahiye, ya ek phone dusre ke hotspot par."),
    help("Wi-Fi nahi hai? Hotspot se jodo",
      note("iPhone ka hotspot: Settings > Personal Hotspot on karo, phir dusre phone ko us Wi-Fi se jodo."),
      note("Android ka hotspot: Settings > Hotspot on karo, 5 GHz band chuno (fast hota hai), phir dusre phone ko us Wi-Fi se jodo."),
      note("Files seedha phone se phone jaati hain, isliye transfer mein mobile data nahi lagta.")),
    help("Internet bilkul nahi hai?", note("Tab dono phone ko ek dusre ka QR scan karna padta hai. Ek phone par ye button dabao, dusre par upar wala QR scan karo."), button("Bina internet wala QR", "go", hostSide)));
}
const working = (big, small) => card.replaceChildren(title(big), note(small), button("Wapas", "plain", () => home()));

function newLink() {
  const l = new Link(); drop(trying); trying = l;
  l.onfail = () => home(NOPATH);
  l.addEventListener("up", () => {
    if (trying !== l) return;
    const old = link; link = l; trying = null; tries = 0; turn++;
    transfer.attach(l); if (old) old.close(); show(true); draw(); keepAwake();
    setTimeout(() => { if (link === l) closeCamera(); }, 8000);      // baaki connections banne tak camera permission kaam aati hai
  });
  l.addEventListener("down", () => {
    if (trying === l) return giveUp(l);
    if (link !== l) return;
    link = null;
    if (theirs) { show(false); rejoin(); } else home(LOST + (mine && mine.used ? " Dusra phone apne aap dobara judega." : ""));
  });
  return l;
}

/* ---------- is phone ka code: koi dusra phone ise dale to jawab do ---------- */
function listen() {
  const room = mine = new Room(freshCode(), transfer.me); let last = {};
  room.addEventListener("msg", async e => {
    const m = e.detail;
    if (m.t !== "offer" || typeof m.sdp !== "string") return;
    if (link && link.up && transfer.peer !== m.from) return room.send({ t: "busy", to: m.from });
    if (last.sdp === m.sdp) { if (last.answer) room.send({ t: "answer", to: m.from, sdp: last.answer }); return; }       // wahi offer dobara aaya: jawab raste mein kho gaya hoga
    if (theirs && !link && transfer.me < m.from) return;          // dono ne ek saath ek dusre ka code dala: ek hi raasta chalne do
    const mineNow = last = { sdp: m.sdp }; if (theirs && !link) { theirs.close(); theirs = null; }
    if (!link) { turn++; working("Dusra phone mil gaya", "Jud raha hai, ek pal ruko."); }
    const l = newLink();
    try { last.answer = await l.answer(m.sdp); } catch (err) { drop(l); return; }
    if (trying !== l || last !== mineNow) return;
    room.used = true; room.send({ t: "answer", to: m.from, sdp: last.answer });
    l.onfail = () => stuck(() => room.send({ t: "again", to: m.from }));
    setTimeout(() => giveUp(l), 14000);
  });
}

/* ---------- dusre phone ka code dala ---------- */
async function join(code) {
  if (mine && code === mine.code) return home("Ye to isi phone ka code hai. Dusre phone par jo code dikh raha hai wo yahan dalo.");
  const at = ++turn; show(false); working("Dusra phone dhoondh raha hoon", "Code " + pretty(code));
  if (!theirs || theirs.code !== code) {
    if (theirs) theirs.close();
    const room = theirs = new Room(code, transfer.me);
    room.addEventListener("msg", async e => {
      const m = e.detail; if (m.to !== transfer.me || theirs !== room) return;
      if (m.t === "busy") return home("Wo phone abhi kisi aur se juda hua hai.");
      if (m.t === "again" && !link) return join(code);
      if (m.t !== "answer" || !trying || !trying.host || trying.got) return;
      const l = trying;
      try { if (!await l.accept(m.sdp)) return; } catch (err) { return; }
      l.got = true; l.onfail = () => stuck(() => join(code)); if (!link) working("Dusra phone mil gaya", "Jud raha hai, ek pal ruko.");
      setTimeout(() => giveUp(l), 12000);
    });
  }
  const room = theirs;
  if (!await room.whenOnline(12000)) { if (at === turn) tries ? rejoin() : home(NONET); return; }
  if (at !== turn) return;
  const l = newLink(), sdp = await l.offer();
  for (let i = 0; i < 8 && trying === l && !l.got; i++) { room.send({ t: "offer", sdp }); await new Promise(r => setTimeout(r, 1500)); }
  if (trying !== l || l.got) return;
  if (tries) return rejoin();
  home("Is code par koi phone nahi mila. Code dobara dekho, aur dusre phone par website khuli rakho.");
}

/* Connection toota: jis phone ne code dala tha wo khud dobara jodta hai */
async function rejoin() {
  const room = theirs;
  if (!room || ++tries > 12) { tries = 0; return home(LOST + " Code dobara dalo."); }
  working("Dobara jod raha hoon", LOST);
  await new Promise(r => setTimeout(r, tries > 1 ? 3000 : 300));
  if (theirs === room && !link && !trying) { room.wakeUp(); join(room.code); }
}

/* Phone mil gaya par seedha raasta nahi bana */
function stuck(again) {
  if (tries) return theirs ? rejoin() : home(LOST);
  turn++;
  card.replaceChildren(title("Phone mil gaya, par jud nahi paaya"),
    note("Dekho ki dono phone same Wi-Fi ya hotspot par hain, aur VPN band hai."),
    note("Hotspot Android ka hai to us Android phone par ye button dabao. Camera ki permission milne par hi browser hotspot ka address batata hai. Koi photo nahi li jaati."),
    button("Permission do aur dobara jodo", "go", async () => { try { closeCamera(); await openCamera(); } catch (e) { /* bina permission ke bhi ek baar aur try */ } working("Dobara jod raha hoon", "Ek pal ruko."); again(); }),
    help("Phir bhi nahi juda? Ye screenshot bhejo", el("pre", { textContent: report })),
    button("Wapas", "plain", () => home()));
}

/* ---------- QR (sirf jab internet na ho) ---------- */
const watchdog = (l, ms) => setTimeout(() => giveUp(l), ms);
async function hostSide() {
  const at = ++turn;
  card.replaceChildren(title("Camera ki permission do"), note("Isse dusre phone ka QR scan hoga aur dono phone Wi-Fi par ek dusre ko dhoondh payenge. Koi photo save nahi hoti."));
  let noCamera = false;
  try { await openCamera(); } catch (e) { noCamera = true; }
  if (at !== turn) return closeCamera();
  const l = newLink(), code = await l.offer();
  if (trying !== l) return;
  localStorage.removeItem("pt-answer");
  const got = async text => {
    const c = codeIn(text, "a"); if (!c || trying !== l) return false;
    try { if (!await l.accept(c)) return false; } catch (e) { return false; }
    turn++; working("Jud raha hai", "Ek pal ruko."); watchdog(l, 15000);
    return true;
  };
  hostSide.got = got;
  card.replaceChildren(step("1. Dusre phone ke Camera se ye scan karo"), qrOf(`${HOME}#o=${code}`),
    step("2. Phir is phone ka camera dusre phone ke QR par le jao"),
    noCamera ? el("p", { className: "bad", textContent: "Camera nahi khula. Dusre phone ka QR is phone ke normal Camera app se scan karo, phir isi page par wapas aao." }) : viewfinder(got),
    button("Wapas", "plain", () => home()));
}
async function guestSide(code) {
  turn++;
  const l = newLink(); let reply;
  card.replaceChildren(title("Taiyaar ho raha hai"));
  try { reply = await l.answer(code); } catch (e) { return home("Ye QR purana ya adhura hai. Dusre phone par naya QR banao."); }
  if (trying !== l) return;
  card.replaceChildren(title("Ab ye QR pehle wale phone ko dikhao"), qrOf(`${HOME}#a=${reply}`), note("Pehle wale phone ka camera ise apne aap padh lega aur dono jud jayenge."), button("Wapas", "plain", () => home()));
  watchdog(l, 180000);
}
async function guestScan() {
  const at = ++turn;
  card.replaceChildren(title("Camera ki permission do"));
  try { await openCamera(); } catch (e) { return at === turn && home("Camera nahi khula. Phone ke normal Camera app se dusre phone ka QR scan karo."); }
  if (at !== turn) return closeCamera();
  card.replaceChildren(title("Dusre phone ka QR scan karo"), viewfinder(async text => {
    const code = (/#c=(\d{6})$/.exec(text) || [])[1], offline = codeIn(text, "o");
    if (code) join(code); else if (offline) guestSide(offline); else return false;
    return true;
  }), button("Wapas", "plain", () => home()));
}

/* Ek phone par website ka purana version khula hai: dono ka tareeka alag hai, files kharab ho sakti hain */
transfer.addEventListener("oldversion", () => {
  const l = link; link = null; if (theirs) { theirs.close(); theirs = null; } if (l) l.close();
  home("Ek phone par website ka purana version khula hai. Dono phone par page refresh karo, phir dobara jodo.");
});

function show(on) {
  document.body.classList.toggle("on", on);
  $("#pair").hidden = on;
  $("#main").hidden = !on && !transfer.in.length && !transfer.out.length;
  if (!on) $("#who").textContent = "";
}

/* ---------- dikhana ---------- */
const size = n => n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : n >= 1e6 ? (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + " MB" : Math.max(n ? 1 : 0, Math.round(n / 1e3)) + " KB";
const ext = name => ((/\.([^.]{1,5})$/.exec(name) || [, "file"])[1]).toUpperCase();
const count = n => n === 1 ? "1 file" : n + " files";
const left = s => s < 60 ? Math.max(1, Math.round(s)) + " second baaki" : s < 3600 ? Math.round(s / 60) + " minute baaki" : (s / 3600).toFixed(1) + " ghante baaki";
class Rate {
  constructor() { this.log = []; }
  text(done, total) {
    const t = performance.now(), log = this.log;
    if (log.length && done < log[log.length - 1][1]) log.length = 0;
    log.push([t, done]); while (log.length > 2 && t - log[0][0] > 4000) log.shift();
    const ms = t - log[0][0], rate = (done - log[0][1]) / Math.max(1, ms) * 1000;
    this.rate = ms > 3500 ? rate : 0;
    return ms > 1200 && rate > 0 ? `, ${size(rate)}/s, ${left((total - done) / rate)}` : "";
  }
}
let outRate = new Rate(), inRate = new Rate();
const PLUS = "M26 6v40M6 26h40", TICK = "M8 28l12 12 24-26";
function paint(box, { icon, big, small, part = 0, wrap = true }) {
  const text = el("div");
  text.append(el("b", { textContent: big }), el("span", { textContent: small, className: wrap ? "wrap" : "" }));
  const svg = icon ? `<svg viewBox="0 0 52 52" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="square" aria-hidden="true"><path d="${icon}"/></svg>` : "";
  for (const face of box.querySelectorAll(".face")) face.innerHTML = svg + text.innerHTML;
  box.style.setProperty("--done", part * 100 + "%");
}

function draw() {
  const { out, in: got } = transfer;
  if (link && link.up) $("#who").textContent = (transfer.device && /^(iPhone|iPad|Android|PC)$/.test(transfer.device) ? transfer.device : "Dusra phone") + " juda hai";

  const live = out.filter(f => f.state !== "failed"), busy = live.filter(f => f.state !== "done"), done = live.length - busy.length;
  const total = live.reduce((a, f) => a + f.size, 0), sent = live.reduce((a, f) => a + transfer.sentBytes(f), 0);
  let view;
  if (busy.length) view = { big: (total ? Math.floor(sent / total * 100) : 0) + "%", part: total ? sent / total : 0, wrap: false, small: (live.length > 1 ? `${done} / ${live.length} files` : busy[0].name) + outRate.text(sent, total) };
  else { outRate = new Rate(); view = done ? { icon: TICK, big: `${count(done)} pahunch gayi`, small: "Ab dusre phone par Save dabao. Aur bhejni ho to yahan tap karo.", part: 1 } : { icon: PLUS, big: "Photos, videos ya files chuno", small: "Bhejte waqt dono phone ki screen on rakho" }; }
  paint($("#send"), view); $("#pick").setAttribute("aria-label", view.big + ". " + view.small);
  $("#stop").hidden = !busy.length;
  if ([outRate.rate, inRate.rate].some(r => r > 0 && r < 12e6)) $("#slow").hidden = false, $("#report").textContent = link ? `Abhi ${link.lanes.length} connection chalu hain.` : "";       // 12 MB/s se kam: speed badhane ke tareeke dikhao
  rows($("#trouble"), out.filter(f => f.state === "failed"), f => row(f, f.error, button("Dobara bhejo", "", () => transfer.retry(f))));

  const coming = got.filter(f => f.state === "coming"), box = $("#arriving"); box.hidden = !coming.length;
  if (coming.length) {
    const all = coming.reduce((a, f) => a + f.size, 0), have = coming.reduce((a, f) => a + transfer.gotBytes(f), 0);
    paint(box, { big: (all ? Math.floor(have / all * 100) : 0) + "%", part: all ? have / all : 0, wrap: false, small: (coming.length > 1 ? count(coming.length) + " aa rahi hain" : coming[0].name) + inRate.text(have, all) });
  } else inRate = new Rate();
  const ready = got.filter(f => f.state === "ready"), fresh = ready.filter(f => !f.saved);
  rows($("#in-files"), got.filter(f => f.state !== "coming"), f => f.state === "failed" ? row(f, "Nahi aa payi, browser mein jagah kam hai", button("Hatao", "", () => transfer.remove(f)))
    : row(f, size(f.size) + (f.saved ? ", save kiya" : ""), el("div", { className: "rowbtns" }, button("Save", "", () => save([f])), f.saved ? button("Hatao", "small", () => transfer.remove(f)) : "")));
  $("#in-empty").hidden = got.length > 0;
  $("#keep").hidden = !fresh.length;
  const b = $("#save-all"); b.hidden = fresh.length < 2; b.textContent = `Sab save karo (${fresh.length})`;
}

const drawn = new WeakMap();
function rows(box, files, make) {              // sirf badli hui list dobara banao
  const key = files.map(f => f.id + f.state + !!f.saved + (f.error || "")).join();
  if (drawn.get(box) === key) return;
  drawn.set(box, key); box.replaceChildren(...files.map(make));
}
function row(f, meta, action) {
  const tile = el("div", { className: "tile" });
  if (f.file && /^image\//.test(f.file.type) && f.size < 15e6) {
    f.url = f.url || URL.createObjectURL(f.file);
    const img = el("img", { src: f.url, loading: "lazy", decoding: "async", alt: "" }); img.onerror = () => { tile.textContent = ext(f.name); }; tile.append(img);
  } else tile.textContent = ext(f.name);
  return el("li", {}, tile, el("div", {}, el("div", { className: "name", textContent: f.name }), el("div", { className: "meta", textContent: meta })), action);
}

/* ---------- save karna ---------- */
async function save(files) {
  // iPhone/iPad: Share sheet, jisme "Save to Photos" aur "Save to Files" dono milte hain
  if (APPLE && navigator.canShare) {
    const list = files.map(f => f.file);
    if (navigator.canShare({ files: list })) {
      try { await navigator.share({ files: list }); files.forEach(f => { f.saved = true; }); return draw(); }
      catch (e) { if (e.name === "AbortError") return; }
    }
  }
  for (const f of files) {                       // baaki sab: normal download
    const url = URL.createObjectURL(f.file), a = el("a", { href: url, download: f.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 600000);
    f.saved = true;
    if (files.length > 1) await new Promise(r => setTimeout(r, 500));
  }
  draw();
}
$("#save-all").onclick = () => save(transfer.in.filter(f => f.state === "ready" && !f.saved).reverse());

/* ---------- files chunna ---------- */
$("#pick").onchange = e => { transfer.add([...e.target.files]); e.target.value = ""; };
$("#stop").onclick = () => transfer.stop();
$("#quality").hidden = !APPLE;
async function filesFrom(entry) {
  if (entry.isFile) return new Promise(r => entry.file(f => r([f]), () => r([])));
  const reader = entry.createReader(), out = [];
  for (;;) { const some = await new Promise(r => reader.readEntries(r, () => r([]))); if (!some.length) return out; for (const e of some) out.push(...await filesFrom(e)); }
}
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
addEventListener("dragover", e => { if (hasFiles(e)) { e.preventDefault(); document.body.classList.toggle("dropping", !!link); } });
addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
addEventListener("drop", async e => {
  if (!hasFiles(e)) return; e.preventDefault(); document.body.classList.remove("dropping"); if (!link || !link.up) return;
  const entries = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean), plain = [...e.dataTransfer.files];
  transfer.add(entries.length ? (await Promise.all(entries.map(filesFrom))).flat() : plain);
});

/* ---------- screen on rakhna, page galti se band na ho ---------- */
let awake = null;
async function keepAwake() { try { if (navigator.wakeLock && !document.hidden && (!awake || awake.released)) awake = await navigator.wakeLock.request("screen"); } catch (e) { /* zaroori nahi */ } }
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (link) { link.heard = Date.now(); if (link.up) keepAwake(); }
  for (const room of [mine, theirs]) if (room) room.wakeUp();
  handed();
});
addEventListener("beforeunload", e => {
  if (transfer.in.some(f => f.state === "coming" || (f.state === "ready" && !f.saved)) || transfer.out.some(f => ["waiting", "opening", "sending"].includes(f.state))) e.preventDefault();
});

/* Agar A ne B ka QR normal Camera app se scan kiya, to naya tab khulta hai. Wo code purane tab ko de deta hai. */
function handed() { const a = localStorage.getItem("pt-answer"); if (a && hostSide.got) { localStorage.removeItem("pt-answer"); hostSide.got(a); } }
addEventListener("storage", e => { if (e.key === "pt-answer") handed(); });

let queued = false;
transfer.addEventListener("change", () => { if (!queued) { queued = true; setTimeout(() => { queued = false; draw(); }, 200); } });

const offer = codeIn(location.hash, "o"), answer = codeIn(location.hash, "a"), code = (/#c=(\d{6})$/.exec(location.hash) || [])[1];
if (location.hash) history.replaceState(null, "", HOME);
draw();
if (answer) {
  localStorage.setItem("pt-answer", "#a=" + answer);
  card.replaceChildren(title("Code mil gaya"), note("Ab is tab ko band karke pehle wale tab par wapas jao. Wahan connection ban jayega."), button("Naya connection banao", "plain", () => home()));
} else if (offer) guestSide(offer);
else { home(); if (code) join(code); }
addEventListener("hashchange", () => { if (/^#[coa]=/.test(location.hash) && !link) location.reload(); });       // page khula tha aur usi mein link khola

if ("serviceWorker" in navigator && location.protocol === "https:") {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("sw.js").catch(() => {});
  // website ka naya version aaya: agar kuch chal nahi raha to usi waqt naya kholo
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (had && !link && !trying && !transfer.in.length && !transfer.out.length) location.reload(); });
}
