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
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
}
async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(String(value))));
  return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
}
function renderPublicTicket(ticket, settings = {}) {
  const hidden = settings.hide && typeof settings.hide === "object" ? settings.hide : {};
  const company = { ...(settings.company || {}), ...(ticket.company || {}) };
  const customer = ticket.customer && typeof ticket.customer === "object" ? ticket.customer : {};
  const products = Array.isArray(ticket.products) ? ticket.products : [];
  const field = (key, title, value) => hidden[key] || value === undefined || value === null || value === "" ? "" : `<div class="field"><b>${escapeHtml(settings.labels?.[key] || title)}</b><span>${escapeHtml(value)}</span></div>`;
  const rows = products.map((p,i)=>`<tr><td>${i+1}</td><td>${escapeHtml(p?.maKho||"")}</td><td>${escapeHtml(p?.maFast||"")}</td><td>${escapeHtml(p?.tenSP||"")}</td><td>${escapeHtml(p?.quyCach||"")}</td><td>${escapeHtml(p?.ngaySX||"")}</td><td>${escapeHtml(p?.soGoi??"")}</td><td>${escapeHtml(p?.soKg??"")}</td></tr>`).join("");
  const companyName=company.name||company.tenCongTy||company.companyName||"RUNAM";
  const customerName=customer.tenDaiLy||customer.name||ticket.customerName||"";
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${escapeHtml(ticket.soPhieu||"Phiếu giao hàng")}</title><style>*{box-sizing:border-box}body{margin:0;padding:20px;background:#f4f5f7;color:#222;font:14px Arial,sans-serif}.sheet{max-width:1000px;margin:auto;background:#fff;padding:28px;border:1px solid #ddd}.head{text-align:center;border-bottom:2px solid #444;padding-bottom:14px;margin-bottom:16px}.head h1{margin:0 0 6px;font-size:22px}.fields{display:grid;grid-template-columns:1fr 1fr;gap:8px 20px;margin:14px 0}.field{display:flex;gap:8px}.field b{min-width:120px}table{width:100%;border-collapse:collapse;margin-top:16px;font-size:12px}th,td{border:1px solid #888;padding:7px 5px;text-align:left}th{background:#eee}.muted{color:#666;font-size:12px;margin-top:20px}@media(max-width:650px){body{padding:0}.sheet{padding:12px;border:0}.fields{grid-template-columns:1fr}table{font-size:10px}th,td{padding:4px 2px}}@media print{body{padding:0;background:#fff}.sheet{border:0;max-width:none;padding:0}}</style></head><body><main class="sheet"><header class="head"><h1>${escapeHtml(companyName)}</h1><h2>${escapeHtml(settings.labels?.mainTitle||"PHIẾU GIAO HÀNG")}</h2></header><section class="fields">${field("soPhieu","Số phiếu",ticket.soPhieu)}${field("soPhieuXuat","Số phiếu xuất",ticket.soPhieuXuat)}${field("soPO","Số PO",ticket.soPO)}${field("ngayGiao","Ngày giao",ticket.ngayGiao)}${field("customer","Khách hàng",customerName)}${field("address","Địa chỉ",customer.diaChi||customer.address)}${field("phone","Điện thoại",customer.dienThoai||customer.phone)}</section><table><thead><tr><th>STT</th><th>Mã kho</th><th>Mã Fast</th><th>Tên sản phẩm</th><th>Quy cách</th><th>Ngày SX</th><th>Số gói</th><th>Kg</th></tr></thead><tbody>${rows||'<tr><td colspan="8">Không có sản phẩm</td></tr>'}</tbody></table><p class="muted">Phiếu được chia sẻ ở chế độ chỉ xem.</p></main></body></html>`;
}

async function api(request, env, url) {
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const publicShare = path.match(/^\/api\/share\/([A-Za-z0-9_-]{43})$/);
  if (publicShare && method === "GET") {
    const tokenHash = await sha256Hex(decodeURIComponent(publicShare[1]));
    const row = await env.DB.prepare("SELECT t.owner_username,t.ticket_no,t.payload FROM runam_ticket_shares s JOIN runam_tickets t ON t.owner_username=s.owner_username AND t.ticket_id=s.ticket_id WHERE s.token_hash=? AND s.revoked_at IS NULL LIMIT 1").bind(tokenHash).first();
    const headers = {"content-type":"text/html; charset=utf-8","cache-control":"no-store, private, max-age=0","x-robots-tag":"noindex, nofollow, noarchive","referrer-policy":"no-referrer","x-content-type-options":"nosniff"};
    if (!row) return new Response('<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phiếu không khả dụng</title><body style="font:16px system-ui;text-align:center;padding:48px"><h2>Liên kết không khả dụng</h2><p>Phiếu không tồn tại hoặc liên kết đã được Admin thu hồi.</p></body></html>',{status:404,headers});
    const ticket=JSON.parse(row.payload); delete ticket.ownerUsername; delete ticket.id; ticket.soPhieu ||= row.ticket_no;
    if(!ticket.creatorUnknown) ticket.creatorName ||= ticket.creatorUsername || row.owner_username;
    const settingsRow=await env.DB.prepare("SELECT payload FROM runam_settings WHERE settings_id=1").first();
    const settings=settingsRow?JSON.parse(settingsRow.payload):{};
    return new Response(renderPublicTicket(ticket,settings),{status:200,headers});
  }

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

  if (path === "/api/users/migrate-local" && method === "POST") {
    const auth = await requireAdmin(request, env);
    if (auth.response) return auth.response;
    const data = await body(request);
    const legacyUsers = Array.isArray(data.users) ? data.users : [];
    if (legacyUsers.length > 500) return json({ error: "Mỗi lần chỉ nhập tối đa 500 tài khoản cũ." }, 413);
    let imported = 0;
    let skipped = 0;
    for (const item of legacyUsers) {
      const username = String(item?.username || "").trim().toLowerCase();
      if (!validUsername(username) || username === "admin") { skipped++; continue; }
      const displayName = String(item?.displayName || item?.name || username).trim().slice(0, 120) || username;
      const email = String(item?.email || "").trim().slice(0, 254);
      // The legacy browser export contains account metadata, not password hashes.
      // Create imported accounts disabled with an unshared random password;
      // an Admin must explicitly set a new password before enabling each account.
      const randomBytes = crypto.getRandomValues(new Uint8Array(32));
      const temporaryPassword = base64url(randomBytes) + "aA1!";
      const passwordHash = await bcrypt.hash(temporaryPassword, 12);
      const result = await env.DB.prepare(
        "INSERT OR IGNORE INTO runam_users (username,display_name,password_hash,email,role,active) VALUES (?,?,?,?, 'staff', 0)"
      ).bind(username, displayName, passwordHash, email).run();
      if (Number(result.meta?.changes || 0) > 0) {
        imported++;
        await audit(env.DB, auth.user.username, "legacy_user_imported_disabled", "user", username, null, { username, displayName, email, active: false, requiresPasswordReset: true });
      } else {
        skipped++;
      }
    }
    return json({ success: true, imported, skipped, requiresPasswordReset: true });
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
      auth.user.role === "admin"
        ? env.DB.prepare("SELECT payload FROM runam_tickets").all()
        : env.DB.prepare("SELECT payload FROM runam_tickets WHERE owner_username=?").bind(auth.user.username).all(),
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

  const dateOnly = (value) => {
    const raw = String(value || "").trim();
    let match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
    if (match) {
      const d = new Date(match[1] + "T00:00:00Z");
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0,10) === match[1] ? match[1] : new Date().toISOString().slice(0,10);
    }
    match = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
    if (match) {
      const candidate = match[3] + "-" + match[2].padStart(2,"0") + "-" + match[1].padStart(2,"0");
      const d = new Date(candidate + "T00:00:00Z");
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0,10) === candidate ? candidate : new Date().toISOString().slice(0,10);
    }
    const d = new Date(raw);
    return !Number.isNaN(d.getTime()) ? d.toISOString().slice(0,10) : new Date().toISOString().slice(0,10);
  };
  const monthOf = value => dateOnly(value).slice(0,7);
  const periodOf = value => { const d = dateOnly(value); return d.slice(2,4) + d.slice(5,7); };
  const safeLimit = (value, fallback=60, max=200) => Math.max(1, Math.min(max, Number.parseInt(value,10) || fallback));
  const ticketOut = row => {
    const payload = JSON.parse(row.payload || "{}");
    return { ...payload, id: row.ticket_id, soPhieu: row.ticket_no, ownerUsername: row.owner_username, createdAt: payload.createdAt || row.created_at };
  };
  const parseCursor = value => {
    try { return JSON.parse(atob(String(value).replace(/-/g,"+").replace(/_/g,"/"))); } catch { return null; }
  };
  const makeCursor = value => btoa(JSON.stringify(value)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
  const normalizeSearch = value => String(value || "").slice(0,100).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/đ/g,"d");
  const normalizeTicket = (value, owner, user) => ({
    ...value,
    creatorUsername: String(value.creatorUsername || value.ownerUsername || owner),
    creatorName: String(value.creatorName || value.creatorDisplayName || value.creatorUsername || value.ownerUsername || owner),
    ownerUsername: owner,
  });

  if (path === "/api/history/next-number" && ["GET","POST"].includes(method)) {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const data = method === "POST" ? await body(request) : {};
    const date = dateOnly(url.searchParams.get("date") || data.date);
    const period = periodOf(date);
    const [all, sequence] = await Promise.all([
      env.DB.prepare("SELECT ticket_no FROM runam_tickets WHERE ticket_no LIKE ?").bind("PGH-"+period+"-%").all(),
      env.DB.prepare("SELECT next_value FROM runam_sequences WHERE period=?").bind(period).first(),
    ]);
    const maxStored = Math.max(0,...(all.results||[]).map(r => Number(String(r.ticket_no).split("-").pop()) || 0));
    const next = Math.max(maxStored+1, Number(sequence?.next_value||1));
    const ticketNo = "PGH-"+period+"-"+String(next).padStart(4,"0");
    return json({ soPhieu: ticketNo, ticketNo });
  }

  if (path === "/api/history/sequence-state" && method === "PUT") {
    const auth = await requireAdmin(request, env); if (auth.response) return auth.response;
    const source = (await body(request)).sequenceNextValues;
    if (!source || typeof source !== "object" || Array.isArray(source)) return json({ error: "Trạng thái bộ đếm trong backup không hợp lệ." },400);
    const entries = Object.entries(source);
    if (entries.length > 1000) return json({ error: "Backup có quá nhiều bộ đếm số phiếu." },413);
    const stmts = [];
    for (const [period, raw] of entries) {
      const value = Number(raw);
      if (!/^\d{2}(?:0[1-9]|1[0-2])$/.test(period) || !Number.isSafeInteger(value) || value < 1 || value > 1000000000) return json({ error: "Bộ đếm số phiếu trong backup không hợp lệ." },400);
      stmts.push(env.DB.prepare("INSERT INTO runam_sequences(period,next_value) VALUES(?,?) ON CONFLICT(period) DO UPDATE SET next_value=MAX(next_value,excluded.next_value)").bind(period,value));
    }
    if (stmts.length) await env.DB.batch(stmts);
    await audit(env.DB,auth.user.username,"backup_sequence_state_imported","ticket_sequences","backup",null,{periods:stmts.length});
    return json({ updated: stmts.length });
  }

  if (path === "/api/history" && method === "GET") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const limit = safeLimit(url.searchParams.get("limit"),60,100);
    const clauses=[]; const binds=[];
    // Staff must only see their own tickets in every history view and count.
    if (auth.user.role !== "admin") { clauses.push("owner_username=?"); binds.push(auth.user.username); }
    const month = url.searchParams.get("month");
    if (month && /^\d{4}-\d{2}$/.test(month)) { clauses.push("delivery_month=?"); binds.push(month); }
    const q = normalizeSearch(url.searchParams.get("q"));
    if (q) { clauses.push("(lower(ticket_no) LIKE ? OR lower(replace(replace(payload,'đ','d'),'Đ','d')) LIKE ?)"); binds.push("%"+q+"%","%"+q+"%"); }
    const base = clauses.length ? " WHERE "+clauses.join(" AND ") : "";
    const cursor = parseCursor(url.searchParams.get("cursor"));
    const pageClauses=[...clauses]; const pageBinds=[...binds];
    if (cursor?.createdAt && cursor?.id) { pageClauses.push("(created_at < ? OR (created_at = ? AND ticket_id < ?))"); pageBinds.push(cursor.createdAt,cursor.createdAt,String(cursor.id)); }
    const pageWhere=pageClauses.length ? " WHERE "+pageClauses.join(" AND ") : "";
    const [rows,count,months] = await Promise.all([
      env.DB.prepare("SELECT owner_username,ticket_id,ticket_no,payload,created_at FROM runam_tickets"+pageWhere+" ORDER BY created_at DESC,ticket_id DESC LIMIT ?").bind(...pageBinds,limit+1).all(),
      env.DB.prepare("SELECT COUNT(*) AS total FROM runam_tickets"+base).bind(...binds).first(),
      auth.user.role === "admin"
        ? env.DB.prepare("SELECT DISTINCT delivery_month AS month FROM runam_tickets ORDER BY month DESC").all()
        : env.DB.prepare("SELECT DISTINCT delivery_month AS month FROM runam_tickets WHERE owner_username=? ORDER BY month DESC").bind(auth.user.username).all()
    ]);
    const all=rows.results||[]; const visible=all.slice(0,limit); const last=visible.at(-1);
    return json({ tickets:visible.map(ticketOut),total:Number(count?.total||0),hasMore:all.length>limit,nextCursor:all.length>limit&&last?makeCursor({createdAt:last.created_at,id:last.ticket_id}):null,months:(months.results||[]).map(r=>r.month) });
  }

  if (["/api/history/all","/api/history/export"].includes(path) && method === "GET") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const query = auth.user.role === "admin"
      ? "SELECT owner_username,ticket_id,ticket_no,payload,created_at FROM runam_tickets ORDER BY created_at DESC,ticket_id DESC"
      : "SELECT owner_username,ticket_id,ticket_no,payload,created_at FROM runam_tickets WHERE owner_username=? ORDER BY created_at DESC,ticket_id DESC";
    const result = auth.user.role === "admin"
      ? await env.DB.prepare(query).all()
      : await env.DB.prepare(query).bind(auth.user.username).all();
    const tickets=(result.results||[]).map(ticketOut);
    if (path.endsWith("/export")) return json({version:2,exportedAt:new Date().toISOString(),tickets},200,{"content-disposition":"attachment; filename=lich_su_"+new Date().toISOString().slice(0,10)+".json"});
    return json({tickets});
  }

  if (path === "/api/history" && method === "POST") {
    const auth = await requireUser(request, env); if (auth.response) return auth.response;
    const ticket=(await body(request)).ticket || {};
    if (ticket.id === undefined || ticket.id === null || !String(ticket.id).trim()) return json({error:"Phiếu không hợp lệ."},400);
    const owner=auth.user.username; const id=String(ticket.id); const date=dateOnly(ticket.ngayGiao); const period=periodOf(date);
    const existing=await env.DB.prepare("SELECT owner_username,ticket_id,ticket_no,payload,created_at FROM runam_tickets WHERE owner_username=? AND ticket_id=?").bind(owner,id).first();
    if (existing) return json({ticket:ticketOut(existing),duplicate:true});
    const maximum=await env.DB.prepare("SELECT ticket_no FROM runam_tickets WHERE ticket_no LIKE ?").bind("PGH-"+period+"-%").all();
    const maxStored=Math.max(0,...(maximum.results||[]).map(r=>Number(String(r.ticket_no).split("-").pop())||0));
    // Atomically reserve a sequence number. D1 serializes this UPSERT, so concurrent devices
    // cannot receive the same number even when they create tickets at the same time.
    const reservation=await env.DB.prepare(
      "INSERT INTO runam_sequences(period,next_value) VALUES(?,?) ON CONFLICT(period) DO UPDATE SET next_value=MAX(runam_sequences.next_value,excluded.next_value-1)+1 RETURNING next_value-1 AS allocated"
    ).bind(period,maxStored+2).first();
    const suffix=Number(reservation?.allocated||0);
    if(!Number.isSafeInteger(suffix)||suffix<1) return json({error:"Không cấp được số phiếu. Vui lòng thử lại."},503);
    const ticketNo="PGH-"+period+"-"+String(suffix).padStart(4,"0");
    const saved={...ticket,creatorUsername:owner,creatorName:auth.user.role==="admin"?"Admin":String(auth.user.display_name||owner).trim()||owner,soPhieu:ticketNo,ownerUsername:owner};
    try {
      await env.DB.prepare("INSERT INTO runam_tickets(owner_username,ticket_id,ticket_no,delivery_date,delivery_month,payload) VALUES(?,?,?,?,?,?)").bind(owner,id,ticketNo,date,date.slice(0,7),JSON.stringify(saved)).run();
    } catch (error) {
      const duplicate=await env.DB.prepare("SELECT owner_username,ticket_id,ticket_no,payload,created_at FROM runam_tickets WHERE owner_username=? AND ticket_id=?").bind(owner,id).first();
      if (duplicate) return json({ticket:ticketOut(duplicate),duplicate:true});
      return json({error:"Không thể lưu phiếu do số phiếu vừa thay đổi. Vui lòng thử lại."},409);
    }
    await audit(env.DB,owner,"ticket_created","ticket",id,null,saved);
    return json({ticket:saved},201);
  }

  const ownerIdMatch=path.match(/^\/api\/history\/([^/]+)\/([^/]+)$/);
  const idMatch=path.match(/^\/api\/history\/([^/]+)$/);
  if (ownerIdMatch && method === "PUT") {
    const auth=await requireUser(request,env); if(auth.response) return auth.response;
    const owner=decodeURIComponent(ownerIdMatch[1]); const id=decodeURIComponent(ownerIdMatch[2]);
    if(auth.user.role!=="admin" && owner!==auth.user.username) return json({error:"Bạn không có quyền sửa phiếu này."},403);
    const row=await env.DB.prepare("SELECT ticket_no,payload FROM runam_tickets WHERE owner_username=? AND ticket_id=?").bind(owner,id).first();
    if(!row) return json({error:"Không tìm thấy phiếu."},404);
    const before=JSON.parse(row.payload); const incoming=(await body(request)).ticket||{};
    const ticket={...before,...incoming,creatorUsername:String(before.creatorUsername||before.ownerUsername||owner),creatorName:String(before.creatorName||before.creatorDisplayName||before.creatorUsername||before.ownerUsername||owner),id,ownerUsername:owner,updatedAt:new Date().toISOString()};
    try { await env.DB.prepare("UPDATE runam_tickets SET ticket_no=?,delivery_date=?,delivery_month=?,payload=?,updated_at=CURRENT_TIMESTAMP WHERE owner_username=? AND ticket_id=?").bind(String(ticket.soPhieu||row.ticket_no),dateOnly(ticket.ngayGiao),monthOf(ticket.ngayGiao),JSON.stringify(ticket),owner,id).run(); }
    catch { return json({error:"Số phiếu đã được dùng cho phiếu khác."},409); }
    await audit(env.DB,auth.user.username,"ticket_updated","ticket",id,before,ticket);
    return json({ticket});
  }

  if (ownerIdMatch && ownerIdMatch[1] !== "month" && method === "DELETE") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const owner=decodeURIComponent(ownerIdMatch[1]); const id=decodeURIComponent(ownerIdMatch[2]);
    const row=await env.DB.prepare("SELECT payload FROM runam_tickets WHERE owner_username=? AND ticket_id=?").bind(owner,id).first();
    if(!row) return json({error:"Không tìm thấy phiếu."},404);
    await env.DB.prepare("DELETE FROM runam_tickets WHERE owner_username=? AND ticket_id=?").bind(owner,id).run();
    await audit(env.DB,auth.user.username,"ticket_deleted","ticket",id,JSON.parse(row.payload),null);
    return json({success:true});
  }

  if (path === "/api/history/import-local" && method === "POST") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const tickets=(await body(request)).tickets;
    let imported=0,rejected=0; const stmts=[]; const importedMaxByPeriod=new Map();
    for(const item of Array.isArray(tickets)?tickets:[]) {
      if(!item?.id||!item?.soPhieu){rejected++;continue;}
      const owner=auth.user.username; const provided=Boolean(item.creatorName||item.creatorUsername||item.creatorDisplayName);
      const saved={...item,...(!provided?{creatorUnknown:true}:{}),ownerUsername:owner};
      const numberMatch=String(item.soPhieu).match(/^PGH-(\d{4})-(\d{4,})$/i);
      if(numberMatch) {
        const period=numberMatch[1];
        importedMaxByPeriod.set(period,Math.max(importedMaxByPeriod.get(period)||0,Number(numberMatch[2])||0));
      }
      stmts.push(env.DB.prepare("INSERT OR IGNORE INTO runam_tickets(owner_username,ticket_id,ticket_no,delivery_date,delivery_month,payload) VALUES(?,?,?,?,?,?)").bind(owner,String(item.id),String(item.soPhieu),dateOnly(item.ngayGiao),monthOf(item.ngayGiao),JSON.stringify(saved)));
    }
    for(let i=0;i<stmts.length;i+=50){const res=await env.DB.batch(stmts.slice(i,i+50)); for(const r of res) imported+=Number(r.meta?.changes||0);}
    // Even skipped duplicates may represent numbers already used in the source backup.
    // Advance each period's counter so the next new ticket never reuses an imported number.
    const sequenceStatements=[...importedMaxByPeriod].map(([period,maxValue])=>
      env.DB.prepare("INSERT INTO runam_sequences(period,next_value) VALUES(?,?) ON CONFLICT(period) DO UPDATE SET next_value=MAX(runam_sequences.next_value,excluded.next_value)").bind(period,maxValue+1)
    );
    for(let i=0;i<sequenceStatements.length;i+=50) await env.DB.batch(sequenceStatements.slice(i,i+50));
    rejected += stmts.length-imported;
    if(imported) await audit(env.DB,auth.user.username,"tickets_imported","ticket_collection","import",{count:stmts.length},{count:imported,sequencePeriods:sequenceStatements.length});
    return json({imported,rejected,sequencePeriods:sequenceStatements.length});
  }

  if (path === "/api/history/month" && method === "DELETE") {
    const month=url.searchParams.get("month")||""; const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    if(!/^\d{4}-\d{2}$/.test(month)) return json({error:"Tháng không hợp lệ."},400);
    const res=await env.DB.prepare("DELETE FROM runam_tickets WHERE delivery_month=?").bind(month).run();
    if(res.meta?.changes) await audit(env.DB,auth.user.username,"tickets_bulk_deleted","ticket_month",month,{count:res.meta.changes},{count:0});
    return json({success:true,deleted:Number(res.meta?.changes||0)});
  }

  if (path === "/api/history" && method === "DELETE" || path === "/api/history/all" && method === "DELETE") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const row=await env.DB.prepare("SELECT COUNT(*) AS total FROM runam_tickets").first();
    await env.DB.prepare("DELETE FROM runam_tickets").run();
    if(Number(row?.total||0)) await audit(env.DB,auth.user.username,"tickets_bulk_deleted","ticket_collection","all",{count:Number(row.total)},{count:0});
    return json({success:true,deleted:Number(row?.total||0)});
  }

  if (idMatch && method === "PUT") {
    const auth=await requireUser(request,env); if(auth.response) return auth.response;
    const id=decodeURIComponent(idMatch[1]); const {results=[]}=await env.DB.prepare("SELECT owner_username,ticket_no,payload FROM runam_tickets WHERE ticket_id=? LIMIT 2").bind(id).all();
    if(!results.length) return json({error:"Không tìm thấy phiếu."},404);
    if(results.length>1) return json({error:"Mã phiếu không duy nhất; hãy dùng đường dẫn có tên tài khoản."},409);
    const row=results[0]; if(auth.user.role!=="admin" && row.owner_username!==auth.user.username) return json({error:"Bạn không có quyền sửa phiếu này."},403);
    const before=JSON.parse(row.payload); const incoming=(await body(request)).ticket||{};
    const ticket={...before,...incoming,creatorUsername:String(before.creatorUsername||before.ownerUsername||row.owner_username),creatorName:String(before.creatorName||before.creatorDisplayName||before.creatorUsername||before.ownerUsername||row.owner_username),id,ownerUsername:row.owner_username,updatedAt:new Date().toISOString()};
    try { await env.DB.prepare("UPDATE runam_tickets SET ticket_no=?,delivery_date=?,delivery_month=?,payload=?,updated_at=CURRENT_TIMESTAMP WHERE owner_username=? AND ticket_id=?").bind(String(ticket.soPhieu||row.ticket_no),dateOnly(ticket.ngayGiao),monthOf(ticket.ngayGiao),JSON.stringify(ticket),row.owner_username,id).run(); }
    catch { return json({error:"Số phiếu đã được dùng cho phiếu khác."},409); }
    await audit(env.DB,auth.user.username,"ticket_updated","ticket",id,before,ticket);
    return json({ticket});
  }

  if (idMatch && method === "DELETE") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const id=decodeURIComponent(idMatch[1]); const {results=[]}=await env.DB.prepare("SELECT owner_username,payload FROM runam_tickets WHERE ticket_id=? LIMIT 2").bind(id).all();
    if(!results.length) return json({error:"Không tìm thấy phiếu."},404);
    if(results.length>1) return json({error:"Mã phiếu không duy nhất; hãy dùng đường dẫn có tên tài khoản."},409);
    await env.DB.prepare("DELETE FROM runam_tickets WHERE owner_username=? AND ticket_id=?").bind(results[0].owner_username,id).run();
    await audit(env.DB,auth.user.username,"ticket_deleted","ticket",id,JSON.parse(results[0].payload),null);
    return json({success:true});
  }

  if (path === "/api/catalog/import-local" && method === "POST") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const data=await body(request); let importedCustomers=0,importedProducts=0,rejected=0;
    const statements=[];
    for(const item of Array.isArray(data.customers)?data.customers:[]) {
      const code=String(item?.code||"").trim().toUpperCase();
      if(!code||!String(item?.tenDaiLy||"").trim()){rejected++;continue;}
      statements.push({kind:"customer",stmt:env.DB.prepare("INSERT OR IGNORE INTO runam_customers(code,payload) VALUES(?,?)").bind(code,JSON.stringify({...item,code}))});
    }
    for(const item of Array.isArray(data.products)?data.products:[]) {
      const code=String(item?.maKho||"").trim().toUpperCase();
      if(!code||!String(item?.tenSP||"").trim()){rejected++;continue;}
      statements.push({kind:"product",item,code,stmt:env.DB.prepare("INSERT OR IGNORE INTO runam_products(code,payload) VALUES(?,?)").bind(code,JSON.stringify({...item,maKho:code}))});
    }
    for(let i=0;i<statements.length;i+=50) {
      const batch=statements.slice(i,i+50); const results=await env.DB.batch(batch.map(x=>x.stmt));
      for(let j=0;j<batch.length;j++) {
        const item=batch[j],changed=Number(results[j]?.meta?.changes||0);
        if(item.kind==="customer") importedCustomers+=changed;
        else if(changed) importedProducts++;
        else if(String(item.item?.maFast||"").trim()) {
          const row=await env.DB.prepare("SELECT payload FROM runam_products WHERE code=?").bind(item.code).first();
          if(row) {
            const saved=JSON.parse(row.payload);
            if(!String(saved.maFast||"").trim()) {
              const merged={...saved,maFast:String(item.item.maFast).trim(),maKho:item.code};
              await env.DB.prepare("UPDATE runam_products SET payload=?,updated_at=CURRENT_TIMESTAMP WHERE code=?").bind(JSON.stringify(merged),item.code).run();
              importedProducts++;
            }
          }
        }
      }
    }
    return json({importedCustomers,importedProducts,rejected});
  }

  const monthDelete=path.match(/^\/api\/history\/month\/([0-9]{4}-[0-9]{2})$/);
  if(monthDelete && method==="DELETE") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const month=monthDelete[1];
    const result=await env.DB.prepare("DELETE FROM runam_tickets WHERE delivery_month=?").bind(month).run();
    if(result.meta?.changes) await audit(env.DB,auth.user.username,"tickets_bulk_deleted","ticket_month",month,{count:result.meta.changes},{count:0});
    return json({success:true,deleted:Number(result.meta?.changes||0)});
  }

  const shareMatch=path.match(/^\/api\/history\/([^/]+)\/([^/]+)\/share$/);
  if(shareMatch && method==="GET") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const owner=decodeURIComponent(shareMatch[1]),id=decodeURIComponent(shareMatch[2]);
    const ticket=await env.DB.prepare("SELECT 1 FROM runam_tickets WHERE owner_username=? AND ticket_id=?").bind(owner,id).first();
    if(!ticket) return json({error:"Không tìm thấy phiếu."},404);
    const row=await env.DB.prepare("SELECT COUNT(*) AS total FROM runam_ticket_shares WHERE owner_username=? AND ticket_id=? AND revoked_at IS NULL").bind(owner,id).first();
    return json({active:Number(row?.total||0)>0});
  }
  if(shareMatch && method==="POST") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    return json({error:"Không tạo link QR mới. Phiếu in dùng mã QR dữ liệu RUNAM1; các link token cũ vẫn truy cập được."},410);
  }
  if(shareMatch && method==="DELETE") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const owner=decodeURIComponent(shareMatch[1]),id=decodeURIComponent(shareMatch[2]);
    const ticket=await env.DB.prepare("SELECT 1 FROM runam_tickets WHERE owner_username=? AND ticket_id=?").bind(owner,id).first();
    if(!ticket) return json({error:"Không tìm thấy phiếu."},404);
    const result=await env.DB.prepare("UPDATE runam_ticket_shares SET revoked_at=CURRENT_TIMESTAMP WHERE owner_username=? AND ticket_id=? AND revoked_at IS NULL").bind(owner,id).run();
    if(result.meta?.changes) await audit(env.DB,auth.user.username,"ticket_share_revoked","ticket_share",id,{owner,active:true},{owner,active:false});
    return json({revoked:Number(result.meta?.changes||0)>0});
  }

  if(path==="/api/audit" && method==="GET") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const limit=safeLimit(url.searchParams.get("limit"),100,200);
    const beforeId=Number(url.searchParams.get("beforeId"))||Number.MAX_SAFE_INTEGER;
    const {results=[]}=await env.DB.prepare("SELECT id,actor,action,entity_type,entity_id,before_json,after_json,created_at FROM runam_audit WHERE id < ? ORDER BY id DESC LIMIT ?").bind(beforeId,limit+1).all();
    const visible=results.slice(0,limit);
    return json({events:visible.map(r=>({id:String(r.id),actor:r.actor,action:r.action,entityType:r.entity_type,entityId:r.entity_id,before:r.before_json?JSON.parse(r.before_json):null,after:r.after_json?JSON.parse(r.after_json):null,createdAt:r.created_at})),hasMore:results.length>limit,nextBeforeId:results.length>limit?String(visible.at(-1).id):null});
  }

  if(path==="/api/backup/export" && method==="GET") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    const [customers,products,tickets,settings,sequences]=await Promise.all([
      env.DB.prepare("SELECT payload FROM runam_customers ORDER BY code").all(),
      env.DB.prepare("SELECT payload FROM runam_products ORDER BY code").all(),
      env.DB.prepare("SELECT owner_username,ticket_id,ticket_no,payload,created_at FROM runam_tickets ORDER BY created_at DESC,ticket_id DESC").all(),
      env.DB.prepare("SELECT payload FROM runam_settings WHERE settings_id=1").first(),
      env.DB.prepare("SELECT period,next_value FROM runam_sequences").all()
    ]);
    const history=(tickets.results||[]).map(ticketOut);
    const sequenceNextValues={}; const usedTicketNumbers={};
    for(const row of sequences.results||[]) sequenceNextValues[String(row.period)]=Math.max(1,Number(row.next_value)||1);
    for(const ticket of history) {
      const match=String(ticket.soPhieu||"").match(/^PGH-(\d{4})-(\d{4,})$/i);
      if(match) {
        (usedTicketNumbers[match[1]] ||= []).push(Number(match[2]));
        sequenceNextValues[match[1]]=Math.max(sequenceNextValues[match[1]]||1,Number(match[2])+1);
      }
    }
    const setting=settings?JSON.parse(settings.payload):{};
    const data={customers:(customers.results||[]).map(r=>JSON.parse(r.payload)),catalog:(products.results||[]).map(r=>JSON.parse(r.payload)),history,language:setting.language||"vi",labels:setting.labels||{},theme:setting.theme||{},titleSizes:setting.titleSizes||{},hide:setting.hide||{},company:setting.company||{},loginCopy:setting.loginCopy||{},seq:Number(setting.seq||0),usedTicketNumbers,sequenceNextValues};
    return json({format:"runam-local-backup",version:5,exportedAt:new Date().toISOString(),exportedBy:auth.user.username,source:"server",data},200,{"content-disposition":"attachment; filename=backup_runam_"+new Date().toISOString().slice(0,10)+".json"});
  }

  if(path==="/api/maintenance/optimize" && method==="POST") {
    const auth=await requireAdmin(request,env); if(auth.response) return auth.response;
    await env.DB.prepare("DELETE FROM runam_sessions WHERE expires_at<=?").bind(Date.now()).run();
    return json({success:true,optimized:true,message:"Đã dọn các phiên đăng nhập hết hạn."});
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
        if (contentType && !contentType.toLowerCase().includes("application/json")) return json({ error: "Content-Type không hợp lệ." }, 415);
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
