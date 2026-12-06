// Torvik social API (Cloudflare Worker + D1).
// Auth: each phone gets an id and a random key at sign-up; requests send both, the server keeps only a hash of the key.
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,x-torvik-id,x-torvik-key" } });
const now = () => Date.now();
const rid = (n = 16) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, "0")).join("");
const CODE_ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const mkCode = () => [...crypto.getRandomValues(new Uint8Array(6))].map(b => CODE_ABC[b % CODE_ABC.length]).join("");
async function sha(s) { const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join(""); }
const clip = (s, n) => String(s == null ? "" : s).slice(0, n);

async function auth(req, db) {
  const id = req.headers.get("x-torvik-id"), key = req.headers.get("x-torvik-key"); if (!id || !key) return null;
  const u = await db.prepare("SELECT * FROM users WHERE id=?").bind(id).first(); if (!u || u.key_hash !== await sha(key)) return null;
  if (!u.seen || now() - u.seen > 3600e3) await db.prepare("UPDATE users SET seen=? WHERE id=?").bind(now(), id).run();
  return u;
}
const friendIds = async (db, me) => (await db.prepare("SELECT b FROM friends WHERE a=?").bind(me).all()).results.map(r => r.b);
const isFriend = async (db, a, b) => !!(await db.prepare("SELECT 1 FROM friends WHERE a=? AND b=?").bind(a, b).first());
const pub = u => u && ({ id: u.id, name: u.name, bio: u.bio, goal: u.goal, code: u.code, seen: u.seen });
async function notify(db, to, from, kind, text, ref) { await db.prepare("INSERT INTO inbox (id,to_user,from_user,kind,text,ref,created) VALUES (?,?,?,?,?,?,?)").bind(rid(8), to, from, kind, clip(text, 200), ref || null, now()).run(); }

// weekly numbers and challenge scores come from posts: workouts, distance (m), climb (m), active days
function score(posts, metric, sport) {
  const P = posts.filter(p => !sport || p.kind === sport);
  if (metric === "distance") return P.reduce((s, p) => s + (+JSON.parse(p.data || "{}").dist || 0), 0);
  if (metric === "climb") return P.reduce((s, p) => s + (+JSON.parse(p.data || "{}").gain || 0), 0);
  if (metric === "days") return new Set(P.map(p => p.day)).size;
  return P.length;
}

const LIVE_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Live location · Torvik</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"><script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>html,body{margin:0;height:100%;font-family:system-ui,sans-serif;background:#0a0a0b;color:#f2f3f5}#m{position:absolute;inset:0}.box{position:absolute;left:12px;right:12px;bottom:16px;z-index:999;background:rgba(20,20,22,.92);border-radius:18px;padding:14px 16px}
.k{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#8a8f98;font-weight:700}.v{font-size:20px;font-weight:800;margin-top:2px}.row{display:flex;gap:18px;margin-top:8px}.s{color:#8a8f98;font-size:13px;margin-top:6px}</style></head>
<body><div id="m"></div><div class="box"><div class="k" id="who">Live location</div><div class="v" id="st">Loading…</div><div class="row"><div><div class="k">Distance</div><div class="v" id="d">–</div></div><div><div class="k">Moving time</div><div class="v" id="t">–</div></div></div><div class="s" id="u"></div></div>
<script>const m=L.map('m',{zoomControl:false}).setView([47.6,-122.3],13);L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(m);let mk=null,first=true;
function fmt(ms){const s=Math.round(ms/1000),h=Math.floor(s/3600),mm=Math.floor(s%3600/60);return h?h+' h '+mm+' min':mm+' min';}
async function go(){try{const r=await fetch('/live/__TOKEN__.json');const j=await r.json();if(j.error){document.getElementById('st').textContent='This link has ended.';return;}
document.getElementById('who').textContent=(j.name?j.name+' · ':'')+'live '+(j.type||'activity');document.getElementById('st').textContent=j.state==='done'?'Finished':(j.t&&Date.now()-j.t>5*60e3?'No update for '+Math.round((Date.now()-j.t)/60000)+' min':'Moving');
document.getElementById('d').textContent=j.dist?(j.dist/1609.344).toFixed(1)+' mi · '+(j.dist/1000).toFixed(1)+' km':'–';document.getElementById('t').textContent=j.moving?fmt(j.moving):'–';
document.getElementById('u').textContent=j.t?'Updated '+new Date(j.t).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}):'Waiting for the first update';
if(j.lat){const p=[j.lat,j.lon];if(!mk)mk=L.circleMarker(p,{radius:9,color:'#fff',weight:3,fillColor:'#e5383b',fillOpacity:1}).addTo(m);else mk.setLatLng(p);if(first){m.setView(p,15);first=false;}}}catch(e){}}go();setInterval(go,30000);</script></body></html>`;

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return J({});
    const db = env.DB, url = new URL(req.url), path = url.pathname.replace(/\/+$/, ""), M = req.method;
    const body = M === "POST" ? await req.json().catch(() => ({})) : {};
    try {
      if (path === "" || path === "/health") return J({ ok: true, app: "torvik" });
      // live location sharing: anyone with the link can see where you are until you finish (or 24 h)
      let lm;
      if (path === "/live/start" && M === "POST") { const token = rid(10); await db.prepare("INSERT INTO live (token,name,created,expires) VALUES (?,?,?,?)").bind(token, clip(body.name, 40), now(), now() + 24 * 3600e3).run(); return J({ token, url: url.origin + "/live/" + token }); }
      if ((lm = path.match(/^\/live\/(\w+)$/)) && M === "POST") { const r = await db.prepare("SELECT expires FROM live WHERE token=?").bind(lm[1]).first(); if (!r || r.expires < now()) return J({ error: "expired" }, 404);
        await db.prepare("UPDATE live SET lat=?, lon=?, data=?, t=? WHERE token=?").bind(+body.lat || null, +body.lon || null, JSON.stringify({ dist: body.dist, moving: body.moving, type: clip(body.type, 10), state: clip(body.state, 10) }), now(), lm[1]).run(); return J({ ok: true }); }
      // group runs: everyone shares live location with the group, and the app helps you finish together
      let gm;
      const newLive = async (name) => { const token = rid(10); await db.prepare("INSERT INTO live (token,name,created,expires) VALUES (?,?,?,?)").bind(token, clip(name, 40), now(), now() + 24 * 3600e3).run(); return token; };
      if (path === "/group/start" && M === "POST") { let code = ""; for (let i = 0; i < 6; i++) code += "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)];
        await db.prepare("INSERT INTO grp (code,created,expires,target,name) VALUES (?,?,?,?,?)").bind(code, now(), now() + 24 * 3600e3, Math.max(0, Math.round(+body.target || 0)), clip(body.title, 60)).run();
        const token = await newLive(body.name); await db.prepare("INSERT INTO grp_member (code,token,name,joined) VALUES (?,?,?,?)").bind(code, token, clip(body.name, 40), now()).run();
        return J({ code, token, target: Math.round(+body.target || 0) }); }
      if ((gm = path.match(/^\/group\/([A-Z0-9]{6})\/join$/)) && M === "POST") { const g = await db.prepare("SELECT * FROM grp WHERE code=?").bind(gm[1]).first(); if (!g || g.expires < now()) return J({ error: "That code isn't active." }, 404);
        const n = await db.prepare("SELECT COUNT(*) AS n FROM grp_member WHERE code=?").bind(gm[1]).first(); if (n.n >= 20) return J({ error: "This group is full." }, 400);
        const token = await newLive(body.name); await db.prepare("INSERT INTO grp_member (code,token,name,joined) VALUES (?,?,?,?)").bind(gm[1], token, clip(body.name, 40), now()).run();
        return J({ code: gm[1], token, target: g.target, title: g.name }); }
      // start together: the host sets a start time a few seconds ahead; every phone counts down to it
      if ((gm = path.match(/^\/group\/([A-Z0-9]{6})\/go$/)) && M === "POST") { const g = await db.prepare("SELECT * FROM grp WHERE code=?").bind(gm[1]).first(); if (!g || g.expires < now()) return J({ error: "That code isn't active." }, 404);
        const host = await db.prepare("SELECT token FROM grp_member WHERE code=? ORDER BY joined LIMIT 1").bind(gm[1]).first(); if (!host || host.token !== String(body.token || "")) return J({ error: "Only the person who started the group can start it." }, 403);
        const at = now() + Math.min(30, Math.max(5, Math.round(+body.secs || 10))) * 1000; await db.prepare("INSERT INTO grp_go (code,go) VALUES (?,?) ON CONFLICT(code) DO UPDATE SET go=excluded.go").bind(gm[1], at).run();
        return J({ ok: true, go: at, now: now() }); }
      if ((gm = path.match(/^\/group\/([A-Z0-9]{6})\.json$/))) { const g = await db.prepare("SELECT * FROM grp WHERE code=?").bind(gm[1]).first(); if (!g) return J({ error: "not found" }, 404);
        const go = await db.prepare("SELECT go FROM grp_go WHERE code=?").bind(gm[1]).first().catch(() => null);
        const rs = await db.prepare("SELECT m.token, m.name, l.lat, l.lon, l.data, l.t FROM grp_member m LEFT JOIN live l ON l.token=m.token WHERE m.code=? ORDER BY m.joined").bind(gm[1]).all();
        return J({ code: g.code, target: g.target, title: g.name, go: go ? go.go : null, now: now(), host: rs.results && rs.results[0] ? rs.results[0].token.slice(0, 4) : null, members: (rs.results || []).map(r => ({ id: r.token.slice(0, 4), name: r.name, lat: r.lat, lon: r.lon, t: r.t, ...(JSON.parse(r.data || "{}")) })) }); }
      if ((lm = path.match(/^\/live\/(\w+)\.json$/))) { const r = await db.prepare("SELECT * FROM live WHERE token=?").bind(lm[1]).first(); if (!r || r.expires < now()) return J({ error: "expired" }, 404); return J({ name: r.name, lat: r.lat, lon: r.lon, t: r.t, ...(JSON.parse(r.data || "{}")) }); }
      if ((lm = path.match(/^\/live\/(\w+)$/))) return new Response(LIVE_HTML.replace("__TOKEN__", lm[1]), { headers: { "content-type": "text/html; charset=utf-8" } });
      if (path === "/register" && M === "POST") {
        const name = clip(body.name, 40).trim(); if (!name) return J({ error: "name" }, 400);
        const id = rid(12), key = rid(24); let code = mkCode();
        for (let i = 0; i < 5 && await db.prepare("SELECT 1 FROM users WHERE code=?").bind(code).first(); i++) code = mkCode();
        await db.prepare("INSERT INTO users (id,key_hash,name,code,created,seen) VALUES (?,?,?,?,?,?)").bind(id, await sha(key), name, code, now(), now()).run();
        return J({ id, key, code, name });
      }
      const me = await auth(req, db); if (!me) return J({ error: "auth" }, 401);

      if (path === "/me" && M === "GET") return J(pub(me));
      if (path === "/profile" && M === "POST") {
        await db.prepare("UPDATE users SET name=?, bio=?, goal=? WHERE id=?").bind(clip(body.name || me.name, 40), clip(body.bio, 160), clip(body.goal, 80), me.id).run();
        return J({ ok: true });
      }
      if (path === "/friends/add" && M === "POST") {
        const f = await db.prepare("SELECT * FROM users WHERE code=?").bind(clip(body.code, 12).toUpperCase().replace(/[^A-Z0-9]/g, "")).first();
        if (!f) return J({ error: "That code didn't match anyone." }, 404); if (f.id === me.id) return J({ error: "That's your own code." }, 400);
        await db.batch([db.prepare("INSERT OR IGNORE INTO friends (a,b,created) VALUES (?,?,?)").bind(me.id, f.id, now()), db.prepare("INSERT OR IGNORE INTO friends (a,b,created) VALUES (?,?,?)").bind(f.id, me.id, now())]);
        await notify(db, f.id, me.id, "friend", `${me.name} added you as a friend`);
        return J({ friend: pub(f) });
      }
      if (path === "/friends" && M === "GET") {
        const rows = (await db.prepare("SELECT u.*, f.buddy, (SELECT buddy FROM friends WHERE a=u.id AND b=?) AS theyBuddy FROM friends f JOIN users u ON u.id=f.b WHERE f.a=?").bind(me.id, me.id).all()).results;
        const since = url.searchParams.get("week") || new Date(now() - 6 * 864e5).toISOString().slice(0, 10);
        const out = [];
        for (const u of rows) { const P = (await db.prepare("SELECT kind,data,day,title,created FROM posts WHERE user=? AND day>=? ORDER BY created DESC").bind(u.id, since).all()).results;
          out.push({ ...pub(u), buddy: !!u.buddy, theyBuddy: !!u.theyBuddy, week: { workouts: P.length, days: new Set(P.map(p => p.day)).size, dist: score(P, "distance") }, last: P[0] ? { title: P[0].title, created: P[0].created } : null }); }
        return J({ friends: out });
      }
      let m;
      if ((m = path.match(/^\/friends\/(\w+)$/)) && M === "DELETE") { await db.batch([db.prepare("DELETE FROM friends WHERE a=? AND b=?").bind(me.id, m[1]), db.prepare("DELETE FROM friends WHERE a=? AND b=?").bind(m[1], me.id)]); return J({ ok: true }); }
      if (path === "/buddy" && M === "POST") {
        if (!await isFriend(db, me.id, body.friend)) return J({ error: "friend" }, 400);
        await db.prepare("UPDATE friends SET buddy=? WHERE a=? AND b=?").bind(body.on ? 1 : 0, me.id, body.friend).run();
        if (body.on) await notify(db, body.friend, me.id, "buddy", `${me.name} made you their accountability buddy. You'll hear if they skip a planned workout.`);
        return J({ ok: true });
      }
      if (path === "/posts" && M === "POST") {
        const id = rid(10), day = clip(body.day, 10) || new Date().toISOString().slice(0, 10);
        await db.prepare("INSERT INTO posts (id,user,kind,title,data,day,created) VALUES (?,?,?,?,?,?,?)").bind(id, me.id, clip(body.kind, 12), clip(body.title, 80), JSON.stringify(body.data || {}).slice(0, 2000), day, now()).run();
        return J({ id });
      }
      if (path === "/feed" && M === "GET") {
        const ids = [me.id, ...await friendIds(db, me.id)], before = +url.searchParams.get("before") || now() + 1;
        const qs = ids.map(() => "?").join(",");
        const P = (await db.prepare(`SELECT p.*, u.name FROM posts p JOIN users u ON u.id=p.user WHERE p.user IN (${qs}) AND p.created<? ORDER BY p.created DESC LIMIT 30`).bind(...ids, before).all()).results;
        for (const p of P) { const c = await db.prepare("SELECT COUNT(*) n, SUM(user=?) mine FROM cheers WHERE post=?").bind(me.id, p.id).first();
          const cm = (await db.prepare("SELECT c.text, c.created, u.name FROM comments c JOIN users u ON u.id=c.user WHERE c.post=? ORDER BY c.created LIMIT 20").bind(p.id).all()).results;
          p.cheers = c.n || 0; p.cheered = !!c.mine; p.comments = cm; p.data = JSON.parse(p.data || "{}"); p.mine = p.user === me.id; }
        return J({ posts: P });
      }
      if ((m = path.match(/^\/posts\/(\w+)\/(cheer|comment)$/)) && M === "POST") {
        const p = await db.prepare("SELECT * FROM posts WHERE id=?").bind(m[1]).first(); if (!p || (p.user !== me.id && !await isFriend(db, me.id, p.user))) return J({ error: "post" }, 404);
        if (m[2] === "cheer") { const had = await db.prepare("SELECT 1 FROM cheers WHERE post=? AND user=?").bind(p.id, me.id).first();
          if (had) await db.prepare("DELETE FROM cheers WHERE post=? AND user=?").bind(p.id, me.id).run();
          else { await db.prepare("INSERT INTO cheers (post,user,created) VALUES (?,?,?)").bind(p.id, me.id, now()).run(); if (p.user !== me.id) await notify(db, p.user, me.id, "cheer", `${me.name} cheered your ${p.title}`, p.id); }
          return J({ cheered: !had }); }
        const text = clip(body.text, 300).trim(); if (!text) return J({ error: "text" }, 400);
        await db.prepare("INSERT INTO comments (id,post,user,text,created) VALUES (?,?,?,?,?)").bind(rid(8), p.id, me.id, text, now()).run();
        if (p.user !== me.id) await notify(db, p.user, me.id, "comment", `${me.name}: ${text}`, p.id);
        return J({ ok: true });
      }
      if (path === "/challenges" && M === "POST") {
        const id = rid(8), metric = ["workouts", "distance", "days", "climb"].includes(body.metric) ? body.metric : "workouts";
        await db.prepare("INSERT INTO challenges (id,owner,name,metric,sport,target,start,end,created) VALUES (?,?,?,?,?,?,?,?,?)").bind(id, me.id, clip(body.name, 60), metric, clip(body.sport, 12), body.target ? +body.target : null, clip(body.start, 10), clip(body.end, 10), now()).run();
        await db.prepare("INSERT INTO members (challenge,user,joined) VALUES (?,?,?)").bind(id, me.id, now()).run();
        for (const f of body.invite || []) if (await isFriend(db, me.id, f)) await notify(db, f, me.id, "challenge", `${me.name} invited you to "${clip(body.name, 60)}"`, id);
        return J({ id });
      }
      if ((m = path.match(/^\/challenges\/(\w+)\/(join|leave)$/)) && M === "POST") {
        const c = await db.prepare("SELECT * FROM challenges WHERE id=?").bind(m[1]).first(); if (!c) return J({ error: "challenge" }, 404);
        if (m[2] === "leave") { await db.prepare("DELETE FROM members WHERE challenge=? AND user=?").bind(c.id, me.id).run(); return J({ ok: true }); }
        if (c.owner !== me.id && !await isFriend(db, me.id, c.owner)) return J({ error: "challenge" }, 404);
        await db.prepare("INSERT OR IGNORE INTO members (challenge,user,joined) VALUES (?,?,?)").bind(c.id, me.id, now()).run();
        if (c.owner !== me.id) await notify(db, c.owner, me.id, "challenge", `${me.name} joined "${c.name}"`, c.id);
        return J({ ok: true });
      }
      if (path === "/challenges" && M === "GET") {
        const ids = [me.id, ...await friendIds(db, me.id)], qs = ids.map(() => "?").join(","), today = new Date().toISOString().slice(0, 10);
        const C = (await db.prepare(`SELECT * FROM challenges WHERE (owner IN (${qs}) OR id IN (SELECT challenge FROM members WHERE user=?)) AND end>=? ORDER BY end`).bind(...ids, me.id, new Date(now() - 14 * 864e5).toISOString().slice(0, 10)).all()).results;
        for (const c of C) { const mem = (await db.prepare("SELECT u.id,u.name FROM members m JOIN users u ON u.id=m.user WHERE m.challenge=?").bind(c.id).all()).results;
          for (const u of mem) { const P = (await db.prepare("SELECT kind,data,day FROM posts WHERE user=? AND day>=? AND day<=?").bind(u.id, c.start, c.end).all()).results; u.score = score(P, c.metric, c.sport); }
          c.board = mem.sort((a, b) => b.score - a.score); c.joined = mem.some(u => u.id === me.id); c.over = c.end < today; }
        return J({ challenges: C });
      }
      if (path === "/missed" && M === "POST") {
        // buddy=1 on my row means I picked that friend to keep me accountable
        const mine = (await db.prepare("SELECT b FROM friends WHERE a=? AND buddy=1").bind(me.id).all()).results.map(r => r.b);
        for (const to of mine) await notify(db, to, me.id, "missed", `${me.name} missed their planned ${clip(body.name, 60)}. Send a nudge?`, me.id);
        return J({ told: mine.length });
      }
      if (path === "/nudge" && M === "POST") {
        if (!await isFriend(db, me.id, body.to)) return J({ error: "friend" }, 400);
        const last = await db.prepare("SELECT created FROM inbox WHERE to_user=? AND from_user=? AND kind='nudge' ORDER BY created DESC LIMIT 1").bind(body.to, me.id).first();
        if (last && now() - last.created < 3600e3) return J({ error: "You nudged them recently. Give it an hour." }, 429);
        await notify(db, body.to, me.id, "nudge", clip(body.text, 140) || `${me.name} is nudging you: time to get your workout in.`);
        return J({ ok: true });
      }
      if (path === "/inbox" && M === "GET") {
        const since = +url.searchParams.get("since") || 0;
        const R = (await db.prepare("SELECT i.*, u.name FROM inbox i LEFT JOIN users u ON u.id=i.from_user WHERE i.to_user=? AND i.created>? ORDER BY i.created DESC LIMIT 50").bind(me.id, since).all()).results;
        return J({ items: R, now: now() });
      }
      return J({ error: "not found" }, 404);
    } catch (e) { return J({ error: String(e && e.message || e) }, 500); }
  }
};
