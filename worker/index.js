const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/healthz" || url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "runam-online-cloudflare",
        stage: "migration-preview",
        database: Boolean(env.DB),
        apiReady: false,
      });
    }

    // Never pretend an unported API is working. This preview intentionally
    // fails closed until each endpoint is migrated and covered by tests.
    if (url.pathname.startsWith("/api/")) {
      return json(
        {
          error: "API RUNAM đang trong quá trình chuyển đổi sang Cloudflare. Bản này chưa dùng cho dữ liệu thật.",
          code: "MIGRATION_PREVIEW_ONLY",
        },
        503,
      );
    }

    if (!env.ASSETS) {
      return new Response("Static asset binding ASSETS is not configured.", { status: 500 });
    }

    return env.ASSETS.fetch(request);
  },
};
