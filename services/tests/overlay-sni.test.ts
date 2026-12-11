import { describe, expect, test } from "bun:test";
import { createConnection, createServer, type AddressInfo } from "node:net";
import { parseClientHelloSni, parseRoutes, startSniProxy } from "../overlay-sni";

function buildClientHello(hostname: string | null): Buffer {
  const exts: Buffer[] = [];
  if (hostname) {
    const name = Buffer.from(hostname, "ascii");
    const sniEntry = Buffer.alloc(3 + name.length);
    sniEntry[0] = 0x00;
    sniEntry.writeUInt16BE(name.length, 1);
    name.copy(sniEntry, 3);

    const sniList = Buffer.alloc(2 + sniEntry.length);
    sniList.writeUInt16BE(sniEntry.length, 0);
    sniEntry.copy(sniList, 2);

    const ext = Buffer.alloc(4 + sniList.length);
    ext.writeUInt16BE(0x0000, 0);
    ext.writeUInt16BE(sniList.length, 2);
    sniList.copy(ext, 4);
    exts.push(ext);
  }
  const extsBuf = Buffer.concat(exts);
  const body = Buffer.alloc(2 + 32 + 1 + 2 + 2 + 1 + 1 + 2 + extsBuf.length);
  let p = 0;
  body.writeUInt16BE(0x0303, p); p += 2; // TLS 1.2 legacy version
  p += 32; // random
  body[p++] = 0; // session_id_len
  body.writeUInt16BE(2, p); p += 2; // cipher suites len
  body.writeUInt16BE(0x1301, p); p += 2; // TLS_AES_128_GCM_SHA256
  body[p++] = 1; // compression methods len
  body[p++] = 0; // null compression
  body.writeUInt16BE(extsBuf.length, p); p += 2;
  extsBuf.copy(body, p);

  const hs = Buffer.alloc(4 + body.length);
  hs[0] = 0x01; // ClientHello
  hs[1] = (body.length >> 16) & 0xff;
  hs[2] = (body.length >> 8) & 0xff;
  hs[3] = body.length & 0xff;
  body.copy(hs, 4);

  const rec = Buffer.alloc(5 + hs.length);
  rec[0] = 0x16;
  rec[1] = 0x03;
  rec[2] = 0x01;
  rec.writeUInt16BE(hs.length, 3);
  hs.copy(rec, 5);
  return rec;
}

describe("overlay-sni", () => {
  test("extracts SNI hostname from full and fragmented ClientHello", () => {
    const hello = buildClientHello("Bank.Bresilla.COM");
    expect(parseClientHelloSni(hello)).toEqual({ status: "ok", sni: "bank.bresilla.com" });
    expect(parseClientHelloSni(hello.subarray(0, 10))).toEqual({ status: "incomplete" });
    expect(parseClientHelloSni(buildClientHello(null))).toEqual({ status: "invalid" });
    expect(parseClientHelloSni(Buffer.from("GET / HTTP/1.1\r\n\r\n"))).toEqual({ status: "invalid" });
  });

  test("routes TCP stream by SNI and rejects unknown hosts", async () => {
    const received: Buffer[] = [];
    const upstream = createServer((sock) => {
      sock.on("data", (d) => {
        received.push(d);
        sock.write(Buffer.from("UPSTREAM_OK"));
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
    const upPort = (upstream.address() as AddressInfo).port;

    const proxy = await startSniProxy({
      hostname: "127.0.0.1",
      port: 0,
      routes: parseRoutes({ "bank.bresilla.com": `127.0.0.1:${upPort}` }),
    });
    const proxyPort = (proxy.address() as AddressInfo).port;

    try {
      const hello = buildClientHello("bank.bresilla.com");
      const reply = await new Promise<string>((resolve, reject) => {
        const c = createConnection({ host: "127.0.0.1", port: proxyPort });
        c.once("error", reject);
        c.once("connect", () => {
          // Send split across two chunks to test reassembly.
          c.write(hello.subarray(0, 12));
          setTimeout(() => c.write(hello.subarray(12)), 10);
        });
        c.once("data", (d) => {
          c.destroy();
          resolve(d.toString("utf8"));
        });
      });
      expect(reply).toBe("UPSTREAM_OK");
      expect(Buffer.concat(received)).toEqual(hello);

      const closed = await new Promise<boolean>((resolve) => {
        const c = createConnection({ host: "127.0.0.1", port: proxyPort });
        c.once("connect", () => c.write(buildClientHello("evil.bresilla.com")));
        c.once("close", () => resolve(true));
      });
      expect(closed).toBe(true);
    } finally {
      proxy.close();
      upstream.close();
    }
  });
});
