/* Minimal uncompressed ZIP, enough to download several migrations as one file. */
(function (root) {
  const TABLE = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const crc = (b) => { let c = ~0; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const le = (...f) => { const o = []; for (const [v, n] of f) for (let i = 0; i < n; i++) o.push((v >>> (8 * i)) & 255); return Uint8Array.from(o); };

  root.DBV.zip = (files, d = new Date()) => {
    const enc = new TextEncoder(), out = [], dir = [];
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    let at = 0;
    for (const f of files) {
      const name = enc.encode(f.name), data = enc.encode(f.text);
      const common = [[20, 2], [0x800, 2], [0, 2], [time, 2], [date, 2], [crc(data), 4], [data.length, 4], [data.length, 4], [name.length, 2], [0, 2]];
      const head = le([0x04034b50, 4], ...common);
      out.push(head, name, data);
      dir.push(le([0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]), name);
      at += head.length + name.length + data.length;
    }
    const size = dir.reduce((a, b) => a + b.length, 0);
    return new Blob([...out, ...dir, le([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [at, 4], [0, 2])], { type: 'application/zip' });
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
