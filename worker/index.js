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

  if (path === "/api/catalog" && method === "GET") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const [customers, products] = await Promise.all([
      env.DB.prepare("SELECT payload FROM runam_customers ORDER BY code").all(),
      env.DB.prepare("SELECT payload FROM runam_products ORDER BY code").all(),
    ]);
    return json({ customers: (customers.results || []).map(r => JSON.parse(r.payload)), products: (products.results || []).map(r => JSON.parse(r.payload)) });
  }

  if (path === "/api/catalog/customers" && method === "GET") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const { results } = await env.DB.prepare("SELECT payload FROM runam_customers ORDER BY code").all();
    return json({ customers: (results || []).map(r => JSON.parse(r.payload)) });
  }

  if (path === "/api/catalog/products" && method === "GET") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const { results } = await env.DB.prepare("SELECT payload FROM runam_products ORDER BY code").all();
    return json({ products: (results || []).map(r => JSON.parse(r.payload)) });
  }

  if (path === "/api/catalog/customer-suggestions" && method === "GET") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const [customers, tickets] = await Promise.all([
      env.DB.prepare("SELECT code,payload FROM runam_customers").all(),
      env.DB.prepare("SELECT payload FROM runam_tickets").all(),
    ]);
    const counts = new Map();
    for (const row of tickets.results || []) {
      const ticket = JSON.parse(row.payload);
      const code = String(ticket?.customer?.maKhach || "").trim().toUpperCase();
      if (code) counts.set(code, (counts.get(code) || 0) + 1);
    }
    const suggestions = (customers.results || []).map(row => ({
      ...JSON.parse(row.payload), code: row.code, usageCount: counts.get(String(row.code).toUpperCase()) || 0,
    })).filter(row => row.usageCount > 0).sort((a,b) => b.usageCount-a.usageCount || a.code.localeCompare(b.code)).slice(0,9);
    return json({ customers: suggestions });
  }

  if (path === "/api/catalog/customers" && method === "POST") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const data = await body(request); const item = data.customer || {};
    const code = String(item.code || "").trim().toUpperCase();
    if (!code || !String(item.tenDaiLy || "").trim()) return json({ error: "Khách hàng cần có mã và tên." }, 400);
    const saved = { ...item, code };
    try {
      await env.DB.prepare("INSERT INTO runam_customers (code,payload) VALUES (?,?)").bind(code, JSON.stringify(saved)).run();
    } catch (error) {
      if (/unique|primary key/i.test(String(error.message))) return json({ error: "Mã khách hàng đã tồn tại." }, 409);
      throw error;
    }
    await audit(env.DB, auth.user.username, "customer_added", "customer", code, null, saved);
    return json({ customer: saved }, 201);
  }

  if (path === "/api/catalog/products" && method === "POST") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const data = await body(request); const item = data.product || {};
    const code = String(item.maKho || "").trim().toUpperCase();
    if (!code || !String(item.tenSP || "").trim()) return json({ error: "Sản phẩm cần có mã kho và tên." }, 400);
    const saved = { ...item, maKho: code };
    try {
      await env.DB.prepare("INSERT INTO runam_products (code,payload) VALUES (?,?)").bind(code, JSON.stringify(saved)).run();
    } catch (error) {
      if (/unique|primary key/i.test(String(error.message))) return json({ error: "Mã sản phẩm đã tồn tại." }, 409);
      throw error;
    }
    await audit(env.DB, auth.user.username, "product_added", "product", code, null, saved);
    return json({ product: saved }, 201);
  }

  const customerMatch = path.match(/^\/api\/catalog\/customers\/([^/]+)$/);
  const productMatch = path.match(/^\/api\/catalog\/products\/([^/]+)$/);
  if ((customerMatch || productMatch) && method === "PUT") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const isCustomer = Boolean(customerMatch);
    const code = decodeURIComponent((customerMatch || productMatch)[1]).toUpperCase();
    const table = isCustomer ? "runam_customers" : "runam_products";
    const key = isCustomer ? "customer" : "product";
    const column = isCustomer ? "code" : "code";
    const row = await env.DB.prepare(`SELECT payload FROM ${table} WHERE ${column}=?`).bind(code).first();
    if (!row) return json({ error: isCustomer ? "Không tìm thấy khách hàng." : "Không tìm thấy sản phẩm." }, 404);
    const before = JSON.parse(row.payload); const incoming = (await body(request))[key] || {};
    const saved = isCustomer ? { ...before, ...incoming, code } : { ...before, ...incoming, maKho: code };
    await env.DB.prepare(`UPDATE ${table} SET payload=?,updated_at=CURRENT_TIMESTAMP WHERE code=?`).bind(JSON.stringify(saved), code).run();
    await audit(env.DB, auth.user.username, isCustomer ? "customer_updated" : "product_updated", key, code, before, saved);
    return json({ [key]: saved });
  }

  if ((customerMatch || productMatch) && method === "DELETE") {
    const auth = await requireAdmin(request, env); if (auth.response) return auth.response;
    const isCustomer = Boolean(customerMatch);
    const code = decodeURIComponent((customerMatch || productMatch)[1]).toUpperCase();
    const table = isCustomer ? "runam_customers" : "runam_products";
    const row = await env.DB.prepare(`SELECT payload FROM ${table} WHERE code=?`).bind(code).first();
    await env.DB.prepare(`DELETE FROM ${table} WHERE code=?`).bind(code).run();
    if (row) await audit(env.DB, auth.user.username, isCustomer ? "customer_deleted" : "product_deleted", isCustomer ? "customer" : "product", code, JSON.parse(row.payload), null);
    return json({ success: true });
  }

  if (path === "/api/settings" && method === "GET") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const row = await env.DB.prepare("SELECT payload FROM runam_settings WHERE settings_id=1").first();
    return json({ settings: row ? JSON.parse(row.payload) : {} });
  }

  if (path === "/api/settings" && method === "PUT") {
    const auth = await requireAdmin(request, env); if (auth.response) return auth.response;
    const data = await body(request); const settings = data.settings || {};
    const row = await env.DB.prepare("SELECT payload FROM runam_settings WHERE settings_id=1").first();
    const before = row ? JSON.parse(row.payload) : null;
    await env.DB.prepare("INSERT INTO runam_settings (settings_id,payload,updated_at) VALUES (1,?,CURRENT_TIMESTAMP) ON CONFLICT(settings_id) DO UPDATE SET payload=excluded.payload,updated_at=CURRENT_TIMESTAMP").bind(JSON.stringify(settings)).run();
    await audit(env.DB, auth.user.username, "settings_updated", "settings", "global", before, settings);
    return json({ settings, changed: true });
  }

  if (path === "/api/login-copy" && method === "GET") {
    const row = await env.DB.prepare("SELECT payload FROM runam_settings WHERE settings_id=1").first();
    const settings = row ? JSON.parse(row.payload) : {};
    const keys = ["brandName","productName","subtitle","loginTitle","setupTitle","setupDescription","setupCodePlaceholder","usernamePlaceholder","passwordPlaceholder","setupPasswordPlaceholder","loginButton","setupButton","setupSubmitButton","workingButton","accountHint","loadingText"];
    const copy = Object.fromEntries(keys.filter(k => typeof settings.loginCopy?.[k] === "string").map(k => [k, settings.loginCopy[k].slice(0,200)]));
    return json({ copy });
  }

  if (path === "/api/login-copy" && method === "PUT") {
    const auth = await requireAdmin(request, env); if (auth.response) return auth.response;
    const data = await body(request); const row = await env.DB.prepare("SELECT payload FROM runam_settings WHERE settings_id=1").first();
    const before = row ? JSON.parse(row.payload) : {};
    const keys = ["brandName","productName","subtitle","loginTitle","setupTitle","setupDescription","setupCodePlaceholder","usernamePlaceholder","passwordPlaceholder","setupPasswordPlaceholder","loginButton","setupButton","setupSubmitButton","workingButton","accountHint","loadingText"];
    const copy = Object.fromEntries(keys.filter(k => typeof data.copy?.[k] === "string").map(k => [k, data.copy[k].slice(0,200)]));
    const settings = { ...before, loginCopy: copy };
    await env.DB.prepare("INSERT INTO runam_settings (settings_id,payload,updated_at) VALUES (1,?,CURRENT_TIMESTAMP) ON CONFLICT(settings_id) DO UPDATE SET payload=excluded.payload,updated_at=CURRENT_TIMESTAMP").bind(JSON.stringify(settings)).run();
    await audit(env.DB, auth.user.username, "login_copy_updated", "settings", "loginCopy", before.loginCopy || null, copy);
    return json({ copy });
  }

  const userPath = path.match(/^\/api\/users\/([^/]+)(?:\/(status|password))?$/);
  if (userPath && method === "PUT" && !userPath[2]) {
    const auth = await requireAdmin(request, env); if (auth.response) return auth.response;
    const username = decodeURIComponent(userPath[1]).toLowerCase();
    const data = await body(request); const displayName = String(data.displayName || "").trim();
    if (!displayName || displayName.length > 120) return json({ error: "Tên hiển thị là bắt buộc và không được quá 120 ký tự." }, 400);
    const before = await env.DB.prepare("SELECT username,display_name,email,role,active FROM runam_users WHERE username=?").bind(username).first();
    if (!before) return json({ error: "Không tìm thấy tài khoản." }, 404);
    await env.DB.prepare("UPDATE runam_users SET display_name=?,updated_at=CURRENT_TIMESTAMP WHERE username=?").bind(displayName, username).run();
    await audit(env.DB, auth.user.username, "user_display_name_updated", "user", username, { displayName: before.display_name || "" }, { displayName });
    return json({ success: true, user: safeUser({ ...before, display_name: displayName }) });
  }

  if (userPath && method === "PATCH" && userPath[2] === "status") {
    const auth = await requireAdmin(request, env); if (auth.response) return auth.response;
    const username = decodeURIComponent(userPath[1]).toLowerCase(); const data = await body(request);
    if (username === auth.user.username && data.active === false) return json({ error: "Không thể tự khóa tài khoản đang sử dụng." }, 400);
    const before = await env.DB.prepare("SELECT username,role,active FROM runam_users WHERE username=?").bind(username).first();
    if (!before) return json({ error: "Không tìm thấy tài khoản." }, 404);
    const active = Boolean(data.active);
    await env.DB.prepare("UPDATE runam_users SET active=?,updated_at=CURRENT_TIMESTAMP WHERE username=?").bind(active ? 1 : 0, username).run();
    if (!active) await env.DB.prepare("DELETE FROM runam_sessions WHERE json_extract(data,'$.username')=?").bind(username).run();
    await audit(env.DB, auth.user.username, "user_status_changed", "user", username, before, { ...before, active: active ? 1 : 0 });
    return json({ success: true });
  }

  if (userPath && method === "PUT" && userPath[2] === "password") {
    const auth = await requireAdmin(request, env); if (auth.response) return auth.response;
    const username = decodeURIComponent(userPath[1]).toLowerCase(); const data = await body(request);
    if (!validPassword(data.password)) return json({ error: "Mật khẩu cần từ 12 ký tự trở lên." }, 400);
    const row = await env.DB.prepare("SELECT username FROM runam_users WHERE username=?").bind(username).first();
    if (!row) return json({ error: "Không tìm thấy tài khoản." }, 404);
    const hash = await bcrypt.hash(data.password, 12);
    await env.DB.prepare("UPDATE runam_users SET password_hash=?,updated_at=CURRENT_TIMESTAMP WHERE username=?").bind(hash, username).run();
    await env.DB.prepare("DELETE FROM runam_sessions WHERE json_extract(data,'$.username')=?").bind(username).run();
    await audit(env.DB, auth.user.username, "account_password_reset", "user", username);
    return json({ success: true });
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
