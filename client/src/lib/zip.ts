// ZIP の目次だけを読む。中身は展開しない。
import { ApiError } from "../api";
import { openFile } from "./files";

export type ZipEntry = { name: string; size: number; compressed: number; folder: boolean };
export type ZipList = { entries: ZipEntry[]; total: number };

const MAX_LISTED = 1000;
const MAX_DIRECTORY = 4 * 1024 * 1024;
const broken = () => new ApiError("ZIP", "ZIP の目次を読み取れませんでした。");

/** 断片を必要な所だけ読んで、好きな範囲を返す */
async function open(id: string) {
  const file = await openFile(id);
  const { parts } = file;
  const size = parts.reduce((sum, p) => sum + p.size, 0);
  const cache = new Map<number, Uint8Array>();

  async function part(index: number): Promise<Uint8Array> {
    let bytes = cache.get(index);
    if (!bytes) {
      bytes = new Uint8Array(await file.part(index));
      cache.set(index, bytes);
    }
    return bytes;
  }

  async function read(start: number, end: number): Promise<DataView> {
    if (start < 0 || end > size || end < start) throw broken();
    const out = new Uint8Array(end - start);
    let at = 0;
    for (let i = 0; i < parts.length && at < end; i++) {
      const next = at + parts[i]!.size;
      if (next > start) {
        const bytes = await part(i);
        out.set(bytes.subarray(Math.max(0, start - at), Math.min(bytes.length, end - at)), Math.max(0, at - start));
      }
      at = next;
    }
    return new DataView(out.buffer);
  }

  return { size, read };
}

const big = (view: DataView, at: number) => Number(view.getBigUint64(at, true));

function decodeName(bytes: Uint8Array, utf8: boolean): string {
  if (utf8) return new TextDecoder().decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}

export async function listZip(id: string): Promise<ZipList> {
  const file = await open(id);
  // 末尾の記録は、注記の長さだけ前にずれる
  const tailStart = Math.max(0, file.size - 65_557);
  const tail = await file.read(tailStart, file.size);
  let at = tail.byteLength - 22;
  while (at >= 0 && tail.getUint32(at, true) !== 0x06054b50) at--;
  if (at < 0) throw broken();

  let total = tail.getUint16(at + 10, true);
  let length = tail.getUint32(at + 12, true);
  let offset = tail.getUint32(at + 16, true);
  let start = tailStart + at - length;
  if (total === 0xffff || length === 0xffffffff || offset === 0xffffffff) {
    const locator = await file.read(tailStart + at - 20, tailStart + at);
    if (locator.getUint32(0, true) !== 0x07064b50) throw broken();
    const recordAt = big(locator, 8);
    const record = await file.read(recordAt, recordAt + 56);
    if (record.getUint32(0, true) !== 0x06064b50) throw broken();
    total = big(record, 32);
    length = big(record, 40);
    offset = big(record, 48);
    start = offset;
  }

  const view = await file.read(start, start + Math.min(length, MAX_DIRECTORY));
  const entries: ZipEntry[] = [];
  let p = 0;
  while (p + 46 <= view.byteLength && entries.length < Math.min(total, MAX_LISTED)) {
    if (view.getUint32(p, true) !== 0x02014b50) throw broken();
    const flags = view.getUint16(p + 8, true);
    let compressed = view.getUint32(p + 20, true);
    let size = view.getUint32(p + 24, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const next = p + 46 + nameLength + extraLength + commentLength;
    if (p + 46 + nameLength + extraLength > view.byteLength) break;
    const name = decodeName(new Uint8Array(view.buffer, p + 46, nameLength), (flags & 0x800) !== 0);
    // 4 GiB を超える大きさは、追加の欄に入っている
    for (let e = p + 46 + nameLength; e + 4 <= p + 46 + nameLength + extraLength; ) {
      const kind = view.getUint16(e, true);
      const len = view.getUint16(e + 2, true);
      if (kind === 1) {
        let field = e + 4;
        if (size === 0xffffffff && field + 8 <= e + 4 + len) {
          size = big(view, field);
          field += 8;
        }
        if (compressed === 0xffffffff && field + 8 <= e + 4 + len) compressed = big(view, field);
      }
      e += 4 + len;
    }
    entries.push({ name, size, compressed, folder: name.endsWith("/") });
    p = next;
  }
  return { entries, total };
}
