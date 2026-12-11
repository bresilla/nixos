const encoder = new TextEncoder();

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function sanitizeSegment(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .join("/");
}

function joinArchivePath(rootName: string, filePath: string): string | null {
  const cleanRoot = sanitizeSegment(rootName) || "repo";
  const cleanFile = sanitizeSegment(filePath);
  if (!cleanFile) return null;
  return `${cleanRoot}/${cleanFile}`;
}

function writeAscii(target: Uint8Array, offset: number, text: string, maxLen: number): void {
  const bytes = encoder.encode(text);
  target.set(bytes.subarray(0, maxLen), offset);
}

function splitTarPath(fullPath: string): { prefix: string; name: string } {
  if (encoder.encode(fullPath).length <= 100) return { prefix: "", name: fullPath };
  let cut = fullPath.lastIndexOf("/");
  while (cut > 0) {
    const prefix = fullPath.slice(0, cut);
    const name = fullPath.slice(cut + 1);
    if (encoder.encode(prefix).length <= 155 && encoder.encode(name).length <= 100) {
      return { prefix, name };
    }
    cut = fullPath.lastIndexOf("/", cut - 1);
  }
  return { prefix: "", name: fullPath };
}

/* Builds a gzip-compressed POSIX ustar tar archive prefixed with rootName/. */
export function buildTarGz(rootName: string, files: readonly { path: string; content: string }[]): Uint8Array {
  const mtimeOctal = `${Math.floor(Date.now() / 1000).toString(8).padStart(11, "0")}\0`;
  const entries: Array<{ fullPath: string; data: Uint8Array }> = [];
  let totalSize = 1024;

  for (const file of files) {
    const fullPath = joinArchivePath(rootName, file.path);
    if (!fullPath) continue;
    const data = encoder.encode(file.content);
    const padded = Math.ceil(data.length / 512) * 512;
    entries.push({ fullPath, data });
    totalSize += 512 + padded;
  }

  const tar = new Uint8Array(totalSize);
  let offset = 0;

  for (const { fullPath, data } of entries) {
    const header = tar.subarray(offset, offset + 512);
    const { prefix, name } = splitTarPath(fullPath);

    writeAscii(header, 0, name, 100);
    writeAscii(header, 100, "0000644\0", 8);
    writeAscii(header, 108, "0000000\0", 8);
    writeAscii(header, 116, "0000000\0", 8);
    writeAscii(header, 124, `${data.length.toString(8).padStart(11, "0")}\0`, 12);
    writeAscii(header, 136, mtimeOctal, 12);
    header.fill(0x20, 148, 156);
    header[156] = 0x30;
    writeAscii(header, 257, "ustar\0", 6);
    writeAscii(header, 263, "00", 2);
    if (prefix) writeAscii(header, 345, prefix, 155);

    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i]!;
    writeAscii(header, 148, `${sum.toString(8).padStart(6, "0")}\0 `, 8);

    offset += 512;
    tar.set(data, offset);
    offset += Math.ceil(data.length / 512) * 512;
  }

  return Bun.gzipSync(tar);
}

/* Builds an uncompressed (STORE) ZIP archive prefixed with rootName/. */
export function buildZip(rootName: string, files: readonly { path: string; content: string }[]): Uint8Array {
  const now = new Date();
  const dosTime = (now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | (now.getUTCSeconds() >> 1);
  const dosDate = ((Math.max(1980, now.getUTCFullYear()) - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate();

  interface ZipEntry {
    nameBytes: Uint8Array;
    data: Uint8Array;
    crc: number;
    localOffset: number;
  }

  const entries: ZipEntry[] = [];
  let localTotal = 0;
  let centralTotal = 0;

  for (const file of files) {
    const fullPath = joinArchivePath(rootName, file.path);
    if (!fullPath) continue;
    const nameBytes = encoder.encode(fullPath);
    const data = encoder.encode(file.content);
    entries.push({ nameBytes, data, crc: crc32(data), localOffset: localTotal });
    localTotal += 30 + nameBytes.length + data.length;
    centralTotal += 46 + nameBytes.length;
  }

  const out = new Uint8Array(localTotal + centralTotal + 22);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  let pos = 0;

  for (const e of entries) {
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 0x0800, true);
    view.setUint16(pos + 8, 0, true);
    view.setUint16(pos + 10, dosTime, true);
    view.setUint16(pos + 12, dosDate, true);
    view.setUint32(pos + 14, e.crc, true);
    view.setUint32(pos + 18, e.data.length, true);
    view.setUint32(pos + 22, e.data.length, true);
    view.setUint16(pos + 26, e.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);
    out.set(e.nameBytes, pos + 30);
    pos += 30 + e.nameBytes.length;
    out.set(e.data, pos);
    pos += e.data.length;
  }

  const centralOffset = pos;

  for (const e of entries) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 0x0314, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, dosTime, true);
    view.setUint16(pos + 14, dosDate, true);
    view.setUint32(pos + 16, e.crc, true);
    view.setUint32(pos + 20, e.data.length, true);
    view.setUint32(pos + 24, e.data.length, true);
    view.setUint16(pos + 28, e.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0x81a40000, true);
    view.setUint32(pos + 42, e.localOffset, true);
    out.set(e.nameBytes, pos + 46);
    pos += 46 + e.nameBytes.length;
  }

  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, entries.length, true);
  view.setUint16(pos + 10, entries.length, true);
  view.setUint32(pos + 12, centralTotal, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true);

  return out;
}
