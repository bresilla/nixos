import { createConnection, createServer, type Server, type Socket } from "node:net";

export type SniParseResult =
  | { status: "ok"; sni: string }
  | { status: "incomplete" }
  | { status: "invalid" };

export interface UpstreamTarget {
  host: string;
  port: number;
}

const MAX_CLIENT_HELLO_BYTES = 32_768;

/* Parses TLS ClientHello records (including fragmented records) to extract the SNI hostname. */
export function parseClientHelloSni(buf: Uint8Array): SniParseResult {
  if (buf.byteLength < 5) return { status: "incomplete" };
  if (buf[0] !== 0x16 || buf[1] !== 0x03) return { status: "invalid" };

  const handshakeParts: Uint8Array[] = [];
  let offset = 0;
  let totalHandshake = 0;
  let expectedHandshakeLen = -1;

  while (offset < buf.byteLength) {
    if (buf.byteLength - offset < 5) return { status: "incomplete" };
    if (buf[offset] !== 0x16 || buf[offset + 1] !== 0x03) return { status: "invalid" };
    const recordLen = (buf[offset + 3]! << 8) | buf[offset + 4]!;
    if (recordLen === 0 || recordLen > 16_384) return { status: "invalid" };
    if (buf.byteLength - offset < 5 + recordLen) return { status: "incomplete" };

    const part = buf.subarray(offset + 5, offset + 5 + recordLen);
    handshakeParts.push(part);
    totalHandshake += part.byteLength;
    offset += 5 + recordLen;

    if (expectedHandshakeLen === -1 && totalHandshake >= 4) {
      const head = handshakeParts.length === 1 ? part : Buffer.concat(handshakeParts);
      if (head[0] !== 0x01) return { status: "invalid" };
      expectedHandshakeLen = (head[1]! << 16) | (head[2]! << 8) | head[3]!;
      if (expectedHandshakeLen > MAX_CLIENT_HELLO_BYTES) return { status: "invalid" };
    }
    if (expectedHandshakeLen !== -1 && totalHandshake >= 4 + expectedHandshakeLen) break;
  }

  if (expectedHandshakeLen === -1 || totalHandshake < 4 + expectedHandshakeLen) {
    return { status: "incomplete" };
  }

  const hs = handshakeParts.length === 1 ? handshakeParts[0]! : Buffer.concat(handshakeParts);
  const end = 4 + expectedHandshakeLen;
  let p = 4;

  // Legacy version (2) + random (32)
  p += 34;
  if (p + 1 > end) return { status: "invalid" };

  // Session ID
  const sessionIdLen = hs[p]!;
  p += 1 + sessionIdLen;
  if (p + 2 > end) return { status: "invalid" };

  // Cipher suites
  const cipherSuitesLen = (hs[p]! << 8) | hs[p + 1]!;
  p += 2 + cipherSuitesLen;
  if (p + 1 > end) return { status: "invalid" };

  // Compression methods
  const compressionLen = hs[p]!;
  p += 1 + compressionLen;
  if (p === end) return { status: "invalid" };
  if (p + 2 > end) return { status: "invalid" };

  // Extensions
  const extTotalLen = (hs[p]! << 8) | hs[p + 1]!;
  p += 2;
  const extEnd = p + extTotalLen;
  if (extEnd > end) return { status: "invalid" };

  while (p + 4 <= extEnd) {
    const extType = (hs[p]! << 8) | hs[p + 1]!;
    const extLen = (hs[p + 2]! << 8) | hs[p + 3]!;
    p += 4;
    if (p + extLen > extEnd) return { status: "invalid" };

    if (extType === 0x0000) {
      if (extLen < 2) return { status: "invalid" };
      const listLen = (hs[p]! << 8) | hs[p + 1]!;
      let sp = p + 2;
      const listEnd = sp + listLen;
      if (listEnd > p + extLen) return { status: "invalid" };

      while (sp + 3 <= listEnd) {
        const nameType = hs[sp]!;
        const nameLen = (hs[sp + 1]! << 8) | hs[sp + 2]!;
        sp += 3;
        if (sp + nameLen > listEnd) return { status: "invalid" };
        if (nameType === 0x00 && nameLen > 0) {
          const sni = Buffer.from(hs.subarray(sp, sp + nameLen)).toString("ascii").toLowerCase();
          return { status: "ok", sni };
        }
        sp += nameLen;
      }
      return { status: "invalid" };
    }
    p += extLen;
  }

  return { status: "invalid" };
}

export function parseRoutes(raw: Record<string, string>): Map<string, UpstreamTarget> {
  const routes = new Map<string, UpstreamTarget>();
  for (const [name, target] of Object.entries(raw)) {
    const idx = target.lastIndexOf(":");
    if (idx <= 0) throw new Error(`Invalid overlay target for ${name}: ${target}`);
    const host = target.slice(0, idx).replace(/^\[|\]$/g, "");
    const port = Number(target.slice(idx + 1));
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid overlay target for ${name}: ${target}`);
    }
    routes.set(name.trim().toLowerCase(), { host, port });
  }
  return routes;
}

export function startSniProxy(opts: {
  hostname: string;
  port: number;
  routes: Map<string, UpstreamTarget>;
  handshakeTimeoutMs?: number;
  connectTimeoutMs?: number;
}): Promise<Server> {
  const handshakeTimeoutMs = opts.handshakeTimeoutMs ?? 5_000;
  const connectTimeoutMs = opts.connectTimeoutMs ?? 10_000;

  const server = createServer((client: Socket) => {
    client.setNoDelay(true);
    const chunks: Buffer[] = [];
    let bufferedBytes = 0;
    let routed = false;

    const handshakeTimer = setTimeout(() => {
      if (!routed) client.destroy();
    }, handshakeTimeoutMs);

    const cleanup = () => clearTimeout(handshakeTimer);
    client.once("close", cleanup);
    client.once("error", cleanup);

    const onData = (chunk: Buffer) => {
      if (routed) return;
      bufferedBytes += chunk.byteLength;
      if (bufferedBytes > MAX_CLIENT_HELLO_BYTES) {
        cleanup();
        client.destroy();
        return;
      }
      chunks.push(chunk);
      const combined = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks);
      const parsed = parseClientHelloSni(combined);

      if (parsed.status === "incomplete") return;
      cleanup();
      client.off("data", onData);

      if (parsed.status === "invalid") {
        client.destroy();
        return;
      }

      const target = opts.routes.get(parsed.sni);
      if (!target) {
        client.destroy();
        return;
      }

      routed = true;
      client.pause();

      const upstream = createConnection({ host: target.host, port: target.port });
      upstream.setNoDelay(true);

      const connectTimer = setTimeout(() => {
        upstream.destroy();
        client.destroy();
      }, connectTimeoutMs);

      upstream.once("connect", () => {
        clearTimeout(connectTimer);
        upstream.write(combined);
        client.pipe(upstream);
        upstream.pipe(client);
        client.resume();
      });

      const teardown = () => {
        clearTimeout(connectTimer);
        if (!client.destroyed) client.destroy();
        if (!upstream.destroyed) upstream.destroy();
      };

      upstream.once("error", teardown);
      client.once("error", teardown);
    };

    client.on("data", onData);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port, opts.hostname, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

if (import.meta.main) {
  const listen = process.env.OVERLAY_LISTEN || "127.0.0.1:4443";
  const idx = listen.lastIndexOf(":");
  const hostname = idx === -1 ? "127.0.0.1" : listen.slice(0, idx) || "127.0.0.1";
  const port = Number(idx === -1 ? listen : listen.slice(idx + 1)) || 4443;
  const routes = parseRoutes(JSON.parse(process.env.OVERLAY_ROUTES || "{}"));

  await startSniProxy({ hostname, port, routes });
  console.log(`overlay-sni listening on ${hostname}:${port} (${routes.size} routes)`);
}
