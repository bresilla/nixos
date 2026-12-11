import { describe, expect, test } from "bun:test";
import { SiloBackend } from "../src/silo-backend";

describe("SiloBackend", () => {
  test("speaks Silo control-plane JSON and S3 XML with Bearer auth", async () => {
    const calls: Array<{ method: string; path: string; auth: string | null }> = [];
    const buckets = new Map<string, { public_read: boolean; quota_bytes: number | null; objects: Map<string, Uint8Array> }>([
      ["media", { public_read: false, quota_bytes: 1024 * 1024, objects: new Map([["hello.txt", new TextEncoder().encode("hi silo")]]) }],
    ]);
    const keys = new Map<string, { access_key_id: string; subject: string; name: string; revoked_at: number | null }>([
      ["SILOAAAABBBBCCCCDDDD", { access_key_id: "SILOAAAABBBBCCCCDDDD", subject: "bresilla", name: "backup", revoked_at: null }],
    ]);

    const controlServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        calls.push({ method: req.method, path: u.pathname + u.search, auth: req.headers.get("authorization") });
        if (u.pathname === "/readyz") return new Response("ok");
        if (u.pathname === "/api/v1/buckets" && req.method === "GET") {
          return Response.json({
            buckets: [...buckets.entries()].map(([name, b]) => ({
              name,
              owner_sub: "bresilla",
              public_read: b.public_read,
              quota_bytes: b.quota_bytes,
              created_at: 1700000000,
            })),
          });
        }
        const bm = /^\/api\/v1\/buckets\/([^/]+)$/.exec(u.pathname);
        if (bm) {
          const name = decodeURIComponent(bm[1]!);
          const b = buckets.get(name);
          if (!b) return Response.json({ error: "not found" }, { status: 404 });
          if (req.method === "PATCH") {
            const body = (await req.json()) as { public_read?: boolean; quota_bytes?: number | null };
            if (body.public_read !== undefined) b.public_read = body.public_read;
            if (body.quota_bytes !== undefined) b.quota_bytes = body.quota_bytes;
          }
          const used = [...b.objects.values()].reduce((s, v) => s + v.byteLength, 0);
          return Response.json({ name, public_read: b.public_read, quota_bytes: b.quota_bytes, used_bytes: used, created_at: 1700000000 });
        }
        if (u.pathname === "/api/v1/keys" && req.method === "GET") {
          return Response.json({ keys: [...keys.values()] });
        }
        if (u.pathname === "/api/v1/keys" && req.method === "POST") {
          const body = (await req.json()) as { name: string };
          const id = "SILONEWKEY1234567890";
          keys.set(id, { access_key_id: id, subject: "storage-ui", name: body.name, revoked_at: null });
          return Response.json({ access_key_id: id, secret_access_key: "supersecretvalue", name: body.name, expires_at: null }, { status: 201 });
        }
        const km = /^\/api\/v1\/keys\/([^/]+)$/.exec(u.pathname);
        if (km && req.method === "DELETE") {
          keys.delete(decodeURIComponent(km[1]!));
          return new Response(null, { status: 204 });
        }
        if (u.pathname === "/api/v1/auth/s3-credentials" && req.method === "POST") {
          return Response.json({
            access_key_id: "SILTTEMPKEY123456789",
            secret_access_key: "tempsecretvalue",
            session_token: "tempsessiontok",
            expires_at: 1900000000,
            region: "us-east-1",
          });
        }
        return new Response("not found", { status: 404 });
      },
    });

    const s3Server = Bun.serve({
      port: 0,
      async fetch(req) {
        const u = new URL(req.url);
        calls.push({ method: req.method, path: u.pathname + u.search, auth: req.headers.get("authorization") });
        const segs = u.pathname.replace(/^\/+/, "").split("/").filter(Boolean);
        const bucket = decodeURIComponent(segs[0] || "");
        const key = segs.slice(1).map(decodeURIComponent).join("/");
        if (!key) {
          if (req.method === "PUT" && !u.search) {
            buckets.set(bucket, { public_read: false, quota_bytes: null, objects: new Map() });
            return new Response(null, { status: 200 });
          }
          if (req.method === "DELETE" && !u.search) {
            buckets.delete(bucket);
            return new Response(null, { status: 204 });
          }
          if (u.searchParams.has("versioning")) {
            return new Response(`<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>`);
          }
          if (u.searchParams.has("lifecycle") || u.searchParams.has("cors")) {
            return new Response("", { status: 404 });
          }
          const b = buckets.get(bucket);
          if (!b) return new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 });
          const contents = [...b.objects.entries()]
            .map(([k, v]) => `<Contents><Key>${k}</Key><Size>${v.byteLength}</Size><ETag>"abc"</ETag></Contents>`)
            .join("");
          return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
        }
        const b = buckets.get(bucket);
        if (!b) return new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 });
        if (req.method === "PUT") {
          const data = new Uint8Array(await req.arrayBuffer());
          b.objects.set(key, data);
          return new Response(null, { status: 200 });
        }
        if (req.method === "HEAD") {
          const data = b.objects.get(key);
          if (!data) return new Response(null, { status: 404 });
          return new Response(null, { headers: { "content-length": String(data.byteLength), "content-type": "text/plain", etag: '"abc"' } });
        }
        if (req.method === "GET") {
          if (u.searchParams.has("tagging")) return new Response("<Tagging><TagSet></TagSet></Tagging>");
          const data = b.objects.get(key);
          if (!data) return new Response(null, { status: 404 });
          return new Response(data, { headers: { "content-type": "text/plain" } });
        }
        if (req.method === "DELETE") {
          b.objects.delete(key);
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      },
    });

    try {
      const backend = new SiloBackend({
        s3Url: `http://127.0.0.1:${s3Server.port}`,
        controlUrl: `http://127.0.0.1:${controlServer.port}`,
        publicUrl: "https://storage.bresilla.com",
        token: "test-pq-jws",
      });

      const list = await backend.listBuckets();
      expect(list.length).toBe(1);
      expect(list[0]!.name).toBe("media");
      expect(list[0]!.objects).toBe(1);
      expect(list[0]!.sizeBytes).toBe(7);

      await backend.setAnonymous("media", "download");
      await backend.setQuota("media", "2MiB");
      const cfg = await backend.getBucketConfig("media");
      expect(cfg.anonymous).toBe("download");
      expect(cfg.quotaBytes).toBe(2 * 1024 * 1024);

      await backend.uploadObject("media", "notes.txt", new TextEncoder().encode("silo works"));
      const downloaded = await new Response(backend.downloadObject("media", "notes.txt")).text();
      expect(downloaded).toBe("silo works");

      const share = await backend.shareObject("media", "notes.txt", "1h");
      expect(share.url).toContain("https://storage.bresilla.com/media/notes.txt?");
      expect(share.url).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256");
      expect(share.url).toContain("X-Amz-Security-Token=tempsessiontok");

      const created = await backend.createAccessKey({ name: "ci-push" });
      expect(created.accessKey).toBe("SILONEWKEY1234567890");
      expect((await backend.listAccessKeys()).length).toBe(2);
      await backend.removeAccessKey(created.accessKey);
      expect((await backend.listAccessKeys()).length).toBe(1);

      const info = await backend.clusterInfo();
      expect(info.status).toBe("online");
      expect(info.version).toBe("silo");
      expect(calls.every((c) => c.path === "/readyz" || c.auth === "Bearer test-pq-jws")).toBe(true);
    } finally {
      controlServer.stop(true);
      s3Server.stop(true);
    }
  });
});
