require("dotenv").config();
const express = require("express"), http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const { WebSocketServer } = require("ws");

const CID = process.env.GOOGLE_CLIENT_ID || "", PORT = process.env.PORT || 3000;
const DB = path.join(__dirname, "data.json"), UP = path.join(__dirname, "uploads");
fs.mkdirSync(UP, { recursive: true });

let db = { users: {}, sessions: {}, friends: [], messages: [] };
try { db = JSON.parse(fs.readFileSync(DB)); } catch {}
let timer = null;
const save = () => { clearTimeout(timer); timer = setTimeout(() => fs.writeFile(DB, JSON.stringify(db), () => {}), 300); };
const uid = () => crypto.randomBytes(8).toString("hex");
const fkey = (a, b) => [a, b].sort().join("_");
const frel = (a, b) => db.friends.find(f => f.k === fkey(a, b));
const areFriends = (a, b) => { const f = frel(a, b); return !!f && f.status === "accepted"; };
const pub = u => ({ id: u.id, name: u.name, photo: u.photo || null });
const rels = me => db.friends.filter(f => f.a === me || f.b === me).map(f => ({
  user: pub(db.users[f.a === me ? f.b : f.a]), status: f.status, incoming: f.status === "pending" && f.from !== me }));

function saveImg(d) {
  const m = /^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/.exec(d || "");
  if (!m) return null;
  const f = uid() + "." + (m[1] === "jpeg" ? "jpg" : m[1]);
  fs.writeFileSync(path.join(UP, f), Buffer.from(m[2], "base64"));
  return "/uploads/" + f;
}
function session(u) { const t = crypto.randomBytes(24).toString("hex"); db.sessions[t] = u.id; save(); return { token: t, user: pub(u) }; }
function auth(q, r, next) {
  const id = db.sessions[(q.headers.authorization || "").replace("Bearer ", "")];
  if (!id || !db.users[id]) return r.status(401).json({ error: "auth" });
  q.user = db.users[id]; next();
}

const app = express();
app.use(express.json({ limit: "12mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/uploads", express.static(UP));

app.get("/api/config", (q, r) => r.json({
  clientId: CID,
  iceServers: process.env.ICE_SERVERS ? JSON.parse(process.env.ICE_SERVERS) : [{ urls: "stun:stun.l.google.com:19302" }] }));

app.post("/api/login", async (q, r) => {
  try {
    if (!CID) throw 0;
    const tok = String(q.body.access_token || "");
    // Ask Google who this token belongs to, and make sure it was issued for THIS app
    const info = await (await fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + encodeURIComponent(tok))).json();
    if (info.aud !== CID && info.azp !== CID) throw 0;
    const p = await (await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: "Bearer " + tok } })).json();
    if (!p.sub || p.sub !== info.sub) throw 0;
    let u = Object.values(db.users).find(x => x.sub === p.sub);
    if (!u) { u = { id: uid(), sub: p.sub, email: p.email, name: p.name || "New user", photo: p.picture || null }; db.users[u.id] = u; }
    save(); r.json(session(u));
  } catch (e) { r.status(401).json({ error: "Login failed" }); }
});

app.get("/api/me", auth, (q, r) => r.json({ user: pub(q.user), friends: rels(q.user.id) }));

app.put("/api/profile", auth, (q, r) => {
  const n = String(q.body.name || "").trim().slice(0, 30);
  if (n) q.user.name = n;
  if (q.body.photo) { const p = saveImg(q.body.photo); if (p) q.user.photo = p; }
  save(); r.json(pub(q.user));
  rels(q.user.id).forEach(f => ping(f.user.id));
});

app.get("/api/search", auth, (q, r) => {
  const s = String(q.query.q || "").trim().toLowerCase();
  if (!s) return r.json([]);
  r.json(Object.values(db.users).filter(u => u.id !== q.user.id && u.name.toLowerCase().includes(s)).slice(0, 20).map(u => {
    const f = frel(q.user.id, u.id);
    return { ...pub(u), status: !f ? "none" : f.status === "accepted" ? "friends" : f.from === q.user.id ? "sent" : "incoming" };
  }));
});

app.post("/api/friends/:o", auth, (q, r) => {
  const me = q.user.id, o = q.params.o, a = q.body.action, f = frel(me, o);
  if (!db.users[o] || o === me) return r.status(400).json({});
  if (a === "add" && !f) db.friends.push({ k: fkey(me, o), a: me, b: o, from: me, status: "pending" });
  else if (a === "add" && f && f.status === "pending" && f.from === o) f.status = "accepted";
  else if (a === "accept" && f && f.from === o) f.status = "accepted";
  else if ((a === "decline" || a === "remove") && f) db.friends.splice(db.friends.indexOf(f), 1);
  save(); ping(o); r.json({ ok: 1 });
});

app.get("/api/messages/:o", auth, (q, r) => {
  if (!areFriends(q.user.id, q.params.o)) return r.json([]);
  const k = fkey(q.user.id, q.params.o);
  r.json(db.messages.filter(m => m.k === k).slice(-300));
});
app.post("/api/messages/:o", auth, (q, r) => {
  const me = q.user.id, o = q.params.o;
  if (!areFriends(me, o)) return r.status(403).json({});
  const text = String(q.body.text || "").slice(0, 4000), img = q.body.image ? saveImg(q.body.image) : null;
  if (!text && !img) return r.status(400).json({});
  const m = { id: uid(), k: fkey(me, o), from: me, text, img, t: Date.now() };
  db.messages.push(m); save(); send(o, { type: "msg", m }); r.json(m);
});

// ---- realtime: presence, push and call signaling ----
const server = http.createServer(app), wss = new WebSocketServer({ server, path: "/ws" }), live = {};
const send = (id, o) => (live[id] || new Set()).forEach(w => w.readyState === 1 && w.send(JSON.stringify(o)));
const ping = id => send(id, { type: "refresh" });
const presence = () => { const ids = Object.keys(live).filter(k => live[k].size); Object.keys(live).forEach(k => send(k, { type: "online", ids })); };

wss.on("connection", (ws, req) => {
  const id = db.sessions[new URL(req.url, "http://x").searchParams.get("token")];
  if (!id) return ws.close();
  (live[id] = live[id] || new Set()).add(ws); presence();
  ws.on("message", raw => {
    let d; try { d = JSON.parse(raw); } catch { return; }
    if (d.type !== "sig" || !areFriends(id, d.to)) return;       // calls only between friends
    if (!(live[d.to] && live[d.to].size)) return ws.send(JSON.stringify({ type: "sig", from: d.to, kind: "unavailable" }));
    send(d.to, { ...d, from: id });
  });
  ws.on("close", () => { live[id].delete(ws); presence(); });
});
server.listen(PORT, () => console.log("Huddle running on http://localhost:" + PORT + (CID ? "" : "  (WARNING: GOOGLE_CLIENT_ID is not set, nobody can log in)")));
