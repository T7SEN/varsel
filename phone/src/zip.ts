// Zip files, with what every browser has by itself. The PC's window uses this too.

export interface TextFile {
  name: string;
  text: string;
}

const TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ (TABLE[(crc ^ byte) & 0xff] as number);
  return (crc ^ 0xffffffff) >>> 0;
}

async function through(bytes: Uint8Array, by: GenericTransformStream): Promise<Uint8Array> {
  const stream = new Response(bytes as Uint8Array<ArrayBuffer>).body?.pipeThrough(by);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export const gunzip = async (bytes: Uint8Array) =>
  new TextDecoder().decode(await through(bytes, new DecompressionStream("gzip")));

/** In MS-DOS's own way: two seconds are the smallest step. */
function dosTime(date: Date): [time: number, day: number] {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const year = Math.max(date.getFullYear() - 1980, 0);
  return [time, (year << 9) | ((date.getMonth() + 1) << 5) | date.getDate()];
}

/** Numbers of 2 and 4 bytes, the lowest byte first. */
function numbers(...all: [size: 2 | 4, value: number][]): Uint8Array {
  const bytes = all.flatMap(([size, value]) =>
    Array.from({ length: size }, (_, place) => (value >>> (8 * place)) & 0xff),
  );
  return Uint8Array.from(bytes);
}

function join(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((size, { length }) => size + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

export async function zip(files: TextFile[], date = new Date()): Promise<Uint8Array> {
  const [time, day] = dosTime(date);
  const parts: Uint8Array[] = [];
  const list: Uint8Array[] = [];
  let at = 0;
  for (const file of files) {
    const name = new TextEncoder().encode(file.name);
    const text = new TextEncoder().encode(file.text);
    const packed = await through(text, new CompressionStream("deflate-raw"));
    const about = numbers(
      [2, 20], // The version of zip that can read it.
      [2, 0x0800], // The name is in UTF-8.
      [2, 8], // Deflate.
      [2, time],
      [2, day],
      [4, crc32(text)],
      [4, packed.length],
      [4, text.length],
      [2, name.length],
      [2, 0],
    );
    const head = numbers([4, 0x04034b50]);
    parts.push(head, about, name, packed);
    const rest = numbers([2, 0], [2, 0], [2, 0], [4, 0], [4, at]);
    list.push(numbers([4, 0x02014b50], [2, 20]), about, rest, name);
    at += head.length + about.length + name.length + packed.length;
  }
  const listed = join(list);
  const count = files.length;
  const end = numbers(
    [4, 0x06054b50],
    [2, 0],
    [2, 0],
    [2, count],
    [2, count],
    [4, listed.length],
    [4, at],
    [2, 0],
  );
  return join([...parts, listed, end]);
}
