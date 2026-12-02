const W = (t) => ({
  getSize: () => t.size,
  read: async (c, i) => {
    const n = await t.slice(c, c + i).arrayBuffer();
    return new Uint8Array(n);
  }
}), se = (t) => ({
  getSize: () => t.byteLength,
  read: async (c, i) => Promise.resolve(t.subarray(c, c + i))
}), ce = async (t) => {
  const i = (await fetch(t, { method: "HEAD" })).headers.get("content-length");
  if (!i)
    throw new Error("Content-Length header missing");
  const e = parseInt(i, 10);
  return {
    getSize: () => e,
    read: async (n, r) => {
      const s = await (await fetch(t, {
        headers: {
          Range: `bytes=${n}-${n + r - 1}`
        }
      })).arrayBuffer();
      return new Uint8Array(s);
    }
  };
}, b = {
  // Global
  EBML: 440786851,
  SEGMENT: 408125543,
  // Top Level
  SEEK_HEAD: 290298740,
  INFO: 357149030,
  TRACKS: 374648427,
  CUES: 475249515,
  CLUSTER: 524531317,
  // Info Elements
  TIMECODE_SCALE: 2807729,
  DURATION: 17545,
  MUXING_APP: 19840,
  WRITING_APP: 22337,
  // Tracks Elements
  TRACK_ENTRY: 174,
  TRACK_NUMBER: 215,
  TRACK_TYPE: 131,
  CODEC_ID: 134,
  VIDEO: 224,
  PIXEL_WIDTH: 176,
  PIXEL_HEIGHT: 186,
  AUDIO: 225,
  SAMPLING_FREQ: 181,
  CHANNELS: 159,
  // Cluster & Cues
  TIMECODE: 231,
  CUE_POINT: 187,
  CUE_TIME: 179,
  SIMPLE_BLOCK: 163,
  BLOCK_GROUP: 160
}, M = -1, O = (t, c) => {
  const i = t.getUint8(c);
  let e = 0, n = 0;
  if (i >= 128)
    e = 1, n = i & 127;
  else if (i >= 64)
    e = 2, n = i & 63;
  else if (i >= 32)
    e = 3, n = i & 31;
  else if (i >= 16)
    e = 4, n = i & 15;
  else if (i >= 8)
    e = 5, n = i & 7;
  else if (i >= 4)
    e = 6, n = i & 3;
  else if (i >= 2)
    e = 7, n = i & 1;
  else if (i >= 1)
    e = 8, n = i & 0;
  else
    throw new Error(`Invalid VINT marker at offset ${c}`);
  for (let o = 1; o < e; o++) {
    const s = t.getUint8(c + o);
    n = n * 256 + s;
  }
  const r = Math.pow(2, 7 * e) - 1;
  return n === r ? { value: M, length: e } : { value: n, length: e };
}, _ = (t, c) => {
  const i = t.getUint8(c);
  let e = 0;
  if (i >= 128) e = 1;
  else if (i >= 64) e = 2;
  else if (i >= 32) e = 3;
  else if (i >= 16) e = 4;
  else if (i >= 8) e = 5;
  else if (i >= 4) e = 6;
  else if (i >= 2) e = 7;
  else if (i >= 1) e = 8;
  else throw new Error(`Invalid ID marker at offset ${c}`);
  let n = 0;
  for (let r = 0; r < e; r++) {
    const o = t.getUint8(c + r);
    n = n * 256 + o;
  }
  return { value: n, length: e };
}, K = (t, c, i) => {
  if (i === 4)
    return t.getFloat32(c, !1);
  if (i === 8)
    return t.getFloat64(c, !1);
  throw new Error(`Invalid float size: ${i}`);
}, k = (t, c, i) => {
  const e = t.buffer.slice(t.byteOffset + c, t.byteOffset + c + i);
  return new TextDecoder("utf-8").decode(e);
}, S = async (t, c) => {
  const i = await t.read(c, 12), e = new DataView(i.buffer, i.byteOffset, i.byteLength);
  let n = 0;
  const { value: r, length: o } = _(e, n);
  n += o;
  const { value: s, length: l } = O(e, n);
  return n += l, { id: r, size: s, headerSize: n };
}, X = async (t) => {
  const c = t.getSize(), i = Math.min(c, 64 * 1024);
  let e = 0, n = -1;
  for (; e < i; ) {
    const { id: l, size: w, headerSize: a } = await S(t, e);
    if (l === b.SEGMENT) {
      n = e + a;
      break;
    }
    e += a + w;
  }
  if (n === -1)
    throw new Error("WebM Segment not found");
  e = n;
  const r = { timecodeScale: 1e6 }, o = [];
  let s;
  for (; e < i && !(e >= c); ) {
    const { id: l, size: w, headerSize: a } = await S(t, e), u = e + a, f = u + w;
    if (l === b.SEEK_HEAD)
      await Y(t, u, w, (d, z) => {
        d === b.CUES && (s = n + z);
      });
    else if (l === b.INFO)
      await Q(t, u, w, r);
    else if (l === b.TRACKS) {
      const d = await Z(t, u, w);
      o.push(...d);
    } else {
      if (l === b.CLUSTER)
        break;
      l === b.CUES && (s = e);
    }
    if (w === M) {
      console.warn(`Element ${l.toString(16)} has unknown size at ${e}`);
      break;
    }
    e = f;
  }
  return {
    info: r,
    tracks: o,
    cuesOffset: s
  };
}, Y = async (t, c, i, e) => {
  let n = c;
  const r = c + i;
  for (; n < r; ) {
    const { id: o, size: s, headerSize: l } = await S(t, n), w = n + l;
    if (o === 19899) {
      let a = 0, u = 0, f = w;
      const d = w + s;
      for (; f < d; ) {
        const { id: z, size: L, headerSize: m } = await S(t, f), v = f + m;
        if (z === 21419) {
          const g = await t.read(v, L), C = new DataView(g.buffer, g.byteOffset, g.byteLength), { value: I } = O(C, 0);
          let h = 0;
          for (let E = 0; E < L; E++)
            h = h * 256 + C.getUint8(E);
          a = h;
        } else if (z === 21420) {
          const g = await t.read(v, L), C = new DataView(g.buffer, g.byteOffset, g.byteLength);
          let I = 0;
          for (let h = 0; h < L; h++)
            I = I * 256 + C.getUint8(h);
          u = I;
        }
        f += m + L;
      }
      e(a, u);
    }
    n += l + s;
  }
}, Q = async (t, c, i, e) => {
  let n = c;
  const r = c + i;
  for (; n < r; ) {
    const { id: o, size: s, headerSize: l } = await S(t, n), w = n + l;
    if (o === b.TIMECODE_SCALE) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      let f = 0;
      for (let d = 0; d < s; d++) f = f * 256 + u.getUint8(d);
      e.timecodeScale = f;
    } else if (o === b.DURATION) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength), f = K(u, 0, s);
      e.durationMilliSeconds = f * e.timecodeScale / 1e6;
    } else if (o === b.MUXING_APP) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      e.muxingApp = k(u, 0, s);
    } else if (o === b.WRITING_APP) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      e.writingApp = k(u, 0, s);
    }
    n += l + s;
  }
}, Z = async (t, c, i) => {
  const e = [];
  let n = c;
  const r = c + i;
  for (; n < r; ) {
    const { id: o, size: s, headerSize: l } = await S(t, n), w = n + l;
    if (o === b.TRACK_ENTRY) {
      const a = await j(t, w, s);
      e.push(a);
    }
    n += l + s;
  }
  return e;
}, j = async (t, c, i) => {
  const e = {};
  let n = c;
  const r = c + i;
  for (; n < r; ) {
    const { id: o, size: s, headerSize: l } = await S(t, n), w = n + l;
    if (o === b.TRACK_NUMBER) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      let f = 0;
      for (let d = 0; d < s; d++) f = f * 256 + u.getUint8(d);
      e.trackNumber = f;
    } else if (o === b.TRACK_TYPE) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      let f = 0;
      for (let d = 0; d < s; d++) f = f * 256 + u.getUint8(d);
      e.trackType = f;
    } else if (o === b.CODEC_ID) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      e.codecId = k(u, 0, s);
    } else o === b.VIDEO ? e.video = await q(t, w, s) : o === b.AUDIO && (e.audio = await J(t, w, s));
    n += l + s;
  }
  return e;
}, q = async (t, c, i) => {
  const e = {};
  let n = c;
  const r = c + i;
  for (; n < r; ) {
    const { id: o, size: s, headerSize: l } = await S(t, n), w = n + l;
    if (o === b.PIXEL_WIDTH) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      let f = 0;
      for (let d = 0; d < s; d++) f = f * 256 + u.getUint8(d);
      e.width = f;
    } else if (o === b.PIXEL_HEIGHT) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      let f = 0;
      for (let d = 0; d < s; d++) f = f * 256 + u.getUint8(d);
      e.height = f;
    }
    n += l + s;
  }
  return e;
}, J = async (t, c, i) => {
  const e = {};
  let n = c;
  const r = c + i;
  for (; n < r; ) {
    const { id: o, size: s, headerSize: l } = await S(t, n), w = n + l;
    if (o === b.SAMPLING_FREQ) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      e.sampleRate = K(u, 0, s);
    } else if (o === b.CHANNELS) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      let f = 0;
      for (let d = 0; d < s; d++) f = f * 256 + u.getUint8(d);
      e.channels = f;
    }
    n += l + s;
  }
  return e;
}, ee = async (t, c, i) => {
  const { id: e, size: n, headerSize: r } = await S(t, c);
  if (e !== b.CUES)
    return;
  let o = c + r;
  const s = c + r + n;
  let l = 0;
  for (; o < s; ) {
    const { id: w, size: a, headerSize: u } = await S(t, o);
    if (w === b.CUE_POINT) {
      const f = await te(t, o + u, a);
      f > l && (l = f);
    }
    o += u + a;
  }
  return l * i / 1e6;
}, te = async (t, c, i) => {
  let e = c;
  const n = c + i;
  let r = 0;
  for (; e < n; ) {
    const { id: o, size: s, headerSize: l } = await S(t, e), w = e + l;
    if (o === b.CUE_TIME) {
      const a = await t.read(w, s), u = new DataView(a.buffer, a.byteOffset, a.byteLength);
      let f = 0;
      for (let d = 0; d < s; d++) f = f * 256 + u.getUint8(d);
      r = f;
    }
    e += l + s;
  }
  return r;
}, ne = async (t, c, i) => {
  const n = Math.max(0, c - 2097152), r = c - n;
  if (r <= 0) return;
  const o = await t.read(n, r), s = new DataView(o.buffer, o.byteOffset, o.byteLength);
  let l = 0, w = !1;
  for (let a = 0; a < r - 4; a++)
    if (s.getUint32(a, !1) === b.CLUSTER)
      try {
        const { value: u, length: f } = O(s, a + 4), d = a + 4 + f;
        let z = 0, L = !1;
        if (d + 4 <= r) {
          const { value: m, length: v } = _(s, d);
          if (m === b.TIMECODE) {
            const { value: g, length: C } = O(s, d + v), I = d + v + C;
            let h = 0;
            for (let y = 0; y < g && !(I + y >= r); y++)
              h = h * 256 + s.getUint8(I + y);
            z = h, L = !0, w = !0, h > l && (l = h);
            let E = I + g;
            const B = u === M ? r : d + u;
            for (; E < Math.min(B, r); )
              try {
                const { value: y, length: V } = _(s, E), { value: A, length: G } = O(s, E + V), D = E + V + G;
                if (y === b.SIMPLE_BLOCK || y === b.BLOCK_GROUP) {
                  let R = D;
                  if (y === b.BLOCK_GROUP) {
                    let T = D;
                    const U = D + A;
                    let P = !1;
                    for (; T < Math.min(U, r); ) {
                      const { value: F, length: N } = _(s, T), { value: $, length: H } = O(s, T + N);
                      if (F === 161) {
                        R = T + N + H, P = !0;
                        break;
                      }
                      T += N + H + $;
                    }
                    if (!P) {
                      E = D + A;
                      continue;
                    }
                  }
                  const { length: x } = O(s, R), p = R + x;
                  if (p + 2 <= r) {
                    const T = s.getInt16(p, !1), U = z + T;
                    U > l && (l = U);
                  }
                }
                E = D + A;
              } catch {
                break;
              }
          }
        }
      } catch {
      }
  if (w)
    return l * i / 1e6;
}, ie = (t) => {
  const c = t.map((i) => i.codecId).filter((i) => !!i);
  return c.length > 0 ? `video/webm; codecs="${c.join(", ")}"` : "video/webm";
}, ae = async (t, c, i, e, n) => {
  if (e !== void 0)
    return { durationMilliSeconds: e, durationSource: "header" };
  const r = n !== void 0 ? await ee(t, n, i) : void 0;
  if (r !== void 0)
    return { durationMilliSeconds: r, durationSource: "cues" };
  const o = await ne(t, c, i);
  return o !== void 0 ? { durationMilliSeconds: o, durationSource: "tail" } : {};
}, oe = async (t) => {
  const c = "read" in t ? t : W(t), i = c.getSize(), e = await X(c);
  return {
    ...await ae(
      c,
      i,
      e.info.timecodeScale,
      e.info.durationMilliSeconds,
      e.cuesOffset
    ),
    fileSize: i,
    mimeType: ie(e.tracks),
    info: e.info,
    tracks: e.tracks
  };
};
export {
  W as createBlobReader,
  se as createBufferReader,
  ce as createFetchReader,
  oe as parseWebm
};
//# sourceMappingURL=index.js.map
