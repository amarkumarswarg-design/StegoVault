/* StegoVault Core Engine: Web Crypto AES-256-GCM + Lossless RGB LSB Steganography */
const StegoEngine = (() => {
  const MAGIC = new Uint8Array([0x53, 0x56, 0x30, 0x31]); // "SV01"
  const SALT_LEN = 16;
  const IV_LEN = 12;
  const PBKDF2_ITERS = 150000;

  const te = new TextEncoder();
  const td = new TextDecoder();

  function maxBytesForPixels(width, height) {
    const totalBits = width * height * 3;
    const usableBytes = Math.floor(totalBits / 8);
    return Math.max(0, usableBytes - 116);
  }

  async function deriveKey(password, salt) {
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      te.encode(password),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: PBKDF2_ITERS, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptPayload(message, password, expiryTs = null) {
    const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
    const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
    const key = await deriveKey(password, salt);

    const envelope = JSON.stringify({
      v: 1,
      ts: Date.now(),
      exp: expiryTs || null,
      msg: message
    });

    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      te.encode(envelope)
    );
    const cipherBytes = new Uint8Array(cipherBuf);
    const bodyLen = SALT_LEN + IV_LEN + cipherBytes.length;

    const packet = new Uint8Array(8 + bodyLen);
    packet.set(MAGIC, 0);
    const view = new DataView(packet.buffer);
    view.setUint32(4, bodyLen, false);
    packet.set(salt, 8);
    packet.set(iv, 8 + SALT_LEN);
    packet.set(cipherBytes, 8 + SALT_LEN + IV_LEN);
    return packet;
  }

  async function decryptPayload(packet, password) {
    if (packet.length < 8 + SALT_LEN + IV_LEN + 16) {
      throw new Error('No valid StegoVault payload found in this image.');
    }
    const salt = packet.slice(8, 8 + SALT_LEN);
    const iv = packet.slice(8 + SALT_LEN, 8 + SALT_LEN + IV_LEN);
    const cipherBytes = packet.slice(8 + SALT_LEN + IV_LEN);
    const key = await deriveKey(password, salt);

    let plainBuf;
    try {
      plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv },
        key,
        cipherBytes
      );
    } catch {
      throw new Error('Wrong password or corrupted image data.');
    }

    const parsed = JSON.parse(td.decode(plainBuf));
    if (parsed.exp && Date.now() > parsed.exp) {
      throw new Error('This secret has expired and is permanently locked.');
    }
    return parsed;
  }

  function embedPacketInImageData(imageData, packet) {
    const data = new Uint8ClampedArray(imageData.data);
    const totalBits = packet.length * 8;
    const capacityBits = (data.length / 4) * 3;
    if (totalBits > capacityBits) {
      throw new Error('Message is too large for this photo. Choose a larger image.');
    }

    let bitIdx = 0;
    let changedChannels = 0;
    for (let i = 0; i < data.length && bitIdx < totalBits; i += 4) {
      data[i + 3] = 255;
      for (let c = 0; c < 3 && bitIdx < totalBits; c++) {
        const byteVal = packet[bitIdx >> 3];
        const bit = (byteVal >> (7 - (bitIdx & 7))) & 1;
        const oldVal = data[i + c];
        const newVal = (oldVal & 0xfe) | bit;
        if (newVal !== oldVal) changedChannels++;
        data[i + c] = newVal;
        bitIdx++;
      }
    }

    return {
      imageData: new ImageData(data, imageData.width, imageData.height),
      bitsWritten: totalBits,
      changedChannels,
      totalChannels: (data.length / 4) * 3
    };
  }

  function extractPacketFromImageData(imageData) {
    const data = imageData.data;
    const readBytes = (numBytes, startBit) => {
      const out = new Uint8Array(numBytes);
      let bitIdx = startBit;
      const totalBits = startBit + numBytes * 8;
      let outBit = 0;

      for (let idx = Math.floor(bitIdx / 3); bitIdx < totalBits; idx++) {
        const base = idx * 4;
        if (base + 2 >= data.length) {
          throw new Error('Image ended unexpectedly while reading hidden data.');
        }
        const startC = bitIdx % 3;
        for (let c = startC; c < 3 && bitIdx < totalBits; c++) {
          const bit = data[base + c] & 1;
          out[outBit >> 3] = (out[outBit >> 3] << 1) | bit;
          bitIdx++;
          outBit++;
        }
      }
      return out;
    };

    const header = readBytes(8, 0);
    for (let i = 0; i < 4; i++) {
      if (header[i] !== MAGIC[i]) {
        throw new Error('No StegoVault secret detected in this image.');
      }
    }
    const bodyLen = new DataView(header.buffer).getUint32(4, false);
    const maxBody = Math.floor(((data.length / 4) * 3) / 8) - 8;
    if (bodyLen < 44 || bodyLen > maxBody) {
      throw new Error('Corrupted or compressed image — hidden header invalid.');
    }

    const body = readBytes(bodyLen, 64);
    const fullPacket = new Uint8Array(8 + bodyLen);
    fullPacket.set(header, 0);
    fullPacket.set(body, 8);
    return fullPacket;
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
    maxBytesForPixels,
    encryptPayload,
    decryptPayload,
    embedPacketInImageData,
    extractPacketFromImageData,
    buildLsbHeatmap
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = StegoEngine;
}
