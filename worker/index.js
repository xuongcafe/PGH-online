import bcrypt from "bcryptjs";

const COOKIE = "runam_session";
const SESSION_TTL = 12 * 60 * 60 * 1000;
const encoder = new TextEncoder();

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extra,
    },
  });
}
function cookieValue(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const index = part.indexOf("=");
    if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return "";
}
function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function hmac(secret, value) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value))));
}
async function makeSessionCookie(id, env) {
  const signature = await hmac(env.SESSION_SECRET, id);
  return `${COOKIE}=${encodeURIComponent(id + "." + signature)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200`;
}
function clearSessionCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}
async function sessionId(request, env) {
  const value = cookieValue(request, COOKIE);
  const dot = value.indexOf(".");
  if (dot < 1 || !env.SESSION_SECRET) return null;
  const id = value.slice(0, dot);
  const supplied = value.slice(dot + 1);
  const expected = await hmac(env.SESSION_SECRET, id);
  if (supplied.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < supplied.length; i++) diff |= supplied.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0 ? id : null;
}
async function body(request) {
  try { return await request.json(); } catch { return {}; }
}
function safeUser(user) {
  return {
    username: user.username,
    displayName: user.display_name || user.username,
    email: user.email || "",
    role: user.role,
    active: Boolean(user.active),
    canAdmin: user.role === "admin",
  };
}
function validUsername(value) {
  return /^[a-z0-9._-]{3,32}$/.test(String(value || ""));
}
function validPassword(value) {
  return typeof value === "string" && value.length >= 12 && value.length <= 200;
}
async function audit(db, actor, action, entityType = "", entityId = "", before = null, after = null) {
  await db.prepare(
    "INSERT INTO runam_audit (actor,action,entity_type,entity_id,before_json,after_json) VALUES (?,?,?,?,?,?)"
  ).bind(actor, action, entityType, String(entityId), before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after)).run();
}
async function getUser(request, env) {
  const id = await sessionId(request, env);
  if (!id) return null;
  const row = await env.DB.prepare(
    "SELECT s.session_id,s.expires_at,u.username,u.display_name,u.email,u.role,u.active FROM runam_sessions s JOIN runam_users u ON json_extract(s.data,'$.username')=u.username WHERE s.session_id=?"
  ).bind(id).first();
  if (!row || Number(row.expires_at) <= Date.now() || !row.active) {
    if (row) await env.DB.prepare("DELETE FROM runam_sessions WHERE session_id=?").bind(id).run();
    return null;
  }
  return row;
}
async function createSession(db, user, env) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const id = base64url(bytes);
  const expires = Date.now() + SESSION_TTL;
  await db.prepare("INSERT INTO runam_sessions (session_id,expires_at,data) VALUES (?,?,?)")
    .bind(id, expires, JSON.stringify({ username: user.username })).run();
  return makeSessionCookie(id, env);
}
async function requireUser(request, env) {
  const user = await getUser(request, env);
  return user ? { user } : { response: json({ error: "Vui lòng đăng nhập để tiếp tục." }, 401) };
}
async function requireAdmin(request, env) {
  const auth = await requireUser(request, env);
  if (auth.response) return auth;
  return auth.user.role === "admin"
    ? auth
    : { response: json({ error: "Chỉ Admin được thực hiện thao tác này." }, 403) };
}
async function api(request, env, url) {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (path === "/api/health" && method === "GET") {
    const auth = await requireUser(request, env);
    if (auth.response) return auth.response;
    await env.DB.prepare("SELECT 1").first();
    return json({ status: "ok", service: "runam-online", database: "ready" });
  }

  if (path === "/api/setup/status" && method === "GET") {
    const row = await env.DB.prepare("SELECT COUNT(*) AS total FROM runam_users").first();
    return json({ setupRequired: Number(row?.total || 0) === 0, setupAvailable: Boolean(env.RUNAM_ADMIN_SETUP_KEY) });
  }

  if (path === "/api/setup/admin" && method === "POST") {
    if (!env.RUNAM_ADMIN_SETUP_KEY) return json({ error: "Chưa cấu hình khóa thiết lập Admin." }, 503);
    const data = await body(request);
    if (String(data.key || "") !== env.RUNAM_ADMIN_SETUP_KEY) return json({ error: "Khóa thiết lập không hợp lệ." }, 403);
    const username = String(data.username || "").trim().toLowerCase();
    if (!validUsername(username)) return json({ error: "Tên tài khoản cần 3–32 ký tự: chữ thường, số, dấu chấm, gạch dưới hoặc gạch ngang." }, 400);
    if (!validPassword(data.password)) return json({ error: "Mật khẩu cần từ 12 ký tự trở lên." }, 400);
    const existing = await env.DB.prepare("SELECT COUNT(*) AS total FROM runam_users").first();
    if (Number(existing?.total || 0)) return json({ error: "Admin đầu tiên đã được thiết lập. Hãy liên hệ Admin hiện tại." }, 409);
    const hash = await bcrypt.hash(data.password, 12);
    const result = await env.DB.prepare(
      "INSERT INTO runam_users (username,display_name,password_hash,email,role,active) SELECT ?, '', ?, ?, 'admin', 1 WHERE NOT EXISTS (SELECT 1 FROM runam_users)"
    ).bind(username, hash, String(data.email || "").slice(0, 254)).run();
    if (!result.meta?.changes) return json({ error: "Admin đầu tiên đã được thiết lập." }, 409);
    await env.DB.prepare("UPDATE runam_bootstrap_guard SET bootstrap_complete=1 WHERE guard_id=1").run();
    await audit(env.DB, username, "admin_bootstrapped", "user", username, null, { role: "admin" });
    return json({ success: true }, 201);
  }

  if (path === "/api/auth/login" && method === "POST") {
    const data = await body(request);
    const username = String(data.username || "").trim().toLowerCase();
    const user = await env.DB.prepare("SELECT username,password_hash,email,display_name,role,active FROM runam_users WHERE username=?").bind(username).first();
    if (!user || !user.active || !(await bcrypt.compare(String(data.password || ""), user.password_hash))) {
      return json({ error: "Tên đăng nhập hoặc mật khẩu chưa đúng." }, 401);
    }
    const cookie = await createSession(env.DB, user, env);
    return json({ user: safeUser(user) }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/auth/me" && method === "GET") {
    const auth = await requireUser(request, env);
    if (auth.response) return auth.response;
    return json({ user: { username: auth.user.username, displayName: auth.user.display_name || auth.user.username, role: auth.user.role } });
  }

  if (path === "/api/auth/logout" && method === "POST") {
    const id = await sessionId(request, env);
    if (id) await env.DB.prepare("DELETE FROM runam_sessions WHERE session_id=?").bind(id).run();
    return json({ success: true }, 200, { "set-cookie": clearSessionCookie() });
  }

  if (path === "/api/auth/password" && method === "POST") {
    const auth = await requireUser(request, env);
    if (auth.response) return auth.response;
    const data = await body(request);
    if (!validPassword(data.newPassword)) return json({ error: "Mật khẩu mới cần ít nhất 12 ký tự." }, 400);
    const row = await env.DB.prepare("SELECT password_hash FROM runam_users WHERE username=?").bind(auth.user.username).first();
    if (!row || !(await bcrypt.compare(String(data.currentPassword || ""), row.password_hash))) {
      return json({ error: "Mật khẩu hiện tại chưa đúng." }, 400);
    }
    const hash = await bcrypt.hash(data.newPassword, 12);
    await env.DB.prepare("UPDATE runam_users SET password_hash=?,updated_at=CURRENT_TIMESTAMP WHERE username=?").bind(hash, auth.user.username).run();
    await env.DB.prepare("DELETE FROM runam_sessions WHERE json_extract(data,'$.username')=?").bind(auth.user.username).run();
    await audit(env.DB, auth.user.username, "account_password_changed", "user", auth.user.username);
    return json({ success: true }, 200, { "set-cookie": clearSessionCookie() });
  }

  if (path === "/api/users" && method === "GET") {
    const auth = await requireAdmin(request, env);
    if (auth.response) return auth.response;
    const { results } = await env.DB.prepare("SELECT username,email,display_name,role,active,created_at FROM runam_users ORDER BY username").all();
    return json({ users: (results || []).map(safeUser).map((u, i) => ({ ...u, createdAt: results[i].created_at })) });
  }

  if (path === "/api/users" && method === "POST") {
    const auth = await requireAdmin(request, env);
    if (auth.response) return auth.response;
    const data = await body(request);
    const username = String(data.username || "").trim().toLowerCase();
    const displayName = String(data.displayName || "").trim();
    if (!displayName || displayName.length > 120) return json({ error: "Tên hiển thị là bắt buộc và không được quá 120 ký tự." }, 400);
    if (!validUsername(username)) return json({ error: "Tên tài khoản không hợp lệ." }, 400);
    if (!validPassword(data.password)) return json({ error: "Mật khẩu cần từ 12 ký tự trở lên." }, 400);
    const email = String(data.email || "").slice(0, 254);
    const role = data.role === "admin" ? "admin" : "staff";
    const hash = await bcrypt.hash(data.password, 12);
    try {
      await env.DB.prepare("INSERT INTO runam_users (username,display_name,password_hash,email,role,active) VALUES (?,?,?,?,?,1)")
        .bind(username, displayName, hash, email, role).run();
    } catch (error) {
      if (/unique|primary key/i.test(String(error.message))) return json({ error: "Tên tài khoản đã tồn tại." }, 409);
      throw error;
    }
    await audit(env.DB, auth.user.username, "user_created", "user", username, null, { username, displayName, email, role });
    return json({ success: true, user: safeUser({ username, display_name: displayName, email, role, active: 1 }) }, 201);
  }

  if (path.startsWith("/api/")) {
    return json({ error: "API này chưa được chuyển đổi sang Cloudflare Worker.", code: "API_NOT_MIGRATED" }, 501);
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") {
      return json({ ok: true, service: "runam-online-cloudflare", stage: "migration-preview", database: Boolean(env.DB) });
    }
    if (url.pathname.startsWith("/api/")) {
      if (!env.DB) return json({ error: "Thiếu binding D1: DB." }, 503);
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        if (request.headers.get("X-PGH-Request") !== "1") return json({ error: "Yêu cầu không hợp lệ." }, 403);
        const contentType = request.headers.get("content-type") || "";
        if (request.body && !contentType.includes("application/json")) return json({ error: "Content-Type không hợp lệ." }, 415);
      }
      if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
        if (!["/api/setup/status", "/api/setup/admin"].includes(url.pathname)) {
          return json({ error: "Chưa cấu hình SESSION_SECRET trên Cloudflare." }, 503);
        }
      }
      try {
        const result = await api(request, env, url);
        return result || json({ error: "Không tìm thấy API." }, 404);
      } catch (error) {
        console.error("RUNAM Worker error", error?.name || "Error");
        return json({ error: "Máy chủ gặp lỗi khi xử lý yêu cầu." }, 500);
      }
    }
    if (!env.ASSETS) return new Response("Static asset binding ASSETS is not configured.", { status: 500 });
    return env.ASSETS.fetch(request);
  },
};
