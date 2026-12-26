/* StegoVault v2 Core Engine: OWASP 600k PBKDF2 + AES-256-GCM (AAD) + Keyed Pseudorandom RGB LSB + Alpha Preservation */
const StegoEngine = (() => {
  const MAGIC_V1 = new Uint8Array([0x53, 0x56, 0x30, 0x31]); // "SV01" (legacy)
  const MAGIC_V2 = new Uint8Array([0x53, 0x56, 0x30, 0x32]); // "SV02" (hardened v2)
  const SALT_LEN = 16;
  const IV_LEN = 12;
  const HEADER_V2_LEN = 4 + 4 + SALT_LEN + IV_LEN; // 36 bytes authenticated via AAD
  const PBKDF2_ITERS_V1 = 150000;
  const PBKDF2_ITERS_V2 = 600000;

  const te = new TextEncoder();
  const td = new TextDecoder();

  function getEligiblePixels(imageData) {
    const data = imageData.data;
    const totalPixels = data.length >>> 2;
    const eligible = [];
    for (let p = 0; p < totalPixels; p++) {
      if (data[(p << 2) + 3] === 255) {
        eligible.push(p);
      }
    }
    return eligible;
  }

  function maxBytesForImageData(imageData) {
    const eligibleCount = getEligiblePixels(imageData).length;
    const usableBytes = Math.floor((eligibleCount * 3) / 8);
    // Reserve 36B v2 header + 16B GCM tag + ~68B JSON wrapper
    return Math.max(0, usableBytes - 120);
  }

  function maxBytesForPixels(width, height) {
    const usableBytes = Math.floor((width * height * 3) / 8);
    return Math.max(0, usableBytes - 120);
  }

  async function deriveAesKey(password, salt, iterations) {
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      te.encode(password),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  // Deterministic keyed placement seed (separates pixel positions from pixel 0 without exposing plaintext magic)
  async function derivePlacementSeed(password, eligibleCount) {
    const raw = te.encode(`StegoVault-v2-Placement::${eligibleCount}::${password}`);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
    const dv = new DataView(digest.buffer);
    return [
      dv.getUint32(0, true) || 0x9e3779b9,
      dv.getUint32(4, true) || 0x243f6a88,
      dv.getUint32(8, true) || 0xb7e15162,
      dv.getUint32(12, true) || 0xdeadbeef
    ];
  }

  // Fast xoshiro128** PRNG for partial Fisher-Yates channel permutation
  function makePrng(seed) {
    let [a, b, c, d] = seed;
    return () => {
      const t = b << 9;
      let r = Math.imul(b, 5);
      r = ((r << 7) | (r >>> 25)) * 9;
      c ^= a;
      d ^= b;
      b ^= c;
      a ^= d;
      c ^= t;
      d = (d << 11) | (d >>> 21);
      return r >>> 0;
    };
  }

  // Returns an iterator-like index generator for the first `numBits` unique RGB channel slots
  function buildKeyedChannelPositions(eligiblePixels, numBits, seed) {
    const totalChannels = eligiblePixels.length * 3;
    if (numBits > totalChannels) {
      throw new Error('Message is too large for the opaque pixels in this photo.');
    }
    const rand = makePrng(seed);
    // Sparse Fisher-Yates map: O(numBits) memory & time — instant even on 12MP+ photos!
    const swapped = new Map();
    const positions = new Uint32Array(numBits);
    for (let i = 0; i < numBits; i++) {
      const span = totalChannels - i;
      const j = i + (rand() % span);
      const valI = swapped.has(i) ? swapped.get(i) : i;
      const valJ = swapped.has(j) ? swapped.get(j) : j;
      swapped.set(j, valI);
      const pixelIdx = eligiblePixels[Math.floor(valJ / 3)];
      const ch = valJ % 3;
      positions[i] = (pixelIdx << 2) + ch;
    }
    return positions;
  }

  async function encryptPayload(message, password, expiryTs = null) {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
    const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
    const key = await deriveAesKey(password, salt, PBKDF2_ITERS_V2);

    const expVal = (typeof expiryTs === 'number' && Number.isSafeInteger(expiryTs) && expiryTs > 0) ? expiryTs : null;
    const envelope = JSON.stringify({
      v: 2,
      ts: Date.now(),
      exp: expVal,
      msg: String(message)
    });

    // Build canonical 36-byte header first (bodyLen = ciphertext+tag length)
    const plainBytes = te.encode(envelope);
    const expectedCipherLen = plainBytes.length + 16; // 128-bit GCM tag
    const header = new Uint8Array(HEADER_V2_LEN);
    header.set(MAGIC_V2, 0);
    new DataView(header.buffer).setUint32(4, expectedCipherLen, false);
    header.set(salt, 8);
    header.set(iv, 8 + SALT_LEN);

    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: header, tagLength: 128 },
      key,
      plainBytes
    );
    const cipherBytes = new Uint8Array(cipherBuf);
    if (cipherBytes.length !== expectedCipherLen) {
      throw new Error('Unexpected AES-GCM ciphertext length.');
    }

    const packet = new Uint8Array(HEADER_V2_LEN + cipherBytes.length);
    packet.set(header, 0);
    packet.set(cipherBytes, HEADER_V2_LEN);
    return packet;
  }

  async function decryptV2Packet(packet, password) {
    if (packet.length < HEADER_V2_LEN + 16) {
      throw new Error('Invalid or truncated StegoVault v2 packet.');
    }
    const header = packet.slice(0, HEADER_V2_LEN);
    for (let i = 0; i < 4; i++) {
      if (header[i] !== MAGIC_V2[i]) {
        throw new Error('Wrong password or no StegoVault secret found in this image.');
      }
    }
    const cipherLen = new DataView(header.buffer).getUint32(4, false);
    if (HEADER_V2_LEN + cipherLen !== packet.length) {
      throw new Error('Packet length mismatch or tampered header.');
    }
    const salt = header.slice(8, 8 + SALT_LEN);
    const iv = header.slice(8 + SALT_LEN, HEADER_V2_LEN);
    const cipherBytes = packet.slice(HEADER_V2_LEN);
    const key = await deriveAesKey(password, salt, PBKDF2_ITERS_V2);

    let plainBuf;
    try {
      plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: header, tagLength: 128 },
        key,
        cipherBytes
      );
    } catch {
      throw new Error('Wrong password, tampered header, or corrupted image.');
    }

    const parsed = JSON.parse(td.decode(plainBuf));
    if (!parsed || typeof parsed.msg !== 'string') {
      throw new Error('Decrypted payload schema is invalid.');
    }
    if (parsed.exp !== null && parsed.exp !== undefined) {
      if (!Number.isSafeInteger(parsed.exp) || parsed.exp <= 0) {
        throw new Error('Invalid expiry metadata in payload.');
      }
      if (Date.now() >= parsed.exp) {
        throw new Error('Local expiry reached — this secret is locked on this device clock.');
      }
    }
    return parsed;
  }

  async function decryptV1Packet(packet, password) {
    if (packet.length < 8 + SALT_LEN + IV_LEN + 16) {
      throw new Error('No valid StegoVault v1 payload found.');
    }
    const salt = packet.slice(8, 8 + SALT_LEN);
    const iv = packet.slice(8 + SALT_LEN, 8 + SALT_LEN + IV_LEN);
    const cipherBytes = packet.slice(8 + SALT_LEN + IV_LEN);
    const key = await deriveAesKey(password, salt, PBKDF2_ITERS_V1);

    let plainBuf;
    try {
      plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBytes);
    } catch {
      throw new Error('Wrong password or corrupted image data.');
    }
    const parsed = JSON.parse(td.decode(plainBuf));
    if (parsed.exp && Date.now() >= parsed.exp) {
      throw new Error('Local expiry reached — this secret is locked.');
    }
    parsed.v = 1;
    return parsed;
  }

  async function embedPacketInImageData(imageData, packet, password) {
    const eligible = getEligiblePixels(imageData);
    const totalBits = packet.length * 8;
    const capacityBits = eligible.length * 3;
    if (totalBits > capacityBits) {
      throw new Error('Message is too large for the opaque pixels in this photo. Choose a larger photo.');
    }

    const seed = await derivePlacementSeed(password, eligible.length);
    const positions = buildKeyedChannelPositions(eligible, totalBits, seed);

    const data = new Uint8ClampedArray(imageData.data);
    let changedChannels = 0;
    for (let bitIdx = 0; bitIdx < totalBits; bitIdx++) {
      const byteVal = packet[bitIdx >>> 3];
      const bit = (byteVal >>> (7 - (bitIdx & 7))) & 1;
      const offset = positions[bitIdx];
      const oldVal = data[offset];
      const newVal = (oldVal & 0xfe) | bit;
      if (newVal !== oldVal) changedChannels++;
      data[offset] = newVal;
    }

    return {
      imageData: new ImageData(data, imageData.width, imageData.height),
      bitsWritten: totalBits,
      changedChannels,
      totalChannels: capacityBits,
      eligiblePixels: eligible.length
    };
  }

  function readBitsAtPositions(data, positions, startBit, numBytes) {
    const out = new Uint8Array(numBytes);
    const totalBits = numBytes * 8;
    for (let i = 0; i < totalBits; i++) {
      const bit = data[positions[startBit + i]] & 1;
      out[i >>> 3] = (out[i >>> 3] << 1) | bit;
    }
    return out;
  }

  function extractV1Sequential(imageData) {
    const data = imageData.data;
    const readBytes = (numBytes, startBit) => {
      const out = new Uint8Array(numBytes);
      let bitIdx = startBit;
      const totalBits = startBit + numBytes * 8;
      let outBit = 0;
      for (let idx = Math.floor(bitIdx / 3); bitIdx < totalBits; idx++) {
        const base = idx * 4;
        if (base + 2 >= data.length) return null;
        const startC = bitIdx % 3;
        for (let c = startC; c < 3 && bitIdx < totalBits; c++) {
          const bit = data[base + c] & 1;
          out[outBit >>> 3] = (out[outBit >>> 3] << 1) | bit;
          bitIdx++;
          outBit++;
        }
      }
      return out;
    };

    const header = readBytes(8, 0);
    if (!header) return null;
    for (let i = 0; i < 4; i++) {
      if (header[i] !== MAGIC_V1[i]) return null;
    }
    const bodyLen = new DataView(header.buffer).getUint32(4, false);
    const maxBody = Math.floor(((data.length / 4) * 3) / 8) - 8;
    if (bodyLen < 44 || bodyLen > maxBody) return null;
    const body = readBytes(bodyLen, 64);
    if (!body) return null;
    const full = new Uint8Array(8 + bodyLen);
    full.set(header, 0);
    full.set(body, 8);
    return full;
  }

  async function extractAndDecrypt(imageData, password) {
    const eligible = getEligiblePixels(imageData);
    const maxBytes = Math.floor((eligible.length * 3) / 8);

    // 1. Try v2 keyed pseudorandom placement first
    if (maxBytes >= HEADER_V2_LEN + 16) {
      const seed = await derivePlacementSeed(password, eligible.length);
      const headerPositions = buildKeyedChannelPositions(eligible, HEADER_V2_LEN * 8, seed);
      const header = readBitsAtPositions(imageData.data, headerPositions, 0, HEADER_V2_LEN);
      let isV2 = true;
      for (let i = 0; i < 4; i++) {
        if (header[i] !== MAGIC_V2[i]) {
          isV2 = false;
          break;
        }
      }
      if (isV2) {
        const cipherLen = new DataView(header.buffer).getUint32(4, false);
        if (cipherLen < 16 || HEADER_V2_LEN + cipherLen > maxBytes) {
          throw new Error('Corrupted or compressed image — hidden v2 header invalid.');
        }
        const totalBytes = HEADER_V2_LEN + cipherLen;
        const allPositions = buildKeyedChannelPositions(eligible, totalBytes * 8, seed);
        const fullPacket = readBitsAtPositions(imageData.data, allPositions, 0, totalBytes);
        return decryptV2Packet(fullPacket, password);
      }
    }

    // 2. Fallback to legacy v1 ("SV01") sequential images
    const v1Packet = extractV1Sequential(imageData);
    if (v1Packet) {
      return decryptV1Packet(v1Packet, password);
    }

    throw new Error('Wrong password or no StegoVault secret detected in this image.');
  }

  function buildLsbHeatmap(imageData) {
    const src = imageData.data;
    const out = new Uint8ClampedArray(src.length);
    for (let i = 0; i < src.length; i += 4) {
      out[i] = (src[i] & 1) * 255;
      out[i + 1] = (src[i + 1] & 1) * 255;
      out[i + 2] = (src[i + 2] & 1) * 255;
      out[i + 3] = 255;
    }
    return new ImageData(out, imageData.width, imageData.height);
  }

  return {
    PBKDF2_ITERS_V2,
    maxBytesForImageData,
    maxBytesForPixels,
    encryptPayload,
    embedPacketInImageData,
    extractAndDecrypt,
    buildLsbHeatmap
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = StegoEngine;
}
