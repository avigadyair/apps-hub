// מרכז האפליקציות – שרת (Supabase Edge Function בשם hub)
// נתיבים:
//   POST /hub/ping   – כל אפליקציה מדווחת כניסה/התקנה ומקבלת: מותר/חסום, הרשאות
//   GET  /hub/dl/:app – הורדת APK (נרשם כהורדה ומפנה לקובץ)
//   POST /hub/admin  – לוח הניהול (דורש קוד מנהל)
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });

async function sha(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const clean = (v: unknown, n = 300) => (typeof v === "string" ? v.slice(0, n) : "");
function pairCode() {
  const a = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  const r = crypto.getRandomValues(new Uint8Array(6));
  return [...r].map((x) => a[x % a.length]).join("");
}

// ---------------- דיווח מאפליקציה ----------------
async function ping(body: any) {
  const appId = clean(body.app, 60), dev = clean(body.device, 80);
  if (!appId || !dev) return json({ allowed: true, reason: "bad-request" });
  const { data: app } = await db.from("hub_apps").select("*").eq("id", appId).maybeSingle();
  if (!app) return json({ allowed: true, reason: "unknown-app" });

  const type = ["open", "install", "login"].includes(body.type) ? body.type : "open";
  const now = new Date();
  let { data: d } = await db.from("hub_devices").select("*").eq("app_id", appId).eq("device_id", dev).maybeSingle();
  const isNew = !d;
  const logOpen = type !== "open" || isNew || now.getTime() - new Date(d.last_seen).getTime() > 30 * 60 * 1000;
  const patch: any = {
    app_id: appId, device_id: dev, last_seen: now.toISOString(),
    platform: clean(body.platform, 40) || d?.platform || "", ua: clean(body.ua, 300) || d?.ua || "",
    opens: (d?.opens || 0) + (type === "open" && logOpen ? 1 : 0),
    installed: d?.installed || type === "install" || body.platform === "android-app" || body.standalone === true,
  };
  if (body.name && !d?.label) patch.label = clean(body.name, 80);

  // קוד הפעלה שהלקוח הקליד
  let pairResult: string | null = null;
  if (body.pair) {
    const { data: acc } = await db.from("hub_access").select("*").eq("app_id", appId)
      .eq("pair_code", clean(body.pair, 20).toUpperCase().trim()).maybeSingle();
    if (acc) { patch.client_id = acc.client_id; pairResult = "ok"; } else pairResult = "wrong";
  }
  const { data: saved } = await db.from("hub_devices").upsert(patch).select("*").single();
  d = saved;
  if (logOpen) await db.from("hub_events").insert({ app_id: appId, device_id: dev, type: isNew && type === "open" ? "first_open" : type });

  // הרשאות: ברירת מחדל ← לקוח ← מכשיר
  const { data: defs } = await db.from("hub_perm_defs").select("key,default_on").eq("app_id", appId);
  const perms: Record<string, boolean> = {};
  (defs || []).forEach((p: any) => (perms[p.key] = p.default_on));
  let acc: any = null, client: any = null;
  if (d.client_id) {
    ({ data: acc } = await db.from("hub_access").select("*").eq("app_id", appId).eq("client_id", d.client_id).maybeSingle());
    ({ data: client } = await db.from("hub_clients").select("name").eq("id", d.client_id).maybeSingle());
  }
  Object.assign(perms, acc?.perms || {}, d.perms || {});

  const base = { perms, pair: pairResult, client: client?.name || null, until: acc?.until || null };
  if (app.status === "blocked") return json({ ...base, allowed: false, reason: "app-blocked", message: app.block_message || "האפליקציה אינה זמינה כרגע" });
  if (d.blocked) return json({ ...base, allowed: false, reason: "device-blocked", message: "הגישה למכשיר זה נחסמה" });
  if (acc?.blocked) return json({ ...base, allowed: false, reason: "client-blocked", message: "הגישה שלך נחסמה" });
  if (acc?.until && new Date(acc.until) < now) return json({ ...base, allowed: false, reason: "expired", message: "תקופת השימוש הסתיימה. לחידוש יש לפנות למנהל" });
  if (app.access_mode === "restricted" && !acc) return json({ ...base, allowed: false, reason: "need-code", message: "כדי להשתמש באפליקציה יש להקליד קוד הפעלה" });
  return json({ ...base, allowed: true });
}

// ---------------- הורדת APK ----------------
async function download(appId: string, url: URL) {
  const { data: app } = await db.from("hub_apps").select("apk_url").eq("id", appId).maybeSingle();
  if (!app?.apk_url) return new Response("לא נמצא קובץ להורדה", { status: 404, headers: CORS });
  await db.from("hub_events").insert({ app_id: appId, device_id: clean(url.searchParams.get("d"), 80) || null, type: "download",
    meta: { via: clean(url.searchParams.get("via"), 40) || "link" } });
  return new Response(null, { status: 302, headers: { ...CORS, Location: app.apk_url } });
}

// ---------------- ניהול ----------------
async function checkAdmin(code: string) {
  const { data: a } = await db.from("hub_admin").select("*").eq("id", 1).single();
  if (a.locked_until && new Date(a.locked_until) > new Date()) return "locked";
  if ((await sha("hub:" + code)) === a.code_hash) {
    if (a.fails) await db.from("hub_admin").update({ fails: 0 }).eq("id", 1);
    return "ok";
  }
  const fails = (a.fails || 0) + 1;
  await db.from("hub_admin").update({ fails: fails >= 8 ? 0 : fails,
    locked_until: fails >= 8 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null }).eq("id", 1);
  return "bad";
}

async function stats(appIds: string[] | null, days = 30) {
  const since = new Date(Date.now() - days * 864e5).toISOString();
  let q = db.from("hub_events").select("app_id,type,at").gte("at", since).limit(50000);
  if (appIds) q = q.in("app_id", appIds);
  const { data } = await q;
  return data || [];
}

async function admin(body: any) {
  const ok = await checkAdmin(clean(body.code, 100));
  if (ok === "locked") return json({ error: "יותר מדי ניסיונות. נסה שוב בעוד רבע שעה" }, 429);
  if (ok !== "ok") return json({ error: "קוד שגוי" }, 401);
  const a = body.action, p = body.data || {};
  const must = (r: any) => { if (r.error) throw new Error(r.error.message); return r.data; };

  switch (a) {
    case "login": return json({ ok: true });

    case "overview": {
      const apps = must(await db.from("hub_apps").select("*").order("sort"));
      const devs = must(await db.from("hub_devices").select("app_id,installed,last_seen,blocked"));
      const ev = await stats(null, 30);
      const { data: dlAll } = await db.from("hub_events").select("app_id").eq("type", "download").limit(100000);
      const clients = must(await db.from("hub_clients").select("id"));
      return json({ apps, devs, events: ev, downloads: dlAll || [], clientCount: clients.length });
    }

    case "app": {
      const id = clean(p.id, 60);
      const [app, devices, codes, perms, access, clients, events, recent] = await Promise.all([
        db.from("hub_apps").select("*").eq("id", id).single(),
        db.from("hub_devices").select("*").eq("app_id", id).order("last_seen", { ascending: false }),
        db.from("hub_codes").select("*").eq("app_id", id).order("name"),
        db.from("hub_perm_defs").select("*").eq("app_id", id),
        db.from("hub_access").select("*").eq("app_id", id),
        db.from("hub_clients").select("*").order("name"),
        stats([id], 90),
        db.from("hub_events").select("*").eq("app_id", id).order("at", { ascending: false }).limit(60),
      ]);
      const { count: dlTotal } = await db.from("hub_events").select("id", { count: "exact", head: true }).eq("app_id", id).eq("type", "download");
      return json({ app: must(app), devices: must(devices), codes: must(codes), perms: must(perms), access: must(access),
        clients: must(clients), events, recent: must(recent), dlTotal: dlTotal || 0 });
    }

    case "app_save": {
      const f = ["name", "description", "site_url", "apk_url", "repo", "color", "status", "block_message", "access_mode", "notes", "sort"];
      const row: any = { id: clean(p.id, 60).trim().toLowerCase().replace(/[^a-z0-9-]/g, "-") };
      if (!row.id) throw new Error("חסר מזהה");
      f.forEach((k) => p[k] !== undefined && (row[k] = p[k]));
      const { data: ex } = await db.from("hub_apps").select("id").eq("id", row.id).maybeSingle();
      if (ex) return json(must(await db.from("hub_apps").update(row).eq("id", row.id).select().single()));
      if (!row.name) throw new Error("חסר שם");
      return json(must(await db.from("hub_apps").insert(row).select().single()));
    }
    case "app_delete": must(await db.from("hub_apps").delete().eq("id", clean(p.id, 60))); return json({ ok: true });

    case "device_save": {
      const row: any = {};
      ["label", "blocked", "perms", "client_id"].forEach((k) => p[k] !== undefined && (row[k] = p[k]));
      must(await db.from("hub_devices").update(row).eq("app_id", p.app_id).eq("device_id", p.device_id));
      return json({ ok: true });
    }
    case "device_delete": must(await db.from("hub_devices").delete().eq("app_id", p.app_id).eq("device_id", p.device_id)); return json({ ok: true });

    case "clients": {
      const clients = must(await db.from("hub_clients").select("*").order("name"));
      const access = must(await db.from("hub_access").select("*"));
      const apps = must(await db.from("hub_apps").select("id,name,color").order("sort"));
      const devs = must(await db.from("hub_devices").select("app_id,client_id,last_seen").not("client_id", "is", null));
      return json({ clients, access, apps, devs });
    }
    case "client_save": {
      const row: any = { name: clean(p.name, 120), phone: clean(p.phone, 40), email: clean(p.email, 120), note: clean(p.note, 1000) };
      if (p.id) row.id = p.id;
      if (!row.name) throw new Error("חסר שם");
      return json(must(await db.from("hub_clients").upsert(row).select().single()));
    }
    case "client_delete": must(await db.from("hub_clients").delete().eq("id", p.id)); return json({ ok: true });

    case "access_save": {
      const { data: cur } = await db.from("hub_access").select("pair_code").eq("app_id", p.app_id).eq("client_id", p.client_id).maybeSingle();
      const row: any = { app_id: p.app_id, client_id: p.client_id, updated_at: new Date().toISOString(),
        pair_code: p.new_code ? pairCode() : cur?.pair_code || pairCode() };
      ["until", "blocked", "perms", "note"].forEach((k) => p[k] !== undefined && (row[k] = p[k]));
      return json(must(await db.from("hub_access").upsert(row).select().single()));
    }
    case "access_delete":
      must(await db.from("hub_access").delete().eq("app_id", p.app_id).eq("client_id", p.client_id));
      await db.from("hub_devices").update({ client_id: null }).eq("app_id", p.app_id).eq("client_id", p.client_id);
      return json({ ok: true });

    case "code_save": {
      const row: any = { app_id: p.app_id, name: clean(p.name, 120), value: clean(p.value, 500), note: clean(p.note, 1000), updated_at: new Date().toISOString() };
      if (p.id) row.id = p.id;
      return json(must(await db.from("hub_codes").upsert(row).select().single()));
    }
    case "code_delete": must(await db.from("hub_codes").delete().eq("id", p.id)); return json({ ok: true });
    case "codes_all": {
      const codes = must(await db.from("hub_codes").select("*").order("app_id"));
      const apps = must(await db.from("hub_apps").select("id,name,color").order("sort"));
      const perms = must(await db.from("hub_perm_defs").select("*"));
      return json({ codes, apps, perms });
    }

    case "perm_save":
      must(await db.from("hub_perm_defs").upsert({ app_id: p.app_id, key: clean(p.key, 40).trim(), label: clean(p.label, 120), default_on: !!p.default_on }));
      return json({ ok: true });
    case "perm_delete": must(await db.from("hub_perm_defs").delete().eq("app_id", p.app_id).eq("key", p.key)); return json({ ok: true });

    case "set_admin_code": {
      const nc = clean(p.new_code, 100);
      if (nc.length < 6) throw new Error("הקוד החדש צריך לפחות 6 תווים");
      must(await db.from("hub_admin").update({ code_hash: await sha("hub:" + nc), fails: 0 }).eq("id", 1));
      return json({ ok: true });
    }
  }
  return json({ error: "פעולה לא מוכרת" }, 400);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^.*\/hub/, "");
  try {
    if (path.startsWith("/dl/")) return await download(decodeURIComponent(path.slice(4)), url);
    if (req.method !== "POST") return json({ ok: true, service: "apps-hub" });
    const body = await req.json().catch(() => ({}));
    if (path === "/ping") return await ping(body);
    if (path === "/admin") return await admin(body);
    return json({ error: "not found" }, 404);
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
